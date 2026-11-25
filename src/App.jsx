import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Braces,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Database,
  File,
  FilePlus2,
  FolderClosed,
  FolderOpen,
  HardDrive,
  Info,
  Network,
  Phone,
  Play,
  Plus,
  Radio,
  X,
} from 'lucide-react';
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

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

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
    <div className="app">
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

      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        accept=".pcap,.pcapng,.cap"
        multiple
        onChange={handleFiles}
        aria-label="选择抓包文件"
      />

      {notice && (
        <div className={`toast toast-${notice.type}`} role="status">
          {notice.type === 'success' ? <Check size={17} /> : <Info size={17} />}
          <span>{notice.message}</span>
          <button type="button" className="icon-button" onClick={() => setNotice(null)} aria-label="关闭提示">
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark"><Activity size={20} strokeWidth={2.2} /></span>
      <span>
        <strong>pcap-reader</strong>
        <small>信令与媒体分析工作台</small>
      </span>
    </div>
  );
}

function ProjectLauncher({ projects, projectName, storageError, onProjectNameChange, onCreate, onOpen }) {
  return (
    <div className="launcher">
      <header className="launcher-header">
        <Brand />
        <span className="local-badge"><HardDrive size={14} />本地工作区</span>
      </header>
      <main className="launcher-main">
        <section className="launcher-intro">
          <span className="section-kicker">PROJECT WORKSPACE</span>
          <h1>从抓包文件到清晰的<br />通话与媒体视图</h1>
          <p>按项目组织数据源，以 Call-ID 查看 SIP 信令，以五元组检查 RTP 媒体流。</p>
          <form className="create-project" onSubmit={onCreate}>
            <label htmlFor="project-name">创建一个新项目</label>
            <div className="create-project-row">
              <input
                id="project-name"
                value={projectName}
                onChange={(event) => onProjectNameChange(event.target.value)}
                placeholder="例如：实验室 SIP 通话抓包"
                autoComplete="off"
              />
              <button className="button button-primary" type="submit"><Plus size={17} />创建项目</button>
            </div>
          </form>
          <div className="storage-note"><Info size={16} />项目与文件元数据保存在当前浏览器中，原始文件不会上传。</div>
        </section>

        <section className="project-list" aria-labelledby="project-list-title">
          <div className="section-heading">
            <div>
              <span className="section-kicker">SAVED LOCALLY</span>
              <h2 id="project-list-title">最近项目</h2>
            </div>
            <span className="count-badge">{projects.length}</span>
          </div>
          {storageError && <div className="inline-alert"><CircleAlert size={17} />{storageError}</div>}
          <div className="project-list-rows">
            {projects.map((item) => (
              <button className="project-row" type="button" key={item.id} onClick={() => onOpen(item.id)}>
                <span className="project-row-icon"><FolderClosed size={21} /></span>
                <span className="project-row-copy">
                  <span className="project-row-title">
                    {item.name}
                    {item.isDemo && <span className="demo-badge">演示</span>}
                  </span>
                  <span>{item.sources.length} 个数据源 · {item.calls.length} 通 SIP 通话 · {item.flows.length} 条媒体流</span>
                  <small>更新于 {formatDate(item.updatedAt)}</small>
                </span>
                <ArrowRight size={19} />
              </button>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}

function Workspace({
  project,
  selection,
  storageError,
  availableSourceIds,
  onAnalyze,
  onClose,
  onSelect,
  onAddFiles,
}) {
  const selectedCall = project.calls.find((call) => call.id === selection.itemId);
  const selectedFlow = project.flows.find((flow) => flow.id === selection.itemId);

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="sidebar-brand"><Brand /></div>
        <div className="sidebar-project">
          <span>当前项目</span>
          <strong>{project.name}</strong>
          {project.isDemo && <span className="demo-badge">演示数据</span>}
        </div>

        <nav className="project-nav" aria-label="项目目录">
          <span className="nav-label">项目目录</span>
          <button
            type="button"
            className={`nav-item ${selection.section === 'sources' ? 'active' : ''}`}
            onClick={() => onSelect('sources')}
          >
            <Database size={17} /><span>数据源</span><small>{project.sources.length}</small>
          </button>
          <button type="button" className="nav-item nav-sub" onClick={() => onSelect('sources')}>
            <File size={16} /><span>文件</span><small>{project.sources.length}</small>
          </button>

          <div className="nav-static"><FolderOpen size={17} /><span>信令</span><small>{project.calls.length}</small></div>
          <button
            type="button"
            className={`nav-item nav-sub ${selection.section === 'sip' && !selectedCall ? 'active' : ''}`}
            onClick={() => onSelect('sip')}
          >
            <Phone size={16} /><span>SIP 信令</span><small>{project.calls.length}</small>
          </button>
          <div className="nav-tree-items">
            {project.calls.map((call) => (
              <button
                type="button"
                key={call.id}
                className={`tree-item ${selection.section === 'sip' && selection.itemId === call.id ? 'active' : ''}`}
                onClick={() => onSelect('sip', call.id)}
                title={call.callId}
              >
                <span>{call.callId}</span><small>{call.messages.length}</small>
              </button>
            ))}
          </div>
          <div className="nav-item nav-sub nav-disabled"><Network size={16} /><span>H.323 信令</span><small>后续</small></div>

          <button
            type="button"
            className={`nav-item nav-section ${selection.section === 'media' && !selectedFlow ? 'active' : ''}`}
            onClick={() => onSelect('media')}
          >
            <AudioLines size={17} /><span>媒体</span><small>{project.flows.length}</small>
          </button>
          <div className="nav-tree-items media-tree">
            {project.flows.map((flow) => (
              <button
                type="button"
                key={flow.id}
                className={`tree-item ${selection.section === 'media' && selection.itemId === flow.id ? 'active' : ''}`}
                onClick={() => onSelect('media', flow.id)}
                title={tupleText(flow.fiveTuple)}
              >
                <Radio size={13} /><span>{endpoint(flow.fiveTuple.sourceAddress, flow.fiveTuple.sourcePort)}</span><ChevronRight size={12} />
              </button>
            ))}
          </div>
        </nav>

        <div className="sidebar-footer">
          <span className={`storage-dot ${storageError ? 'has-error' : ''}`} />
          {storageError ? '本地保存不可用' : '工作区已保存在本机'}
        </div>
      </aside>

      <section className="workspace-main">
        <header className="workspace-header">
          <div className="workspace-header-title">
            <span>项目工作区</span>
            <strong>{project.name}</strong>
          </div>
          <div className="workspace-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={onAnalyze}
              disabled={project.sources.length === 0}
              title={project.sources.length === 0 ? '请先添加文件数据源' : '分析当前项目'}
            >
              <Play size={16} fill="currentColor" />分析项目
            </button>
            <button type="button" className="button button-secondary" onClick={onClose}>
              <X size={16} />关闭项目
            </button>
          </div>
        </header>

        <div className="analysis-bar">
          <span><Database size={14} />{project.sources.length} 个文件数据源</span>
          <span><Clock3 size={14} />{project.analysis.lastAnalyzedAt ? `分析于 ${formatDate(project.analysis.lastAnalyzedAt)}` : '尚未完成分析'}</span>
          {project.analysis.isStale && <span className="stale-badge">数据源已变更，需要重新分析</span>}
          {project.isDemo && <span className="demo-inline">仅用于界面演示</span>}
        </div>

        <main className="workspace-content">
          {project.analysis.error && (
            <div className="inline-alert analysis-alert"><CircleAlert size={18} /><span>{project.analysis.error}</span></div>
          )}
          {selection.section === 'sources' && (
            <SourcesView
              project={project}
              availableSourceIds={availableSourceIds}
              onAddFiles={onAddFiles}
            />
          )}
          {selection.section === 'sip' && (
            selectedCall
              ? <SipCallDetail call={selectedCall} onBack={() => onSelect('sip')} />
              : <SipOverview calls={project.calls} onSelect={(id) => onSelect('sip', id)} />
          )}
          {selection.section === 'media' && (
            selectedFlow
              ? <MediaDetail flow={selectedFlow} onBack={() => onSelect('media')} />
              : <MediaOverview flows={project.flows} onSelect={(id) => onSelect('media', id)} />
          )}
        </main>
      </section>
    </div>
  );
}

function ViewHeader({ kicker, title, description, count, children }) {
  return (
    <div className="view-header">
      <div>
        <span className="section-kicker">{kicker}</span>
        <div className="view-title-row"><h1>{title}</h1>{count !== undefined && <span className="count-badge">{count}</span>}</div>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}

function SourcesView({ project, availableSourceIds, onAddFiles }) {
  const totalBytes = project.sources.reduce((sum, source) => sum + source.size, 0);
  return (
    <div className="view">
      <ViewHeader
        kicker="DATA SOURCES"
        title="文件数据源"
        description="将本机抓包文件加入当前项目，再统一执行分析。"
        count={project.sources.length}
      >
        {project.sources.length > 0 && <button type="button" className="button button-primary" onClick={onAddFiles}><FilePlus2 size={17} />添加文件</button>}
      </ViewHeader>

      {project.sources.length === 0 ? (
        <div className="empty-state">
          <FilePlus2 size={30} />
          <h2>还没有文件数据源</h2>
          <p>支持多选 .pcap、.pcapng 和 .cap 文件。文件只在本机处理。</p>
          <button type="button" className="button button-primary" onClick={onAddFiles}><FilePlus2 size={17} />选择抓包文件</button>
        </div>
      ) : (
        <>
          <div className="source-summary">
            <span><strong>{project.sources.length}</strong> 个文件</span>
            <span><strong>{formatBytes(totalBytes)}</strong> 总大小</span>
            <span><strong>{project.calls.length + project.flows.length}</strong> 个已保存结果条目</span>
          </div>
          <div className="table-shell">
            <table>
              <thead><tr><th>文件名</th><th>大小</th><th>文件修改时间</th><th>内容状态</th></tr></thead>
              <tbody>
                {project.sources.map((source) => (
                  <tr key={source.id}>
                    <td><span className="file-name"><File size={17} /><span>{source.name}<small>{source.kind === 'file' ? '本地文件' : source.kind}</small></span></span></td>
                    <td className="mono">{formatBytes(source.size)}</td>
                    <td>{formatDate(source.lastModified)}</td>
                    <td>
                      {project.isDemo ? (
                        <span className="content-status demo"><Info size={14} />演示占位</span>
                      ) : availableSourceIds.has(source.id) ? (
                        <span className="content-status ready"><Check size={14} />内容已就绪</span>
                      ) : (
                        <span className="content-status missing"><CircleAlert size={14} />需重新选择</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="view-footnote"><Info size={15} />刷新后保留文件条目，但需重新选择相同文件才能再次分析。系统会按文件名、大小和修改时间自动关联。</p>
        </>
      )}
    </div>
  );
}

function SipOverview({ calls, onSelect }) {
  return (
    <div className="view">
      <ViewHeader kicker="SIGNALING / SIP" title="SIP 信令" description="每个条目对应一个 Call-ID，点击进入结构化消息视图。" count={calls.length} />
      {calls.length === 0 ? <EmptyAnalysis type="sip" /> : (
        <div className="entity-list">
          {calls.map((call) => (
            <button type="button" className="entity-row" key={call.id} onClick={() => onSelect(call.id)}>
              <span className="entity-icon"><Phone size={19} /></span>
              <span className="entity-main"><strong className="mono">{call.callId}</strong><span>{call.from} → {call.to}</span></span>
              <span className="entity-meta"><strong>{call.messages.length}</strong><small>条消息</small></span>
              <ChevronRight size={18} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SipCallDetail({ call, onBack }) {
  const [selectedMessageId, setSelectedMessageId] = useState(call.messages[0]?.id ?? null);
  useEffect(() => setSelectedMessageId(call.messages[0]?.id ?? null), [call.id, call.messages]);
  const message = call.messages.find((item) => item.id === selectedMessageId) ?? call.messages[0];

  return (
    <div className="view detail-view">
      <button type="button" className="back-button" onClick={onBack}><ArrowLeft size={16} />SIP 信令</button>
      <div className="detail-heading">
        <span className="section-kicker">SIP CALL</span>
        <h1 className="mono">{call.callId}</h1>
        <div className="detail-badges"><span>{call.transport}</span><span>{call.messages.length} 条消息</span><span>按 Call-ID 聚合</span></div>
      </div>
      <dl className="call-summary">
        <div><dt>主叫</dt><dd>{call.from}</dd></div>
        <div><dt>被叫</dt><dd>{call.to}</dd></div>
        <div><dt>开始时间</dt><dd>{formatDate(call.startedAt)}</dd></div>
      </dl>

      <div className="message-workbench">
        <section className="message-list" aria-label="SIP 消息列表">
          <div className="panel-heading"><span>消息序列</span><small>{call.messages.length}</small></div>
          {call.messages.map((item) => (
            <button
              type="button"
              key={item.id}
              className={`message-row ${message?.id === item.id ? 'active' : ''}`}
              onClick={() => setSelectedMessageId(item.id)}
            >
              <span className={`message-kind kind-${item.kind}`} />
              <span className="message-row-main"><strong>{item.method}</strong><small>{item.time}</small></span>
              <span className="message-sequence">#{item.sequence}</span>
            </button>
          ))}
        </section>

        {message && (
          <section className="message-detail" aria-label="结构化 SIP 消息">
            <div className="panel-heading">
              <span><Braces size={16} />结构化消息</span>
              <span className={`method-badge kind-bg-${message.kind}`}>{message.method}</span>
            </div>
            <div className="message-detail-body">
              <section className="network-section">
                <h2><Network size={16} />网络层信息</h2>
                <div className="network-flow">
                  <span>{endpoint(message.transport.sourceAddress, message.transport.sourcePort)}</span>
                  <span className="network-arrow">{message.transport.protocol}<ArrowRight size={15} /></span>
                  <span>{endpoint(message.transport.destinationAddress, message.transport.destinationPort)}</span>
                </div>
                <div className="message-context"><span>抓包时间 {message.time}</span><span>来源 {message.sourceId}</span></div>
              </section>
              <section>
                <h2>SIP Headers</h2>
                <dl className="header-list">
                  {Object.entries(message.headers).map(([key, value]) => (
                    <div key={key}><dt>{key}</dt><dd className="mono">{value}</dd></div>
                  ))}
                </dl>
              </section>
              {message.body && (
                <section>
                  <h2>SDP / Message Body</h2>
                  <pre>{message.body}</pre>
                </section>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function MediaOverview({ flows, onSelect }) {
  return (
    <div className="view">
      <ViewHeader kicker="MEDIA / RTP" title="媒体流" description="按有方向的五元组聚合 RTP flow，点击检查媒体摘要。" count={flows.length} />
      {flows.length === 0 ? <EmptyAnalysis type="media" /> : (
        <div className="entity-list">
          {flows.map((flow) => (
            <button type="button" className="entity-row" key={flow.id} onClick={() => onSelect(flow.id)}>
              <span className="entity-icon media"><AudioLines size={19} /></span>
              <span className="entity-main"><strong className="mono">{tupleText(flow.fiveTuple)}</strong><span>PT {flow.payloadTypes.join(', ')} · SSRC {flow.ssrcs.join(', ')}</span></span>
              <span className="entity-meta"><strong>{flow.packetCount.toLocaleString()}</strong><small>个包</small></span>
              <ChevronRight size={18} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MediaDetail({ flow, onBack }) {
  const tuple = flow.fiveTuple;
  return (
    <div className="view detail-view">
      <button type="button" className="back-button" onClick={onBack}><ArrowLeft size={16} />媒体流</button>
      <div className="detail-heading">
        <span className="section-kicker">RTP FLOW</span>
        <h1>媒体流详情</h1>
        <p className="mono flow-title">{tupleText(tuple)}</p>
      </div>

      <dl className="flow-metrics">
        <div><dt>包数量</dt><dd>{flow.packetCount.toLocaleString()}<small>packets</small></dd></div>
        <div><dt>总大小</dt><dd>{formatBytes(flow.totalBytes)}<small>{flow.totalBytes.toLocaleString()} B</small></dd></div>
        <div><dt>Payload Type</dt><dd>{flow.payloadTypes.join(', ')}<small>{flow.payloadTypes.length} 种 PT</small></dd></div>
        <div><dt>SSRC</dt><dd className="mono metric-ssrc">{flow.ssrcs[0]}<small>{flow.ssrcs.length} 个标识</small></dd></div>
      </dl>

      <section className="tuple-panel">
        <div className="panel-heading"><span><Network size={16} />五元组</span><span className="method-badge">有方向流</span></div>
        <dl className="tuple-grid">
          <div><dt>传输协议</dt><dd>{tuple.protocol}</dd></div>
          <div><dt>源地址</dt><dd className="mono">{tuple.sourceAddress}</dd></div>
          <div><dt>源端口</dt><dd className="mono">{tuple.sourcePort}</dd></div>
          <div><dt>目的地址</dt><dd className="mono">{tuple.destinationAddress}</dd></div>
          <div><dt>目的端口</dt><dd className="mono">{tuple.destinationPort}</dd></div>
        </dl>
      </section>
      <p className="view-footnote"><Info size={15} />当前仅展示流级摘要；包时间序列、PT 映射修正和信令关联将在后续阶段实现。</p>
    </div>
  );
}

function EmptyAnalysis({ type }) {
  const isSip = type === 'sip';
  return (
    <div className="empty-state">
      {isSip ? <Phone size={30} /> : <AudioLines size={30} />}
      <h2>暂无{isSip ? ' SIP 信令' : '媒体流'}结果</h2>
      <p>添加文件后点击“分析项目”。真实解析器接入前，不会生成模拟结果。</p>
    </div>
  );
}

export default App;
