import struct, sys, os, subprocess
from rtp_scan import read_pcap, parse_udp

LOCAL = os.environ.get('VOIP_LOCAL', '192.168.1.147')
PEER  = os.environ.get('VOIP_PEER',  '192.168.1.224')
AUDIO_PT = {0, 8, 9, 18}
VIDEO_PT = {96, 106, 111, 97, 98, 99, 100, 101, 102, 103, 104, 105, 107, 108, 109, 110, 112}

def is_rtp(payload):
    if len(payload) < 12:
        return None
    b0, b1 = payload[0], payload[1]
    if (b0 >> 6) != 2:
        return None
    cc = b0 & 0x0f
    if len(payload) < 12 + cc * 4:
        return None
    pt = b1 & 0x7f
    seq, ts, ssrc = struct.unpack('!HII', payload[2:12])
    off = 12 + cc * 4
    if b0 & 0x10:
        if len(payload) < off + 4:
            return None
        elen = struct.unpack('!H', payload[off + 2:off + 4])[0]
        off += 4 + elen * 4
    return pt, seq, ts, ssrc, payload[off:]

def h264_depacketize(bodies):
    out = bytearray()
    fu_open = False
    for p in bodies:
        if not p:
            continue
        t = p[0] & 0x1f
        if 1 <= t <= 23:
            out += b'\x00\x00\x00\x01' + p
        elif t == 24:  # STAP-A
            i = 1
            while i + 2 <= len(p):
                size = (p[i] << 8) | p[i + 1]
                i += 2
                if size <= 0 or i + size > len(p):
                    break
                out += b'\x00\x00\x00\x01' + p[i:i + size]
                i += size
        elif t == 28:  # FU-A
            if len(p) < 3:
                continue
            fh = p[1]
            if fh & 0x80:  # start
                hdr = (p[0] & 0xe0) | (fh & 0x1f)
                out += b'\x00\x00\x00\x01' + bytes([hdr]) + p[2:]
                fu_open = True
            elif fu_open:
                out += p[2:]
                if fh & 0x40:  # end
                    fu_open = False
        elif t == 29:  # FU-B
            if len(p) < 4:
                continue
            fh = p[1]
            if fh & 0x80:
                hdr = (p[0] & 0xe0) | (fh & 0x1f)
                out += b'\x00\x00\x00\x01' + bytes([hdr]) + p[3:]
                fu_open = True
            elif fu_open:
                out += p[3:]
                if fh & 0x40:
                    fu_open = False
    return bytes(out)

def collect(pcap):
    streams = {}
    for ts, data in read_pcap(pcap):
        u = parse_udp(data)
        if not u:
            continue
        src, dst, sport, dport, payload = u
        if LOCAL not in (src, dst) or PEER not in (src, dst):
            continue
        r = is_rtp(payload)
        if not r:
            continue
        pt, seq, rts, ssrc, body = r
        if pt not in AUDIO_PT and pt not in VIDEO_PT:
            continue
        k = (src, sport, dst, dport)
        s = streams.setdefault(k, {'pt': set(), 'pkts': []})
        s['pt'].add(pt)
        s['pkts'].append((ts, seq, rts, pt, body))
    return streams

def build_calls(streams):
    segs = []
    for k, s in streams.items():
        pk = sorted(s['pkts'], key=lambda x: x[0])
        if len(pk) < 30:
            continue
        cur = [pk[0]]
        for p in pk[1:]:
            if p[0] - cur[-1][0] > 30:
                if len(cur) >= 30 and cur[-1][0] - cur[0][0] > 3:
                    segs.append((k, cur))
                cur = []
            cur.append(p)
        if len(cur) >= 30 and cur[-1][0] - cur[0][0] > 3:
            segs.append((k, cur))
    segs.sort(key=lambda x: x[1][0][0])
    calls = []
    for k, pk in segs:
        st, en = pk[0][0], pk[-1][0]
        if calls and st <= calls[-1]['end'] + 30:
            calls[-1]['end'] = max(calls[-1]['end'], en)
            calls[-1]['segs'].append((k, pk))
        else:
            calls.append({'start': st, 'end': en, 'segs': [(k, pk)]})
    return calls

def nal_types(bodies):
    d = {}
    for p in bodies:
        if p:
            t = p[0] & 0x1f
            d[t] = d.get(t, 0) + 1
    return d

def count_frames(ffprobe, path):
    try:
        r = subprocess.run([ffprobe, '-v', 'error', '-count_frames', '-select_streams', 'v:0',
                            '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', path],
                           capture_output=True, text=True)
        return int(r.stdout.strip().split(',')[0])
    except Exception:
        return 0

def main(pcap, outdir, ffmpeg, ffprobe):
    os.makedirs(outdir, exist_ok=True)
    calls = build_calls(collect(pcap))
    print('%s -> %d call(s)' % (os.path.basename(pcap), len(calls)))
    for idx, c in enumerate(calls, 1):
        cdir = os.path.join(outdir, 'call%02d' % idx)
        os.makedirs(cdir, exist_ok=True)
        import datetime
        st = datetime.datetime.fromtimestamp(c['start']).strftime('%Y-%m-%d_%H-%M-%S')
        print('  call%02d  start=%s  dur=%.1fs' % (idx, st, c['end'] - c['start']))
        for direction in ('downlink', 'uplink'):
            a_bodies, v_bodies, v_ts, v_times = [], [], [], []
            for (k, pk) in c['segs']:
                src, sport, dst, dport = k
                ok = (src == PEER) if direction == 'downlink' else (dst == PEER)
                if not ok:
                    continue
                for (ts, seq, rts, pt, body) in pk:
                    if not body:
                        continue
                    if pt in AUDIO_PT:
                        a_bodies.append(body)
                    elif pt in VIDEO_PT:
                        v_bodies.append(body)
                        v_ts.append(rts)
                        v_times.append(ts)
            if v_bodies and len(nal_types(v_bodies)) > 6:
                print('    %-8s video rejected: %d distinct NAL types (not H.264)' % (direction, len(nal_types(v_bodies))))
                v_bodies, v_ts = [], []
            if not a_bodies and not v_bodies:
                continue
            base = os.path.join(cdir, direction)
            inputs = []
            if v_bodies:
                raw = h264_depacketize(v_bodies)
                with open(base + '.h264', 'wb') as f:
                    f.write(raw)
                span = (v_times[-1] - v_times[0]) if len(v_times) > 1 else 0
                nb = count_frames(ffprobe, base + '.h264')
                if nb > 0 and span > 0:
                    fps = max(1.0, min(30.0, nb / span))
                else:
                    fps = 12.0
                inputs += ['-f', 'h264', '-r', '%.3f' % fps, '-i', base + '.h264']
                print('    %-8s video %5d pkts  %7d B  frames=%d  span=%.1fs  fps=%.2f  NAL=%s' % (
                    direction, len(v_bodies), len(raw), nb, span, fps, nal_types(v_bodies)))
            if a_bodies:
                with open(base + '.alaw', 'wb') as f:
                    f.write(b''.join(a_bodies))
                inputs += ['-f', 'alaw', '-ar', '8000', '-ac', '1', '-i', base + '.alaw']
                print('    %-8s audio %5d pkts  %7d B  (%.1fs)' % (
                    direction, len(a_bodies), len(a_bodies) * 160, len(a_bodies) * 0.02))
            out = base + '.mp4'
            cmd = [ffmpeg, '-y', '-hide_banner', '-loglevel', 'error'] + inputs
            if v_bodies:
                cmd += ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']
            if a_bodies:
                cmd += ['-c:a', 'aac', '-b:a', '48k']
            cmd += [out]
            r = subprocess.run(cmd, capture_output=True, text=True)
            if os.path.exists(out):
                print('    -> %s.mp4 (%.1f KB)' % (direction, os.path.getsize(out) / 1024))
            else:
                print('    !! ffmpeg failed: ' + (r.stderr or '')[:200])

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4])




