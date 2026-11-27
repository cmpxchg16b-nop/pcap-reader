import type { VoIPAnalyzer } from './VoIPAnalyzer';
import type { AnalysisProgressListener } from './progress';
import { analyzeCaptureSources } from '../parsers/pipeline';
import { fiveTupleKey } from './types';
import { emptyH323BusinessResult } from './h323-business';
import type { DataSource, FiveTuple, VoIPAnalyzeResult } from './types';

const callOneNetwork: FiveTuple = {
  protocol: 'UDP',
  sourceAddress: '192.168.1.147',
  sourcePort: 5060,
  destinationAddress: '192.168.1.224',
  destinationPort: 5060,
};

const flowOneTuple: FiveTuple = {
  protocol: 'UDP', sourceAddress: '192.168.1.147', sourcePort: 4000,
  destinationAddress: '192.168.1.224', destinationPort: 6000,
};

const flowTwoTuple: FiveTuple = {
  protocol: 'UDP', sourceAddress: '192.168.1.224', sourcePort: 6000,
  destinationAddress: '192.168.1.147', destinationPort: 4000,
};

const flowThreeTuple: FiveTuple = {
  protocol: 'UDP', sourceAddress: '192.168.1.201', sourcePort: 5010,
  destinationAddress: '192.168.1.224', destinationPort: 6010,
};

const STATIC_RESULT: VoIPAnalyzeResult = {
  sourceIds: [],
  synthetic: true,
  signalling: {
    sip: {
      calls: [
        {
          id: 'call-demo-1',
          callId: 'call-7f3a-001@192.168.1.147',
          from: 'sip:alice@192.168.1.147',
          to: 'sip:bob@192.168.1.224',
          startedAt: '2026-11-25T10:20:31+08:00',
          transport: 'UDP',
          messages: [
            {
              id: 'message-1', sequence: 1, time: '10:20:31.024', method: 'INVITE', kind: 'request', sourceId: 'source-demo-1', transport: callOneNetwork,
              headers: {
                Via: 'SIP/2.0/UDP 192.168.1.147:5060;branch=z9hG4bK-001',
                From: '<sip:alice@192.168.1.147>;tag=alice-001',
                To: '<sip:bob@192.168.1.224>',
                'Call-ID': 'call-7f3a-001@192.168.1.147',
                CSeq: '1 INVITE',
                'Content-Type': 'application/sdp',
              },
              body: 'v=0\no=alice 2890844526 2890844526 IN IP4 192.168.1.147\ns=pcap-reader demo\nm=audio 4000 RTP/AVP 8\na=rtpmap:8 PCMA/8000',
            },
            {
              id: 'message-2', sequence: 2, time: '10:20:31.031', method: '100 Trying', kind: 'provisional', sourceId: 'source-demo-1',
              transport: { ...callOneNetwork, sourceAddress: '192.168.1.224', destinationAddress: '192.168.1.147' },
              headers: {
                Via: 'SIP/2.0/UDP 192.168.1.147:5060;branch=z9hG4bK-001',
                From: '<sip:alice@192.168.1.147>;tag=alice-001',
                To: '<sip:bob@192.168.1.224>',
                'Call-ID': 'call-7f3a-001@192.168.1.147',
                CSeq: '1 INVITE',
              },
            },
            {
              id: 'message-3', sequence: 3, time: '10:20:31.118', method: '180 Ringing', kind: 'provisional', sourceId: 'source-demo-1',
              transport: { ...callOneNetwork, sourceAddress: '192.168.1.224', destinationAddress: '192.168.1.147' },
              headers: {
                From: '<sip:alice@192.168.1.147>;tag=alice-001',
                To: '<sip:bob@192.168.1.224>;tag=bob-001',
                'Call-ID': 'call-7f3a-001@192.168.1.147',
                CSeq: '1 INVITE',
                Contact: '<sip:bob@192.168.1.224:5060>',
              },
            },
            {
              id: 'message-4', sequence: 4, time: '10:20:33.406', method: '200 OK', kind: 'success', sourceId: 'source-demo-1',
              transport: { ...callOneNetwork, sourceAddress: '192.168.1.224', destinationAddress: '192.168.1.147' },
              headers: {
                From: '<sip:alice@192.168.1.147>;tag=alice-001',
                To: '<sip:bob@192.168.1.224>;tag=bob-001',
                'Call-ID': 'call-7f3a-001@192.168.1.147',
                CSeq: '1 INVITE',
                'Content-Type': 'application/sdp',
              },
              body: 'v=0\no=bob 2890844527 2890844527 IN IP4 192.168.1.224\ns=pcap-reader demo\nm=audio 6000 RTP/AVP 8\na=rtpmap:8 PCMA/8000',
            },
            {
              id: 'message-5', sequence: 5, time: '10:20:33.419', method: 'ACK', kind: 'request', sourceId: 'source-demo-1', transport: callOneNetwork,
              headers: {
                From: '<sip:alice@192.168.1.147>;tag=alice-001',
                To: '<sip:bob@192.168.1.224>;tag=bob-001',
                'Call-ID': 'call-7f3a-001@192.168.1.147',
                CSeq: '1 ACK',
              },
            },
            {
              id: 'message-6', sequence: 6, time: '10:21:18.002', method: 'BYE', kind: 'request', sourceId: 'source-demo-1', transport: callOneNetwork,
              headers: {
                From: '<sip:alice@192.168.1.147>;tag=alice-001',
                To: '<sip:bob@192.168.1.224>;tag=bob-001',
                'Call-ID': 'call-7f3a-001@192.168.1.147',
                CSeq: '2 BYE',
              },
            },
          ],
        },
        {
          id: 'call-demo-2',
          callId: 'call-91bc-002@192.168.1.201',
          from: 'sip:carol@192.168.1.201',
          to: 'sip:service@192.168.1.224',
          startedAt: '2026-11-25T10:24:12+08:00',
          transport: 'UDP',
          messages: [
            {
              id: 'message-7', sequence: 1, time: '10:24:12.104', method: 'INVITE', kind: 'request', sourceId: 'source-demo-2',
              transport: {
                protocol: 'UDP', sourceAddress: '192.168.1.201', sourcePort: 5062,
                destinationAddress: '192.168.1.224', destinationPort: 5060,
              },
              headers: {
                From: '<sip:carol@192.168.1.201>;tag=carol-002',
                To: '<sip:service@192.168.1.224>',
                'Call-ID': 'call-91bc-002@192.168.1.201',
                CSeq: '1 INVITE',
                'Content-Type': 'application/sdp',
              },
              body: 'v=0\nm=audio 5010 RTP/AVP 0 101\na=rtpmap:0 PCMU/8000\na=rtpmap:101 telephone-event/8000',
            },
            {
              id: 'message-8', sequence: 2, time: '10:24:12.119', method: '100 Trying', kind: 'provisional', sourceId: 'source-demo-2',
              transport: {
                protocol: 'UDP', sourceAddress: '192.168.1.224', sourcePort: 5060,
                destinationAddress: '192.168.1.201', destinationPort: 5062,
              },
              headers: {
                From: '<sip:carol@192.168.1.201>;tag=carol-002',
                To: '<sip:service@192.168.1.224>',
                'Call-ID': 'call-91bc-002@192.168.1.201',
                CSeq: '1 INVITE',
              },
            },
          ],
        },
      ],
    },
    h323: { events: [], business: emptyH323BusinessResult() },
  },
  diagnostics: [],
  coverage: { h323EventsComplete: true, mediaPacketEventsComplete: true },
  media: {
    rtpFlows: [
      {
        id: fiveTupleKey(flowOneTuple),
        fiveTuple: flowOneTuple,
        packetCount: 940, totalBytes: 161680, payloadTypes: [8],
        ssrcs: ['0x31A9C240'], csrcs: [],
      },
      {
        id: fiveTupleKey(flowTwoTuple),
        fiveTuple: flowTwoTuple,
        packetCount: 932, totalBytes: 160304, payloadTypes: [8],
        ssrcs: ['0x78B21D0F'], csrcs: [],
      },
      {
        id: fiveTupleKey(flowThreeTuple),
        fiveTuple: flowThreeTuple,
        packetCount: 121, totalBytes: 21780, payloadTypes: [0, 101],
        ssrcs: ['0x02B7D91A'], csrcs: [],
      },
    ],
    rtcpFlows: [],
    packetEvents: [],
    bindings: [],
  },
};

export function createStaticVoIPAnalyzeResult(dataSources: readonly DataSource[] = []): VoIPAnalyzeResult {
  return {
    ...structuredClone(STATIC_RESULT),
    sourceIds: dataSources.map((source) => source.id),
  };
}

export class DefaultVoIPAnalyzer implements VoIPAnalyzer {
  public analyze(dataSources: DataSource[], onProgress: AnalysisProgressListener = () => undefined): Promise<VoIPAnalyzeResult> {
    return analyzeCaptureSources(dataSources, onProgress);
  }
}
