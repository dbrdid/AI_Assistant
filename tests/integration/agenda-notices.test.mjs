import assert from 'node:assert/strict';
import test from 'node:test';
import { agendaNoticeKey, diffAgendaSnapshots } from '../../frontend/Frontend_UI/src/data/agenda/agendaNoticeDiff.mjs';

const item = (kind, id, title, body = '') => ({ kind, id, title, body });
const project = items => ({ title: '기획', items });
const space = items => ({ team: { p1: project(items) } });

test('a missing baseline records the current agenda without creating notices', () => {
  const current = space({ 'memo:m1': item('memo', 'm1', '회의') });
  const result = diffAgendaSnapshots(null, current);
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.snapshot, current);
});

test('linked item additions, content changes and removals are detected', () => {
  const before = space({ 'memo:m1': item('memo', 'm1', '회의', '초안') });
  const current = space({
    'memo:m1': item('memo', 'm1', '회의', '수정'),
    'task:t1': item('task', 't1', '자료 준비'),
  });
  const addedOrChanged = diffAgendaSnapshots(before, current);
  assert.deepEqual(addedOrChanged.changes.map(change => [change.status, change.itemKey]).sort(), [
    ['added', 'task:t1'],
    ['changed', 'memo:m1'],
  ]);
  const removed = diffAgendaSnapshots(addedOrChanged.snapshot, space({ 'memo:m1': item('memo', 'm1', '회의', '수정') }));
  assert.deepEqual(removed.changes.map(change => [change.status, change.itemKey]), [['removed', 'task:t1']]);
});

test('unchanged snapshots do not repeat notices and notice keys remain stable', () => {
  const before = space({});
  const current = space({ 'memo:m1': item('memo', 'm1', '회의', '내용') });
  const first = diffAgendaSnapshots(before, current);
  const repeated = diffAgendaSnapshots(first.snapshot, current);
  assert.equal(first.changes.length, 1);
  assert.deepEqual(repeated.changes, []);
  assert.equal(agendaNoticeKey(first.changes[0]), agendaNoticeKey({ ...first.changes[0] }));
  assert.notEqual(agendaNoticeKey(first.changes[0]), agendaNoticeKey({ ...first.changes[0], body: '다른 내용' }));
});

test('a shared workspace is not baselined until its first sync is complete', () => {
  const current = space({ 'memo:m1': item('memo', 'm1', '회의') });
  const deferred = diffAgendaSnapshots(null, current, { readyWorkspaceIds: [] });
  assert.deepEqual(deferred.snapshot, {});
  const ready = diffAgendaSnapshots(deferred.snapshot, current, { readyWorkspaceIds: ['team'] });
  assert.deepEqual(ready.changes, []);
  assert.deepEqual(ready.snapshot, current);
});

test('unready sync preserves missing items until a complete sync can confirm removal', () => {
  const before = space({ 'memo:m1': item('memo', 'm1', '회의') });
  const partial = diffAgendaSnapshots(before, space({}), { readyWorkspaceIds: [] });
  assert.deepEqual(partial.changes, []);
  assert.ok(partial.snapshot.team.p1.items['memo:m1']);
  const complete = diffAgendaSnapshots(partial.snapshot, space({}), { readyWorkspaceIds: ['team'] });
  assert.deepEqual(complete.changes.map(change => change.status), ['removed']);
});

test('a workspace with lost access is forgotten rather than reported as deleted', () => {
  const before = space({ 'memo:m1': item('memo', 'm1', '회의') });
  const inaccessible = diffAgendaSnapshots(before, {}, { inaccessibleWorkspaceIds: ['team'] });
  assert.deepEqual(inaccessible.changes, []);
  assert.deepEqual(inaccessible.snapshot, {});
  const accessRestored = diffAgendaSnapshots(inaccessible.snapshot, space({}));
  assert.deepEqual(accessRestored.changes, []);
});
