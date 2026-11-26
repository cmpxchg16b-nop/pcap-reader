import assert from 'node:assert/strict';
import test from 'node:test';
import { createStaticVoIPAnalyzeResult } from '../src/analyzers/DefaultVoIPAnalyzer';
import { FileDataSource } from '../src/analyzers/types';
import type { PersistedWorkspace } from '../src/workspace-data';
import { createProject, removeFileFromProject, removeProjectFromWorkspace } from '../src/workspace-data';

function source(id: string): FileDataSource {
  return new FileDataSource(id, `${id}.pcap`, 100, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
}

test('file removal clears stale analysis state and leaves other sources intact', () => {
  const project = createProject('Deletion test');
  project.sources = [source('one'), source('two')];
  project.analysis = {
    status: 'succeeded',
    lastAnalyzedAt: '2026-01-01T00:01:00.000Z',
    isStale: false,
    error: null,
    result: createStaticVoIPAnalyzeResult(project.sources),
    resultRef: 'indexeddb',
  };
  const result = removeFileFromProject(project, 'one');
  assert.deepEqual(result.sources.map((item) => item.id), ['two']);
  assert.equal(result.analysis.status, 'idle');
  assert.equal(result.analysis.result, null);
  assert.equal(result.analysis.resultRef, undefined);
  assert.equal(result.analysis.lastAnalyzedAt, null);
  assert.equal(result.analysis.isStale, false);
  assert.deepEqual(result.mediaBindings, []);
  assert.equal(removeFileFromProject(project, 'missing'), project);
});

test('deleting the active project clears active selection and only its own navigation state', () => {
  const first = createProject('First');
  const second = createProject('Second');
  const workspace: PersistedWorkspace = {
    version: 1,
    activeProjectId: first.id,
    projects: [first, second],
    selectionByProject: {
      [first.id]: { section: 'sources', itemId: 'one' },
      [second.id]: { section: 'media', itemId: 'flow' },
    },
  };
  const result = removeProjectFromWorkspace(workspace, first.id);
  assert.equal(result.activeProjectId, null);
  assert.deepEqual(result.projects.map((item) => item.id), [second.id]);
  assert.equal(result.selectionByProject[first.id], undefined);
  assert.deepEqual(result.selectionByProject[second.id], { section: 'media', itemId: 'flow' });
  assert.equal(removeProjectFromWorkspace(workspace, 'missing'), workspace);
});

test('deleting an inactive project preserves the current project and selection', () => {
  const active = createProject('Active');
  const inactive = createProject('Inactive');
  const workspace: PersistedWorkspace = {
    version: 1,
    activeProjectId: active.id,
    projects: [active, inactive],
    selectionByProject: { [active.id]: { section: 'h323', itemId: null } },
  };
  const result = removeProjectFromWorkspace(workspace, inactive.id);
  assert.equal(result.activeProjectId, active.id);
  assert.deepEqual(result.projects, [active]);
  assert.deepEqual(result.selectionByProject, workspace.selectionByProject);
});
