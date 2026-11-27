import { createStaticVoIPAnalyzeResult } from './analyzers/DefaultVoIPAnalyzer';
import { FileDataSource, withAnalysisResultDefaults } from './analyzers/types';
import { emptyH323BusinessResult } from './analyzers/h323-business';
import type { MediaBinding, RtpFlow, SipCall, VoIPAnalyzeResult } from './analyzers/types';

export const STORAGE_KEY = 'pcap-reader.workspace.v1';

export type WorkspaceSection = 'sources' | 'signaling' | 'sip' | 'h323' | 'media';
export type AnalysisStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export interface AnalysisState {
  status: AnalysisStatus;
  lastAnalyzedAt: string | null;
  lastAttemptAt?: string;
  isStale: boolean;
  error: string | null;
  result: VoIPAnalyzeResult | null;
  /** Real results are stored in IndexedDB under the project id; demo results remain inline. */
  resultRef?: 'indexeddb';
}

export interface Project {
  id: string;
  name: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  sources: FileDataSource[];
  analysis: AnalysisState;
  /** User-authored media mappings only; protocol observations and automatic results stay immutable. */
  mediaBindings: MediaBinding[];
}

export interface WorkspaceSelection {
  section: WorkspaceSection;
  itemId: string | null;
}

export interface PersistedWorkspace {
  version: 1;
  activeProjectId: string | null;
  projects: Project[];
  selectionByProject: Record<string, WorkspaceSelection>;
}

/** localStorage holds metadata and demo data only; real results are written to IndexedDB first. */
export function serializeWorkspaceForStorage(workspace: PersistedWorkspace): PersistedWorkspace {
  return {
    ...workspace,
    projects: workspace.projects.map((project) => {
      const externalResult = project.analysis.result?.synthetic === false || project.analysis.resultRef === 'indexeddb';
      if (!externalResult) return project;
      return {
        ...project,
        analysis: { ...project.analysis, result: null, resultRef: 'indexeddb' as const },
      };
    }),
  };
}

type LegacyProject = Omit<Project, 'analysis'> & {
  analysis: Omit<AnalysisState, 'result'> & { result?: VoIPAnalyzeResult | null };
  calls?: SipCall[];
  flows?: RtpFlow[];
};

const demoSources = [
  new FileDataSource(
    'source-demo-1',
    'demo-call.pcap',
    1843200,
    '2026-11-25T10:18:32+08:00',
    '2026-11-25T10:19:04+08:00',
  ),
  new FileDataSource(
    'source-demo-2',
    'demo-call-02.pcapng',
    684112,
    '2026-11-25T10:18:48+08:00',
    '2026-11-25T10:19:16+08:00',
  ),
];

const demoProject: Project = {
  id: 'demo-project',
  name: 'SIP / RTP 演示项目',
  isDemo: true,
  createdAt: '2026-11-25T09:30:00+08:00',
  updatedAt: '2026-11-25T10:20:00+08:00',
  sources: demoSources,
  mediaBindings: [],
  analysis: {
    status: 'succeeded',
    lastAnalyzedAt: '2026-11-25T10:20:00+08:00',
    isStale: false,
    error: null,
    result: createStaticVoIPAnalyzeResult(demoSources),
  },
};

export function createInitialWorkspace(): PersistedWorkspace {
  return {
    version: 1,
    activeProjectId: demoProject.id,
    projects: [demoProject],
    selectionByProject: {
      [demoProject.id]: { section: 'sip', itemId: 'call-demo-1' },
    },
  };
}

export function loadWorkspace(): PersistedWorkspace {
  const fallback = createInitialWorkspace();
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return fallback;
    const parsed = JSON.parse(stored) as Partial<PersistedWorkspace> | null;
    if (parsed?.version !== 1 || !Array.isArray(parsed.projects)) return fallback;

    // Earlier UI snapshots stored calls and flows directly on the project.
    // Convert them once into the analyzer result consumed by the current UI.
    const projects = (parsed.projects as LegacyProject[]).map((project) => {
      const { calls, flows, ...rest } = project;
      const sources = project.sources.map((source) => new FileDataSource(
        source.id,
        source.name,
        source.size,
        source.lastModified,
        source.addedAt,
      ));
      const legacyResult: VoIPAnalyzeResult | null = calls || flows
        ? {
            sourceIds: sources.map((source) => source.id),
            synthetic: true,
            signalling: { sip: { calls: calls ?? [] }, h323: { events: [], business: emptyH323BusinessResult() } },
            media: { rtpFlows: flows ?? [], rtcpFlows: [], packetEvents: [], bindings: [] },
            diagnostics: [],
            coverage: { h323EventsComplete: true, mediaPacketEventsComplete: true },
          }
        : null;
      const storedResult = project.analysis.result ?? legacyResult;
      return {
        ...rest,
        sources,
        mediaBindings: project.mediaBindings ?? [],
        analysis: {
          ...project.analysis,
          result: storedResult ? withAnalysisResultDefaults(storedResult) : null,
          resultRef: storedResult?.synthetic === false ? 'indexeddb' : project.analysis.resultRef,
        },
      };
    });
    return { ...parsed, projects } as PersistedWorkspace;
  } catch {
    return fallback;
  }
}

export function createProject(name: string): Project {
  const id = `project-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
  const now = new Date().toISOString();
  return {
    id,
    name,
    isDemo: false,
    createdAt: now,
    updatedAt: now,
    sources: [],
    mediaBindings: [],
    analysis: {
      status: 'idle',
      lastAnalyzedAt: null,
      isStale: false,
      error: null,
      result: null,
    },
  };
}

export function projectInputSnapshot(project: Pick<Project, 'sources'>): string {
  return JSON.stringify(project.sources.map((source) => [source.id, source.name, source.size, source.lastModified]));
}

export function removeFileFromProject(project: Project, sourceId: string): Project {
  const sources = project.sources.filter((source) => source.id !== sourceId);
  if (sources.length === project.sources.length) return project;
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    sources,
    mediaBindings: [],
    analysis: {
      status: 'idle',
      lastAnalyzedAt: null,
      isStale: false,
      error: null,
      result: null,
    },
  };
}

export function removeProjectFromWorkspace(workspace: PersistedWorkspace, projectId: string): PersistedWorkspace {
  if (!workspace.projects.some((project) => project.id === projectId)) return workspace;
  return {
    ...workspace,
    activeProjectId: workspace.activeProjectId === projectId ? null : workspace.activeProjectId,
    projects: workspace.projects.filter((project) => project.id !== projectId),
    selectionByProject: Object.fromEntries(
      Object.entries(workspace.selectionByProject).filter(([id]) => id !== projectId),
    ),
  };
}
