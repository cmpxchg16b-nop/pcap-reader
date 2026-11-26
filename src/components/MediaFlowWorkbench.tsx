import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { fiveTupleKey } from '../analyzers/types';
import type { FileDataSource, MediaBinding, RtpFlow, VoIPAnalyzeResult } from '../analyzers/types';
import { defaultTrackForFlow } from '../media/mapping';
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

export default function MediaFlowWorkbench({ projectId, projectName, result, flow, sources, manualBindings, onSaveBindings, onReattachFiles }: MediaFlowWorkbenchProps) {
  const { t } = useTranslation();
  const key = fiveTupleKey(flow.fiveTuple);
  const bindings = useMemo(() => [...result.media.bindings, ...manualBindings], [result, manualBindings]);
  const [selectedSsrc, setSelectedSsrc] = useState(flow.ssrcs[0] ?? '');
  const [selectedPt, setSelectedPt] = useState<number>(flow.payloadTypes[0] ?? 0);
  const [codec, setCodec] = useState<MediaCodec | ''>('');
  const [eventPt, setEventPt] = useState<number | ''>('');
  const [appliedTrack, setAppliedTrack] = useState<MediaTrackSelection | null>(null);
  const [appliedEventPt, setAppliedEventPt] = useState<number | ''>('');
  const [companionKey, setCompanionKey] = useState<'auto' | 'none' | string>('auto');

  useEffect(() => {
    const ssrc = flow.ssrcs[0] ?? '';
    const initial = defaultTrackForFlow(flow, ssrc, bindings);
    setSelectedSsrc(ssrc);
    setSelectedPt(initial?.payloadType ?? flow.payloadTypes[0] ?? 0);
    setCodec(initial?.codec ?? '');
    setAppliedTrack(initial);
    const existingEvent = bindings.find((binding) => binding.source === 'manual' && binding.status === 'manual' && binding.flowKey === key && binding.ssrc === ssrc && binding.mediaKind === 'telephone-event')?.actualPayloadType ?? '';
    setEventPt(existingEvent);
    setAppliedEventPt(existingEvent);
    setCompanionKey('auto');
  }, [key]);
  useEffect(() => {
    if (!flow.ssrcs.includes(selectedSsrc)) return;
    const initial = defaultTrackForFlow(flow, selectedSsrc, bindings);
    setSelectedPt(initial?.payloadType ?? flow.payloadTypes[0] ?? 0);
    setCodec(initial?.codec ?? '');
  }, [selectedSsrc]);
  const selectedBinding = bindings.find((binding) => binding.flowKey === key && binding.ssrc === selectedSsrc && binding.actualPayloadType === selectedPt && binding.mediaKind !== 'telephone-event' && binding.status !== 'stale');
  const stale = manualBindings.filter((binding) => binding.flowKey === key && binding.status === 'stale');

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
      for (const binding of manualBindings) if (binding.flowKey === companion.track.flowKey && binding.ssrc === companion.track.ssrc && binding.mediaKind === 'telephone-event' && binding.status === 'manual' && binding.actualPayloadType !== undefined) telephoneEvents.push({ flowKey: binding.flowKey, ssrc: binding.ssrc, payloadType: binding.actualPayloadType });
    }
    const needed = new Set([flow.sourceIds, companion?.flow.sourceIds].flatMap((ids) => ids ?? result.sourceIds));
    return { tracks, telephoneEvents, sourceIds: result.sourceIds.filter((id) => needed.has(id)) };
  }, [appliedTrack, appliedEventPt, companion, result.sourceIds, flow.sourceIds, key, manualBindings]);

  function applyMapping() {
    const actualCodec = codec;
    const declared = selectedBinding?.declaredPayloadType ?? (selectedPt === 0 || selectedPt === 8 ? selectedPt : undefined);
    const track: MediaTrackSelection | null = actualCodec ? {
      id: `manual:${projectId}:${key}:${selectedSsrc}:${selectedPt}`,
      flowKey: key, ssrc: selectedSsrc, payloadType: selectedPt, declaredPayloadType: declared,
      kind: actualCodec === 'H264' ? 'video' : 'audio', codec: actualCodec,
    } : null;
    const saved: MediaBinding[] = [];
    if (track) saved.push({
      id: track.id, source: 'manual', status: 'manual', projectId, inputSnapshot: projectInputSnapshot({ sources }),
      flowKey: key, ssrc: selectedSsrc, mediaKind: track.kind, codec: track.codec,
      declaredPayloadType: declared, actualPayloadType: selectedPt, actualPayloadTypes: flow.payloadTypes,
      evidenceRefs: selectedBinding?.evidenceRefs ?? [],
    });
    if (eventPt !== '') saved.push({
      id: `manual:${projectId}:${key}:${selectedSsrc}:${eventPt}:telephone-event`, source: 'manual', status: 'manual', projectId, inputSnapshot: projectInputSnapshot({ sources }),
      flowKey: key, ssrc: selectedSsrc, mediaKind: 'telephone-event', codec: 'telephone-event', actualPayloadType: eventPt,
      actualPayloadTypes: flow.payloadTypes, evidenceRefs: [],
    });
    onSaveBindings(key, selectedSsrc, saved);
    setAppliedTrack(track);
    setAppliedEventPt(eventPt);
  }

  return (
    <Stack spacing={2} data-testid="media-flow-workbench">
      {stale.length > 0 && <Alert severity="warning">{t('mapping.stale')}</Alert>}
      {selectedBinding?.declaredPayloadType !== undefined && selectedBinding.declaredPayloadType !== selectedPt && (
        <Alert severity="warning">{t('mapping.mismatch', { declared: selectedBinding.declaredPayloadType, actual: selectedPt })}</Alert>
      )}
      {!selectedBinding && (selectedPt < 0 || selectedPt > 7 || selectedPt === 9) && selectedPt !== 0 && selectedPt !== 8 && <Alert severity="info">{t('mapping.dynamic')}</Alert>}
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
        <TextField select size="small" label="SSRC" value={selectedSsrc} onChange={(event) => setSelectedSsrc(event.target.value)} sx={{ minWidth: 180 }}>
          {flow.ssrcs.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
        </TextField>
        <TextField select size="small" label={t('mapping.actualPt')} value={selectedPt} onChange={(event) => setSelectedPt(Number(event.target.value))}>
          {flow.payloadTypes.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
        </TextField>
        <TextField select size="small" label={t('mapping.codec')} value={codec} onChange={(event) => setCodec(event.target.value as MediaCodec | '')} sx={{ minWidth: 180 }}>
          <MenuItem value="">{t('mapping.unmapped')}</MenuItem><MenuItem value="H264">H.264 / video</MenuItem>
          <MenuItem value="PCMA">PCMA / G.711 A-law</MenuItem><MenuItem value="PCMU">PCMU / G.711 μ-law</MenuItem><MenuItem value="OPUS">Opus / audio</MenuItem>
        </TextField>
        <TextField select size="small" label="telephone-event PT" value={eventPt} onChange={(event) => setEventPt(event.target.value === '' ? '' : Number(event.target.value))}>
          <MenuItem value="">{t('mapping.noEvent')}</MenuItem>
          {flow.payloadTypes.filter((item) => item !== selectedPt || codec === '').map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
        </TextField>
        <Button variant="outlined" onClick={applyMapping} data-testid="mapping-apply">{t('mapping.apply')}</Button>
      </Stack>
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
