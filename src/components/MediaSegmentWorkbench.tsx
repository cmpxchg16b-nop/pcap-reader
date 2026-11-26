import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, Collapse, MenuItem, Stack, TextField, Tooltip } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { fiveTupleKey } from '../analyzers/types';
import type { FileDataSource, MediaBinding, RtpFlow, VoIPAnalyzeResult } from '../analyzers/types';
import { defaultTrackForFlow, signallingMappingCandidatesForFlow } from '../media/mapping';
import type { SignallingMappingCandidate } from '../media/mapping';
import { bindingsForSegment, selectionForSegment } from '../media/segments';
import type { MediaSegmentWindow } from '../media/segments';
import type { MediaExtractionSelection, MediaTrackSelection, TelephoneEventSelection } from '../media/types';
import { projectInputSnapshot } from '../workspace-data';
import MediaTaskPanel from './MediaTaskPanel';

export interface MediaSegmentWorkbenchProps {
  projectId: string;
  projectName: string;
  result: VoIPAnalyzeResult;
  flow: RtpFlow;
  sources: FileDataSource[];
  manualBindings: MediaBinding[];
  segment: MediaSegmentWindow;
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
    ?? relevant.find((binding) => binding.status === 'automatic' && binding.current === true)
    ?? relevant.find((binding) => binding.status === 'automatic')
    ?? relevant[0];
}

function eventFor(flowKey: string, ssrc: string, bindings: MediaBinding[]): MediaBinding | undefined {
  return bindings.find((binding) => binding.flowKey === flowKey && binding.ssrc === ssrc
    && binding.mediaKind === 'telephone-event' && binding.status === 'manual' && binding.actualPayloadType !== undefined)
    ?? bindings.find((binding) => binding.flowKey === flowKey && binding.ssrc === ssrc
      && binding.mediaKind === 'telephone-event' && binding.status === 'automatic' && binding.actualPayloadType !== undefined);
}

function mappingKeyForBinding(binding: MediaBinding | undefined, candidates: SignallingMappingCandidate[]): string {
  if (!binding) return '';
  return candidates.find((candidate) => candidate.binding?.id === binding.id)?.key
    ?? candidates.find((candidate) => candidate.declaredPayloadType === binding.declaredPayloadType && candidate.codec === binding.codec)?.key
    ?? candidates.find((candidate) => candidate.declaredPayloadType === binding.declaredPayloadType)?.key
    ?? '';
}

function mappingKeyForTrack(track: MediaTrackSelection | null, candidates: SignallingMappingCandidate[]): string {
  if (!track) return '';
  return candidates.find((candidate) => candidate.declaredPayloadType === track.declaredPayloadType && candidate.codec === track.codec)?.key ?? '';
}

function candidateLabel(candidate: SignallingMappingCandidate): string {
  const protocol = candidate.protocol?.toUpperCase() ?? 'RTP';
  return `PT ${candidate.declaredPayloadType} · ${candidate.codec} · ${protocol}`;
}

function candidateParameterEntries(candidate: SignallingMappingCandidate): Array<{ name: string; value: string }> {
  return candidate.codecParameters.flatMap((parameters) => parameters.split(';')).map((parameter) => parameter.trim()).filter(Boolean)
    .map((parameter) => {
      const separator = parameter.indexOf('=');
      return separator < 0
        ? { name: parameter, value: '' }
        : { name: parameter.slice(0, separator).trim(), value: parameter.slice(separator + 1).trim() };
    });
}

function candidateDetails(candidate: SignallingMappingCandidate, playbackWarning?: string, proposedWarning?: string) {
  const entries = candidateParameterEntries(candidate);
  return (
    <Box sx={{ display: 'grid', gap: 0.5, py: 0.25 }}>
      <Box sx={{ fontWeight: 600 }}>{candidate.codec}</Box>
      {entries.map((entry, index) => (
        <Box key={`${index}:${entry.name}`} sx={{ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: 1.5 }}>
          <Box component="span">{entry.name}</Box>
          <Box component="span" sx={{ overflowWrap: 'anywhere', textAlign: 'right' }}>{entry.value || '—'}</Box>
        </Box>
      ))}
      {proposedWarning && <Box sx={{ mt: 0.5 }}>{proposedWarning}</Box>}
      {playbackWarning && <Box sx={{ mt: 0.5 }}>{playbackWarning}</Box>}
    </Box>
  );
}

export default function MediaSegmentWorkbench({ projectId, projectName, result, flow, sources, manualBindings, segment, onSaveBindings, onReattachFiles }: MediaSegmentWorkbenchProps) {
  const { t } = useTranslation();
  const key = fiveTupleKey(flow.fiveTuple);
  const segmentBindings = useMemo(() => bindingsForSegment(result.media.bindings, segment), [result.media.bindings, segment]);
  const bindings = useMemo(() => [
    ...segmentBindings,
    ...manualBindings.filter((binding) => (binding.segmentId ?? 'full') === segment.id),
  ], [segmentBindings, manualBindings, segment.id]);
  const [selectedSsrc, setSelectedSsrc] = useState(flow.ssrcs[0] ?? '');
  const [selectedPt, setSelectedPt] = useState<number>(flow.payloadTypes[0] ?? 0);
  const [selectedMappingKey, setSelectedMappingKey] = useState('');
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
    const candidates = signallingMappingCandidatesForFlow(flow, ssrc, segmentBindings, segment.protocol === undefined);
    const observedPt = flow.tracks?.find((track) => track.ssrc === ssrc)?.payloadType ?? flow.payloadTypes[0] ?? 0;
    setSelectedSsrc(ssrc);
    setSelectedPt(initial?.payloadType ?? candidate?.actualPayloadType ?? observedPt);
    setSelectedMappingKey(initial ? mappingKeyForTrack(initial, candidates) : mappingKeyForBinding(candidate, candidates));
    setAppliedTrack(initial);
    const existingEvent = eventFor(key, ssrc, bindings)?.actualPayloadType ?? '';
    setEventPt(existingEvent);
    setAppliedEventPt(existingEvent);
    setCompanionKey('auto');
    setShowMapping(!initial && !candidate);
  }, [key, segmentBindings]);

  useEffect(() => {
    if (!flow.ssrcs.includes(selectedSsrc)) return;
    const initial = defaultTrackForFlow(flow, selectedSsrc, bindings);
    const candidate = candidateFor(key, selectedSsrc, bindings);
    const candidates = signallingMappingCandidatesForFlow(flow, selectedSsrc, segmentBindings, segment.protocol === undefined);
    const observedPt = flow.tracks?.find((track) => track.ssrc === selectedSsrc)?.payloadType ?? flow.payloadTypes[0] ?? 0;
    setSelectedPt(initial?.payloadType ?? candidate?.actualPayloadType ?? observedPt);
    setSelectedMappingKey(initial ? mappingKeyForTrack(initial, candidates) : mappingKeyForBinding(candidate, candidates));
    setEventPt(eventFor(key, selectedSsrc, bindings)?.actualPayloadType ?? '');
  }, [selectedSsrc]);

  const mappingCandidates = signallingMappingCandidatesForFlow(flow, selectedSsrc, segmentBindings, segment.protocol === undefined);
  const selectedMapping = mappingCandidates.find((candidate) => candidate.key === selectedMappingKey);
  const actualBindings = bindings.filter((binding) => binding.flowKey === key && binding.ssrc === selectedSsrc
    && binding.actualPayloadType === selectedPt && isMainBinding(binding) && binding.status !== 'stale');
  const selectedBinding = actualBindings.find((binding) => binding.status === 'manual')
    ?? actualBindings.find((binding) => binding.status === 'automatic')
    ?? selectedMapping?.binding
    ?? actualBindings[0];
  const stale = manualBindings.filter((binding) => binding.flowKey === key && (binding.segmentId ?? 'full') === segment.id && binding.status === 'stale');
  const observedPayloadTypes = Array.from(new Set(flow.tracks
    ? flow.tracks.filter((track) => track.ssrc === selectedSsrc).map((track) => track.payloadType)
    : flow.payloadTypes)).sort((left, right) => left - right);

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
    return selectionForSegment({
      tracks,
      telephoneEvents,
      sourceIds: result.sourceIds.filter((id) => needed.has(id)),
    }, segment);
  }, [appliedTrack, appliedEventPt, companion, result.sourceIds, flow.sourceIds, key, bindings, segment]);

  function applyMapping() {
    const mapping = selectedMapping?.playable ? selectedMapping : undefined;
    const track: MediaTrackSelection | null = mapping ? {
      id: `manual:${projectId}:${segment.id}:${key}:${selectedSsrc}:${selectedPt}`,
      flowKey: key,
      ssrc: selectedSsrc,
      payloadType: selectedPt,
      declaredPayloadType: mapping.declaredPayloadType,
      codecParameters: mapping.codecParameters,
      kind: mapping.mediaKind,
      codec: mapping.codec as MediaTrackSelection['codec'],
    } : null;
    const saved: MediaBinding[] = [];
    if (track && mapping) saved.push({
      id: track.id,
      source: 'manual',
      status: 'manual',
      protocol: mapping.protocol,
      negotiation: mapping.binding?.negotiation,
      segmentId: segment.id,
      segmentStart: segment.startTimestamp,
      segmentEnd: segment.endTimestampExclusive,
      projectId,
      inputSnapshot: projectInputSnapshot({ sources }),
      callId: mapping.binding?.callId,
      mediaSessionId: mapping.binding?.mediaSessionId,
      flowKey: key,
      ssrc: selectedSsrc,
      mediaKind: track.kind,
      codec: track.codec,
      codecParameters: mapping.codecParameters,
      declaredPayloadType: mapping.declaredPayloadType,
      actualPayloadType: selectedPt,
      actualPayloadTypes: flow.payloadTypes,
      evidenceRefs: mapping.binding?.evidenceRefs ?? [],
    });
    if (eventPt !== '') saved.push({
      id: `manual:${projectId}:${segment.id}:${key}:${selectedSsrc}:${eventPt}:telephone-event`,
      source: 'manual',
      status: 'manual',
      protocol: selectedBinding?.protocol,
      negotiation: selectedBinding?.negotiation,
      segmentId: segment.id,
      segmentStart: segment.startTimestamp,
      segmentEnd: segment.endTimestampExclusive,
      projectId,
      inputSnapshot: projectInputSnapshot({ sources }),
      callId: selectedBinding?.callId,
      flowKey: key,
      ssrc: selectedSsrc,
      mediaKind: 'telephone-event',
      codec: 'telephone-event',
      actualPayloadType: eventPt,
      actualPayloadTypes: flow.payloadTypes,
      evidenceRefs: selectedBinding?.evidenceRefs ?? [],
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
    <Stack spacing={2} data-testid="media-segment-workbench" data-segment-id={segment.id}>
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
        {appliedTrack && <Chip size="small" sx={{ ml: 1 }} label={`${appliedTrack.codec} · PT ${appliedTrack.payloadType}${appliedTrack.declaredPayloadType !== undefined && appliedTrack.declaredPayloadType !== appliedTrack.payloadType ? ` → ${appliedTrack.declaredPayloadType}` : ''} · ${appliedTrack.ssrc}`} />}
      </Box>
      <Collapse in={showMapping} timeout={160} unmountOnExit>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ pt: 1 }}>
          <TextField select size="small" label="SSRC" value={selectedSsrc} onChange={(event) => setSelectedSsrc(event.target.value)} sx={{ minWidth: 180 }}>
            {flow.ssrcs.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </TextField>
          <TextField select size="small" label={t('mapping.actualPt')} value={selectedPt} onChange={(event) => setSelectedPt(Number(event.target.value))}>
            {observedPayloadTypes.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </TextField>
          <TextField
            select
            size="small"
            label={t('mapping.codec')}
            value={selectedMapping?.key ?? ''}
            onChange={(event) => setSelectedMappingKey(event.target.value)}
            sx={{ minWidth: 360 }}
            helperText={t('mapping.codecEvidence')}
            data-testid="codec-candidate-select"
          >
            <MenuItem value="">{t(mappingCandidates.length > 0 ? 'mapping.unmapped' : 'mapping.noSignallingCodec')}</MenuItem>
            {mappingCandidates.map((candidate) => (
              <MenuItem
                key={candidate.key}
                value={candidate.key}
                disabled={!candidate.playable}
                sx={candidate.playable ? undefined : { '&.Mui-disabled': { pointerEvents: 'auto' } }}
                data-declared-pt={candidate.declaredPayloadType}
                data-codec={candidate.codec}
              >
                <Tooltip
                  title={candidateDetails(
                    candidate,
                    candidate.playable ? undefined : t('mapping.playbackUnsupported'),
                    candidate.binding?.negotiation === 'proposed' ? t('mapping.proposedCandidate') : undefined,
                  )}
                  followCursor
                  placement="right"
                  describeChild
                  slotProps={{ tooltip: { sx: { maxWidth: 380, p: 1.25 } } }}
                >
                  <Box component="span" sx={{ display: 'block', width: '100%', maxWidth: '100%', cursor: 'help' }}>
                    {candidateLabel(candidate)}
                  </Box>
                </Tooltip>
              </MenuItem>
            ))}
          </TextField>
          <TextField select size="small" label="telephone-event PT" value={eventPt} onChange={(event) => setEventPt(event.target.value === '' ? '' : Number(event.target.value))}>
            <MenuItem value="">{t('mapping.noEvent')}</MenuItem>
            {observedPayloadTypes.filter((item) => item !== selectedPt || !selectedMapping).map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </TextField>
          <Button variant="outlined" onClick={applyMapping} disabled={(!selectedMapping || !selectedMapping.playable) && eventPt === ''} data-testid="mapping-apply">{t(review ? 'mapping.confirm' : 'mapping.apply')}</Button>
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
        fileStem={`${projectName}-${segment.id}-${flow.fiveTuple.sourceAddress}-${flow.fiveTuple.sourcePort}-${flow.fiveTuple.destinationAddress}-${flow.fiveTuple.destinationPort}-${appliedTrack?.codec ?? 'events'}`}
        onReattachFiles={onReattachFiles}
      />
    </Stack>
  );
}
