import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  allCallPackets,
  negativePackets,
  pcap,
  pcapng,
  primaryRtpPackets,
  sipPackets,
  sipTcpPackets,
  tcpNegativePackets,
  truncatedRecordPcap,
} from '../tests/fixture-builder';
import {
  h323FastStartPackets,
  h323GenericH264Packets,
  h323NegativePackets,
  h323RasPackets,
  h323SlowStartPackets,
  h323TunnelingPackets,
} from '../tests/h323-fixture-builder';
import { mediaFixturePackets } from '../tests/media-fixture-builder';
import { ipv6H323Packets, ipv6SipTcpPackets, ipv6SipUdpPackets, mixedIpPackets } from '../tests/ip-fixture-builder';

const output = path.resolve('tests/fixtures');
mkdirSync(output, { recursive: true });
const calls = sipPackets();
const media = primaryRtpPackets();
const files: Record<string, Buffer> = {
  'sip-rtp.pcap': pcap(allCallPackets()),
  'sip-rtp.pcapng': pcapng(allCallPackets()),
  'multi-a.pcap': pcap([calls[0], media[0]]),
  'multi-b.pcap': pcap([...calls.slice(1), ...media.slice(1)]),
  'negative.pcap': pcap(negativePackets()),
  'truncated-record.pcap': truncatedRecordPcap(),
  'sip-tcp.pcap': pcap(sipTcpPackets()),
  'sip-tcp.pcapng': pcapng(sipTcpPackets()),
  'tcp-negative.pcap': pcap(tcpNegativePackets()),
  'h323-ras.pcap': pcap(h323RasPackets()),
  'h323-slow-start.pcap': pcap(h323SlowStartPackets()),
  'h323-slow-start.pcapng': pcapng(h323SlowStartPackets()),
  'h323-fast-start.pcap': pcap(h323FastStartPackets()),
  'h323-generic-h264.pcap': pcap(h323GenericH264Packets()),
  'h323-tunneling.pcap': pcap(h323TunnelingPackets()),
  'h323-negative.pcap': pcap(h323NegativePackets()),
  'rtp-remux-h264-pcma.pcap': pcap(mediaFixturePackets('rtp-remux-h264-pcma.pcap')),
  'rtp-remux-h264-pcma.pcapng': pcapng(mediaFixturePackets('rtp-remux-h264-pcma.pcapng')),
  'rtp-remux-pcmu.pcap': pcap(mediaFixturePackets('rtp-remux-pcmu.pcap')),
  'rtp-telephone-event.pcap': pcap(mediaFixturePackets('rtp-telephone-event.pcap')),
  'rtp-telephone-event-only.pcap': pcap(mediaFixturePackets('rtp-telephone-event-only.pcap')),
  'rtp-opus.pcap': pcap(mediaFixturePackets('rtp-opus.pcap')),
  'ipv6-sip-rtp.pcap': pcap(ipv6SipUdpPackets()),
  'ipv6-sip-rtp.pcapng': pcapng(ipv6SipUdpPackets()),
  'ipv6-sip-tcp.pcap': pcap(ipv6SipTcpPackets()),
  'ipv6-h323.pcap': pcap(ipv6H323Packets()),
  'mixed-ip.pcap': pcap(mixedIpPackets()),
  'mixed-ip.pcapng': pcapng(mixedIpPackets()),
};
for (const [name, bytes] of Object.entries(files)) writeFileSync(path.join(output, name), bytes);
console.log(`Generated ${Object.keys(files).length} fixtures in ${output}`);
