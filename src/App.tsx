import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, PropsWithChildren } from 'react';
import {
  Alert,
  AppBar,
  Box,
  Button,
  Chip,
  Container,
  IconButton,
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
import LanguageSwitcher from './components/LanguageSwitcher';
import i18n, { localeTagFor } from './i18n';
import { DefaultVoIPAnalyzer } from './analyzers/DefaultVoIPAnalyzer';
import type { VoIPAnalyzer } from './analyzers/VoIPAnalyzer';
import { FileDataSource, fiveTupleKey } from './analyzers/types';
import type { FiveTuple, RtpFlow, SipCall } from './analyzers/types';
import { STORAGE_KEY, createProject, loadWorkspace } from './workspace-data';
import type {
  PersistedWorkspace,
  Project,
  WorkspaceSection,
  WorkspaceSelection,
} from './workspace-data';

type Notice = { type: 'success' | 'warning'; message: string };
type SelectNode = (section: WorkspaceSection, itemId?: string | null) => void;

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
  return `${address}:${port}`;
}

function tupleText(tuple: FiveTuple): string {
  return `${tuple.protocol} · ${endpoint(tuple.sourceAddress, tuple.sourcePort)} → ${endpoint(tuple.destinationAddress, tuple.destinationPort)}`;
}

const analyzer: VoIPAnalyzer = new DefaultVoIPAnalyzer();

function projectCalls(project: Project): SipCall[] {
  return project.analysis.result?.signalling.sip.calls ?? [];
}

function projectFlows(project: Project): RtpFlow[] {
  return project.analysis.result?.media.rtpFlows ?? [];
}

function App() {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useState<PersistedWorkspace>(loadWorkspace);
  const [projectName, setProjectName] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileObjectsRef = useRef<Map<string, File>>(new Map());

  const project = workspace.projects.find((item) => item.id === workspace.activeProjectId) ?? null;
  const selection = project
    ? workspace.selectionByProject?.[project.id] ?? { section: 'sources' as const, itemId: null }
    : null;
  const storageError = storageFailed ? t('notifications.storageError') : '';

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [workspace]);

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
    let reattached = 0;
    for (const file of files) {
      const lastModified = new Date(file.lastModified).toISOString();
      const existing = project.sources.find(
        (source) => source.name === file.name && source.size === file.size && source.lastModified === lastModified,
      );
      if (existing) {
        fileObjectsRef.current.set(existing.id, file);
        reattached += 1;
        continue;
      }
      const id = `source-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
      fileObjectsRef.current.set(id, file);
      added.push(new FileDataSource(
        id,
        file.name,
        file.size,
        lastModified,
        new Date().toISOString(),
      ));
    }

    if (added.length > 0) {
      updateProject(project.id, (current) => ({
        ...current,
        updatedAt: new Date().toISOString(),
        sources: [...current.sources, ...added],
        analysis: {
          ...current.analysis,
          isStale: current.analysis.result !== null,
          error: null,
        },
      }));
    } else {
      setWorkspace((current) => ({ ...current }));
    }

    const messages: string[] = [];
    if (added.length > 0) messages.push(t('notifications.added', { count: added.length }));
    if (reattached > 0) messages.push(t('notifications.reattached', { count: reattached }));
    setNotice({
      type: 'success',
      message: `${messages.join('; ')}. ${t('notifications.fileSessionOnly')}`,
    });
  }

  async function analyzeProject() {
    if (!project || project.sources.length === 0) return;
    try {
      const result = await analyzer.analyze([...project.sources]);
      const now = new Date().toISOString();
      updateProject(project.id, (current) => ({
        ...current,
        updatedAt: now,
        analysis: {
          status: 'succeeded',
          lastAnalyzedAt: now,
          lastAttemptAt: now,
          isStale: false,
          error: null,
          result,
        },
      }));
      setNotice({ type: 'success', message: t('notifications.staticResultReady') });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      updateProject(project.id, (current) => ({
        ...current,
        analysis: {
          ...current.analysis,
          status: 'failed',
          error: message,
          lastAttemptAt: new Date().toISOString(),
        },
      }));
      setNotice({ type: 'warning', message: t('notifications.analysisFailed') });
    }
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
        />
      ) : (
        <ProjectLauncher
          projects={workspace.projects}
          projectName={projectName}
          storageError={storageError}
          onProjectNameChange={setProjectName}
          onCreate={handleCreateProject}
          onOpen={openProject}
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
}

function ProjectLauncher({ projects, projectName, storageError, onProjectNameChange, onCreate, onOpen }: ProjectLauncherProps) {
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
              <Button className="project-row" color="inherit" type="button" key={item.id} onClick={() => onOpen(item.id)}>
                <Box className="project-row-icon"><FolderIcon fontSize="small" /></Box>
                <Box className="project-row-copy">
                  <Box className="project-row-title">
                    {item.name}
                    {(item.isDemo || item.analysis.result?.synthetic) && <Chip className="demo-badge" label={t('common.demo')} size="small" />}
                  </Box>
                  <Typography component="span">
                    {`${t('counts.sources', { count: item.sources.length })} · ${t('counts.calls', { count: projectCalls(item).length })} · ${t('counts.flows', { count: projectFlows(item).length })}`}
                  </Typography>
                  <Typography component="small">{t('launcher.updatedAt', { date: formatDate(item.updatedAt) })}</Typography>
                </Box>
                <ArrowForwardIcon fontSize="small" />
              </Button>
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
}

function Workspace({ project, selection, storageError, onAnalyze, onClose, onSelect, onAddFiles }: WorkspaceProps) {
  const { t } = useTranslation();
  const selectedCall = projectCalls(project).find((call) => call.id === selection.itemId);
  const selectedFlow = projectFlows(project).find((flow) => fiveTupleKey(flow.fiveTuple) === selection.itemId);
  const analysisError = project.analysis.error;

  return (
    <Box className="workspace">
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
            <ListItemButton className="nav-item" selected={selection.section === 'sources'} onClick={() => onSelect('sources')}>
              <StorageIcon fontSize="small" /><Typography component="span">{t('workspace.dataSources')}</Typography><Typography component="small">{project.sources.length}</Typography>
            </ListItemButton>
            <ListItemButton className="nav-item nav-sub" onClick={() => onSelect('sources')}>
              <InsertDriveFileIcon fontSize="small" /><Typography component="span">{t('workspace.files')}</Typography><Typography component="small">{project.sources.length}</Typography>
            </ListItemButton>

            <Box className="nav-static"><FolderOpenIcon fontSize="small" /><Typography component="span">{t('workspace.signaling')}</Typography><Typography component="small">{projectCalls(project).length}</Typography></Box>
            <ListItemButton className="nav-item nav-sub" selected={selection.section === 'sip' && !selectedCall} onClick={() => onSelect('sip')}>
              <PhoneIcon fontSize="small" /><Typography component="span">{t('workspace.sip')}</Typography><Typography component="small">{projectCalls(project).length}</Typography>
            </ListItemButton>
            <Box className="nav-tree-items">
              <List disablePadding>
                {projectCalls(project).map((call) => (
                  <ListItemButton
                    dense
                    key={call.id}
                    className="tree-item"
                    selected={selection.section === 'sip' && selection.itemId === call.id}
                    onClick={() => onSelect('sip', call.id)}
                    title={call.callId}
                  >
                    <Typography component="span">{call.callId}</Typography><Typography component="small">{call.messages.length}</Typography>
                  </ListItemButton>
                ))}
              </List>
            </Box>
            <Box className="nav-item nav-sub nav-disabled"><NetworkCheckIcon fontSize="small" /><Typography component="span">{t('workspace.h323')}</Typography><Typography component="small">{t('common.later')}</Typography></Box>

            <ListItemButton className="nav-item nav-section" selected={selection.section === 'media' && !selectedFlow} onClick={() => onSelect('media')}>
              <GraphicEqIcon fontSize="small" /><Typography component="span">{t('workspace.media')}</Typography><Typography component="small">{projectFlows(project).length}</Typography>
            </ListItemButton>
            <Box className="nav-tree-items media-tree">
              <List disablePadding>
                {projectFlows(project).map((flow) => {
                  const key = fiveTupleKey(flow.fiveTuple);
                  return (
                    <ListItemButton
                      dense
                      key={key}
                      className="tree-item"
                      selected={selection.section === 'media' && selection.itemId === key}
                      onClick={() => onSelect('media', key)}
                      title={tupleText(flow.fiveTuple)}
                    >
                      <RadioIcon sx={{ fontSize: 13 }} />
                      <Typography component="span">
                        {endpoint(flow.fiveTuple.sourceAddress, flow.fiveTuple.sourcePort)} → {endpoint(flow.fiveTuple.destinationAddress, flow.fiveTuple.destinationPort)}
                      </Typography>
                      <ChevronRightIcon sx={{ fontSize: 12 }} />
                    </ListItemButton>
                  );
                })}
              </List>
            </Box>
          </List>
        </Box>

        <Box className="sidebar-footer">
          <Box className={`storage-dot ${storageError ? 'has-error' : ''}`} />
          {storageError ? t('workspace.storageUnavailable') : t('workspace.storageSaved')}
        </Box>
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
                disabled={project.sources.length === 0}
                title={project.sources.length === 0 ? t('workspace.addSourceFirst') : t('workspace.analyzeProject')}
                startIcon={<PlayArrowIcon />}
              >
                {t('common.analyze')}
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
          {selection.section === 'sources' && <SourcesView project={project} onAddFiles={onAddFiles} />}
          {selection.section === 'sip' && (
            selectedCall ? <SipCallDetail call={selectedCall} onBack={() => onSelect('sip')} /> : <SipOverview calls={projectCalls(project)} onSelect={(id) => onSelect('sip', id)} />
          )}
          {selection.section === 'media' && (
            selectedFlow ? <MediaDetail flow={selectedFlow} onBack={() => onSelect('media')} /> : <MediaOverview flows={projectFlows(project)} onSelect={(id) => onSelect('media', id)} />
          )}
        </Box>
      </Box>
    </Box>
  );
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
}

function SourcesView({ project, onAddFiles }: SourcesViewProps) {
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
            <Typography component="span">{t('counts.results', { count: projectCalls(project).length + projectFlows(project).length })}</Typography>
          </Paper>
          <TableContainer component={Paper} variant="outlined" className="table-shell">
            <Table>
              <TableHead><TableRow><TableCell>{t('sources.fileName')}</TableCell><TableCell>{t('sources.size')}</TableCell><TableCell>{t('sources.modifiedAt')}</TableCell><TableCell>{t('sources.contentState')}</TableCell></TableRow></TableHead>
              <TableBody>
                {project.sources.map((source) => {
                  // UI projection only; real per-source analysis transitions are not implemented.
                  const isAnalyzed = Boolean(
                    project.analysis.status === 'succeeded'
                    && lastAnalyzedAt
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

function SipCallDetail({ call, onBack }: { call: SipCall; onBack: () => void }) {
  const { t } = useTranslation();
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(call.messages[0]?.id ?? null);
  useEffect(() => setSelectedMessageId(call.messages[0]?.id ?? null), [call.id, call.messages]);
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
              <Chip className={`method-badge kind-bg-${message.kind}`} label={message.method} size="small" />
            </Box>
            <Box className="message-detail-body">
              <Box component="section" className="network-section">
                <Typography component="h2"><NetworkCheckIcon />{t('sip.networkInfo')}</Typography>
                <Box className="network-flow">
                  <Typography component="span">{endpoint(message.transport.sourceAddress, message.transport.sourcePort)}</Typography>
                  <Typography className="network-arrow" component="span">{message.transport.protocol}<ArrowForwardIcon /></Typography>
                  <Typography component="span">{endpoint(message.transport.destinationAddress, message.transport.destinationPort)}</Typography>
                </Box>
                <Box className="message-context"><Typography component="span">{t('sip.capturedAt', { time: message.time })}</Typography><Typography component="span">{t('sip.source', { source: message.sourceId })}</Typography></Box>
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
    </Box>
  );
}

function MediaOverview({ flows, onSelect }: { flows: RtpFlow[]; onSelect: (id: string) => void }) {
  const { t } = useTranslation();
  return (
    <Box className="view">
      <ViewHeader kicker="MEDIA / RTP" title={t('media.title')} description={t('media.description')} count={flows.length} />
      {flows.length === 0 ? <EmptyAnalysis type="media" /> : (
        <Paper variant="outlined" className="entity-list">
          <List disablePadding>
            {flows.map((flow) => (
              <ListItemButton className="entity-row" key={fiveTupleKey(flow.fiveTuple)} onClick={() => onSelect(fiveTupleKey(flow.fiveTuple))}>
                <Box className="entity-icon media"><GraphicEqIcon fontSize="small" /></Box>
                <Box className="entity-main"><Typography className="mono" component="strong">{tupleText(flow.fiveTuple)}</Typography><Typography component="span">PT {flow.payloadTypes.join(', ')} · CSRC {(flow.csrcs ?? []).join(', ') || '—'}</Typography></Box>
                <Box className="entity-meta"><Typography component="strong">{flow.packetCount.toLocaleString()}</Typography><Typography component="small">{t('media.packets')}</Typography></Box>
                <ChevronRightIcon fontSize="small" />
              </ListItemButton>
            ))}
          </List>
        </Paper>
      )}
    </Box>
  );
}

function MediaDetail({ flow, onBack }: { flow: RtpFlow; onBack: () => void }) {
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
        <Paper variant="outlined"><Typography component="dt">{t('media.csrc')}</Typography><Typography className="mono metric-ssrc" component="dd">{csrcs[0] ?? '—'}<Typography component="small">{t('counts.csrcs', { count: csrcs.length })}</Typography></Typography></Paper>
      </Box>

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
      <Typography className="view-footnote"><InfoIcon />{t('media.footnote')}</Typography>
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
