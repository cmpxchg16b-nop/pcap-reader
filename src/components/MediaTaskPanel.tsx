import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StopIcon from '@mui/icons-material/Stop';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { FileContentUnavailableError } from '../analyzers/types';
import type { FileDataSource } from '../analyzers/types';
import { MediaExportSession } from '../media/export-client';
import { mediaContainerOptions } from '../media/exporters';
import { MsePlaybackSession } from '../media/mse-player';
import { preferredPlaybackMode, tracksForPlaybackMode } from '../media/playback';
import type { MediaExtractionSelection, MediaPlaybackMode, MediaTaskState } from '../media/types';
import type { MediaTaskSummary, MediaWorkerStart } from '../workers/media-worker-protocol';
import type { WorkerSourceInput } from '../workers/capture-worker-protocol';

interface MediaTaskPanelProps {
  sources: FileDataSource[];
  selection: MediaExtractionSelection;
  fileStem: string;
  onReattachFiles: () => void;
}
function taskId(prefix: string): string { return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`; }
function stateText(state: MediaTaskState, t: TFunction): string {
  return t(`mediaTask.state.${state}`, { defaultValue: state });
}

const PLAYBACK_MODES: MediaPlaybackMode[] = ['video-audio', 'video', 'audio'];

export default function MediaTaskPanel({ sources, selection, fileStem, onReattachFiles }: MediaTaskPanelProps) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playbackRef = useRef<MsePlaybackSession | null>(null);
  const exportRef = useRef<MediaExportSession | null>(null);
  const [playbackState, setPlaybackState] = useState<MediaTaskState>('idle');
  const [exportState, setExportState] = useState<MediaTaskState>('idle');
  const [playbackError, setPlaybackError] = useState<{ code: string; message: string } | null>(null);
  const [exportError, setExportError] = useState<{ code: string; message: string } | null>(null);
  const [playbackSummary, setPlaybackSummary] = useState<MediaTaskSummary | null>(null);
  const [exportSummary, setExportSummary] = useState<MediaTaskSummary | null>(null);
  const [playbackMode, setPlaybackMode] = useState<MediaPlaybackMode>(preferredPlaybackMode(selection));
  const [mode, setMode] = useState<'video' | 'audio'>(selection.tracks.some((track) => track.kind === 'video') ? 'video' : 'audio');
  const signature = useMemo(() => JSON.stringify(selection), [selection]);
  const videoTracks = selection.tracks.filter((track) => track.kind === 'video' && track.codec === 'H264');
  const playbackCandidates = PLAYBACK_MODES.map((candidateMode) => ({ mode: candidateMode, tracks: tracksForPlaybackMode(selection, candidateMode) }));
  const selectedPlayback = playbackCandidates.find((candidate) => candidate.mode === playbackMode) ?? playbackCandidates[0];
  const options = useMemo(() => mediaContainerOptions({ tracks: selection.tracks }, mode).filter((option) => option.available), [selection, mode]);
  const [container, setContainer] = useState<(typeof options)[number]['container']>('mp4');
  useEffect(() => {
    if (!options.some((option) => option.container === container)) setContainer(options[0]?.container ?? 'mp4');
  }, [options, container]);

  useEffect(() => {
    setMode(selection.tracks.some((track) => track.kind === 'video') ? 'video' : 'audio');
    setPlaybackMode((current) => tracksForPlaybackMode(selection, current).length > 0 ? current : preferredPlaybackMode(selection));
  }, [signature]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const playback = new MsePlaybackSession(video, { onState: setPlaybackState, onSummary: setPlaybackSummary, onError: setPlaybackError });
    playbackRef.current = playback;
    setPlaybackState('idle');
    setPlaybackError(null);
    setPlaybackSummary(null);
    return () => playback.dispose(false);
  }, [signature, playbackMode]);
  useEffect(() => {
    const session = new MediaExportSession();
    exportRef.current = session;
    return () => session.dispose();
  }, []);
  useEffect(() => {
    setExportSummary(null);
    setExportError(null);
    setExportState('idle');
  }, [signature, mode, container]);

  function workerSources(): WorkerSourceInput[] {
    return selection.sourceIds.map((id) => {
      const source = sources.find((item) => item.id === id);
      if (!source?.runtimeFile) throw new FileContentUnavailableError(id, source?.name ?? id);
      return { id: source.id, name: source.name, size: source.size, lastModified: source.lastModified, addedAt: source.addedAt, file: source.runtimeFile };
    });
  }
  function request(operation: 'playback' | 'export', tracks: MediaExtractionSelection['tracks'], id: string): MediaWorkerStart {
    return {
      type: 'start', taskId: id, operation, sources: workerSources(),
      selection: { ...selection, tracks },
      ...(operation === 'playback' ? { playbackMode } : { exportOptions: { container, mode, fileStem } }),
    };
  }
  function startPlayback() {
    if (selectedPlayback.tracks.length === 0 || !playbackRef.current) return;
    setPlaybackError(null);
    setPlaybackSummary(null);
    try {
      playbackRef.current.start(request('playback', selectedPlayback.tracks, taskId('playback')));
    } catch (error) {
      const unavailable = error instanceof FileContentUnavailableError;
      setPlaybackState(unavailable ? 'needs-files' : 'failed');
      setPlaybackError({ code: unavailable ? 'file-content-unavailable' : 'media-failed', message: error instanceof Error ? error.message : String(error) });
    }
  }
  function startExport() {
    if (!exportRef.current || options.length === 0) return;
    setExportError(null);
    setExportSummary(null);
    try {
      const tracks = mode === 'audio' ? selection.tracks.filter((track) => track.kind === 'audio') : selection.tracks;
      exportRef.current.start(request('export', tracks, taskId('export')), { onState: setExportState, onSummary: setExportSummary, onError: setExportError });
    } catch (error) {
      const unavailable = error instanceof FileContentUnavailableError;
      setExportState(unavailable ? 'needs-files' : 'failed');
      setExportError({ code: unavailable ? 'file-content-unavailable' : 'media-failed', message: error instanceof Error ? error.message : String(error) });
    }
  }
  const renderError = (error: { code: string; message: string } | null) => error ? (
    <Alert severity={error.code === 'autoplay-rejected' ? 'info' : 'warning'}>
      {t(`mediaTask.errors.${error.code}`, { defaultValue: error.message })}
      {['mse-not-supported', 'mse-append-failed', 'playback-no-candidates'].includes(error.code) && (
        <Box component="span" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }}>{error.message}</Box>
      )}
    </Alert>
  ) : null;

  return (
    <Stack spacing={2} data-testid="media-task-panel">
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography component="h2" variant="h6">{t('mediaTask.playbackTitle')}</Typography>
        <Typography component="small">{t('mediaTask.playbackDescription')}</Typography>
        <TextField
          select
          size="small"
          label={t('mediaTask.playbackMode')}
          value={playbackMode}
          onChange={(event) => setPlaybackMode(event.target.value as MediaPlaybackMode)}
          sx={{ mt: 1.5, minWidth: 240, display: 'flex' }}
          data-testid="playback-mode-select"
        >
          {playbackCandidates.map((candidate) => (
            <MenuItem key={candidate.mode} value={candidate.mode} disabled={candidate.tracks.length === 0}>
              {t(`mediaTask.playbackModes.${candidate.mode}`)} · {candidate.tracks.map((track) => track.codec).join(' + ') || t('mediaTask.noTracks')}
            </MenuItem>
          ))}
        </TextField>
        <Stack direction="row" spacing={1} sx={{ mt: 1.5, flexWrap: 'wrap' }}>
          <Button variant="contained" startIcon={<PlayArrowIcon />} disabled={selectedPlayback.tracks.length === 0 || ['checking', 'extracting', 'remuxing', 'appending'].includes(playbackState)} onClick={startPlayback} data-testid="media-play-prepare">
            {playbackState === 'ready' || playbackState === 'playing' || playbackState === 'ended' ? t('mediaTask.restart') : t('mediaTask.prepare')}
          </Button>
          <Button variant="outlined" disabled={!['ready', 'ended', 'playing'].includes(playbackState)} onClick={() => void playbackRef.current?.play()} data-testid="media-play">{t('mediaTask.play')}</Button>
          <Button color="inherit" startIcon={<StopIcon />} disabled={playbackState === 'idle'} onClick={() => playbackRef.current?.dispose()}>{t('common.cancel')}</Button>
          <Chip label={stateText(playbackState, t)} size="small" variant="outlined" />
        </Stack>
        <Typography component="small" sx={{ display: 'block', mt: 1 }}>{t('mediaTask.playbackContainerHint')}</Typography>
        {playbackSummary?.playback && (
          <Typography component="small" sx={{ display: 'block', mt: 1 }} data-testid="playback-mime">
            {t('mediaTask.actualPlaybackMime', { container: playbackSummary.playback.container.toUpperCase(), mime: playbackSummary.playback.mimeType })}
          </Typography>
        )}
        {renderError(playbackError)}
        {playbackState === 'needs-files' && <Button onClick={onReattachFiles}>{t('mediaTask.reattach')}</Button>}
        <video ref={videoRef} controls style={{ display: 'block', width: '100%', maxHeight: 360, marginTop: 12, background: '#111' }} onPlay={() => setPlaybackState('playing')} onPause={() => setPlaybackState((current) => current === 'playing' ? 'ready' : current)} onEnded={() => setPlaybackState('ended')} data-testid="media-video" />
      </Paper>

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography component="h2" variant="h6">{t('mediaTask.exportTitle')}</Typography>
        <Typography component="small">{t('mediaTask.exportDescription')}</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 1.5 }}>
          <TextField select size="small" label={t('mediaTask.exportMode')} value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
            <MenuItem value="video" disabled={videoTracks.length !== 1}>{t('mediaTask.videoWithAudio')}</MenuItem>
            <MenuItem value="audio" disabled={!selection.tracks.some((track) => track.kind === 'audio')}>{t('mediaTask.audioOnly')}</MenuItem>
          </TextField>
          <TextField select size="small" label={t('mediaTask.container')} value={container} disabled={options.length === 0} onChange={(event) => setContainer(event.target.value as typeof container)}>
            {options.map((option) => <MenuItem key={option.container} value={option.container}>{option.container.toUpperCase()} · {option.plannedTracks.join(' + ')}</MenuItem>)}
          </TextField>
          <Button variant="contained" startIcon={<DownloadIcon />} disabled={options.length === 0 || ['checking', 'extracting', 'remuxing'].includes(exportState)} onClick={startExport} data-testid="media-export">{t('mediaTask.export')}</Button>
          <Button color="inherit" disabled={!['checking', 'extracting', 'remuxing'].includes(exportState)} onClick={() => { exportRef.current?.dispose(); setExportState('cancelled'); }}>{t('common.cancel')}</Button>
          <Chip label={stateText(exportState, t)} size="small" variant="outlined" />
        </Stack>
        <Typography component="small" sx={{ display: 'block', mt: 1 }}>{t('mediaTask.noTranscode')}</Typography>
        {renderError(exportError)}
        {exportState === 'needs-files' && <Button onClick={onReattachFiles}>{t('mediaTask.reattach')}</Button>}
        {exportSummary?.output && (
          <Alert severity={exportSummary.output.omittedAudioReason ? 'warning' : 'success'} sx={{ mt: 1 }} data-testid="media-export-result">
            {t('mediaTask.exportReady', { name: exportSummary.output.fileName, tracks: exportSummary.output.trackList.join(' + '), bytes: exportSummary.output.byteLength })}
            {exportSummary.output.omittedAudioReason && <Box>{t('mediaTask.omittedAudio', { reason: exportSummary.output.omittedAudioReason })}</Box>}
          </Alert>
        )}
      </Paper>

      {[playbackSummary, exportSummary].filter((summary): summary is MediaTaskSummary => Boolean(summary)).map((summary, index) => (
        <Paper variant="outlined" sx={{ p: 2 }} key={index} data-testid="media-summary">
          <Typography component="strong">{t('mediaTask.summary')}</Typography>
          <Box sx={{ mt: 1 }}>{summary.tracks.map((track) => (
            <Box key={track.id} sx={{ mb: 1 }}>
              <Chip size="small" sx={{ mr: 0.5, mb: 0.5 }} label={`${track.codec} · PT ${track.actualPayloadType} · ${t(`mediaTask.health.${track.status}`)} · ${track.sampleCount} ${t('mediaTask.samples')} · ${(track.durationMs / 1000).toFixed(3)} s`} />
              {track.segments.filter((segment) => segment.droppedSamples > 0).map((segment) => (
                <Typography component="small" sx={{ display: 'block' }} key={segment.segmentId}>
                  {t('mediaTask.segmentDamage', { id: segment.segmentId, usable: segment.usableSamples, dropped: segment.droppedSamples })}
                </Typography>
              ))}
            </Box>
          ))}</Box>
          <Typography component="small">{t('mediaTask.sequenceSummary', { events: summary.telephoneEventCount, duplicates: summary.tracks.reduce((sum, track) => sum + track.duplicatePacketCount, 0), gaps: summary.tracks.reduce((sum, track) => sum + track.missingPacketCount, 0), dropped: summary.tracks.reduce((sum, track) => sum + track.segments.reduce((total, segment) => total + segment.droppedSamples, 0), 0) })}</Typography>
          {summary.diagnostics.map((diagnostic, diagnosticIndex) => <Typography component="small" sx={{ display: 'block' }} key={diagnosticIndex}>{diagnostic.code} · {diagnostic.message}</Typography>)}
        </Paper>
      ))}
    </Stack>
  );
}
