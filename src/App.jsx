import { useEffect, useRef, useState } from 'react';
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
import ColorModeToggle from './components/ColorModeToggle.jsx';
import {
  STORAGE_KEY,
  createProject,
  loadWorkspace,
} from './workspace-data.js';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

function endpoint(address, port) {
  return `${address}:${port}`;
}

function tupleText(tuple) {
  return `${tuple.protocol} · ${endpoint(tuple.sourceAddress, tuple.sourcePort)} → ${endpoint(tuple.destinationAddress, tuple.destinationPort)}`;
}

function App() {
  const [workspace, setWorkspace] = useState(loadWorkspace);
  const [projectName, setProjectName] = useState('');
  const [notice, setNotice] = useState(null);
  const [storageError, setStorageError] = useState('');
  const fileInputRef = useRef(null);
  const fileObjectsRef = useRef(new Map());

  const project = workspace.projects.find((item) => item.id === workspace.activeProjectId) ?? null;
  const selection = project
    ? workspace.selectionByProject?.[project.id] ?? { section: 'sources', itemId: null }
    : null;

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
      setStorageError('');
    } catch {
      setStorageError('浏览器未能保存工作区，请检查 localStorage 权限或可用空间。');
    }
  }, [workspace]);

  function updateProject(projectId, updater) {
    setWorkspace((current) => ({
      ...current,
      projects: current.projects.map((item) => (item.id === projectId ? updater(item) : item)),
    }));
  }

  function selectNode(section, itemId = null) {
    if (!project) return;
    setWorkspace((current) => ({
      ...current,
      selectionByProject: {
        ...current.selectionByProject,
        [project.id]: { section, itemId },
      },
    }));
  }

  function openProject(projectId) {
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

  function handleCreateProject(event) {
    event.preventDefault();
    const name = projectName.trim();
    if (!name) {
      setNotice({ type: 'warning', message: '请输入项目名称。' });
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
    setNotice({ type: 'success', message: `项目“${name}”已创建并打开。` });
  }

  function handleFiles(event) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!project || files.length === 0) return;

    const added = [];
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
      added.push({
        id,
        kind: 'file',
        name: file.name,
        size: file.size,
        lastModified,
        addedAt: new Date().toISOString(),
      });
    }

    if (added.length > 0) {
      updateProject(project.id, (current) => ({
        ...current,
        updatedAt: new Date().toISOString(),
        sources: [...current.sources, ...added],
        analysis: {
          ...current.analysis,
          isStale: current.calls.length > 0 || current.flows.length > 0,
          error: null,
        },
      }));
    } else {
      setWorkspace((current) => ({ ...current }));
    }

    const messages = [];
    if (added.length > 0) messages.push(`新增 ${added.length} 个文件`);
    if (reattached > 0) messages.push(`重新关联 ${reattached} 个文件`);
    setNotice({ type: 'success', message: `${messages.join('，')}。文件内容仅保留在当前页面会话中。` });
  }

  function analyzeProject() {
    if (!project || project.sources.length === 0) return;
    if (project.isDemo) {
      const now = new Date().toISOString();
      updateProject(project.id, (current) => ({
        ...current,
        analysis: { status: 'succeeded', lastAnalyzedAt: now, isStale: false, error: null },
      }));
      setNotice({ type: 'success', message: '演示结果已刷新；没有执行真实抓包解析。' });
      return;
    }

    const missing = project.sources.filter((source) => !fileObjectsRef.current.has(source.id));
    const error = missing.length > 0
      ? `有 ${missing.length} 个文件需要重新选择，才能重新分析。`
      : '真实 pcap 解析器尚未接入，本次未生成信令或媒体结果。';
    updateProject(project.id, (current) => ({
      ...current,
      analysis: { ...current.analysis, status: 'failed', error, lastAttemptAt: new Date().toISOString() },
    }));
    setNotice({ type: 'warning', message: error });
  }

  return (
    <Box className="app">
      {project ? (
        <Workspace
          project={project}
          selection={selection}
          storageError={storageError}
          availableSourceIds={new Set(fileObjectsRef.current.keys())}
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

      <Box
        ref={fileInputRef}
        component="input"
        type="file"
        accept=".pcap,.pcapng,.cap"
        multiple
        onChange={handleFiles}
        aria-label="选择抓包文件"
        sx={{ display: 'none' }}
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
            <IconButton color="inherit" size="small" onClick={() => setNotice(null)} aria-label="关闭提示">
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
  return (
    <Box className="brand">
      <Box className="brand-mark"><ShowChartIcon fontSize="small" /></Box>
      <Box>
        <Typography component="strong">pcap-reader</Typography>
        <Typography component="small">信令与媒体分析工作台</Typography>
      </Box>
    </Box>
  );
}

function ProjectLauncher({ projects, projectName, storageError, onProjectNameChange, onCreate, onOpen }) {
  return (
    <Box className="launcher">
      <AppBar position="static" color="inherit" elevation={0} className="launcher-header">
        <Toolbar disableGutters>
          <Brand />
          <Box sx={{ flexGrow: 1 }} />
          <Chip icon={<ComputerIcon />} label="本地工作区" variant="outlined" size="small" />
          <ColorModeToggle />
        </Toolbar>
      </AppBar>
      <Container component="main" maxWidth="xl" className="launcher-main">
        <Box component="section" className="launcher-intro">
          <Typography className="section-kicker">PROJECT WORKSPACE</Typography>
          <Typography component="h1">从抓包文件到清晰的<br />通话与媒体视图</Typography>
          <Typography component="p">按项目组织数据源，以 Call-ID 查看 SIP 信令，以五元组检查 RTP 媒体流。</Typography>
          <Box component="form" className="create-project" onSubmit={onCreate}>
            <Stack direction="row" spacing={1.2} className="create-project-row">
              <TextField
                id="project-name"
                label="项目名称"
                value={projectName}
                onChange={(event) => onProjectNameChange(event.target.value)}
                placeholder="例如：实验室 SIP 通话抓包"
                autoComplete="off"
                size="small"
                fullWidth
              />
              <Button variant="contained" type="submit" startIcon={<AddIcon />}>创建</Button>
            </Stack>
          </Box>
          <Box className="storage-note"><InfoIcon fontSize="small" />项目与文件元数据保存在当前浏览器中，原始文件不会上传。</Box>
        </Box>

        <Box component="section" className="project-list" aria-labelledby="project-list-title">
          <Box className="section-heading">
            <Box>
              <Typography className="section-kicker">SAVED LOCALLY</Typography>
              <Typography component="h2" id="project-list-title">最近项目</Typography>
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
                    {item.isDemo && <Chip className="demo-badge" label="演示" size="small" />}
                  </Box>
                  <Typography component="span">{item.sources.length} 个数据源 · {item.calls.length} 通 SIP 通话 · {item.flows.length} 条媒体流</Typography>
                  <Typography component="small">更新于 {formatDate(item.updatedAt)}</Typography>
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

function Workspace({ project, selection, storageError, availableSourceIds, onAnalyze, onClose, onSelect, onAddFiles }) {
  const selectedCall = project.calls.find((call) => call.id === selection.itemId);
  const selectedFlow = project.flows.find((flow) => flow.id === selection.itemId);

  return (
    <Box className="workspace">
      <Box component="aside" className="sidebar">
        <Box className="sidebar-brand"><Brand /></Box>
        <Box className="sidebar-project">
          <Typography component="span">当前项目</Typography>
          <Typography component="strong">{project.name}</Typography>
          {project.isDemo && <Chip className="demo-badge" label="演示数据" size="small" />}
        </Box>

        <Box component="nav" className="project-nav" aria-label="项目目录">
          <Typography className="nav-label">项目目录</Typography>
          <List disablePadding>
            <ListItemButton className="nav-item" selected={selection.section === 'sources'} onClick={() => onSelect('sources')}>
              <StorageIcon fontSize="small" /><Typography component="span">数据源</Typography><Typography component="small">{project.sources.length}</Typography>
            </ListItemButton>
            <ListItemButton className="nav-item nav-sub" onClick={() => onSelect('sources')}>
              <InsertDriveFileIcon fontSize="small" /><Typography component="span">文件</Typography><Typography component="small">{project.sources.length}</Typography>
            </ListItemButton>

            <Box className="nav-static"><FolderOpenIcon fontSize="small" /><Typography component="span">信令</Typography><Typography component="small">{project.calls.length}</Typography></Box>
            <ListItemButton className="nav-item nav-sub" selected={selection.section === 'sip' && !selectedCall} onClick={() => onSelect('sip')}>
              <PhoneIcon fontSize="small" /><Typography component="span">SIP 信令</Typography><Typography component="small">{project.calls.length}</Typography>
            </ListItemButton>
            <Box className="nav-tree-items">
              <List disablePadding>
                {project.calls.map((call) => (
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
            <Box className="nav-item nav-sub nav-disabled"><NetworkCheckIcon fontSize="small" /><Typography component="span">H.323 信令</Typography><Typography component="small">后续</Typography></Box>

            <ListItemButton className="nav-item nav-section" selected={selection.section === 'media' && !selectedFlow} onClick={() => onSelect('media')}>
              <GraphicEqIcon fontSize="small" /><Typography component="span">媒体</Typography><Typography component="small">{project.flows.length}</Typography>
            </ListItemButton>
            <Box className="nav-tree-items media-tree">
              <List disablePadding>
                {project.flows.map((flow) => (
                  <ListItemButton
                    dense
                    key={flow.id}
                    className="tree-item"
                    selected={selection.section === 'media' && selection.itemId === flow.id}
                    onClick={() => onSelect('media', flow.id)}
                    title={tupleText(flow.fiveTuple)}
                  >
                    <RadioIcon sx={{ fontSize: 13 }} /><Typography component="span">{endpoint(flow.fiveTuple.sourceAddress, flow.fiveTuple.sourcePort)}</Typography><ChevronRightIcon sx={{ fontSize: 12 }} />
                  </ListItemButton>
                ))}
              </List>
            </Box>
          </List>
        </Box>

        <Box className="sidebar-footer">
          <Box className={`storage-dot ${storageError ? 'has-error' : ''}`} />
          {storageError ? '本地保存不可用' : '工作区已保存在本机'}
        </Box>
      </Box>

      <Box component="section" className="workspace-main">
        <AppBar position="static" color="inherit" elevation={0} className="workspace-header">
          <Toolbar disableGutters>
            <Box className="workspace-header-title">
              <Typography component="span">项目工作区</Typography>
              <Typography component="strong">{project.name}</Typography>
            </Box>
            <Box sx={{ flexGrow: 1 }} />
            <ColorModeToggle />
            <Stack direction="row" spacing={1.2} className="workspace-actions">
              <Button
                className="button-primary"
                variant="contained"
                onClick={onAnalyze}
                disabled={project.sources.length === 0}
                title={project.sources.length === 0 ? '请先添加文件数据源' : '分析当前项目'}
                startIcon={<PlayArrowIcon />}
              >
                分析
              </Button>
              <Button className="button-secondary" variant="outlined" color="inherit" onClick={onClose} startIcon={<CloseIcon />}>关闭</Button>
            </Stack>
          </Toolbar>
        </AppBar>

        <Box className="analysis-bar">
          <Typography component="span"><StorageIcon />{project.sources.length} 个文件数据源</Typography>
          <Typography component="span"><ScheduleIcon />{project.analysis.lastAnalyzedAt ? `分析于 ${formatDate(project.analysis.lastAnalyzedAt)}` : '尚未完成分析'}</Typography>
          {project.analysis.isStale && <Chip className="stale-badge" label="数据源已变更，需要重新分析" size="small" />}
          {project.isDemo && <Typography className="demo-inline">仅用于界面演示</Typography>}
        </Box>

        <Box component="main" className="workspace-content">
          {project.analysis.error && <Alert className="analysis-alert" severity="warning" icon={<ErrorOutlineIcon />}>{project.analysis.error}</Alert>}
          {selection.section === 'sources' && <SourcesView project={project} availableSourceIds={availableSourceIds} onAddFiles={onAddFiles} />}
          {selection.section === 'sip' && (
            selectedCall ? <SipCallDetail call={selectedCall} onBack={() => onSelect('sip')} /> : <SipOverview calls={project.calls} onSelect={(id) => onSelect('sip', id)} />
          )}
          {selection.section === 'media' && (
            selectedFlow ? <MediaDetail flow={selectedFlow} onBack={() => onSelect('media')} /> : <MediaOverview flows={project.flows} onSelect={(id) => onSelect('media', id)} />
          )}
        </Box>
      </Box>
    </Box>
  );
}

function ViewHeader({ kicker, title, description, count, children }) {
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

function SourcesView({ project, availableSourceIds, onAddFiles }) {
  const totalBytes = project.sources.reduce((sum, source) => sum + source.size, 0);
  return (
    <Box className="view">
      <ViewHeader kicker="DATA SOURCES" title="文件数据源" description="将本机抓包文件加入当前项目，再统一执行分析。" count={project.sources.length}>
        {project.sources.length > 0 && <Button variant="contained" onClick={onAddFiles} startIcon={<UploadFileIcon />}>添加文件</Button>}
      </ViewHeader>

      {project.sources.length === 0 ? (
        <EmptyAnalysis type="sources" onAddFiles={onAddFiles} />
      ) : (
        <>
          <Paper variant="outlined" className="source-summary">
            <Typography component="span"><strong>{project.sources.length}</strong> 个文件</Typography>
            <Typography component="span"><strong>{formatBytes(totalBytes)}</strong> 总大小</Typography>
            <Typography component="span"><strong>{project.calls.length + project.flows.length}</strong> 个已保存结果条目</Typography>
          </Paper>
          <TableContainer component={Paper} variant="outlined" className="table-shell">
            <Table>
              <TableHead><TableRow><TableCell>文件名</TableCell><TableCell>大小</TableCell><TableCell>文件修改时间</TableCell><TableCell>内容状态</TableCell></TableRow></TableHead>
              <TableBody>
                {project.sources.map((source) => (
                  <TableRow key={source.id}>
                    <TableCell><Box className="file-name"><InsertDriveFileIcon fontSize="small" /><Box><Typography component="span">{source.name}</Typography><Typography component="small">{source.kind === 'file' ? '本地文件' : source.kind}</Typography></Box></Box></TableCell>
                    <TableCell className="mono">{formatBytes(source.size)}</TableCell>
                    <TableCell>{formatDate(source.lastModified)}</TableCell>
                    <TableCell>
                      {project.isDemo ? (
                        <Chip className="content-status demo" icon={<InfoIcon />} label="演示占位" size="small" variant="outlined" />
                      ) : availableSourceIds.has(source.id) ? (
                        <Chip className="content-status ready" icon={<CheckIcon />} label="内容已就绪" size="small" color="success" variant="outlined" />
                      ) : (
                        <Chip className="content-status missing" icon={<ErrorOutlineIcon />} label="需重新选择" size="small" color="warning" variant="outlined" />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <Typography className="view-footnote"><InfoIcon />刷新后保留文件条目，但需重新选择相同文件才能再次分析。系统会按文件名、大小和修改时间自动关联。</Typography>
        </>
      )}
    </Box>
  );
}

function SipOverview({ calls, onSelect }) {
  return (
    <Box className="view">
      <ViewHeader kicker="SIGNALING / SIP" title="SIP 信令" description="每个条目对应一个 Call-ID，点击进入结构化消息视图。" count={calls.length} />
      {calls.length === 0 ? <EmptyAnalysis type="sip" /> : (
        <Paper variant="outlined" className="entity-list">
          <List disablePadding>
            {calls.map((call) => (
              <ListItemButton className="entity-row" key={call.id} onClick={() => onSelect(call.id)}>
                <Box className="entity-icon"><PhoneIcon fontSize="small" /></Box>
                <Box className="entity-main"><Typography className="mono" component="strong">{call.callId}</Typography><Typography component="span">{call.from} → {call.to}</Typography></Box>
                <Box className="entity-meta"><Typography component="strong">{call.messages.length}</Typography><Typography component="small">条消息</Typography></Box>
                <ChevronRightIcon fontSize="small" />
              </ListItemButton>
            ))}
          </List>
        </Paper>
      )}
    </Box>
  );
}

function SipCallDetail({ call, onBack }) {
  const [selectedMessageId, setSelectedMessageId] = useState(call.messages[0]?.id ?? null);
  useEffect(() => setSelectedMessageId(call.messages[0]?.id ?? null), [call.id, call.messages]);
  const message = call.messages.find((item) => item.id === selectedMessageId) ?? call.messages[0];

  return (
    <Box className="view detail-view">
      <Button className="back-button" color="inherit" onClick={onBack} startIcon={<ArrowBackIcon />}>SIP 信令</Button>
      <Box className="detail-heading">
        <Typography className="section-kicker">SIP CALL</Typography>
        <Typography className="mono" component="h1">{call.callId}</Typography>
        <Stack direction="row" flexWrap="wrap" gap={0.8} className="detail-badges"><Chip label={call.transport} size="small" /><Chip label={`${call.messages.length} 条消息`} size="small" /><Chip label="按 Call-ID 聚合" size="small" /></Stack>
      </Box>
      <Paper variant="outlined" component="dl" className="call-summary">
        <Box><Typography component="dt">主叫</Typography><Typography component="dd">{call.from}</Typography></Box>
        <Box><Typography component="dt">被叫</Typography><Typography component="dd">{call.to}</Typography></Box>
        <Box><Typography component="dt">开始时间</Typography><Typography component="dd">{formatDate(call.startedAt)}</Typography></Box>
      </Paper>

      <Box className="message-workbench">
        <Paper variant="outlined" className="message-list" aria-label="SIP 消息列表">
          <Box className="panel-heading"><Typography component="span">消息序列</Typography><Typography component="small">{call.messages.length}</Typography></Box>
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
          <Paper variant="outlined" className="message-detail" aria-label="结构化 SIP 消息">
            <Box className="panel-heading">
              <Typography component="span"><DataObjectIcon />结构化消息</Typography>
              <Chip className={`method-badge kind-bg-${message.kind}`} label={message.method} size="small" />
            </Box>
            <Box className="message-detail-body">
              <Box component="section" className="network-section">
                <Typography component="h2"><NetworkCheckIcon />网络层信息</Typography>
                <Box className="network-flow">
                  <Typography component="span">{endpoint(message.transport.sourceAddress, message.transport.sourcePort)}</Typography>
                  <Typography className="network-arrow" component="span">{message.transport.protocol}<ArrowForwardIcon /></Typography>
                  <Typography component="span">{endpoint(message.transport.destinationAddress, message.transport.destinationPort)}</Typography>
                </Box>
                <Box className="message-context"><Typography component="span">抓包时间 {message.time}</Typography><Typography component="span">来源 {message.sourceId}</Typography></Box>
              </Box>
              <Box component="section">
                <Typography component="h2">SIP Headers</Typography>
                <Box component="dl" className="header-list">
                  {Object.entries(message.headers).map(([key, value]) => (
                    <Box key={key}><Typography component="dt">{key}</Typography><Typography className="mono" component="dd">{value}</Typography></Box>
                  ))}
                </Box>
              </Box>
              {message.body && <Box component="section"><Typography component="h2">SDP / Message Body</Typography><Box component="pre">{message.body}</Box></Box>}
            </Box>
          </Paper>
        )}
      </Box>
    </Box>
  );
}

function MediaOverview({ flows, onSelect }) {
  return (
    <Box className="view">
      <ViewHeader kicker="MEDIA / RTP" title="媒体流" description="按有方向的五元组聚合 RTP flow，点击检查媒体摘要。" count={flows.length} />
      {flows.length === 0 ? <EmptyAnalysis type="media" /> : (
        <Paper variant="outlined" className="entity-list">
          <List disablePadding>
            {flows.map((flow) => (
              <ListItemButton className="entity-row" key={flow.id} onClick={() => onSelect(flow.id)}>
                <Box className="entity-icon media"><GraphicEqIcon fontSize="small" /></Box>
                <Box className="entity-main"><Typography className="mono" component="strong">{tupleText(flow.fiveTuple)}</Typography><Typography component="span">PT {flow.payloadTypes.join(', ')} · SSRC {flow.ssrcs.join(', ')}</Typography></Box>
                <Box className="entity-meta"><Typography component="strong">{flow.packetCount.toLocaleString()}</Typography><Typography component="small">个包</Typography></Box>
                <ChevronRightIcon fontSize="small" />
              </ListItemButton>
            ))}
          </List>
        </Paper>
      )}
    </Box>
  );
}

function MediaDetail({ flow, onBack }) {
  const tuple = flow.fiveTuple;
  return (
    <Box className="view detail-view">
      <Button className="back-button" color="inherit" onClick={onBack} startIcon={<ArrowBackIcon />}>媒体流</Button>
      <Box className="detail-heading">
        <Typography className="section-kicker">RTP FLOW</Typography>
        <Typography component="h1">媒体流详情</Typography>
        <Typography className="mono flow-title" component="p">{tupleText(tuple)}</Typography>
      </Box>

      <Box component="dl" className="flow-metrics">
        <Paper variant="outlined"><Typography component="dt">包数量</Typography><Typography component="dd">{flow.packetCount.toLocaleString()}<Typography component="small">packets</Typography></Typography></Paper>
        <Paper variant="outlined"><Typography component="dt">总大小</Typography><Typography component="dd">{formatBytes(flow.totalBytes)}<Typography component="small">{flow.totalBytes.toLocaleString()} B</Typography></Typography></Paper>
        <Paper variant="outlined"><Typography component="dt">Payload Type</Typography><Typography component="dd">{flow.payloadTypes.join(', ')}<Typography component="small">{flow.payloadTypes.length} 种 PT</Typography></Typography></Paper>
        <Paper variant="outlined"><Typography component="dt">SSRC</Typography><Typography className="mono metric-ssrc" component="dd">{flow.ssrcs[0]}<Typography component="small">{flow.ssrcs.length} 个标识</Typography></Typography></Paper>
      </Box>

      <Paper variant="outlined" className="tuple-panel">
        <Box className="panel-heading"><Typography component="span"><SettingsEthernetIcon />五元组</Typography><Chip className="method-badge" label="有方向流" size="small" /></Box>
        <Box component="dl" className="tuple-grid">
          <Box><Typography component="dt">传输协议</Typography><Typography component="dd">{tuple.protocol}</Typography></Box>
          <Box><Typography component="dt">源地址</Typography><Typography className="mono" component="dd">{tuple.sourceAddress}</Typography></Box>
          <Box><Typography component="dt">源端口</Typography><Typography className="mono" component="dd">{tuple.sourcePort}</Typography></Box>
          <Box><Typography component="dt">目的地址</Typography><Typography className="mono" component="dd">{tuple.destinationAddress}</Typography></Box>
          <Box><Typography component="dt">目的端口</Typography><Typography className="mono" component="dd">{tuple.destinationPort}</Typography></Box>
        </Box>
      </Paper>
      <Typography className="view-footnote"><InfoIcon />当前仅展示流级摘要；包时间序列、PT 映射修正和信令关联将在后续阶段实现。</Typography>
    </Box>
  );
}

function EmptyAnalysis({ type, onAddFiles }) {
  const isSource = type === 'sources';
  const isSip = type === 'sip';
  return (
    <Paper variant="outlined" className="empty-state">
      {isSource ? <UploadFileIcon /> : isSip ? <PhoneIcon /> : <GraphicEqIcon />}
      <Typography component="h2">{isSource ? '还没有文件数据源' : `暂无${isSip ? ' SIP 信令' : '媒体流'}结果`}</Typography>
      <Typography component="p">{isSource ? '支持多选 .pcap、.pcapng 和 .cap 文件。文件只在本机处理。' : '添加文件后点击“分析”。真实解析器接入前，不会生成模拟结果。'}</Typography>
      {isSource && <Button variant="contained" onClick={onAddFiles} startIcon={<UploadFileIcon />}>选择文件</Button>}
    </Paper>
  );
}

export default App;
