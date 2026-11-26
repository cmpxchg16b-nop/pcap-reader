import struct, sys, os, json

def read_pcap(path):
    """Yield (ts, data) from a classic pcap file."""
    with open(path, 'rb') as f:
        gh = f.read(24)
        if len(gh) < 24:
            return
        magic = struct.unpack('<I', gh[:4])[0]
        if magic == 0xa1b2c3d4:
            endian = '<'
        elif magic == 0xd4c3b2a1:
            endian = '>'
        else:
            raise SystemExit('not a pcap: %08x' % magic)
        while True:
            ph = f.read(16)
            if len(ph) < 16:
                break
            ts_s, ts_u, incl, orig = struct.unpack(endian + 'IIII', ph)
            data = f.read(incl)
            if len(data) < incl:
                break
            yield ts_s + ts_u / 1e6, data

def parse_udp(data):
    """Return (src, dst, sport, dport, payload) or None."""
    if len(data) < 14:
        return None
    eth_type = struct.unpack('!H', data[12:14])[0]
    off = 14
    if eth_type == 0x8100:  # VLAN
        if len(data) < 18:
            return None
        eth_type = struct.unpack('!H', data[16:18])[0]
        off = 18
    if eth_type != 0x0800:
        return None
    if len(data) < off + 20:
        return None
    ihl = (data[off] & 0x0f) * 4
    if data[off + 9] != 17:
        return None
    src = '.'.join(str(b) for b in data[off + 12:off + 16])
    dst = '.'.join(str(b) for b in data[off + 16:off + 20])
    l4 = off + ihl
    if len(data) < l4 + 8:
        return None
    sport, dport, ulen = struct.unpack('!HHH', data[l4:l4 + 6])
    payload = data[l4 + 8: l4 + ulen] if ulen >= 8 else data[l4 + 8:]
    return src, dst, sport, dport, payload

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
    marker = (b1 >> 7) & 1
    seq, ts, ssrc = struct.unpack('!HII', payload[2:12])
    off = 12 + cc * 4
    if b0 & 0x10:  # extension
        if len(payload) < off + 4:
            return None
        elen = struct.unpack('!H', payload[off + 2:off + 4])[0]
        off += 4 + elen * 4
    return pt, marker, seq, ts, ssrc, payload[off:]

def scan(path):
    streams = {}
    for ts, data in read_pcap(path):
        u = parse_udp(data)
        if not u:
            continue
        src, dst, sport, dport, payload = u
        r = is_rtp(payload)
        if not r:
            continue
        pt, marker, seq, rts, ssrc, body = r
        k = (src, sport, dst, dport)
        s = streams.setdefault(k, {'pkts': 0, 'bytes': 0, 'first': ts, 'last': ts,
                                   'pts': set(), 'ssrc': ssrc, 'rtp_ts': [], 'seqs': []})
        s['pkts'] += 1
        s['bytes'] += len(body)
        s['first'] = min(s['first'], ts)
        s['last'] = max(s['last'], ts)
        s['pts'].add(pt)
        s['seqs'].append(seq)
        s['rtp_ts'].append((ts, rts))
    out = []
    for k, s in streams.items():
        rts_list = s['rtp_ts']
        distinct = sorted({t for _, t in rts_list})
        dur = s['last'] - s['first']
        fps = (len(distinct) / dur) if dur > 0 else 0
        out.append({
            'src': k[0], 'sport': k[1], 'dst': k[2], 'dport': k[3],
            'pkts': s['pkts'], 'bytes': s['bytes'],
            'first': round(s['first'], 3), 'last': round(s['last'], 3),
            'dur': round(dur, 2), 'pts': sorted(s['pts']),
            'ssrc': '%08x' % s['ssrc'], 'fps_est': round(fps, 1),
        })
    out.sort(key=lambda x: x['first'])
    return out

if __name__ == '__main__':
    for p in sys.argv[1:]:
        print('=' * 90)
        print(p)
        for s in scan(p):
            print('  %-15s:%-5d -> %-15s:%-5d pkts=%-5d bytes=%-8d t=%.1f..%.1f (%.1fs) pt=%s fps~%.1f ssrc=%s' % (
                s['src'], s['sport'], s['dst'], s['dport'], s['pkts'], s['bytes'],
                s['first'], s['last'], s['dur'], s['pts'], s['fps_est'], s['ssrc']))
