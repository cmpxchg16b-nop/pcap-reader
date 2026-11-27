import { useEffect, useRef, useState } from 'react';
import type {
  ChangeEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  PropsWithChildren,
  ReactNode,
} from 'react';
import {
  Alert,
  AppBar,
  Box,
  Button,
  Chip,
  Collapse,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  List,
  ListItemButton,
  Paper,
  Snackbar,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Toolbar,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import CheckIcon from '@mui/icons-material/Check';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import ComputerIcon from '@mui/icons-material/Computer';
import DataObjectIcon from '@mui/icons-material/DataObject';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import FolderIcon from '@mui/icons-material/Folder';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import InfoIcon from '@mui/icons-material/Info';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck';
import PhoneIcon from '@mui/icons-material/Phone';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RadioIcon from '@mui/icons-material/Radio';
import ScheduleIcon from '@mui/icons-material/Schedule';
import SettingsEthernetIcon from '@mui/icons-material/SettingsEthernet';
import ShowChartIcon from '@mui/icons-material/ShowChart';
import StorageIcon from '@mui/icons-material/Storage';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { useTranslation } from 'react-i18next';
import ColorModeToggle from './components/ColorModeToggle';
import H323Overview from './components/H323Overview';
import MediaFlowWorkbench from './components/MediaFlowWorkbench';
import MediaPacketList from './components/MediaPacketList';
import RtcpFlowPanel from './components/RtcpFlowPanel';
import RtpTrackTree from './components/RtpTrackTree';
import SignallingPacketDialog from './components/SignallingPacketDialog';
import LanguageSwitcher from './components/LanguageSwitcher';
import i18n, { localeTagFor } from './i18n';
import { createStaticVoIPAnalyzeResult } from './analyzers/DefaultVoIPAnalyzer';
import { WorkerVoIPAnalyzer } from './analyzers/WorkerVoIPAnalyzer';
import { initialAnalysisProgress } from './analyzers/progress';
import type { AnalysisProgress } from './analyzers/progress';
import type { VoIPAnalyzer } from './analyzers/VoIPAnalyzer';
import { FileContentUnavailableError, FileDataSource, fiveTupleKey } from './analyzers/types';
import type { AnalysisDiagnostic, FiveTuple, MediaBinding, MediaPacketEvent, RtcpFlow, RtpFlow, SignallingMessage, SipCall } from './analyzers/types';
import { restoreManualBindings } from './analyzers/h323-business';
import { h323SignallingEventCount } from './analyzers/h323-summary';
import { associatedRtcpFlows, isRtcpSelectionId, rtcpSelectionId, standaloneRtcpFlows } from './media/flows';
import { formatEndpoint } from './network-address';
import { CaptureParseError } from './parsers/errors';
import { deleteAnalysisResult, loadAnalysisResult, saveAnalysisResult } from './result-store';
import { STORAGE_KEY, createProject, loadWorkspace, projectInputSnapshot, removeFileFromProject, removeProjectFromWorkspace, serializeWorkspaceForStorage } from './workspace-data';
import type {
  PersistedWorkspace,
  Project,
  WorkspaceSection,
  WorkspaceSelection,
} from './workspace-data';

type Notice = { type: 'success' | 'warning'; message: string };
type SelectNode = (section: WorkspaceSection, itemId?: string | null) => void;
type DeleteTarget =
  | { kind: 'project'; projectId: string; name: string }
  | { kind: 'file'; projectId: string; sourceId: string; name: string };

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDate(value?: string | null): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat(localeTagFor(i18n.resolvedLanguage ?? i18n.language), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

function endpoint(address: string, port: number): string {
  return formatEndpoint(address, port);
}

function tupleText(tuple: FiveTuple): string {
  return `${tuple.protocol} · ${endpoint(tuple.sourceAddress, tuple.sourcePort)} → ${endpoint(tuple.destinationAddress, tuple.destinationPort)}`;
}

const analyzer: VoIPAnalyzer = new WorkerVoIPAnalyzer();

function projectCalls(project: Project): SipCall[] {
  return project.analysis.result?.signalling.sip.calls ?? [];
}

function projectFlows(project: Project): RtpFlow[] {
  return project.analysis.result?.media.rtpFlows ?? [];
}

function projectRtcpFlows(project: Project): RtcpFlow[] {
  return project.analysis.result?.media.rtcpFlows ?? [];
}

function projectStandaloneRtcpFlows(project: Project): RtcpFlow[] {
  return standaloneRtcpFlows(projectFlows(project), projectRtcpFlows(project));
}

function projectMediaFlowCount(project: Project): number {
  return projectFlows(project).length + projectStandaloneRtcpFlows(project).length;
}

function projectH323EventCount(project: Project): number {
  return h323SignallingEventCount(project.analysis.result);
}

function App() {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useState<PersistedWorkspace>(loadWorkspace);
  const [projectName, setProjectName] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [localStorageFailed, setLocalStorageFailed] = useState(false);
  const [indexedDbFailed, setIndexedDbFailed] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgress | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initialWorkspaceRef = useRef<PersistedWorkspace | null>(null);
  if (initialWorkspaceRef.current === null) initialWorkspaceRef.current = workspace;

  const project = workspace.projects.find((item) => item.id === workspace.activeProjectId) ?? null;
  const selection = project
    ? workspace.selectionByProject?.[project.id] ?? { section: 'sources' as const, itemId: null }
    : null;
  const storageError = localStorageFailed
    ? t('notifications.storageError')
    : indexedDbFailed ? t('notifications.indexedDbError') : '';

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeWorkspaceForStorage(workspace)));
      setLocalStorageFailed(false);
    } catch {
      setLocalStorageFailed(true);
    }
  }, [workspace]);

  useEffect(() => {
    let active = true;
    const initial = initialWorkspaceRef.current;
    if (!initial) return () => { active = false; };
    for (const project of initial.projects) {
      const result = project.analysis.result;
      if (result?.synthetic === false) {
        // Migrate real results that previous versions kept inline in localStorage.
        void saveAnalysisResult(project.id, result)
          .then(() => setIndexedDbFailed(false))
          .catch(() => setIndexedDbFailed(true));
      } else if (!result && project.analysis.resultRef === 'indexeddb') {
        void loadAnalysisResult(project.id).then((saved) => {
          if (!active) return;
          setIndexedDbFailed(false);
          setWorkspace((current) => ({
            ...current,
            projects: current.projects.map((item) => {
              if (item.id !== project.id || item.analysis.result !== null || item.analysis.resultRef !== 'indexeddb') return item;
              return {
                ...item,
                analysis: {
                  ...item.analysis,
                  result: saved,
                  status: saved ? 'succeeded' : 'failed',
                  error: saved ? null : i18n.t('analysis.savedResultUnavailable'),
                  resultRef: 'indexeddb' as const,
                },
              };
            }),
          }));
        }).catch(() => setIndexedDbFailed(true));
      }
    }
    return () => { active = false; };
  }, []);

  function updateProject(projectId: string, updater: (current: Project) => Project) {
    setWorkspace((current) => ({
      ...current,
      projects: current.projects.map((item) => (item.id === projectId ? updater(item) : item)),
    }));
  }

  const selectNode: SelectNode = (section, itemId = null) => {
    if (!project) return;
    setWorkspace((current) => ({
      ...current,
      selectionByProject: {
        ...current.selectionByProject,
        [project.id]: { section, itemId },
      },
    }));
  };

  function openProject(projectId: string) {
    setWorkspace((current) => ({
      ...current,
      activeProjectId: projectId,
      selectionByProject: {
        ...current.selectionByProject,
        [projectId]: current.selectionByProject?.[projectId] ?? { section: 'sources', itemId: null },
      },
    }));
  }

  function closeProject() {
    setWorkspace((current) => ({ ...current, activeProjectId: null }));
  }

  function handleCreateProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = projectName.trim();
    if (!name) {
      setNotice({ type: 'warning', message: t('notifications.nameRequired') });
      return;
    }
    const newProject = createProject(name);
    setWorkspace((current) => ({
      ...current,
      activeProjectId: newProject.id,
      projects: [...current.projects, newProject],
      selectionByProject: {
        ...current.selectionByProject,
        [newProject.id]: { section: 'sources', itemId: null },
      },
    }));
    setProjectName('');
    setNotice({ type: 'success', message: t('notifications.created', { name }) });
  }

  function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!project || files.length === 0) return;

    const added: FileDataSource[] = [];
    const replacements = new Map<string, FileDataSource>();
    let reattached = 0;
    for (const file of files) {
      const lastModified = new Date(file.lastModified).toISOString();
      const existing = [...project.sources, ...added].find(
        (source) => source.name === file.name && source.size === file.size && source.lastModified === lastModified,
      );
      if (existing) {
        replacements.set(existing.id, new FileDataSource(
          existing.id,
          existing.name,
          existing.size,
          existing.lastModified,
          existing.addedAt,
          file,
        ));
        reattached += 1;
        continue;
      }
      const id = `source-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
      added.push(new FileDataSource(
        id,
        file.name,
        file.size,
        lastModified,
        new Date().toISOString(),
        file,
      ));
    }

    if (added.length > 0 || reattached > 0) {
      updateProject(project.id, (current) => ({
        ...current,
        updatedAt: new Date().toISOString(),
        sources: [...current.sources.map((source) => replacements.get(source.id) ?? source), ...added],
        analysis: {
          ...current.analysis,
          isStale: added.length > 0 ? current.analysis.result !== null : current.analysis.isStale,
          error: null,
        },
      }));
    }

    const messages: string[] = [];
    if (added.length > 0) messages.push(t('notifications.added', { count: added.length }));
    if (reattached > 0) messages.push(t('notifications.reattached', { count: reattached }));
    setNotice({
      type: 'success',
      message: messages.join('; '),
    });
  }

  function discardAnalysisResult(projectId: string): void {
    void deleteAnalysisResult(projectId).catch(() => setIndexedDbFailed(true));
  }

  function confirmDeletion(): void {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    const targetProject = workspace.projects.find((item) => item.id === target.projectId);
    if (!targetProject || targetProject.analysis.status === 'running') return;
    const hasStoredResult = !targetProject.isDemo
      && (targetProject.analysis.resultRef === 'indexeddb' || targetProject.analysis.result?.synthetic === false);

    if (target.kind === 'project') {
      setWorkspace((current) => removeProjectFromWorkspace(current, target.projectId));
      if (hasStoredResult) discardAnalysisResult(target.projectId);
      setNotice({ type: 'success', message: t('notifications.projectDeleted', { name: target.name }) });
      return;
    }

    setWorkspace((current) => ({
      ...current,
      projects: current.projects.map((item) => item.id === target.projectId ? removeFileFromProject(item, target.sourceId) : item),
      selectionByProject: {
        ...current.selectionByProject,
        [target.projectId]: { section: 'sources', itemId: null },
      },
    }));
    if (hasStoredResult) discardAnalysisResult(target.projectId);
    setNotice({ type: 'success', message: t('notifications.fileDeleted', { name: target.name }) });
  }

  async function analyzeProject() {
    if (!project || project.sources.length === 0 || project.analysis.status === 'running') return;
    const projectId = project.id;
    const sources = [...project.sources];
    const isDemo = project.isDemo;
    const attemptedAt = new Date().toISOString();
    setNotice(null);
    setAnalysisProgress(initialAnalysisProgress(sources.length));
    updateProject(projectId, (current) => ({
      ...current,
      analysis: { ...current.analysis, status: 'running', error: null, lastAttemptAt: attemptedAt },
    }));
    try {
      const result = isDemo
        ? createStaticVoIPAnalyzeResult(sources)
        : await analyzer.analyze(sources, (progress) => setAnalysisProgress(progress));
      if (!isDemo) {
        setAnalysisProgress((current) => ({
          ...(current ?? initialAnalysisProgress(sources.length)),
          phase: 'saving',
          calls: result.signalling.sip.calls.length,
          flows: result.media.rtpFlows.length + result.media.rtcpFlows.length,
        }));
        try {
          await saveAnalysisResult(projectId, result);
          setIndexedDbFailed(false);
        } catch {
          setIndexedDbFailed(true);
          throw new Error(t('analysis.resultStorageFailed'));
        }
      }
      const now = new Date().toISOString();
      updateProject(projectId, (current) => {
        const sourcesUnchanged = current.sources.length === sources.length
          && current.sources.every((source, index) => source.id === sources[index].id);
        return {
          ...current,
          updatedAt: now,
          analysis: {
            status: 'succeeded',
            lastAnalyzedAt: now,
            lastAttemptAt: attemptedAt,
            isStale: !sourcesUnchanged,
            error: null,
            result,
            resultRef: isDemo ? undefined : 'indexeddb',
          },
        };
      });
      const message = isDemo ? t('notifications.demoRefreshed') : t('notifications.analysisReady');
      setNotice({ type: 'success', message });
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      if (error instanceof FileContentUnavailableError) {
        message = t('analysis.fileContentUnavailable', { name: error.sourceName });
      } else if (error instanceof CaptureParseError) {
        if (error.code === 'unsupported-capture-format') message = t('analysis.unsupportedCapture', { name: error.sourceName });
        else if (error.code === 'invalid-capture-header') message = t('analysis.invalidCapture', { name: error.sourceName, reason: error.message });
        else message = t('analysis.captureReadFailed', { name: error.sourceName, reason: error.message });
      }
      updateProject(projectId, (current) => ({
        ...current,
        analysis: {
          ...current.analysis,
          status: 'failed',
          error: message,
          lastAttemptAt: attemptedAt,
        },
      }));
      setNotice({ type: 'warning', message: t('notifications.analysisFailed') });
    } finally {
      setAnalysisProgress(null);
    }
  }

  function saveMediaBindings(projectId: string, flowKey: string, ssrc: string, bindings: MediaBinding[]): void {
    updateProject(projectId, (current) => ({
      ...current,
      updatedAt: new Date().toISOString(),
      mediaBindings: [
        ...(current.mediaBindings ?? []).filter((binding) => binding.flowKey !== flowKey || binding.ssrc !== ssrc
          || (binding.segmentId ?? 'full') !== (bindings[0]?.segmentId ?? 'full')),
        ...bindings,
      ],
    }));
  }

  return (
    <Box className="app">
      {project ? (
        <Workspace
          project={project}
          selection={selection ?? { section: 'sources', itemId: null }}
          storageError={storageError}
          onAnalyze={analyzeProject}
          onClose={closeProject}
          onSelect={selectNode}
          onAddFiles={() => fileInputRef.current?.click()}
          onDeleteFile={(sourceId) => {
            const source = project.sources.find((item) => item.id === sourceId);
            if (source) setDeleteTarget({ kind: 'file', projectId: project.id, sourceId, name: source.name });
          }}
          onSaveMediaBindings={(flowKey, ssrc, bindings) => saveMediaBindings(project.id, flowKey, ssrc, bindings)}
        />
      ) : (
        <ProjectLauncher
          projects={workspace.projects}
          projectName={projectName}
          storageError={storageError}
          onProjectNameChange={setProjectName}
          onCreate={handleCreateProject}
          onOpen={openProject}
          onDelete={(projectId) => {
            const item = workspace.projects.find((candidate) => candidate.id === projectId);
            if (item) setDeleteTarget({ kind: 'project', projectId, name: item.name });
          }}
        />
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".pcap,.pcapng,.cap"
        multiple
        onChange={handleFiles}
        aria-label={t('common.selectFiles')}
        style={{ display: 'none' }}
      />

      <Dialog open={deleteTarget !== null} onClose={() => setDeleteTarget(null)} data-testid="delete-confirmation">
        <DialogTitle>{t(deleteTarget?.kind === 'project' ? 'launcher.deleteProject' : 'sources.deleteFile')}</DialogTitle>
        <DialogContent>
          <Typography>{deleteTarget && t(deleteTarget.kind === 'project' ? 'launcher.deleteProjectConfirm' : 'sources.deleteFileConfirm', { name: deleteTarget.name })}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>{t('common.cancel')}</Button>
          <Button color="error" variant="contained" startIcon={<DeleteOutlineIcon />} onClick={confirmDeletion} data-testid="confirm-delete">{t('common.delete')}</Button>
        </DialogActions>
      </Dialog>

      <AnalysisProgressDialog progress={analysisProgress} />

      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={4500}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          severity={notice?.type ?? 'info'}
          variant="filled"
          icon={notice?.type === 'success' ? <CheckIcon /> : <InfoIcon />}
          action={
            <IconButton color="inherit" size="small" onClick={() => setNotice(null)} aria-label={t('common.closeNotice')}>
              <CloseIcon fontSize="small" />
            </IconButton>
          }
        >
          {notice?.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

function AnalysisProgressDialog({ progress }: { progress: AnalysisProgress | null }) {
  const { t } = useTranslation();
  if (!progress) return null;
  const phaseLabel = (() => {
    switch (progress.phase) {
      case 'reading': return t('progress.phaseReading');
      case 'decoding': return t('progress.phaseDecoding');
      case 'signalling': return t('progress.phaseSignalling');
      case 'media': return t('progress.phaseMedia');
      case 'saving': return t('progress.phaseSaving');
      case 'complete': return t('progress.phaseComplete');
    }
  })();
  const progressValue = progress.phase === 'reading'
    ? progress.filesTotal > 0 ? progress.filesCompleted / progress.filesTotal * 100 : 0
    : progress.phase === 'decoding'
      ? progress.packetsTotal !== null && progress.packetsTotal > 0 ? progress.packetsProcessed / progress.packetsTotal * 100 : 0
      : progress.phase === 'complete' || progress.phase === 'saving' ? 100 : null;
  const locale = localeTagFor(i18n.resolvedLanguage ?? i18n.language);
  const number = (value: number) => value.toLocaleString(locale);

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={() => undefined}
      aria-labelledby="analysis-progress-title"
      aria-describedby="analysis-progress-description"
      aria-busy="true"
    >
      <DialogTitle id="analysis-progress-title">{t('progress.title')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.2} sx={{ py: 1 }}>
          <Typography id="analysis-progress-description" component="p">{t('progress.blockingDescription')}</Typography>
          <Typography component="strong">{phaseLabel}</Typography>
          <LinearProgress
            variant={progressValue === null ? 'indeterminate' : 'determinate'}
            value={progressValue ?? undefined}
            aria-label={t('progress.title')}
          />
          <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5, m: 0 }}>
            <Box><Typography component="dt">{t('progress.filesCompleted')}</Typography><Typography component="dd" sx={{ m: 0 }}>{number(progress.filesCompleted)} / {number(progress.filesTotal)}</Typography></Box>
            <Box><Typography component="dt">{t('progress.packetsRead')}</Typography><Typography component="dd" sx={{ m: 0 }}>{number(progress.packetsRead)}</Typography></Box>
            <Box><Typography component="dt">{t('progress.packetsProcessed')}</Typography><Typography component="dd" sx={{ m: 0 }}>{number(progress.packetsProcessed)}{progress.packetsTotal !== null ? ` / ${number(progress.packetsTotal)}` : ''}</Typography></Box>
            <Box><Typography component="dt">{t('progress.results')}</Typography><Typography component="dd" sx={{ m: 0 }}>{t('progress.resultCounts', { calls: progress.calls, flows: progress.flows })}</Typography></Box>
          </Box>
          {progress.currentSourceName && <Typography component="small">{t('progress.currentFile', { name: progress.currentSourceName })}</Typography>}
        </Stack>
      </DialogContent>
    </Dialog>
  );
}

function Brand() {
  const { t } = useTranslation();
  return (
    <Box className="brand">
      <Box className="brand-mark"><ShowChartIcon fontSize="small" /></Box>
      <Box>
        <Typography component="strong">{t('app.title')}</Typography>
        <Typography component="small">{t('app.subtitle')}</Typography>
      </Box>
    </Box>
  );
}

interface ProjectLauncherProps {
  projects: Project[];
  projectName: string;
  storageError: string;
  onProjectNameChange: (value: string) => void;
  onCreate: (event: FormEvent<HTMLFormElement>) => void;
  onOpen: (projectId: string) => void;
  onDelete: (projectId: string) => void;
}

function ProjectLauncher({ projects, projectName, storageError, onProjectNameChange, onCreate, onOpen, onDelete }: ProjectLauncherProps) {
  const { t } = useTranslation();
  return (
    <Box className="launcher">
      <AppBar position="static" color="inherit" elevation={0} className="launcher-header">
        <Toolbar disableGutters>
          <Brand />
          <Box sx={{ flexGrow: 1 }} />
          <Chip icon={<ComputerIcon />} label={t('launcher.localWorkspace')} variant="outlined" size="small" />
          <LanguageSwitcher />
          <ColorModeToggle />
        </Toolbar>
      </AppBar>
      <Container component="main" maxWidth="xl" className="launcher-main">
        <Box component="section" className="launcher-intro">
          <Typography className="section-kicker">{t('launcher.kicker')}</Typography>
          <Typography component="h1">{t('launcher.heroLine1')}<br />{t('launcher.heroLine2')}</Typography>
          <Typography component="p">{t('launcher.description')}</Typography>
          <Box component="form" className="create-project" onSubmit={onCreate}>
            <Stack direction="row" spacing={1.2} className="create-project-row">
              <TextField
                id="project-name"
                label={t('launcher.projectName')}
                value={projectName}
                onChange={(event) => onProjectNameChange(event.target.value)}
                placeholder={t('launcher.projectPlaceholder')}
                autoComplete="off"
                size="small"
                fullWidth
              />
              <Button variant="contained" type="submit" startIcon={<AddIcon />}>{t('common.create')}</Button>
            </Stack>
          </Box>
          <Box className="storage-note"><InfoIcon fontSize="small" />{t('launcher.storageNote')}</Box>
        </Box>

        <Box component="section" className="project-list" aria-labelledby="project-list-title">
          <Box className="section-heading">
            <Box>
              <Typography className="section-kicker">SAVED LOCALLY</Typography>
              <Typography component="h2" id="project-list-title">{t('launcher.recentProjects')}</Typography>
            </Box>
            <Chip label={projects.length} size="small" />
          </Box>
          {storageError && <Alert severity="error" sx={{ mb: 2 }}>{storageError}</Alert>}
          <Box className="project-list-rows">
            {projects.map((item) => (
              <Box className="project-row-shell" key={item.id}>
                <Button className="project-row" color="inherit" type="button" onClick={() => onOpen(item.id)}>
                  <Box className="project-row-icon"><FolderIcon fontSize="small" /></Box>
                  <Box className="project-row-copy">
                    <Box className="project-row-title">
                      {item.name}
                      {(item.isDemo || item.analysis.result?.synthetic) && <Chip className="demo-badge" label={t('common.demo')} size="small" />}
                    </Box>
                    <Typography component="span">
                      {`${t('counts.sources', { count: item.sources.length })} · ${t('counts.calls', { count: projectCalls(item).length })} · ${t('counts.flows', { count: projectMediaFlowCount(item) })}`}
                    </Typography>
                    <Typography component="small">{t('launcher.updatedAt', { date: formatDate(item.updatedAt) })}</Typography>
                  </Box>
                  <ArrowForwardIcon fontSize="small" />
                </Button>
                <IconButton
                  className="project-delete"
                  size="small"
                  disabled={item.analysis.status === 'running'}
                  onClick={() => onDelete(item.id)}
                  aria-label={t('launcher.deleteProjectNamed', { name: item.name })}
                  title={t('common.delete')}
                  data-testid={`delete-project-${item.id}`}
                >
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              </Box>
            ))}
          </Box>
        </Box>
      </Container>
    </Box>
  );
}

interface WorkspaceProps {
  project: Project;
  selection: WorkspaceSelection;
  storageError: string;
  onAnalyze: () => void;
  onClose: () => void;
  onSelect: SelectNode;
  onAddFiles: () => void;
  onDeleteFile: (sourceId: string) => void;
  onSaveMediaBindings: (flowKey: string, ssrc: string, bindings: MediaBinding[]) => void;
}

const DEFAULT_SIDEBAR_WIDTH = 272;
type NavNodeId = 'sources' | 'signaling' | 'sip' | 'media';

interface NavBranchProps {
  id: NavNodeId;
  label: string;
  count: number;
  icon: ReactNode;
  selected: boolean;
  expanded: boolean;
  level?: 0 | 1;
  className?: string;
  onToggle: () => void;
  onSelect: () => void;
}

function NavBranch({ id, label, count, icon, selected, expanded, level = 0, className = '', onToggle, onSelect, children }: PropsWithChildren<NavBranchProps>) {
  const { t } = useTranslation();
  const childrenId = `nav-${id}-children`;
  const toggleLabel = t(expanded ? 'workspace.collapseBranch' : 'workspace.expandBranch', { name: label });
  return (
    <Box className={`nav-branch ${className}`}>
      <Box className="nav-branch-row">
        <ListItemButton
          className={`nav-item nav-branch-button nav-level-${level}`}
          selected={selected}
          onClick={onSelect}
          data-testid={`nav-branch-${id}`}
        >
          {icon}<Typography component="span">{label}</Typography><Typography component="small">{count}</Typography>
        </ListItemButton>
        <IconButton
          className="nav-toggle"
          size="small"
          type="button"
          aria-label={toggleLabel}
          aria-expanded={expanded}
          aria-controls={childrenId}
          title={toggleLabel}
          data-testid={`nav-toggle-${id}`}
          onClick={onToggle}
        >
          <ChevronRightIcon />
        </IconButton>
      </Box>
      <Collapse id={childrenId} in={expanded} timeout={160} unmountOnExit data-testid={`nav-children-${id}`}>
        <Box className="nav-branch-children">{children}</Box>
      </Collapse>
    </Box>
  );
}

function Workspace({ project, selection, storageError, onAnalyze, onClose, onSelect, onAddFiles, onDeleteFile, onSaveMediaBindings }: WorkspaceProps) {
  const { t } = useTranslation();
  const selectedCall = projectCalls(project).find((call) => call.id === selection.itemId);
  const selectedFlow = isRtcpSelectionId(selection.itemId) ? undefined : projectFlows(project).find((flow) => fiveTupleKey(flow.fiveTuple) === selection.itemId);
  const selectedRtcpFlow = projectStandaloneRtcpFlows(project).find((flow) => rtcpSelectionId(flow) === selection.itemId);
  const manualBindings = restoreManualBindings(project.mediaBindings ?? [], projectFlows(project), projectInputSnapshot(project), project.analysis.result?.media.bindings ?? []);
  const analysisError = project.analysis.error;
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [isSidebarResizing, setIsSidebarResizing] = useState(false);
  const [expandedNavNodes, setExpandedNavNodes] = useState<Record<NavNodeId, boolean>>({
    sources: true,
    signaling: true,
    sip: true,
    media: true,
  });
  const sidebarResize = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  function toggleNavNode(id: NavNodeId): void {
    setExpandedNavNodes((current) => ({ ...current, [id]: !current[id] }));
  }

  function startSidebarResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sidebarResize.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebarWidth };
    setIsSidebarResizing(true);
  }

  function resizeSidebar(event: ReactPointerEvent<HTMLDivElement>): void {
    const resize = sidebarResize.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    setSidebarWidth(Math.max(0, Math.round(resize.startWidth + event.clientX - resize.startX)));
  }

  function stopSidebarResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (sidebarResize.current?.pointerId !== event.pointerId) return;
    sidebarResize.current = null;
    setIsSidebarResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function resizeSidebarWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 32 : 8;
    setSidebarWidth((current) => Math.max(0, current + (event.key === 'ArrowRight' ? step : -step)));
  }

  return (
    <Box
      className={`workspace ${isSidebarResizing ? 'is-resizing-sidebar' : ''}`}
      style={{ gridTemplateColumns: `${sidebarWidth}px minmax(0, 1fr)` }}
    >
      <Box component="aside" className="sidebar">
        <Box className="sidebar-brand"><Brand /></Box>
        <Box className="sidebar-project">
          <Typography component="span">{t('workspace.currentProject')}</Typography>
          <Typography component="strong">{project.name}</Typography>
          {(project.isDemo || project.analysis.result?.synthetic) && <Chip className="demo-badge" label={t('workspace.demoData')} size="small" />}
        </Box>

        <Box component="nav" className="project-nav" aria-label={t('workspace.projectDirectory')}>
          <Typography className="nav-label">{t('workspace.projectDirectory')}</Typography>
          <List disablePadding>
            <NavBranch
              id="sources"
              label={t('workspace.dataSources')}
              count={project.sources.length}
              icon={<StorageIcon fontSize="small" />}
              selected={selection.section === 'sources' && selection.itemId !== 'files'}
              expanded={expandedNavNodes.sources}
              onToggle={() => toggleNavNode('sources')}
              onSelect={() => onSelect('sources')}
            >
              <ListItemButton
                className="nav-item nav-level-1"
                selected={selection.section === 'sources' && selection.itemId === 'files'}
                onClick={() => onSelect('sources', 'files')}
                data-testid="nav-files"
              >
                <InsertDriveFileIcon fontSize="small" /><Typography component="span">{t('workspace.files')}</Typography><Typography component="small">{project.sources.length}</Typography>
              </ListItemButton>
            </NavBranch>

            <NavBranch
              id="signaling"
              label={t('workspace.signaling')}
              count={projectCalls(project).length + projectH323EventCount(project)}
              icon={<FolderOpenIcon fontSize="small" />}
              selected={selection.section === 'signaling'}
              expanded={expandedNavNodes.signaling}
              onToggle={() => toggleNavNode('signaling')}
              onSelect={() => onSelect('signaling')}
            >
              <NavBranch
                id="sip"
                level={1}
                label={t('workspace.sip')}
                count={projectCalls(project).length}
                icon={<PhoneIcon fontSize="small" />}
                selected={selection.section === 'sip' && !selectedCall}
                expanded={expandedNavNodes.sip}
                onToggle={() => toggleNavNode('sip')}
                onSelect={() => onSelect('sip')}
              >
                <List disablePadding>
                  {projectCalls(project).map((call) => (
                    <ListItemButton
                      dense
                      key={call.id}
                      className="tree-item nav-level-2"
                      selected={selection.section === 'sip' && selection.itemId === call.id}
                      onClick={() => onSelect('sip', call.id)}
                      title={call.callId}
                      data-testid="nav-sip-call"
                    >
                      <Typography component="span">{call.callId}</Typography><Typography component="small">{call.messages.length}</Typography>
                    </ListItemButton>
                  ))}
                </List>
              </NavBranch>
              <ListItemButton className="nav-item nav-level-1" selected={selection.section === 'h323'} onClick={() => onSelect('h323')} data-testid="nav-h323">
                <NetworkCheckIcon fontSize="small" /><Typography component="span">{t('workspace.h323')}</Typography><Typography component="small">{projectH323EventCount(project)}</Typography>
              </ListItemButton>
            </NavBranch>

            <NavBranch
              id="media"
              className="nav-section"
              label={t('workspace.media')}
              count={projectMediaFlowCount(project)}
              icon={<GraphicEqIcon fontSize="small" />}
              selected={selection.section === 'media' && !selectedFlow && !selectedRtcpFlow}
              expanded={expandedNavNodes.media}
              onToggle={() => toggleNavNode('media')}
              onSelect={() => onSelect('media')}
            >
              <List disablePadding>
                {projectFlows(project).map((flow) => {
                  const key = fiveTupleKey(flow.fiveTuple);
                  return (
                    <ListItemButton
                      dense
                      key={key}
                      className="tree-item nav-level-2"
                      selected={selection.section === 'media' && selection.itemId === key}
                      onClick={() => onSelect('media', key)}
                      title={`RTP · ${tupleText(flow.fiveTuple)}`}
                      data-testid="nav-media-flow"
                      data-media-protocol="RTP"
                    >
                      <RadioIcon sx={{ fontSize: 13 }} />
                      <Typography component="span">
                        RTP · {endpoint(flow.fiveTuple.sourceAddress, flow.fiveTuple.sourcePort)} → {endpoint(flow.fiveTuple.destinationAddress, flow.fiveTuple.destinationPort)}
                      </Typography>
                      <ChevronRightIcon sx={{ fontSize: 12 }} />
                    </ListItemButton>
                  );
                })}
                {projectStandaloneRtcpFlows(project).map((flow) => {
                  const key = rtcpSelectionId(flow);
                  return (
                    <ListItemButton
                      dense
                      key={key}
                      className="tree-item nav-level-2"
                      selected={selection.section === 'media' && selection.itemId === key}
                      onClick={() => onSelect('media', key)}
                      title={`RTCP · ${tupleText(flow.fiveTuple)}`}
                      data-testid="nav-media-flow"
                      data-media-protocol="RTCP"
                    >
                      <NetworkCheckIcon sx={{ fontSize: 13 }} />
                      <Typography component="span">
                        RTCP · {endpoint(flow.fiveTuple.sourceAddress, flow.fiveTuple.sourcePort)} → {endpoint(flow.fiveTuple.destinationAddress, flow.fiveTuple.destinationPort)}
                      </Typography>
                      <ChevronRightIcon sx={{ fontSize: 12 }} />
                    </ListItemButton>
                  );
                })}
              </List>
            </NavBranch>
          </List>
        </Box>

        <Box className="sidebar-footer">
          <Box className={`storage-dot ${storageError ? 'has-error' : ''}`} />
          {storageError ? t('workspace.storageUnavailable') : t('workspace.storageSaved')}
        </Box>
        <Box
          className={`sidebar-resizer ${isSidebarResizing ? 'is-active' : ''}`}
          role="separator"
          aria-label={t('workspace.resizeSidebar')}
          aria-orientation="vertical"
          aria-valuenow={sidebarWidth}
          title={t('workspace.resizeSidebar')}
          tabIndex={0}
          data-testid="sidebar-resizer"
          onPointerDown={startSidebarResize}
          onPointerMove={resizeSidebar}
          onPointerUp={stopSidebarResize}
          onPointerCancel={stopSidebarResize}
          onLostPointerCapture={stopSidebarResize}
          onKeyDown={resizeSidebarWithKeyboard}
        />
      </Box>

      <Box component="section" className="workspace-main">
        <AppBar position="static" color="inherit" elevation={0} className="workspace-header">
          <Toolbar disableGutters>
            <Box className="workspace-header-title">
              <Typography component="span">{t('workspace.projectWorkspace')}</Typography>
              <Typography component="strong">{project.name}</Typography>
            </Box>
            <Box sx={{ flexGrow: 1 }} />
            <LanguageSwitcher />
            <ColorModeToggle />
            <Stack direction="row" spacing={1.2} className="workspace-actions">
              <Button
                className="button-primary"
                variant="contained"
                onClick={onAnalyze}
                disabled={project.sources.length === 0 || project.analysis.status === 'running'}
                title={project.sources.length === 0 ? t('workspace.addSourceFirst') : t('workspace.analyzeProject')}
                startIcon={<PlayArrowIcon />}
              >
                {project.analysis.status === 'running' ? t('common.analyzing') : t('common.analyze')}
              </Button>
              <Button className="button-secondary" variant="outlined" color="inherit" onClick={onClose} startIcon={<CloseIcon />}>{t('common.close')}</Button>
            </Stack>
          </Toolbar>
        </AppBar>

        <Box className="analysis-bar">
          <Typography component="span"><StorageIcon />{t('counts.files', { count: project.sources.length })}</Typography>
          <Typography component="span"><ScheduleIcon />{project.analysis.lastAnalyzedAt ? t('workspace.analyzedAt', { date: formatDate(project.analysis.lastAnalyzedAt) }) : t('workspace.notAnalyzed')}</Typography>
          {project.analysis.isStale && <Chip className="stale-badge" label={t('workspace.stale')} size="small" />}
          {(project.isDemo || project.analysis.result?.synthetic) && <Typography className="demo-inline">{t('workspace.demoOnly')}</Typography>}
        </Box>

        <Box component="main" className="workspace-content">
          {analysisError && <Alert className="analysis-alert" severity="warning" icon={<ErrorOutlineIcon />}>{analysisError}</Alert>}
          <AnalysisDiagnostics project={project} />
          {selection.section === 'sources' && <SourcesView project={project} onAddFiles={onAddFiles} onDeleteFile={onDeleteFile} />}
          {selection.section === 'signaling' && <SignalingOverview project={project} onSelect={onSelect} />}
          {selection.section === 'sip' && (
            selectedCall ? <SipCallDetail call={selectedCall} sources={project.sources} onReattachFiles={onAddFiles} onBack={() => onSelect('sip')} /> : <SipOverview calls={projectCalls(project)} onSelect={(id) => onSelect('sip', id)} />
          )}
          {selection.section === 'h323' && (
            <H323Overview
              result={project.analysis.result}
              sources={project.sources}
              selectedEventId={selection.itemId}
              onSelectEvent={(id) => onSelect('h323', id)}
              onReattachFiles={onAddFiles}
            />
          )}
          {selection.section === 'media' && (
            selectedRtcpFlow ? (
              <RtcpDetail
                flow={selectedRtcpFlow}
                events={project.analysis.result?.media.packetEvents ?? []}
                sources={project.sources}
                incomplete={project.analysis.result?.coverage.mediaPacketEventsComplete === false}
                onReattachFiles={onAddFiles}
                onBack={() => onSelect('media')}
              />
            ) : selectedFlow ? (
              <MediaDetail
                flow={selectedFlow}
                rtcpFlows={associatedRtcpFlows(selectedFlow, projectRtcpFlows(project))}
                events={project.analysis.result?.media.packetEvents ?? []}
                sources={project.sources}
                incomplete={project.analysis.result?.coverage.mediaPacketEventsComplete === false}
                onReattachFiles={onAddFiles}
                onBack={() => onSelect('media')}
              >
                {project.analysis.result && <MediaFlowWorkbench
                  projectId={project.id}
                  projectName={project.name}
                  result={project.analysis.result}
                  flow={selectedFlow}
                  sources={project.sources}
                  manualBindings={manualBindings}
                  onSaveBindings={onSaveMediaBindings}
                  onReattachFiles={onAddFiles}
                />}
              </MediaDetail>
            ) : <MediaOverview flows={projectFlows(project)} rtcpFlows={projectStandaloneRtcpFlows(project)} onSelect={(id) => onSelect('media', id)} />
          )}
        </Box>
      </Box>
    </Box>
  );
}

function SignalingOverview({ project, onSelect }: { project: Project; onSelect: SelectNode }) {
  const { t } = useTranslation();
  const calls = projectCalls(project);
  const h323EventCount = projectH323EventCount(project);
  return (
    <Box className="view" data-testid="signaling-overview">
      <ViewHeader
        kicker="SIGNALING"
        title={t('workspace.signalingSummaryTitle')}
        description={t('workspace.signalingSummaryDescription')}
      />
      <Paper variant="outlined" className="entity-list">
        <List disablePadding>
          <ListItemButton className="entity-row" onClick={() => onSelect('sip')} data-testid="signaling-open-sip">
            <Box className="entity-icon"><PhoneIcon fontSize="small" /></Box>
            <Box className="entity-main">
              <Typography component="strong">{t('sip.title')}</Typography>
              <Typography component="span">{t('sip.description')}</Typography>
            </Box>
            <Box className="entity-meta"><Typography component="strong">{calls.length}</Typography><Typography component="small">{t('workspace.signalingCalls')}</Typography></Box>
            <ChevronRightIcon fontSize="small" />
          </ListItemButton>
          <ListItemButton className="entity-row" onClick={() => onSelect('h323')} data-testid="signaling-open-h323">
            <Box className="entity-icon"><NetworkCheckIcon fontSize="small" /></Box>
            <Box className="entity-main">
              <Typography component="strong">{t('h323.title')}</Typography>
              <Typography component="span">{t('h323.description')}</Typography>
            </Box>
            <Box className="entity-meta"><Typography component="strong">{h323EventCount}</Typography><Typography component="small">{t('workspace.signalingEvents')}</Typography></Box>
            <ChevronRightIcon fontSize="small" />
          </ListItemButton>
        </List>
      </Paper>
    </Box>
  );
}

function AnalysisDiagnostics({ project }: { project: Project }) {
  const { t } = useTranslation();
  const diagnostics = project.analysis.result?.diagnostics ?? [];
  const lastLoggedDiagnostics = useRef<AnalysisDiagnostic[] | null>(null);

  useEffect(() => {
    if (diagnostics.length === 0 || lastLoggedDiagnostics.current === diagnostics) return;
    lastLoggedDiagnostics.current = diagnostics;

    function localize(diagnostic: AnalysisDiagnostic): string {
      switch (diagnostic.code) {
        case 'capture.truncated': return t('diagnostics.captureTruncated');
        case 'capture.invalid': return t('diagnostics.captureInvalid');
        case 'capture.unsupported': return t('diagnostics.captureUnsupported');
        case 'packet.unsupportedLink': return t('diagnostics.unsupportedLink');
        case 'packet.unsupportedNetwork': return t('diagnostics.unsupportedNetwork');
        case 'packet.unsupportedTransport': return t('diagnostics.unsupportedTransport');
        case 'packet.truncated': return t('diagnostics.packetTruncated');
        case 'packet.invalid': return t('diagnostics.packetInvalid');
        case 'packet.fragmented': return t('diagnostics.packetFragmented');
        case 'sip.invalid': return t('diagnostics.sipInvalid');
        case 'sip.missingCallId': return t('diagnostics.sipMissingCallId');
        case 'sip.invalidContentLength': return t('diagnostics.sipInvalidContentLength');
        case 'sip.truncatedBody': return t('diagnostics.sipTruncatedBody');
        case 'sip.trailingData': return t('diagnostics.sipTrailingData');
        case 'rtp.invalid': return t('diagnostics.rtpInvalid');
        case 'rtp.lowConfidence': return t('diagnostics.rtpLowConfidence');
        case 'tcp.gap': return t('diagnostics.tcpGap');
        case 'tcp.incompleteMessage': return t('diagnostics.tcpIncompleteMessage');
        case 'tcp.overlapConflict': return t('diagnostics.tcpOverlapConflict');
        case 'tcp.streamTooLarge': return t('diagnostics.tcpStreamTooLarge');
        case 'h323.ras.invalid': return t('diagnostics.h323RasInvalid');
        case 'h323.h225.tpktIncomplete': return t('diagnostics.h323H225TpktIncomplete');
        case 'h323.h225.tpktInvalid': return t('diagnostics.h323H225TpktInvalid');
        case 'h323.h225.invalid': return t('diagnostics.h323H225Invalid');
        case 'h323.h245.tpktIncomplete': return t('diagnostics.h323H245TpktIncomplete');
        case 'h323.h245.tpktInvalid': return t('diagnostics.h323H245TpktInvalid');
        case 'h323.h245.invalid': return t('diagnostics.h323H245Invalid');
        case 'h323.h245.tunnelInvalid': return t('diagnostics.h323H245TunnelInvalid');
        case 'h323.eventsTooLarge': return t('diagnostics.h323EventsTooLarge');
        case 'media.eventsTooLarge': return t('diagnostics.mediaEventsTooLarge');
        case 'rtcp.truncated': return t('diagnostics.rtcpTruncated');
        case 'rtcp.invalidType': return t('diagnostics.rtcpInvalidType');
        case 'rtcp.invalidLength': return t('diagnostics.rtcpInvalidLength');
        case 'diagnostics.overflow': return t('diagnostics.overflow');
        default: return diagnostic.message;
      }
    }

    console.groupCollapsed(t('analysis.diagnosticsTitle', { count: diagnostics.length }));
    for (const diagnostic of diagnostics) {
      const sourceName = project.sources.find((source) => source.id === diagnostic.sourceId)?.name ?? diagnostic.sourceId;
      const context = [
        sourceName,
        diagnostic.packetIndex === undefined ? null : t('analysis.packetNumber', { number: diagnostic.packetIndex + 1 }),
        diagnostic.byteOffset === undefined ? null : t('analysis.byteOffset', { offset: diagnostic.byteOffset }),
      ].filter(Boolean).join(' · ');
      const output = `[${diagnostic.code}] ${localize(diagnostic)}\n${context}`;
      if (diagnostic.severity === 'error') console.error(output, diagnostic);
      else if (diagnostic.severity === 'warning') console.warn(output, diagnostic);
      else console.info(output, diagnostic);
    }
    console.groupEnd();
  }, [diagnostics, project.sources, t]);

  return null;
}

interface ViewHeaderProps {
  kicker: string;
  title: string;
  description?: string;
  count?: number;
}

function ViewHeader({ kicker, title, description, count, children }: PropsWithChildren<ViewHeaderProps>) {
  return (
    <Box className="view-header">
      <Box>
        <Typography className="section-kicker">{kicker}</Typography>
        <Box className="view-title-row"><Typography component="h1">{title}</Typography>{count !== undefined && <Chip label={count} size="small" />}</Box>
        {description && <Typography component="p">{description}</Typography>}
      </Box>
      {children}
    </Box>
  );
}

interface SourcesViewProps {
  project: Project;
  onAddFiles: () => void;
  onDeleteFile: (sourceId: string) => void;
}

function SourcesView({ project, onAddFiles, onDeleteFile }: SourcesViewProps) {
  const { t } = useTranslation();
  const totalBytes = project.sources.reduce((sum, source) => sum + source.size, 0);
  const lastAnalyzedAt = project.analysis.lastAnalyzedAt;
  return (
    <Box className="view">
      <ViewHeader kicker="DATA SOURCES" title={t('sources.title')} description={t('sources.description')} count={project.sources.length}>
        {project.sources.length > 0 && <Button variant="contained" onClick={onAddFiles} startIcon={<UploadFileIcon />}>{t('common.addFiles')}</Button>}
      </ViewHeader>

      {project.sources.length === 0 ? (
        <EmptyAnalysis type="sources" onAddFiles={onAddFiles} />
      ) : (
        <>
          <Paper variant="outlined" className="source-summary">
            <Typography component="span"><strong>{project.sources.length}</strong> {t('workspace.files')}</Typography>
            <Typography component="span"><strong>{formatBytes(totalBytes)}</strong> {t('sources.totalSize')}</Typography>
            <Typography component="span">{t('counts.results', { count: projectCalls(project).length + projectMediaFlowCount(project) })}</Typography>
          </Paper>
          <TableContainer component={Paper} variant="outlined" className="table-shell">
            <Table>
              <TableHead><TableRow><TableCell>{t('sources.fileName')}</TableCell><TableCell>{t('sources.size')}</TableCell><TableCell>{t('sources.modifiedAt')}</TableCell><TableCell>{t('sources.contentState')}</TableCell><TableCell align="right">{t('common.actions')}</TableCell></TableRow></TableHead>
              <TableBody>
                {project.sources.map((source) => {
                  const isAnalyzed = Boolean(
                    project.analysis.status === 'succeeded'
                    && lastAnalyzedAt
                    && project.analysis.result?.sourceIds.includes(source.id)
                    && new Date(source.addedAt).getTime() <= new Date(lastAnalyzedAt).getTime(),
                  );
                  return (
                    <TableRow key={source.id}>
                      <TableCell><Box className="file-name"><InsertDriveFileIcon fontSize="small" /><Box><Typography component="span">{source.name}</Typography><Typography component="small">{t('sources.localFile')}</Typography></Box></Box></TableCell>
                      <TableCell className="mono">{formatBytes(source.size)}</TableCell>
                      <TableCell>{formatDate(source.lastModified)}</TableCell>
                      <TableCell>
                        {isAnalyzed ? (
                          <Chip className="content-status analyzed" icon={<CheckIcon />} label={t('sources.analyzed')} size="small" color="success" variant="outlined" />
                        ) : (
                          <Chip className="content-status not-analyzed" icon={<InfoIcon />} label={t('sources.notAnalyzed')} size="small" variant="outlined" />
                        )}
                      </TableCell>
                      <TableCell align="right">
                        <IconButton
                          size="small"
                          disabled={project.analysis.status === 'running'}
                          onClick={() => onDeleteFile(source.id)}
                          aria-label={t('sources.deleteFileNamed', { name: source.name })}
                          title={t('common.delete')}
                          data-testid={`delete-file-${source.id}`}
                        >
                          <DeleteOutlineIcon fontSize="small" />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
          <Typography className="view-footnote"><InfoIcon />{t('sources.footnote')}</Typography>
        </>
      )}
    </Box>
  );
}

function SipOverview({ calls, onSelect }: { calls: SipCall[]; onSelect: (id: string) => void }) {
  const { t } = useTranslation();
  return (
    <Box className="view">
      <ViewHeader kicker="SIGNALING / SIP" title={t('sip.title')} description={t('sip.description')} count={calls.length} />
      {calls.length === 0 ? <EmptyAnalysis type="sip" /> : (
        <Paper variant="outlined" className="entity-list">
          <List disablePadding>
            {calls.map((call) => (
              <ListItemButton className="entity-row" key={call.id} onClick={() => onSelect(call.id)}>
                <Box className="entity-icon"><PhoneIcon fontSize="small" /></Box>
                <Box className="entity-main"><Typography className="mono" component="strong">{call.callId}</Typography><Typography component="span">{call.from} → {call.to}</Typography></Box>
                <Box className="entity-meta"><Typography component="strong">{t('counts.messages', { count: call.messages.length })}</Typography></Box>
                <ChevronRightIcon fontSize="small" />
              </ListItemButton>
            ))}
          </List>
        </Paper>
      )}
    </Box>
  );
}

function SipCallDetail({ call, sources, onReattachFiles, onBack }: { call: SipCall; sources: FileDataSource[]; onReattachFiles: () => void; onBack: () => void }) {
  const { t } = useTranslation();
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(call.messages[0]?.id ?? null);
  const [packetMessage, setPacketMessage] = useState<SignallingMessage | null>(null);
  useEffect(() => {
    setSelectedMessageId(call.messages[0]?.id ?? null);
    setPacketMessage(null);
  }, [call.id, call.messages]);
  const message = call.messages.find((item) => item.id === selectedMessageId) ?? call.messages[0];

  return (
    <Box className="view detail-view">
      <Button className="back-button" color="inherit" onClick={onBack} startIcon={<ArrowBackIcon />}>{t('sip.title')}</Button>
      <Box className="detail-heading">
        <Typography className="section-kicker">SIP CALL</Typography>
        <Typography className="mono" component="h1">{call.callId}</Typography>
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.8 }} className="detail-badges"><Chip label={call.transport} size="small" /><Chip label={t('counts.messages', { count: call.messages.length })} size="small" /><Chip label={t('sip.groupedByCallId')} size="small" /></Stack>
      </Box>
      <Paper variant="outlined" component="dl" className="call-summary">
        <Box><Typography component="dt">{t('sip.caller')}</Typography><Typography component="dd">{call.from}</Typography></Box>
        <Box><Typography component="dt">{t('sip.callee')}</Typography><Typography component="dd">{call.to}</Typography></Box>
        <Box><Typography component="dt">{t('sip.startedAt')}</Typography><Typography component="dd">{formatDate(call.startedAt)}</Typography></Box>
      </Paper>

      <Box className="message-workbench">
        <Paper variant="outlined" className="message-list" aria-label={t('sip.messageSequence')}>
          <Box className="panel-heading"><Typography component="span">{t('sip.messageSequence')}</Typography><Typography component="small">{call.messages.length}</Typography></Box>
          <List disablePadding>
            {call.messages.map((item) => (
              <ListItemButton key={item.id} className="message-row" selected={message?.id === item.id} onClick={() => setSelectedMessageId(item.id)}>
                <Box className={`message-kind kind-${item.kind}`} />
                <Box className="message-row-main"><Typography component="strong">{item.method}</Typography><Typography component="small">{item.time}</Typography></Box>
                <Typography className="message-sequence" component="span">#{item.sequence}</Typography>
              </ListItemButton>
            ))}
          </List>
        </Paper>

        {message && (
          <Paper variant="outlined" className="message-detail" aria-label={t('sip.structuredMessage')}>
            <Box className="panel-heading">
              <Typography component="span"><DataObjectIcon />{t('sip.structuredMessage')}</Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Chip className={`method-badge kind-bg-${message.kind}`} label={message.method} size="small" />
                {message.evidence && <Button size="small" startIcon={<DataObjectIcon />} onClick={() => setPacketMessage(message)} data-testid="sip-open-packet">{t('packetViewer.openMessage')}</Button>}
              </Box>
            </Box>
            <Box className="message-detail-body">
              <Box component="section" className="network-section">
                <Typography component="h2"><NetworkCheckIcon />{t('sip.networkInfo')}</Typography>
                <Box className="network-flow">
                  <Typography component="span">{endpoint(message.transport.sourceAddress, message.transport.sourcePort)}</Typography>
                  <Typography className="network-arrow" component="span">{message.transport.protocol}<ArrowForwardIcon /></Typography>
                  <Typography component="span">{endpoint(message.transport.destinationAddress, message.transport.destinationPort)}</Typography>
                </Box>
                <Box className="message-context">
                  <Typography component="span" title={message.timestamp}>{t('sip.capturedAt', { time: message.time })}</Typography>
                  <Typography component="span">{t('sip.source', { source: message.sourceId })}</Typography>
                  {message.packetIndex !== undefined && <Typography component="span">{t('analysis.packetNumber', { number: message.packetIndex + 1 })}</Typography>}
                  {message.byteOffset !== undefined && <Typography component="span">{t('analysis.byteOffset', { offset: message.byteOffset })}</Typography>}
                  {message.packetReferences && <Typography component="span">{t('sip.tcpSegments', { count: message.packetReferences.length })}</Typography>}
                </Box>
              </Box>
              <Box component="section">
                <Typography component="h2">{t('sip.headers')}</Typography>
                <Box component="dl" className="header-list">
                  {Object.entries(message.headers).map(([key, value]) => (
                    <Box key={key}><Typography component="dt">{key}</Typography><Typography className="mono" component="dd">{value}</Typography></Box>
                  ))}
                </Box>
              </Box>
              {message.body && <Box component="section"><Typography component="h2">{t('sip.body')}</Typography><Box component="pre">{message.body}</Box></Box>}
            </Box>
          </Paper>
        )}
      </Box>
      <SignallingPacketDialog message={packetMessage} onClose={() => setPacketMessage(null)} sources={sources} onReattachFiles={onReattachFiles} />
    </Box>
  );
}

function MediaOverview({ flows, rtcpFlows, onSelect }: { flows: RtpFlow[]; rtcpFlows: RtcpFlow[]; onSelect: (id: string) => void }) {
  const { t } = useTranslation();
  const count = flows.length + rtcpFlows.length;
  return (
    <Box className="view">
      <ViewHeader kicker="MEDIA / RTP · RTCP" title={t('media.title')} description={t('media.description')} count={count} />
      {count === 0 ? <EmptyAnalysis type="media" /> : (
        <Paper variant="outlined" className="entity-list">
          <List disablePadding>
            {flows.map((flow) => (
              <ListItemButton className="entity-row" key={fiveTupleKey(flow.fiveTuple)} onClick={() => onSelect(fiveTupleKey(flow.fiveTuple))} data-testid="media-overview-rtp">
                <Box className="entity-icon media"><GraphicEqIcon fontSize="small" /></Box>
                <Box className="entity-main">
                  <Typography className="mono" component="strong">RTP · {tupleText(flow.fiveTuple)}</Typography>
                  <Typography component="span">
                    PT {flow.payloadTypes.join(', ')}
                    {flow.csrcs.length > 0 && ` · CSRC ${flow.csrcs.join(', ')}`}
                  </Typography>
                </Box>
                <Box className="entity-meta"><Typography component="strong">{flow.packetCount.toLocaleString()}</Typography><Typography component="small">{t('media.packets')}</Typography></Box>
                <ChevronRightIcon fontSize="small" />
              </ListItemButton>
            ))}
            {rtcpFlows.map((flow) => (
              <ListItemButton className="entity-row" key={rtcpSelectionId(flow)} onClick={() => onSelect(rtcpSelectionId(flow))} data-testid="media-overview-rtcp">
                <Box className="entity-icon media"><NetworkCheckIcon fontSize="small" /></Box>
                <Box className="entity-main">
                  <Typography className="mono" component="strong">RTCP · {tupleText(flow.fiveTuple)}</Typography>
                  <Typography component="span">{flow.packetTypes.join(', ')}{flow.ssrcs.length > 0 && ` · SSRC ${flow.ssrcs.join(', ')}`}</Typography>
                </Box>
                <Box className="entity-meta"><Typography component="strong">{flow.messageCount.toLocaleString()}</Typography><Typography component="small">{t('media.rtcpMessages')}</Typography></Box>
                <ChevronRightIcon fontSize="small" />
              </ListItemButton>
            ))}
          </List>
        </Paper>
      )}
    </Box>
  );
}

function FlowTuplePanel({ tuple }: { tuple: FiveTuple }) {
  const { t } = useTranslation();
  return (
    <Paper variant="outlined" className="tuple-panel">
      <Box className="panel-heading"><Typography component="span"><SettingsEthernetIcon />{t('media.fiveTuple')}</Typography><Chip className="method-badge" label={t('media.directedFlow')} size="small" /></Box>
      <Box component="dl" className="tuple-grid">
        <Box><Typography component="dt">{t('media.protocol')}</Typography><Typography component="dd">{tuple.protocol}</Typography></Box>
        <Box><Typography component="dt">{t('media.sourceAddress')}</Typography><Typography className="mono" component="dd">{tuple.sourceAddress}</Typography></Box>
        <Box><Typography component="dt">{t('media.sourcePort')}</Typography><Typography className="mono" component="dd">{tuple.sourcePort}</Typography></Box>
        <Box><Typography component="dt">{t('media.destinationAddress')}</Typography><Typography className="mono" component="dd">{tuple.destinationAddress}</Typography></Box>
        <Box><Typography component="dt">{t('media.destinationPort')}</Typography><Typography className="mono" component="dd">{tuple.destinationPort}</Typography></Box>
      </Box>
    </Paper>
  );
}

function MediaDetail({ flow, rtcpFlows, events, sources, incomplete, onReattachFiles, onBack, children }: PropsWithChildren<{
  flow: RtpFlow;
  rtcpFlows: RtcpFlow[];
  events: MediaPacketEvent[];
  sources: FileDataSource[];
  incomplete: boolean;
  onReattachFiles: () => void;
  onBack: () => void;
}>) {
  const { t } = useTranslation();
  const tuple = flow.fiveTuple;
  const csrcs = flow.csrcs ?? [];
  return (
    <Box className="view detail-view">
      <Button className="back-button" color="inherit" onClick={onBack} startIcon={<ArrowBackIcon />}>{t('media.title')}</Button>
      <Box className="detail-heading">
        <Typography className="section-kicker">RTP FLOW</Typography>
        <Typography component="h1">{t('media.detailTitle')}</Typography>
        <Typography className="mono flow-title" component="p">{tupleText(tuple)}</Typography>
      </Box>

      <Box component="dl" className="flow-metrics">
        <Paper variant="outlined"><Typography component="dt">{t('media.packetCount')}</Typography><Typography component="dd">{flow.packetCount.toLocaleString()}<Typography component="small">{t('media.packets')}</Typography></Typography></Paper>
        <Paper variant="outlined"><Typography component="dt">{t('media.totalSize')}</Typography><Typography component="dd">{formatBytes(flow.totalBytes)}<Typography component="small">{flow.totalBytes.toLocaleString()} B</Typography></Typography></Paper>
        <Paper variant="outlined"><Typography component="dt">{t('media.payloadTypes')}</Typography><Typography component="dd">{flow.payloadTypes.join(', ')}<Typography component="small">{t('counts.payloadTypes', { count: flow.payloadTypes.length })}</Typography></Typography></Paper>
        {csrcs.length > 0 && (
          <Paper variant="outlined"><Typography component="dt">{t('media.csrc')}</Typography><Typography className="mono metric-csrc" component="dd">{csrcs.join(', ')}<Typography component="small">{t('counts.csrcs', { count: csrcs.length })}</Typography></Typography></Paper>
        )}
      </Box>

      <RtpTrackTree flow={flow} />
      {rtcpFlows.map((rtcpFlow) => <RtcpFlowPanel key={rtcpFlow.id} flow={rtcpFlow} associated />)}
      <FlowTuplePanel tuple={tuple} />
      <MediaPacketList events={events} tuple={tuple} sources={sources} onReattachFiles={onReattachFiles} incomplete={incomplete} initialProtocol="RTP" />
      {children}
      <Typography className="view-footnote"><InfoIcon />{t('media.footnote')}</Typography>
    </Box>
  );
}

function RtcpDetail({ flow, events, sources, incomplete, onReattachFiles, onBack }: {
  flow: RtcpFlow;
  events: MediaPacketEvent[];
  sources: FileDataSource[];
  incomplete: boolean;
  onReattachFiles: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Box className="view detail-view">
      <Button className="back-button" color="inherit" onClick={onBack} startIcon={<ArrowBackIcon />}>{t('media.title')}</Button>
      <Box className="detail-heading">
        <Typography className="section-kicker">RTCP FLOW</Typography>
        <Typography component="h1">{t('media.rtcpDetailTitle')}</Typography>
        <Typography className="mono flow-title" component="p">{tupleText(flow.fiveTuple)}</Typography>
      </Box>
      <RtcpFlowPanel flow={flow} />
      <FlowTuplePanel tuple={flow.fiveTuple} />
      <MediaPacketList events={events} tuple={flow.fiveTuple} sources={sources} onReattachFiles={onReattachFiles} incomplete={incomplete} initialProtocol="RTCP" />
      <Typography className="view-footnote"><InfoIcon />{t('media.rtcpFootnote')}</Typography>
    </Box>
  );
}

function EmptyAnalysis({ type, onAddFiles }: { type: WorkspaceSection; onAddFiles?: () => void }) {
  const { t } = useTranslation();
  const isSource = type === 'sources';
  const isSip = type === 'sip';
  return (
    <Paper variant="outlined" className="empty-state">
      {isSource ? <UploadFileIcon /> : isSip ? <PhoneIcon /> : <GraphicEqIcon />}
      <Typography component="h2">{isSource ? t('sources.emptyTitle') : isSip ? t('sip.emptyTitle') : t('media.emptyTitle')}</Typography>
      <Typography component="p">{isSource ? t('sources.emptyDescription') : isSip ? t('sip.emptyDescription') : t('media.emptyDescription')}</Typography>
      {isSource && <Button variant="contained" onClick={onAddFiles} startIcon={<UploadFileIcon />}>{t('common.selectFiles')}</Button>}
    </Paper>
  );
}

export default App;
