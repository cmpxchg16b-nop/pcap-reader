#!/usr/bin/env python3
"""Extract bidirectional PCMA/PCMU + H.264 RTP from one classic pcap into MP4."""

import argparse
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile

DEFAULT_CLIENT = "192.168.1.147"
DEFAULT_SERVER = "192.168.1.224"


def read_pcap(path):
    """Yield (timestamp, frame, linktype) from a classic pcap."""
    with open(path, "rb") as f:
        gh = f.read(24)
        if len(gh) < 24:
            raise ValueError("truncated pcap global header")
        magic = gh[:4]
        formats = {
            b"\xd4\xc3\xb2\xa1": ("<", 1e-6),
            b"\xa1\xb2\xc3\xd4": (">", 1e-6),
            b"\x4d\x3c\xb2\xa1": ("<", 1e-9),
            b"\xa1\xb2\x3c\x4d": (">", 1e-9),
        }
        if magic not in formats:
            if magic == b"\x0a\x0d\x0d\x0a":
                raise ValueError("pcapng is unsupported; convert with editcap -F pcap")
            raise ValueError("not a supported classic pcap")
        endian, tick = formats[magic]
        linktype = struct.unpack(endian + "I", gh[20:24])[0]
        while True:
            ph = f.read(16)
            if len(ph) < 16:
                break
            ts_s, ts_frac, incl, _ = struct.unpack(endian + "IIII", ph)
            data = f.read(incl)
            if len(data) < incl:
                break
            yield ts_s + ts_frac * tick, data, linktype


def parse_udp(data, linktype):
    """Parse IPv4/UDP from Ethernet, Linux cooked v1/v2, or raw IP."""
    candidates = {
        1: [(14, struct.unpack("!H", data[12:14])[0] if len(data) >= 14 else 0)],
        113: [(16, struct.unpack("!H", data[14:16])[0] if len(data) >= 16 else 0)],
        276: [(20, struct.unpack("!H", data[0:2])[0] if len(data) >= 20 else 0)],
        101: [(0, 0x0800)],
    }.get(linktype)
    if candidates is None:
        candidates = []
        if len(data) >= 14:
            candidates.append((14, struct.unpack("!H", data[12:14])[0]))
        if len(data) >= 16:
            candidates.append((16, struct.unpack("!H", data[14:16])[0]))
        if len(data) >= 20:
            candidates.append((20, struct.unpack("!H", data[0:2])[0]))
        candidates.append((0, 0x0800))

    for off, eth_type in candidates:
        if eth_type == 0x8100:
            if len(data) < off + 4:
                continue
            eth_type = struct.unpack("!H", data[off + 2:off + 4])[0]
            off += 4
        if eth_type != 0x0800 or len(data) < off + 20 or data[off] >> 4 != 4:
            continue
        ihl = (data[off] & 0x0F) * 4
        if ihl < 20 or len(data) < off + ihl or data[off + 9] != 17:
            continue
        total_len = struct.unpack("!H", data[off + 2:off + 4])[0]
        if total_len < ihl + 8 or off + total_len > len(data):
            continue
        src = ".".join(str(b) for b in data[off + 12:off + 16])
        dst = ".".join(str(b) for b in data[off + 16:off + 20])
        l4 = off + ihl
        sport, dport, ulen = struct.unpack("!HHH", data[l4:l4 + 6])
        if ulen < 8:
            continue
        payload_end = min(l4 + ulen, off + total_len)
        return src, dst, sport, dport, data[l4 + 8:payload_end]
    return None


def parse_rtp(payload):
    if len(payload) < 12 or payload[0] >> 6 != 2:
        return None
    b0, b1 = payload[0], payload[1]
    cc = b0 & 0x0F
    off = 12 + cc * 4
    if len(payload) < off:
        return None
    if b0 & 0x10:
        if len(payload) < off + 4:
            return None
        elen = struct.unpack("!H", payload[off + 2:off + 4])[0]
        off += 4 + elen * 4
        if len(payload) < off:
            return None
    end = len(payload)
    if b0 & 0x20:
        padding = payload[-1]
        if padding == 0 or padding > end - off:
            return None
        end -= padding
    pt = b1 & 0x7F
    seq, rts, ssrc = struct.unpack("!HII", payload[2:12])
    return pt, seq, rts, ssrc, payload[off:end]


def collect_streams(pcap, client, server):
    streams = {}
    for ts, frame, linktype in read_pcap(pcap):
        udp = parse_udp(frame, linktype)
        if not udp:
            continue
        src, dst, sport, dport, payload = udp
        if (src, dst) not in ((client, server), (server, client)):
            continue
        rtp = parse_rtp(payload)
        if not rtp:
            continue
        pt, seq, rts, ssrc, body = rtp
        if 72 <= pt <= 79:  # RTCP packet types 200–207 after masking the marker bit
            continue
        key = (src, sport, dst, dport, ssrc, pt)
        stream = streams.setdefault(key, {"key": key, "packets": []})
        stream["packets"].append((ts, seq, rts, body))
    return list(streams.values())


def nal_types(stream):
    counts = {}
    for _, _, _, body in stream["packets"]:
        if body:
            nal = body[0] & 0x1F
            counts[nal] = counts.get(nal, 0) + 1
    return counts


def h264_candidate(stream):
    pt = stream["key"][-1]
    if not 96 <= pt <= 127:
        return False
    bodies = [p[3] for p in stream["packets"] if p[3]]
    if not bodies:
        return False
    sample = bodies[:200]
    valid = sum(1 for p in sample if 1 <= (p[0] & 0x1F) <= 24 or (p[0] & 0x1F) in (28, 29))
    types = set(nal_types(stream))
    return valid / len(sample) >= 0.9 and bool(types & {5, 7, 24, 28, 29})


def summarize(stream):
    src, sport, dst, dport, ssrc, pt = stream["key"]
    packets = stream["packets"]
    first = min(p[0] for p in packets)
    last = max(p[0] for p in packets)
    duration = last - first
    distinct_ts = len({p[2] for p in packets})
    kind = "audio-pcma" if pt == 8 else "audio-pcmu" if pt == 0 else "video-h264-candidate" if h264_candidate(stream) else "unclassified"
    return {
        "src": src, "sport": sport, "dst": dst, "dport": dport,
        "ssrc": f"{ssrc:08x}", "pt": pt, "kind": kind,
        "packets": len(packets), "payload_bytes": sum(len(p[3]) for p in packets),
        "first": round(first, 6), "last": round(last, 6),
        "duration": round(duration, 3),
        "timestamp_rate_estimate": round(distinct_ts / duration, 3) if duration > 0 else 0,
        "nal_types": nal_types(stream) if 96 <= pt <= 127 else {},
    }


def h264_depacketize(stream):
    """Convert single NAL, STAP-A, FU-A and FU-B payloads to Annex B."""
    out = bytearray()
    fu_open = False
    for _, _, _, body in stream["packets"]:
        if not body:
            continue
        nal = body[0] & 0x1F
        if 1 <= nal <= 23:
            out += b"\x00\x00\x00\x01" + body
            fu_open = False
        elif nal == 24:
            i = 1
            while i + 2 <= len(body):
                size = struct.unpack("!H", body[i:i + 2])[0]
                i += 2
                if size <= 0 or i + size > len(body):
                    break
                out += b"\x00\x00\x00\x01" + body[i:i + size]
                i += size
            fu_open = False
        elif nal in (28, 29):
            header_len = 2 if nal == 28 else 3
            if len(body) <= header_len:
                fu_open = False
                continue
            fu_header = body[1]
            if fu_header & 0x80:
                reconstructed = (body[0] & 0xE0) | (fu_header & 0x1F)
                out += b"\x00\x00\x00\x01" + bytes([reconstructed]) + body[header_len:]
                fu_open = True
            elif fu_open:
                out += body[header_len:]
                if fu_header & 0x40:
                    fu_open = False
            if fu_header & 0x40:
                fu_open = False
        else:
            fu_open = False
    return bytes(out)


def run(command):
    return subprocess.run(command, capture_output=True, text=True)


def count_frames(ffprobe, path):
    result = run([
        ffprobe, "-v", "error", "-count_frames", "-select_streams", "v:0",
        "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", str(path),
    ])
    if result.returncode != 0:
        return 0
    try:
        return int(result.stdout.strip().split(",")[0])
    except (ValueError, IndexError):
        return 0


def direction_streams(streams, direction, client, server):
    if direction == "uplink":
        return [s for s in streams if s["key"][0] == client and s["key"][2] == server]
    return [s for s in streams if s["key"][0] == server and s["key"][2] == client]


def choose_audio(candidates):
    audio = [s for s in candidates if s["key"][-1] in (0, 8)]
    if not audio:
        return None
    audio.sort(key=lambda s: len(s["packets"]), reverse=True)
    return audio[0]


def choose_video(candidates, video_pt, workdir, ffprobe):
    videos = [s for s in candidates if h264_candidate(s)]
    if video_pt is not None:
        videos = [s for s in videos if s["key"][-1] == video_pt]
    videos.sort(key=lambda s: len(s["packets"]), reverse=True)
    for index, stream in enumerate(videos):
        raw = h264_depacketize(stream)
        if not raw:
            continue
        path = Path(workdir) / f"candidate-{index}.h264"
        path.write_bytes(raw)
        frames = count_frames(ffprobe, path)
        if frames > 0:
            return stream, path, frames
    return None


def validate_media(ffmpeg, ffprobe, path):
    probe = run([
        ffprobe, "-v", "error", "-show_entries",
        "format=duration,size:stream=codec_name,codec_type,width,height,avg_frame_rate,sample_rate,channels,duration",
        "-of", "json", str(path),
    ])
    if probe.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {path}: {probe.stderr.strip()}")
    info = json.loads(probe.stdout)
    if not info.get("streams"):
        raise RuntimeError(f"no media streams in {path}")
    decode = run([ffmpeg, "-v", "error", "-i", str(path), "-f", "null", "-"])
    if decode.returncode != 0 or decode.stderr.strip():
        raise RuntimeError(f"full decode failed for {path}: {decode.stderr.strip()}")
    return info


def extract_direction(direction, candidates, output_dir, workdir, args):
    audio = choose_audio(candidates)
    video = choose_video(candidates, args.video_pt, workdir, args.ffprobe)
    if not audio and not video:
        print(f"{direction}: no supported media; no file created", file=sys.stderr)
        return None

    inputs = []
    video_path = None
    audio_path = None
    if video:
        stream, video_path, frames = video
        packets = stream["packets"]
        span = packets[-1][0] - packets[0][0]
        fps = max(0.1, min(60.0, frames / span)) if span > 0 else 12.0
        inputs += ["-f", "h264", "-r", f"{fps:.6f}", "-i", str(video_path)]
        print(f"{direction}: video PT {stream['key'][-1]}, {len(packets)} packets, "
              f"{frames} frames, {span:.3f}s, {fps:.3f}fps, NAL {nal_types(stream)}")
    if audio:
        pt = audio["key"][-1]
        audio_format = "alaw" if pt == 8 else "mulaw"
        audio_path = Path(workdir) / f"{direction}.{audio_format}"
        audio_path.write_bytes(b"".join(p[3] for p in audio["packets"]))
        inputs += ["-f", audio_format, "-ar", "8000", "-ac", "1", "-i", str(audio_path)]
        print(f"{direction}: audio PT {pt}, {len(audio['packets'])} packets, "
              f"{len(audio['packets']) * 0.02:.3f}s at 20ms/packet")

    final_path = Path(output_dir) / f"{direction}.mp4"
    temp_output = Path(output_dir) / f".{direction}.tmp.mp4"
    command = [args.ffmpeg, "-y", "-hide_banner", "-loglevel", "error"] + inputs
    if video:
        command += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"]
    if audio:
        command += ["-c:a", "aac", "-b:a", "48k"]
    command += ["-movflags", "+faststart", str(temp_output)]
    result = run(command)
    if result.returncode != 0:
        temp_output.unlink(missing_ok=True)
        raise RuntimeError(f"ffmpeg mux failed for {direction}: {result.stderr.strip()}")
    os.replace(temp_output, final_path)
    info = validate_media(args.ffmpeg, args.ffprobe, final_path)
    duration = float(info["format"]["duration"])
    size = int(info["format"]["size"])
    print(f"{direction}: created {final_path} ({duration:.3f}s, {size / 1024:.1f} KiB), decode OK")

    if args.keep_raw:
        if video_path:
            shutil.copy2(video_path, Path(output_dir) / f"{direction}.h264")
        if audio_path:
            shutil.copy2(audio_path, Path(output_dir) / audio_path.name)
    return final_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pcap", help="one classic pcap containing one call")
    parser.add_argument("output_dir", nargs="?", default="rtp-output")
    parser.add_argument("--client-ip", default=DEFAULT_CLIENT)
    parser.add_argument("--server-ip", default=DEFAULT_SERVER)
    parser.add_argument("--video-pt", type=int, help="restrict H.264 to this dynamic payload type")
    parser.add_argument("--keep-raw", action="store_true")
    parser.add_argument("--scan-only", action="store_true")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    args = parser.parse_args()

    streams = collect_streams(args.pcap, args.client_ip, args.server_ip)
    if not streams:
        raise SystemExit("no RTP packets found between the selected client and server")
    summaries = sorted((summarize(s) for s in streams), key=lambda s: (s["first"], s["src"], s["sport"]))
    if args.scan_only:
        print(json.dumps(summaries, ensure_ascii=False, indent=2))
        return
    for tool in (args.ffmpeg, args.ffprobe):
        if not shutil.which(tool):
            raise SystemExit(f"required tool not found: {tool}")

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    print(json.dumps(summaries, ensure_ascii=False, indent=2))
    with tempfile.TemporaryDirectory(prefix=".rtp-extract-", dir=output_dir) as workdir:
        for direction in ("uplink", "downlink"):
            candidates = direction_streams(streams, direction, args.client_ip, args.server_ip)
            extract_direction(direction, candidates, output_dir, workdir, args)


if __name__ == "__main__":
    main()
