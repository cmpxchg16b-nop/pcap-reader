import assert from 'node:assert/strict';
import test from 'node:test';
import { DefaultVoIPAnalyzer } from '../src/analyzers/DefaultVoIPAnalyzer';
import { buildSipMediaBindings } from '../src/analyzers/sip-media';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import type { RtpFlow, SignallingMessage, SipCall } from '../src/analyzers/types';
import { defaultTrackForFlow, signallingCodecCandidatesForFlow, signallingMappingCandidatesForFlow, trackFromBinding } from '../src/media/mapping';
import { extractMediaSamples } from '../src/media/extract';
import { createMediaPlaybackCandidates } from '../src/media/playback';
import { bindingsForSegment, collectMediaSegments, selectionForSegment } from '../src/media/segments';
import { baseTime, client, pcap, server, sip, udpFrame } from './fixture-builder';
import { audioFlow, audioSsrc, h264PcmaPackets, telephoneEventPackets, videoFlow, videoSsrc } from './media-fixture-builder';

const hex = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;

function makeFlow(kind: 'audio' | 'video' = 'video', tracks?: RtpFlow['tracks']): RtpFlow {
  const tuple = kind === 'video' ? videoFlow : audioFlow;
  const ssrc = hex(kind === 'video' ? videoSsrc : audioSsrc);
  const payloadType = kind === 'video' ? 111 : 8;
  return {
    id: fiveTupleKey({ protocol: 'UDP', ...tuple }),
    fiveTuple: { protocol: 'UDP', ...tuple },
    packetCount: 2,
    totalBytes: 24,
    payloadTypes: tracks?.map((track) => track.payloadType) ?? [payloadType],
    ssrcs: tracks?.map((track) => track.ssrc) ?? [ssrc],
    csrcs: [],
    tracks: tracks ?? [{ ssrc, payloadType, packetCount: 2, totalBytes: 24 }],
  };
}

function message(id: string, request: boolean, body: string, fromServer = false): SignallingMessage {
  return {
    id,
    sequence: request ? 1 : 2,
    time: '00:00:00',
    timestamp: new Date(baseTime).toISOString(),
    method: request ? 'INVITE' : '200 OK',
    kind: request ? 'request' : 'success',
    sourceId: 'source',
    transport: {
      protocol: 'UDP',
      sourceAddress: fromServer ? server : client,
      sourcePort: 5060,
      destinationAddress: fromServer ? client : server,
      destinationPort: 5060,
    },
    headers: { 'Call-ID': 'call-one', CSeq: '1 INVITE', 'Content-Type': 'application/sdp' },
    body,
  };
}

function sdp(kind: 'audio' | 'video', port: number, address: string, mappings: string, direction = 'sendrecv'): string {
  return `v=0\r\no=- 1 1 IN IP4 ${address}\r\ns=test\r\nc=IN IP4 ${address}\r\nm=${kind} ${port} RTP/AVP ${mappings}\r\na=${direction}\r\n`;
}

function makeCall(offer: string, answer: string, callId = 'call-one'): SipCall {
  const first = message('offer', true, offer);
  const second = message('answer', false, answer, true);
  first.headers['Call-ID'] = callId;
  second.headers['Call-ID'] = callId;
  return { id: `sip-call-${callId}`, callId, from: 'a', to: 'b', startedAt: first.timestamp!, transport: 'UDP', messages: [first, second] };
}

function h264Negotiation(direction = 'sendrecv'): SipCall {
  return makeCall(
    sdp('video', videoFlow.sourcePort, client, `111\r\na=rtpmap:111 H264/90000\r\na=fmtp:111 packetization-mode=1`, direction),
    sdp('video', videoFlow.destinationPort, server, `111\r\na=rtpmap:111 H264/90000\r\na=fmtp:111 packetization-mode=1`, direction),
  );
}

test('SIP H264 PT 111 binds the only matching SSRC without a manual codec choice', () => {
  const flow = makeFlow();
  const bindings = buildSipMediaBindings([h264Negotiation()], [flow]);
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0].status, 'automatic');
  assert.equal(bindings[0].protocol, 'sip');
  assert.equal(bindings[0].declaredPayloadType, 111);
  assert.equal(bindings[0].actualPayloadType, 111);
  assert.equal(defaultTrackForFlow(flow, hex(videoSsrc), bindings)?.codec, 'H264');
  assert.ok(bindings[0].evidenceRefs.includes('answer'));
  assert.ok(bindings[0].evidenceRefs.some((id) => id.startsWith('rtp:') || flow.tracks?.[0].firstPacket === undefined));
});

test('SIP PCMA and telephone-event share an SSRC but remain separate automatic mappings', () => {
  const flow = makeFlow('audio', [
    { ssrc: hex(audioSsrc), payloadType: 8, packetCount: 20, totalBytes: 3440 },
    { ssrc: hex(audioSsrc), payloadType: 101, packetCount: 3, totalBytes: 48 },
  ]);
  flow.payloadTypes = [8, 101];
  const offer = sdp('audio', audioFlow.sourcePort, client, '8 101\r\na=rtpmap:8 PCMA/8000\r\na=rtpmap:101 telephone-event/8000');
  const answer = sdp('audio', audioFlow.destinationPort, server, '8 101\r\na=rtpmap:8 PCMA/8000\r\na=rtpmap:101 telephone-event/8000');
  const bindings = buildSipMediaBindings([makeCall(offer, answer)], [flow]);
  assert.deepEqual(bindings.map((binding) => binding.mediaKind).sort(), ['audio', 'telephone-event']);
  assert.ok(bindings.every((binding) => binding.status === 'automatic'));
  assert.equal(defaultTrackForFlow(flow, hex(audioSsrc), bindings)?.codec, 'PCMA');
  assert.equal(trackFromBinding(bindings.find((binding) => binding.mediaKind === 'telephone-event')!), null);
});

test('sendonly and recvonly are interpreted relative to each SDP endpoint', () => {
  const flow = makeFlow();
  const offer = sdp('video', videoFlow.sourcePort, client, '111\r\na=rtpmap:111 H264/90000', 'sendonly');
  const answer = sdp('video', videoFlow.destinationPort, server, '111\r\na=rtpmap:111 H264/90000', 'recvonly');
  assert.equal(buildSipMediaBindings([makeCall(offer, answer)], [flow])[0].status, 'automatic');
  const rejected = sdp('video', 0, server, '111\r\na=rtpmap:111 H264/90000');
  assert.deepEqual(buildSipMediaBindings([makeCall(offer, rejected)], [flow]), []);
  const inactive = sdp('video', videoFlow.destinationPort, server, '111\r\na=rtpmap:111 H264/90000', 'inactive');
  assert.deepEqual(buildSipMediaBindings([makeCall(offer, inactive)], [flow]), []);
});

test('an inactive answer retains the offer as a proposed manual H264 candidate without automatic playback', () => {
  const flow = makeFlow();
  const bindings = buildSipMediaBindings([makeCall(
    sdp('video', videoFlow.sourcePort, client, '111\r\na=rtpmap:111 H264/90000'),
    sdp('video', videoFlow.destinationPort, server, '111\r\na=rtpmap:111 H264/90000', 'inactive'),
  )], [flow]);
  assert.ok(bindings.length > 0);
  assert.ok(bindings.every((binding) => binding.status === 'needs-review' && binding.negotiation === 'proposed'));
  assert.ok(bindings.every((binding) => binding.reviewReason === 'unmatched-media-flow'));
  const candidates = signallingMappingCandidatesForFlow(flow, hex(videoSsrc), bindings);
  assert.deepEqual(candidates.map((candidate) => [candidate.declaredPayloadType, candidate.codec, candidate.playable]), [[111, 'H264', true]]);
  assert.equal(defaultTrackForFlow(flow, hex(videoSsrc), bindings), null);
});

test('an inactive answer still allows real H264 extraction and FMP4 playback packaging after manual confirmation', async () => {
  const offer = sdp('video', videoFlow.sourcePort, client, '111\r\na=rtpmap:111 H264/90000');
  const answer = sdp('video', videoFlow.destinationPort, server, '111\r\na=rtpmap:111 H264/90000', 'inactive');
  const headers: Array<[string, string]> = [['Call-ID', 'inactive-real-h264'], ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp']];
  const signalling = [
    udpFrame({ timestamp: baseTime - 100, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060, payload: sip('INVITE sip:b SIP/2.0', headers, offer) }),
    udpFrame({ timestamp: baseTime - 50, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5060, payload: sip('SIP/2.0 200 OK', headers, answer) }),
  ];
  const bytes = pcap([...signalling, ...h264PcmaPackets()]);
  const source = new FileDataSource('inactive-h264', 'inactive-h264.pcap', bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], 'inactive-h264.pcap'));
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  const flowKey = fiveTupleKey({ protocol: 'UDP', ...videoFlow });
  const flow = result.media.rtpFlows.find((item) => fiveTupleKey(item.fiveTuple) === flowKey)!;
  const candidate = signallingMappingCandidatesForFlow(flow, hex(videoSsrc), result.media.bindings)[0];
  assert.equal(candidate.codec, 'H264');
  assert.equal(candidate.binding?.negotiation, 'proposed');
  const segment = collectMediaSegments(result.media.bindings).find((item) => item.id === candidate.binding?.segmentId)!;
  const extraction = await extractMediaSamples([source], selectionForSegment({
    tracks: [{ id: 'manual-inactive', flowKey, ssrc: hex(videoSsrc), payloadType: 111, declaredPayloadType: candidate.declaredPayloadType, codecParameters: candidate.codecParameters, kind: 'video', codec: 'H264' }],
    telephoneEvents: [], sourceIds: [source.id],
  }, segment));
  assert.equal(extraction.tracks.length, 1);
  assert.equal(extraction.tracks[0].samples.length, 10);
  const playback = createMediaPlaybackCandidates(extraction, 'video');
  assert.equal(playback[0].container, 'fmp4');
  assert.ok(playback[0].fragments.length > 0);
});

test('PT mismatch, multiple SSRCs and cross-call ambiguity stay non-playable review candidates', () => {
  const mismatchFlow = makeFlow();
  const mismatch = buildSipMediaBindings([makeCall(
    sdp('video', videoFlow.sourcePort, client, '96\r\na=rtpmap:96 H264/90000'),
    sdp('video', videoFlow.destinationPort, server, '96\r\na=rtpmap:96 H264/90000'),
  )], [mismatchFlow]);
  assert.equal(mismatch[0].status, 'needs-review');
  assert.equal(mismatch[0].reviewReason, 'pt-mismatch');
  assert.equal(mismatch[0].declaredPayloadType, 96);
  assert.equal(mismatch[0].actualPayloadType, 111);
  assert.equal(trackFromBinding(mismatch[0]), null);

  const multiSsrc = makeFlow('video', [
    { ssrc: '0x00000001', payloadType: 111, packetCount: 2, totalBytes: 24 },
    { ssrc: '0x00000002', payloadType: 111, packetCount: 2, totalBytes: 24 },
  ]);
  const ambiguous = buildSipMediaBindings([h264Negotiation()], [multiSsrc]);
  assert.equal(ambiguous.length, 2);
  assert.ok(ambiguous.every((binding) => binding.reviewReason === 'multiple-ssrc-candidates'));

  const first = h264Negotiation();
  const second = h264Negotiation();
  second.callId = 'call-two';
  second.id = 'sip-call-call-two';
  second.messages.forEach((item) => { item.headers['Call-ID'] = 'call-two'; item.id = `two-${item.id}`; });
  const crossCall = buildSipMediaBindings([first, second], [mismatchFlow]);
  assert.ok(crossCall.every((binding) => binding.status === 'needs-review' && binding.reviewReason === 'multiple-track-candidates'));
  assert.ok(crossCall.every((binding) => trackFromBinding(binding) === null));
});

test('unknown dynamic PT never falls back to H264', () => {
  const flow = makeFlow();
  assert.equal(defaultTrackForFlow(flow, hex(videoSsrc), []), null);
  assert.deepEqual(buildSipMediaBindings([], [flow]), []);
});

test('real SIP H264 and PCMA packets are automatically playable through the extraction path', async () => {
  const offer = `v=0\r\no=- 1 1 IN IP4 ${client}\r\ns=test\r\nc=IN IP4 ${client}\r\nm=video ${videoFlow.sourcePort} RTP/AVP 111\r\na=rtpmap:111 H264/90000\r\nm=audio ${audioFlow.sourcePort} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\n`;
  const answer = `v=0\r\no=- 1 1 IN IP4 ${server}\r\ns=test\r\nc=IN IP4 ${server}\r\nm=video ${videoFlow.destinationPort} RTP/AVP 111\r\na=rtpmap:111 H264/90000\r\nm=audio ${audioFlow.destinationPort} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\n`;
  const headers: Array<[string, string]> = [['Call-ID', 'real-h264'], ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp']];
  const signalling = [
    udpFrame({ timestamp: baseTime - 100, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060, payload: sip('INVITE sip:b SIP/2.0', headers, offer) }),
    udpFrame({ timestamp: baseTime - 50, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5060, payload: sip('SIP/2.0 200 OK', headers, answer) }),
  ];
  const bytes = pcap([...signalling, ...h264PcmaPackets()]);
  const source = new FileDataSource('sip-media', 'sip-media.pcap', bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], 'sip-media.pcap'));
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  assert.equal(result.media.bindings.length, 2);
  assert.equal(result.media.mediaSegments?.length, 1);
  assert.deepEqual(result.media.mediaSegments?.[0].bindingIds.slice().sort(), result.media.bindings.map((binding) => binding.id).sort());
  assert.ok(result.media.bindings.every((binding) => binding.status === 'automatic'));
  const tracks = result.media.bindings.map(trackFromBinding);
  assert.ok(tracks.every(Boolean));
  const extracted = await extractMediaSamples([source], { tracks: tracks.filter((track) => track !== null), telephoneEvents: [], sourceIds: [source.id] });
  assert.deepEqual(extracted.tracks.map((track) => track.selection.codec).sort(), ['H264', 'PCMA']);
  assert.equal(extracted.tracks.find((track) => track.selection.codec === 'H264')?.samples.length, 10);
});

test('real same-SSRC DTMF signalling automatically excludes events from main audio', async () => {
  const offer = sdp('audio', audioFlow.sourcePort, client, '8 101\r\na=rtpmap:8 PCMA/8000\r\na=rtpmap:101 telephone-event/8000');
  const answer = sdp('audio', audioFlow.destinationPort, server, '8 101\r\na=rtpmap:8 PCMA/8000\r\na=rtpmap:101 telephone-event/8000');
  const headers: Array<[string, string]> = [['Call-ID', 'real-dtmf'], ['CSeq', '1 INVITE'], ['Content-Type', 'application/sdp']];
  const signalling = [
    udpFrame({ timestamp: baseTime - 100, sourceAddress: client, sourcePort: 5060, destinationAddress: server, destinationPort: 5060, payload: sip('INVITE sip:b SIP/2.0', headers, offer) }),
    udpFrame({ timestamp: baseTime - 50, sourceAddress: server, sourcePort: 5060, destinationAddress: client, destinationPort: 5060, payload: sip('SIP/2.0 200 OK', headers, answer) }),
  ];
  const bytes = pcap([...signalling, ...telephoneEventPackets()]);
  const source = new FileDataSource('sip-dtmf', 'sip-dtmf.pcap', bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], 'sip-dtmf.pcap'));
  const result = await new DefaultVoIPAnalyzer().analyze([source]);
  const main = result.media.bindings.find((binding) => binding.mediaKind === 'audio');
  const event = result.media.bindings.find((binding) => binding.mediaKind === 'telephone-event');
  assert.equal(main?.status, 'automatic');
  assert.equal(event?.status, 'automatic');
  const extracted = await extractMediaSamples([source], {
    tracks: [trackFromBinding(main!)!],
    telephoneEvents: [{ flowKey: event!.flowKey, ssrc: event!.ssrc, payloadType: event!.actualPayloadType! }],
    sourceIds: [source.id],
  });
  assert.equal(extracted.tracks[0].samples.length, 30);
  assert.equal(extracted.tracks[0].missingPacketCount, 0);
  assert.equal(extracted.telephoneEvents.length, 3);
});


test('codec candidates come from current signalling rather than the supported-codec whitelist', () => {
  const flow = makeFlow();
  const automatic = buildSipMediaBindings([h264Negotiation()], [flow]);
  assert.deepEqual(signallingCodecCandidatesForFlow(flow, hex(videoSsrc), automatic), ['H264']);

  const opus = { ...automatic[0], id: 'signalled-opus', codec: 'OPUS' };
  assert.deepEqual(signallingCodecCandidatesForFlow(flow, hex(videoSsrc), [...automatic, opus]), ['H264', 'OPUS']);

  const manualOnly = { ...automatic[0], id: 'manual-only', source: 'manual' as const, status: 'manual' as const, protocol: undefined };
  assert.deepEqual(signallingCodecCandidatesForFlow(flow, hex(videoSsrc), [manualOnly]), []);

  const eventOnly = { ...automatic[0], id: 'event-only', mediaKind: 'telephone-event' as const, codec: 'telephone-event' };
  assert.deepEqual(signallingCodecCandidatesForFlow(flow, hex(videoSsrc), [eventOnly]), []);
  assert.deepEqual(signallingCodecCandidatesForFlow(makeFlow('audio'), hex(audioSsrc), []), ['PCMA']);
});


test('multiple declared H264 PTs retain their codec when actual RTP uses another PT', () => {
  const declarations = `106 107 108\r\na=rtpmap:106 H264/90000\r\na=fmtp:106 level-asymmetry-allowed=1;profile-level-id=42801f; packetization-mode=1\r\na=rtpmap:107 H264/90000\r\na=fmtp:107 level-asymmetry-allowed=1;profile-level-id=42801f; packetization-mode=0\r\na=rtpmap:108 H264/90000\r\na=fmtp:108 level-asymmetry-allowed=1;profile-level-id=640028; packetization-mode=1`;
  const flow = makeFlow();
  const bindings = buildSipMediaBindings([makeCall(
    sdp('video', videoFlow.sourcePort, client, declarations),
    sdp('video', videoFlow.destinationPort, server, declarations),
  )], [flow]);
  assert.equal(bindings.length, 3);
  assert.deepEqual(bindings.map((binding) => binding.declaredPayloadType).sort((a, b) => (a ?? -1) - (b ?? -1)), [106, 107, 108]);
  assert.ok(bindings.every((binding) => binding.status === 'needs-review' && binding.actualPayloadType === 111));
  assert.ok(bindings.every((binding) => binding.codec === 'H264'));
  assert.deepEqual(signallingCodecCandidatesForFlow(flow, hex(videoSsrc), bindings), ['H264']);
  const candidates = signallingMappingCandidatesForFlow(flow, hex(videoSsrc), bindings);
  assert.deepEqual(candidates.map((candidate) => candidate.declaredPayloadType), [106, 107, 108]);
  assert.equal(candidates[0].codecParameters.some((value) => value.includes('packetization-mode=1')), true);
  assert.equal(candidates[1].codecParameters.some((value) => value.includes('packetization-mode=0')), true);
  assert.equal(candidates[2].codecParameters.some((value) => value.includes('profile-level-id=640028')), true);
});


test('an accepted answer limits its active subset while an offer-only proposal retains all manual candidates', () => {
  const offerDeclarations = `106 107 108\r\na=rtpmap:106 H264/90000\r\na=fmtp:106 level-asymmetry-allowed=1;profile-level-id=42801f; packetization-mode=1\r\na=rtpmap:107 H264/90000\r\na=fmtp:107 level-asymmetry-allowed=1;profile-level-id=42801f; packetization-mode=0\r\na=rtpmap:108 H264/90000\r\na=fmtp:108 level-asymmetry-allowed=1;profile-level-id=640028; packetization-mode=1`;
  const answer106 = `106\r\na=rtpmap:106 H264/90000\r\na=fmtp:106 level-asymmetry-allowed=1;profile-level-id=42801f; packetization-mode=1`;
  const call = makeCall(
    sdp('video', videoFlow.sourcePort, client, offerDeclarations),
    sdp('video', videoFlow.destinationPort, server, answer106),
  );
  const flow = makeFlow();
  flow.payloadTypes = [96];
  flow.tracks = flow.tracks?.map((track) => ({ ...track, payloadType: 96 }));
  const accepted = buildSipMediaBindings([call], [flow]);
  assert.deepEqual(accepted.map((binding) => binding.declaredPayloadType), [106]);
  assert.equal(accepted[0].negotiation, 'accepted');
  assert.equal(accepted[0].actualPayloadType, 96);
  const candidates = signallingMappingCandidatesForFlow(flow, hex(videoSsrc), accepted);
  assert.deepEqual(candidates.map((candidate) => candidate.declaredPayloadType), [106]);
  assert.ok(candidates[0].codecParameters.some((value) => value.includes('packetization-mode=1')));

  const offerOnly = { ...call, messages: [call.messages[0]] };
  const proposed = buildSipMediaBindings([offerOnly], [flow]);
  assert.ok(proposed.every((binding) => binding.negotiation === 'proposed' && binding.status === 'needs-review'));
  const proposedCandidates = signallingMappingCandidatesForFlow(flow, hex(videoSsrc), proposed);
  assert.deepEqual(proposedCandidates.map((candidate) => candidate.declaredPayloadType), [106, 107, 108]);
  assert.ok(proposedCandidates.every((candidate) => candidate.playable && candidate.binding?.negotiation === 'proposed'));
  assert.equal(defaultTrackForFlow(flow, hex(videoSsrc), proposed), null);
});


test('re-INVITE creates independent negotiation segments for adding and closing video', () => {
  const call = makeCall(
    sdp('audio', audioFlow.sourcePort, client, '8\r\na=rtpmap:8 PCMA/8000'),
    sdp('audio', audioFlow.destinationPort, server, '8\r\na=rtpmap:8 PCMA/8000'),
  );
  const flows = [makeFlow('audio'), makeFlow('video')];
  const avOffer = `v=0\r\no=- 1 2 IN IP4 ${client}\r\ns=test\r\nc=IN IP4 ${client}\r\nm=audio ${audioFlow.sourcePort} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\nm=video ${videoFlow.sourcePort} RTP/AVP 111\r\na=rtpmap:111 H264/90000\r\n`;
  const avAnswer = `v=0\r\no=- 1 2 IN IP4 ${server}\r\ns=test\r\nc=IN IP4 ${server}\r\nm=audio ${audioFlow.destinationPort} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\nm=video ${videoFlow.destinationPort} RTP/AVP 111\r\na=rtpmap:111 H264/90000\r\n`;
  const offer2 = message('reinvite-offer', true, avOffer);
  const answer2 = message('reinvite-answer', false, avAnswer, true);
  offer2.timestamp = new Date(baseTime + 1000).toISOString();
  answer2.timestamp = new Date(baseTime + 1100).toISOString();
  offer2.sequence = 3;
  answer2.sequence = 4;
  offer2.headers.CSeq = '2 INVITE';
  answer2.headers.CSeq = '2 INVITE';
  call.messages.push(offer2, answer2);

  const added = buildSipMediaBindings([call], flows);
  const current = added.filter((binding) => binding.current === true);
  assert.deepEqual(current.map((binding) => binding.mediaKind).sort(), ['audio', 'video']);
  assert.ok(current.every((binding) => binding.status === 'automatic'));
  const addedSegments = collectMediaSegments(added);
  assert.equal(addedSegments.length, 2);
  assert.equal(addedSegments[0].endTimestampExclusive, baseTime + 1100);
  assert.deepEqual(bindingsForSegment(added, addedSegments[1]).map((binding) => binding.mediaKind).sort(), ['audio', 'video']);

  const closeOffer = `v=0\r\no=- 1 3 IN IP4 ${client}\r\ns=test\r\nc=IN IP4 ${client}\r\nm=audio ${audioFlow.sourcePort} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\nm=video ${videoFlow.sourcePort} RTP/AVP 111\r\na=rtpmap:111 H264/90000\r\n`;
  const closeAnswer = `v=0\r\no=- 1 3 IN IP4 ${server}\r\ns=test\r\nc=IN IP4 ${server}\r\nm=audio ${audioFlow.destinationPort} RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\nm=video 0 RTP/AVP 111\r\na=rtpmap:111 H264/90000\r\n`;
  const offer3 = message('reinvite-close-offer', true, closeOffer);
  const answer3 = message('reinvite-close-answer', false, closeAnswer, true);
  offer3.timestamp = new Date(baseTime + 2000).toISOString();
  answer3.timestamp = new Date(baseTime + 2100).toISOString();
  offer3.sequence = 5;
  answer3.sequence = 6;
  offer3.headers.CSeq = '3 INVITE';
  answer3.headers.CSeq = '3 INVITE';
  call.messages.push(offer3, answer3);

  const closed = buildSipMediaBindings([call], flows);
  assert.deepEqual(closed.filter((binding) => binding.current === true).map((binding) => binding.mediaKind), ['audio']);
  assert.ok(closed.some((binding) => binding.mediaKind === 'video' && binding.current === false));
  assert.equal(collectMediaSegments(closed).length, 3);
});
