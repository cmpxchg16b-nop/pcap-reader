import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, Collapse, MenuItem, Stack, TextField } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { fiveTupleKey } from '../analyzers/types';
import type { FileDataSource, MediaBinding, RtpFlow, VoIPAnalyzeResult } from '../analyzers/types';
import { defaultTrackForFlow, normalizeMediaCodec, signallingCodecCandidatesForFlow } from '../media/mapping';
import type { MediaCodec, MediaExtractionSelection, MediaTrackSelection, TelephoneEventSelection } from '../media/types';
import { projectInputSnapshot } from '../workspace-data';
import MediaTaskPanel from './MediaTaskPanel';

interface MediaFlowWorkbenchProps {
  projectId: string;
  projectName: string;
  result: VoIPAnalyzeResult;
  flow: RtpFlow;
  sources: FileDataSource[];
  manualBindings: MediaBinding[];
  onSaveBindings: (flowKey: string, ssrc: string, bindings: MediaBinding[]) => void;
  onReattachFiles: () => void;
}

function isMainBinding(binding: MediaBinding): boolean {
  return binding.mediaKind !== 'telephone-event';
}

function candidateFor(flowKey: string, ssrc: string, bindings: MediaBinding[]): MediaBinding | undefined {
  const relevant = bindings.filter((binding) => binding.flowKey === flowKey && binding.ssrc === ssrc && isMainBinding(binding)
    && binding.status !== 'stale' && binding.status !== 'unknown');
  return relevant.find((binding) => binding.status === 'manual')
    ?? relevant.find((binding) => binding.status === 'automatic')
    ?? relevant[0];
}

function eventFor(flowKey: string, ssrc: string, bindings: MediaBinding[]): MediaBinding | undefined {
  return bindings.find((binding) => binding.flowKey === flowKey && binding.ssrc === ssrc
    && binding.mediaKind === 'telephone-event' && binding.status === 'manual' && binding.actualPayloadType !== undefined)
    ?? bindings.find((binding) => binding.flowKey === flowKey && binding.ssrc === ssrc
      && binding.mediaKind === 'telephone-event' && binding.status === 'automatic' && binding.actualPayloadType !== undefined);
}

export default function MediaFlowWorkbench({ projectId, projectName, result, flow, sources, manualBindings, onSaveBindings, onReattachFiles }: MediaFlowWorkbenchProps) {
  const { t } = useTranslation();
  const key = fiveTupleKey(flow.fiveTuple);
  const bindings = useMemo(() => [...result.media.bindings, ...manualBindings], [result.media.bindings, manualBindings]);
  const [selectedSsrc, setSelectedSsrc] = useState(flow.ssrcs[0] ?? '');
  const [selectedPt, setSelectedPt] = useState<number>(flow.payloadTypes[0] ?? 0);
  const [codec, setCodec] = useState<MediaCodec | ''>('');
  const [eventPt, setEventPt] = useState<number | ''>('');
  const [appliedTrack, setAppliedTrack] = useState<MediaTrackSelection | null>(null);
  const [appliedEventPt, setAppliedEventPt] = useState<number | ''>('');
  const [companionKey, setCompanionKey] = useState<'auto' | 'none' | string>('auto');
  const [showMapping, setShowMapping] = useState(false);

  useEffect(() => {
    const ssrc = flow.ssrcs.find((item) => defaultTrackForFlow(flow, item, bindings))
      ?? flow.ssrcs.find((item) => candidateFor(key, item, bindings)) ?? flow.ssrcs[0] ?? '';
    const initial = defaultTrackForFlow(flow, ssrc, bindings);
    const candidate = candidateFor(key, ssrc, bindings);
    const normalized = candidate ? normalizeMediaCodec(candidate.codec) : undefined;
    const observedPt = flow.tracks?.find((track) => track.ssrc === ssrc)?.payloadType ?? flow.payloadTypes[0] ?? 0;
    setSelectedSsrc(ssrc);
    setSelectedPt(initial?.payloadType ?? candidate?.actualPayloadType ?? observedPt);
    setCodec(initial?.codec ?? (normalized && normalized !== 'telephone-event' ? normalized : ''));
    setAppliedTrack(initial);
    const existingEvent = eventFor(key, ssrc, bindings)?.actualPayloadType ?? '';
    setEventPt(existingEvent);
    setAppliedEventPt(existingEvent);
    setCompanionKey('auto');
    setShowMapping(!initial && !candidate);
  }, [key, result.media.bindings]);

  useEffect(() => {
    if (!flow.ssrcs.includes(selectedSsrc)) return;
    const initial = defaultTrackForFlow(flow, selectedSsrc, bindings);
    const candidate = candidateFor(key, selectedSsrc, bindings);
    const normalized = candidate ? normalizeMediaCodec(candidate.codec) : undefined;
    const observedPt = flow.tracks?.find((track) => track.ssrc === selectedSsrc)?.payloadType ?? flow.payloadTypes[0] ?? 0;
    setSelectedPt(initial?.payloadType ?? candidate?.actualPayloadType ?? observedPt);
    setCodec(initial?.codec ?? (normalized && normalized !== 'telephone-event' ? normalized : ''));
    setEventPt(eventFor(key, selectedSsrc, bindings)?.actualPayloadType ?? '');
  }, [selectedSsrc]);

  const selectedBinding = bindings.find((binding) => binding.flowKey === key && binding.ssrc === selectedSsrc
    && binding.actualPayloadType === selectedPt && isMainBinding(binding) && binding.status !== 'stale');
  const stale = manualBindings.filter((binding) => binding.flowKey === key && binding.status === 'stale');
  const observedPayloadTypes = Array.from(new Set(flow.tracks
    ? flow.tracks.filter((track) => track.ssrc === selectedSsrc).map((track) => track.payloadType)
    : flow.payloadTypes)).sort((left, right) => left - right);
  const codecCandidates = signallingCodecCandidatesForFlow(flow, selectedSsrc, result.media.bindings);
  const selectedCodec = codecCandidates.includes(codec as MediaCodec) ? codec : '';

  const companionCandidates = useMemo(() => result.media.rtpFlows.flatMap((candidate) => {
    const candidateKey = fiveTupleKey(candidate.fiveTuple);
    if (candidateKey === key
      || candidate.fiveTuple.sourceAddress !== flow.fiveTuple.sourceAddress
      || candidate.fiveTuple.destinationAddress !== flow.fiveTuple.destinationAddress
      || candidate.ssrcs.length !== 1) return [];
    const track = defaultTrackForFlow(candidate, candidate.ssrcs[0], bindings);
    return track?.kind === 'audio' ? [{ flow: candidate, track }] : [];
  }), [result.media.rtpFlows, bindings, key, flow.fiveTuple]);
  const companion = appliedTrack?.kind === 'video'
    ? companionKey === 'auto' && companionCandidates.length === 1
      ? companionCandidates[0]
      : companionCandidates.find((candidate) => fiveTupleKey(candidate.flow.fiveTuple) === companionKey)
    : undefined;
  const selection = useMemo<MediaExtractionSelection>(() => {
    const tracks = appliedTrack ? [appliedTrack, ...(companion ? [companion.track] : [])] : [];
    const telephoneEvents: TelephoneEventSelection[] = [];
    if (appliedTrack && appliedEventPt !== '') telephoneEvents.push({ flowKey: key, ssrc: appliedTrack.ssrc, payloadType: appliedEventPt });
    if (companion) {
      const event = eventFor(companion.track.flowKey, companion.track.ssrc, bindings);
      if (event?.actualPayloadType !== undefined) telephoneEvents.push({ flowKey: event.flowKey, ssrc: event.ssrc, payloadType: event.actualPayloadType });
    }
    const needed = new Set([flow.sourceIds, companion?.flow.sourceIds].flatMap((ids) => ids ?? result.sourceIds));
    return { tracks, telephoneEvents, sourceIds: result.sourceIds.filter((id) => needed.has(id)) };
  }, [appliedTrack, appliedEventPt, companion, result.sourceIds, flow.sourceIds, key, bindings]);

  function applyMapping() {
    const actualCodec = selectedCodec;
    const declared = selectedBinding?.declaredPayloadType ?? (selectedPt === 0 || selectedPt === 8 ? selectedPt : undefined);
    const track: MediaTrackSelection | null = actualCodec ? {
      id: `manual:${projectId}:${key}:${selectedSsrc}:${selectedPt}`,
      flowKey: key, ssrc: selectedSsrc, payloadType: selectedPt, declaredPayloadType: declared,
      kind: actualCodec === 'H264' ? 'video' : 'audio', codec: actualCodec,
    } : null;
    const saved: MediaBinding[] = [];
    if (track) saved.push({
      id: track.id, source: 'manual', status: 'manual', protocol: selectedBinding?.protocol,
      projectId, inputSnapshot: projectInputSnapshot({ sources }),
      callId: selectedBinding?.callId, mediaSessionId: selectedBinding?.mediaSessionId,
      flowKey: key, ssrc: selectedSsrc, mediaKind: track.kind, codec: track.codec,
      declaredPayloadType: declared, actualPayloadType: selectedPt, actualPayloadTypes: flow.payloadTypes,
      evidenceRefs: selectedBinding?.evidenceRefs ?? [],
    });
    if (eventPt !== '') saved.push({
      id: `manual:${projectId}:${key}:${selectedSsrc}:${eventPt}:telephone-event`, source: 'manual', status: 'manual', protocol: selectedBinding?.protocol,
      projectId, inputSnapshot: projectInputSnapshot({ sources }), callId: selectedBinding?.callId,
      flowKey: key, ssrc: selectedSsrc, mediaKind: 'telephone-event', codec: 'telephone-event', actualPayloadType: eventPt,
      actualPayloadTypes: flow.payloadTypes, evidenceRefs: selectedBinding?.evidenceRefs ?? [],
    });
    onSaveBindings(key, selectedSsrc, saved);
    setAppliedTrack(track);
    setAppliedEventPt(eventPt);
    setShowMapping(false);
  }

  const automatic = selectedBinding?.status === 'automatic';
  const manual = selectedBinding?.status === 'manual';
  const review = selectedBinding?.status === 'needs-review' || selectedBinding?.status === 'unknown';

  return (
    <Stack spacing={2} data-testid="media-flow-workbench">
      {stale.length > 0 && <Alert severity="warning">{t('mapping.stale')}</Alert>}
      {(automatic || manual) && (
        <Alert severity={automatic ? 'success' : 'info'} data-testid={automatic ? 'automatic-mapping' : 'manual-mapping'}>
          {t(automatic ? 'mapping.automatic' : 'mapping.manual', {
            codec: selectedBinding.codec,
            pt: selectedPt,
            ssrc: selectedSsrc,
            protocol: selectedBinding.protocol?.toUpperCase() ?? 'RTP',
          })}
        </Alert>
      )}
      {review && (
        <Alert severity="warning" data-testid="review-mapping">
          {t('mapping.needsReview', { reason: t(`mapping.reasons.${selectedBinding.reviewReason ?? 'unmapped-dynamic-pt'}`, { defaultValue: selectedBinding.reviewReason }) })}
        </Alert>
      )}
      {selectedBinding?.declaredPayloadType !== undefined && selectedBinding.declaredPayloadType !== selectedPt && (
        <Alert severity="warning">{t('mapping.mismatch', { declared: selectedBinding.declaredPayloadType, actual: selectedPt })}</Alert>
      )}
      {!selectedBinding && selectedPt !== 0 && selectedPt !== 8 && <Alert severity="info">{t('mapping.dynamic')}</Alert>}
      <Box>
        <Button size="small" variant="text" onClick={() => setShowMapping((current) => !current)} data-testid="mapping-toggle">
          {t(showMapping ? 'mapping.hideManual' : review ? 'mapping.reviewCandidate' : 'mapping.showManual')}
        </Button>
        {appliedTrack && <Chip size="small" sx={{ ml: 1 }} label={`${appliedTrack.codec} · PT ${appliedTrack.payloadType} · ${appliedTrack.ssrc}`} />}
      </Box>
      <Collapse in={showMapping} timeout={160} unmountOnExit>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ pt: 1 }}>
          <TextField select size="small" label="SSRC" value={selectedSsrc} onChange={(event) => setSelectedSsrc(event.target.value)} sx={{ minWidth: 180 }}>
            {flow.ssrcs.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </TextField>
          <TextField select size="small" label={t('mapping.actualPt')} value={selectedPt} onChange={(event) => {
            const payloadType = Number(event.target.value);
            setSelectedPt(payloadType);
            const candidate = bindings.find((binding) => binding.flowKey === key && binding.ssrc === selectedSsrc
              && binding.actualPayloadType === payloadType && isMainBinding(binding));
            const normalized = candidate ? normalizeMediaCodec(candidate.codec) : undefined;
            setCodec(normalized && normalized !== 'telephone-event' ? normalized : '');
          }}>
            {observedPayloadTypes.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </TextField>
          <TextField select size="small" label={t('mapping.codec')} value={selectedCodec} onChange={(event) => setCodec(event.target.value as MediaCodec | '')} sx={{ minWidth: 180 }} helperText={t('mapping.codecEvidence')} data-testid="codec-candidate-select">
            <MenuItem value="">{t(codecCandidates.length > 0 ? 'mapping.unmapped' : 'mapping.noSignallingCodec')}</MenuItem>
            {codecCandidates.map((candidate) => <MenuItem key={candidate} value={candidate} data-codec={candidate}>{candidate === 'H264' ? 'H.264 / video' : candidate === 'OPUS' ? 'Opus / audio' : `${candidate} / audio`}</MenuItem>)}
          </TextField>
          <TextField select size="small" label="telephone-event PT" value={eventPt} onChange={(event) => setEventPt(event.target.value === '' ? '' : Number(event.target.value))}>
            <MenuItem value="">{t('mapping.noEvent')}</MenuItem>
            {observedPayloadTypes.filter((item) => item !== selectedPt || selectedCodec === '').map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </TextField>
          <Button variant="outlined" onClick={applyMapping} data-testid="mapping-apply">{t(review ? 'mapping.confirm' : 'mapping.apply')}</Button>
        </Stack>
      </Collapse>
      {appliedTrack?.kind === 'video' && (
        <TextField select size="small" label={t('mapping.companion')} value={companionKey} onChange={(event) => setCompanionKey(event.target.value)} data-testid="companion-select">
          <MenuItem value="auto">{t('mapping.companionAuto')}</MenuItem><MenuItem value="none">{t('mapping.noCompanion')}</MenuItem>
          {companionCandidates.map((candidate) => <MenuItem key={fiveTupleKey(candidate.flow.fiveTuple)} value={fiveTupleKey(candidate.flow.fiveTuple)}>{candidate.flow.fiveTuple.sourcePort} → {candidate.flow.fiveTuple.destinationPort} · {candidate.track.codec} · PT {candidate.track.payloadType}</MenuItem>)}
        </TextField>
      )}
      {!appliedTrack && appliedEventPt !== '' && <Alert severity="warning">{t('mediaTask.errors.no-main-audio')}</Alert>}
      <MediaTaskPanel
        sources={sources}
        selection={selection}
        fileStem={`${projectName}-${flow.fiveTuple.sourceAddress}-${flow.fiveTuple.sourcePort}-${flow.fiveTuple.destinationAddress}-${flow.fiveTuple.destinationPort}-${appliedTrack?.codec ?? 'events'}`}
        onReattachFiles={onReattachFiles}
      />
    </Stack>
  );
}
