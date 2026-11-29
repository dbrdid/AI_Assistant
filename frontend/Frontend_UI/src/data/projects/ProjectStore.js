// Projects, team members and project invites.
//   Shared workspace: the server is the source of truth. Edits go to the sync engine (local-sync saveLocal) and are
//   pushed with the bridge, exactly like memos and tasks. Reads come from the engine's records (pending edits included).
//   Personal workspace: never synced (same rule as memos and tasks), so projects stay on this device only.
//   Task links use the task's own projectId (synced with the task). Memo links use the server's note_projects in a
//   shared workspace. File links stay on this device: files in the vault are device files, not uploaded attachments.
import { useEffect, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import {
  list, saveList, scoped, useValue, runtime, maybeRuntime, runtimeSubscribe, readPreference, writePreference, emitRuntime, syncContext,
} from '../hooks';
import * as engine from '../../lib/stella/local-sync';
import { supabase } from '../../lib/stella/supabase';
import {
  LEADER_ROLE, canManageProject, projectFileChanges, projectFilesOf, projectOfFile, createProjectInvite, getProjectInviteQuota, isLeaderConflict, newProjectChanges,
  pendingInvites, projectInviteShareText, teamChanges, teamErrorMessage, wouldRemoveAllLeaders,
} from '../../lib/stella/project-team';
import { inviteMailErrorMessage, sendInviteMail } from '../../lib/stella/invite-mail';
import { alertUser } from '../alert';
import { filterProjects, PROJECT_STATUSES, verifyProjectSnapshot } from './projectOperations.mjs';

export { PROJECT_STATUSES };
export const isEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const EMPTY = Object.freeze([]);
const EMPTY_LINKS = Object.freeze({ memos: Object.freeze({}), files: Object.freeze({}) });
const EMPTY_SHARED = Object.freeze({ projects: EMPTY, members: EMPTY, invites: EMPTY, noteLinks: EMPTY, projectFiles: EMPTY, mark: '' });
const FIELDS = ['title', 'due', 'priority', 'status', 'alarm', 'assignee', 'place', 'desc'];
const KIND = { memo: 'memos', memos: 'memos', task: 'tasks', tasks: 'tasks', file: 'files', files: 'files' };
const kindOf = kind => KIND[kind] ?? (() => { throw new Error(`알 수 없는 항목 종류: ${kind}`); })();
const pickFields = fields => Object.fromEntries(FIELDS.filter(k => k in (fields ?? {})).map(k => [k, fields[k] ?? '']));

// ---------------------------------------------------------------------
// Shared workspace cache (engine records → synchronous reads for the screens)
// ---------------------------------------------------------------------
let shared = new Map();
let sharedSession = null;
const inflight = new Map();
const again = new Set();

function sharedEntry(rt, serverId) {
  if (sharedSession !== rt.session.id) { shared = new Map(); sharedSession = rt.session.id; quota = null; }
  const entry = shared.get(serverId);
  if (!entry) { void refreshShared(serverId); return EMPTY_SHARED; }
  return entry;
}

async function readShared(rt, serverId) {
  const out = {};
  for (const [key, entity] of [['projects', 'projects'], ['members', 'project_members'], ['invites', 'project_invites'], ['noteLinks', 'note_projects'], ['projectFiles', 'project_files'],
    ['groups', 'project_groups'], ['groupMembers', 'project_group_members'], ['itemAccess', 'item_group_access']]) {
    out[key] = (await engine.listLocal(rt.syncDb, serverId, entity)).map(r => r.data);
  }
  return out;
}

function refreshShared(serverId) {
  if (inflight.has(serverId)) { again.add(serverId); return inflight.get(serverId); }
  const run = (async () => {
    const rt = maybeRuntime();
    if (!rt) return;
    const next = await readShared(rt, serverId);
    if (maybeRuntime() !== rt || sharedSession !== rt.session.id) return;
    const mark = JSON.stringify(next);
    if (shared.get(serverId)?.mark === mark) return;
    shared.set(serverId, Object.freeze({ ...next, mark }));
    emitRuntime();
  })().catch(error => console.warn('[projects] 동기화 기록을 읽지 못했습니다', error)).finally(() => {
    inflight.delete(serverId);
    if (again.delete(serverId)) void refreshShared(serverId);
  });
  inflight.set(serverId, run);
  return run;
}

// Re-read after any runtime change (bridge results arrive this way). Coalesced so typing does not hammer the DB.
let refreshTimer = null;
runtimeSubscribe((domain) => {
  if (domain === 'prefs') return;
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const rt = maybeRuntime();
    const ws = rt?.store.getCurrentWorkspace();
    if (ws && !ws.personal && ws.serverId && sharedSession === rt.session.id && shared.has(ws.serverId)) void refreshShared(ws.serverId);
  }, 150);
});

// ---------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------
// readPreference caches the first fallback it is given for a key, so never trust the shape of a missing value.
const readLinks = () => readPreference(scoped('project-links'), EMPTY_LINKS) ?? EMPTY_LINKS;
const writeLinks = links => writePreference(scoped('project-links'), links);
const keysFor = (map, projectId) => Object.keys(map).filter(id => map[id] === projectId);

function taskIndex(tasks) {
  const out = {};
  for (const t of tasks) if (t.projectId) (out[t.projectId] ??= []).push(t.id);
  return out;
}

function buildPersonal(rows, tasks, links) {
  const byTask = taskIndex(tasks);
  return rows.map(p => ({
    ...p, members: p.members ?? EMPTY, invites: EMPTY,
    links: { memos: keysFor(links.memos, p.id), tasks: byTask[p.id] ?? EMPTY, files: keysFor(links.files, p.id) },
  }));
}

const METHOD_LABEL = { EMAIL: '메일', LINK: '링크' };
function buildShared(rt, entry, tasks, links) {
  const map = rt.store.serverMap;
  const byTask = taskIndex(tasks);
  return entry.projects
    .slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map(row => ({
      ...map.projectFromServer(row),
      createdAt: Date.parse(row.created_at) || 0,
      updatedAt: Date.parse(row.updated_at) || 0,
      revision: row.revision ?? null,
      sharedTable: row.table_properties,
      canEditSharedTable: wsCanEditTable(rt, row.workspace_id, row.id, entry.members),
      members: entry.members.filter(m => m.project_id === row.id)
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.name).localeCompare(String(b.name)))
        .map(m => ({ id: m.id, name: m.name, role: m.role, accountId: m.account_id })),
      // 그룹: 이 프로젝트의 그룹과 소속 멤버(권한 view·edit·manage)
      groups: (entry.groups ?? EMPTY).filter(g => g.project_id === row.id && !g.deleted_at)
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
        .map(g => ({ id: g.id, name: g.name, color: g.color,
          members: (entry.groupMembers ?? EMPTY).filter(gm => gm.group_id === g.id && !gm.deleted_at)
            .map(gm => ({ memberId: gm.member_id, access: gm.access })) })),
      invites: pendingInvites(entry.invites.map(data => ({ data })), row.id)
        .map(i => ({ id: i.id, email: i.email ?? '', method: METHOD_LABEL[i.method] ?? i.method, expiresAt: i.expires_at })),
      links: {
        memos: entry.noteLinks.filter(l => l.project_id === row.id).map(l => l.note_id),
        tasks: byTask[row.id] ?? EMPTY,
        // 공유 프로젝트의 클라우드 파일(project_files, 멤버 모두와 동기화) + 이 기기에서만 연결한 파일
        files: [...new Set([
          ...projectFilesOf(entry.projectFiles.map(data => ({ data })), row.id).map(file => file.asset_id),
          ...keysFor(links.files, row.id),
        ])],
      },
    }));
}

function wsCanEditTable(rt, serverId, projectId, members) {
  const workspace = rt.store.getCurrentWorkspace();
  return workspace.serverId === serverId && workspace.roleCode !== 'VIEWER' &&
    canManageProject({ me: rt.session.id, myRole: workspace.roleCode, members: members.filter(member => member.project_id === projectId) });
}

let view = { deps: null, value: EMPTY };

// ---- 그룹 (서버 함수로 저장하고 서버가 권한을 확인. 바뀐 내용은 동기화로 다른 기기에 전달) ----
export const GROUP_ACCESS = [['view', '보기'], ['edit', '편집'], ['manage', '관리']];
async function groupCall(name, args) {
  const { rt, ws } = current();
  if (ws.personal) throw new Error('그룹은 공유 공간의 프로젝트에서만 쓸 수 있어요');
  guardShared(ws);
  await rt.bridge.syncWorkspace(ws.id);   // 프로젝트·문서가 서버에 먼저 있어야 함
  const { data, error } = await supabase.rpc(name, { p_workspace_id: ws.serverId, ...args });
  if (error) throw new Error(messageOf(error));
  await rt.bridge.syncWorkspace(ws.id);   // 바뀐 그룹(과 권한이 바뀌면 전체 다시 받기)
  await refreshShared(ws.serverId);
  emitRuntime();
  return data;
}
export const saveGroup = (projectId, { id = null, name, color = null }) =>
  groupCall('save_project_group', { p_project_id: projectId, p_name: name, p_color: color, p_group_id: id });
export const deleteGroup = groupId => groupCall('delete_project_group', { p_group_id: groupId });
/** access: 'view'·'edit'·'manage', null이면 그룹에서 뺌 */
export const setGroupMember = (groupId, memberId, access) =>
  groupCall('set_group_member', { p_group_id: groupId, p_member_id: memberId, p_access: access });
/** 문서('memo')·할 일('task')을 볼 수 있는 그룹. 빈 목록이면 모두에게 */
export const setItemGroups = (kind, id, groupIds) =>
  groupCall('set_item_groups', { p_entity: kind === 'task' ? 'tasks' : 'notes', p_key: id, p_group_ids: groupIds });
/**
 * 이 문서·할 일에 대한 내 권한 (서버 item_access와 같은 규칙): 'open'(제한 없음) · 'view' · 'edit' · 'manage'.
 * 보기 권한이면 편집 화면을 읽기 전용으로 둔다. 고쳐 봐야 서버가 거절하고, 그 거절이 보내기 줄을 막기 때문.
 */
export async function itemAccessOf(kind, id) {
  const rt = maybeRuntime();
  const ws = rt?.store.getCurrentWorkspace();
  if (!ws?.serverId || !id) return 'open';
  const entity = kind === 'task' ? 'tasks' : 'notes';
  if (sharedSession !== rt.session.id || !shared.has(ws.serverId)) {
    await refreshShared(ws.serverId);
    if (maybeRuntime() !== rt || rt.store.getCurrentWorkspace()?.serverId !== ws.serverId) return 'unknown';
  }
  const entry = sharedEntry(rt, ws.serverId);
  const rows = (entry.itemAccess ?? EMPTY).filter(a => a.entity === entity && a.entity_key === id && !a.deleted_at);
  if (!rows.length) return 'open';
  const me = rt.session.id;
  const creator = (await engine.getLocal(rt.syncDb, ws.serverId, entity, id).catch(() => null))?.data?.created_by;
  if (creator === me || ws.roleCode === 'OWNER') return 'manage';
  let best = 0;
  for (const a of rows) {
    const group = (entry.groups ?? EMPTY).find(g => g.id === a.group_id && !g.deleted_at);
    if (!group) continue;
    if (entry.members.some(m => m.project_id === group.project_id && m.account_id === me && !m.deleted_at && String(m.role).trim() === LEADER_ROLE)) return 'manage';
    for (const gm of entry.groupMembers ?? EMPTY) {
      if (gm.group_id !== group.id || gm.deleted_at) continue;
      if (entry.members.find(m => m.id === gm.member_id && !m.deleted_at)?.account_id === me) best = Math.max(best, { view: 1, edit: 2, manage: 3 }[gm.access] ?? 0);
    }
  }
  return ['view', 'view', 'edit', 'manage'][best];
}
/** 화면용: 그룹·공개 범위가 바뀌면 다시 계산 */
export function useItemAccess(kind, id) {
  const projects = useProjects();
  // 공유 공간의 기존 항목은 확인이 끝날 때까지 'unknown'(읽기 전용으로 다룸): 그사이 자동 저장이 서버에서 거절되지 않게
  const [access, setAccess] = useState(() => (id && maybeRuntime()?.store.getCurrentWorkspace()?.serverId ? 'unknown' : 'open'));
  useEffect(() => { let alive = true; itemAccessOf(kind, id).then(a => alive && setAccess(a)).catch(() => alive && setAccess('open')); return () => { alive = false; }; }, [kind, id, projects]);
  return access;
}

/** 이 문서·할 일을 볼 수 있는 그룹 id 목록 (빈 목록 = 모두) */
export function itemGroupsOf(kind, id) {
  const rt = maybeRuntime();
  const ws = rt?.store.getCurrentWorkspace();
  if (!ws?.serverId) return EMPTY;
  const entity = kind === 'task' ? 'tasks' : 'notes';
  return (sharedEntry(rt, ws.serverId).itemAccess ?? EMPTY)
    .filter(a => a.entity === entity && a.entity_key === id && !a.deleted_at).map(a => a.group_id);
}
export function getProjects() {
  const rt = maybeRuntime();
  if (!rt) return EMPTY;
  const ws = rt.store.getCurrentWorkspace();
  if (rt.closedSpaces.has(ws.id)) return EMPTY;
  const tasks = rt.store.getTasks();
  const links = readLinks();
  const base = ws.personal ? list('projects') : ws.serverId ? sharedEntry(rt, ws.serverId) : EMPTY_SHARED;
  const deps = [rt, ws.id, ws.roleCode, tasks, links, base];
  if (view.deps && deps.every((d, i) => d === view.deps[i])) return view.value;
  const value = Object.freeze(ws.personal ? buildPersonal(base, tasks, links) : buildShared(rt, base, tasks, links));
  view = { deps, value };
  return value;
}
export const useProjects = () => useValue(getProjects);
export const subscribeProjects = runtimeSubscribe;
export const getProject = id => getProjects().find(p => p.id === id) ?? null;
export const queryProjects = filters => filterProjects(getProjects(), filters);
export const projectScope = () => {
  const { rt, ws } = current();
  return { workspaceId: ws.id, accountId: rt.session.id };
};
export const projectOf = (kind, id) => getProjects().find(p => p.links[kindOf(kind)].includes(id)) ?? null;

export async function getAgendaProjectsAcrossWorkspaces() {
  const rt = maybeRuntime();
  if (!rt) return [];
  const workspaces = rt.store.getWorkspaces().filter(ws => !rt.closedSpaces.has(ws.id));
  const allTasks = rt.store.getAllTasks();
  const out = [];

  for (const ws of workspaces) {
    const links = readPreference(`${ws.id}:project-links`, EMPTY_LINKS) ?? EMPTY_LINKS;
    const localFiles = readPreference(`${ws.id}:files`, EMPTY) ?? EMPTY;
    const tasks = allTasks.filter(task => task.workspaceId === ws.id);

    if (ws.personal || !ws.serverId) {
      const rows = readPreference(`${ws.id}:projects`, EMPTY) ?? EMPTY;
      out.push(...buildPersonal(rows, tasks, links).map(project => ({
        ...project,
        workspaceId: ws.id,
        files: localFiles,
      })));
      continue;
    }

    const [projectRows, noteRows, projectFileRows, assetRows] = await Promise.all([
      engine.listLocal(rt.syncDb, ws.serverId, 'projects'),
      engine.listLocal(rt.syncDb, ws.serverId, 'note_projects'),
      engine.listLocal(rt.syncDb, ws.serverId, 'project_files'),
      engine.listLocal(rt.syncDb, ws.serverId, 'assets'),
    ]);
    if (maybeRuntime() !== rt) return [];

    const byTask = taskIndex(tasks);
    const assets = new Map(assetRows.map(row => [row.key, row.data]).filter(([, asset]) =>
      asset?.purpose === 'ATTACHMENT' && asset.status === 'AVAILABLE' && !asset.deleted_at));
    const cloudFiles = projectFileRows.map(row => ({ data: row.data }));
    for (const row of projectRows) {
      const data = row.data;
      if (!data || data.deleted_at) continue;
      const project = rt.store.serverMap.projectFromServer(data);
      const linkedCloudFiles = projectFilesOf(cloudFiles, data.id).map(file => file.asset_id);
      const fileIds = [...new Set([...linkedCloudFiles, ...keysFor(links.files, data.id)])];
      const files = fileIds.map(id => {
        const cloudFile = assets.get(id);
        const localFile = localFiles.find(file => file.id === id);
        if (cloudFile) return { id, name: cloudFile.original_name || '파일', createdAt: Date.parse(cloudFile.created_at) || 0 };
        return localFile ?? null;
      }).filter(Boolean);
      out.push({
        ...project,
        id: data.id,
        workspaceId: ws.id,
        links: {
          memos: noteRows.filter(link => link.data.project_id === data.id).map(link => link.data.note_id),
          tasks: byTask[data.id] ?? EMPTY,
          files: fileIds,
        },
        files,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------
// Write helpers
// ---------------------------------------------------------------------
const messageOf = error => {
  const team = teamErrorMessage(error);
  return team.startsWith('요청을 처리하지 못했어요') ? String(error?.message ?? error) : team;
};
// Screens call these synchronously. Report failures instead of throwing into a press handler.
function safely(fn, fallback = null) {
  try { return fn(); } catch (error) { alertUser('저장하지 못했어요', messageOf(error)); return fallback; }
}
function background(promise) {
  promise.catch(error => alertUser('서버에 저장하지 못했어요', messageOf(error)));
}
function current() {
  const rt = runtime();
  return { rt, ws: rt.store.getCurrentWorkspace() };
}
function guardShared(ws) {
  if (runtime().closedSpaces.has(ws.id)) throw new Error('이 공유 공간에 대한 접근이 종료됐어요.');
  if (!ws.serverId) throw new Error('이 공간은 아직 서버에 연결되지 않았어요. 동기화된 뒤 다시 시도해 주세요');
  if (ws.roleCode === 'VIEWER') throw new Error('보기 전용 멤버는 할 수 없어요');
}
function guardManage(rt, ws, projectId) {
  guardShared(ws);
  const members = sharedEntry(rt, ws.serverId).members.filter(m => m.project_id === projectId);
  if (!canManageProject({ me: rt.session.id, myRole: ws.roleCode, members })) throw new Error('프로젝트 팀장만 할 수 있어요');
}
const myName = () => {
  const s = readPreference('settings', {});
  return (s.profile?.name || '나').slice(0, 20);
};

// Hand changes to the sync engine, then push. `before` first hands pending memo/task saves over so links never
// reach the server before the record they point at.
async function pushShared(rt, ws, changes, { before = false, onConflict, handoffKey } = {}) {
  if (!changes.length) return;
  if (before) {
    const result = await rt.bridge.syncWorkspace(ws.id);
    if (result?.status === 'CLOSED') throw new Error('이 공유 공간에 대한 접근이 종료됐어요.');
  }
  if (maybeRuntime() !== rt || rt.store.getCurrentWorkspace().id !== ws.id) throw new Error('공간이 바뀌었어요.');
  guardShared(rt.store.getCurrentWorkspace());
  const operationIds = [];
  for (let i = 0; i < changes.length; i += 100) {
    operationIds.push(await engine.saveLocal(syncContext(ws.serverId), changes.slice(i, i + 100), handoffKey ? { handoffKey } : undefined));
  }
  await refreshShared(ws.serverId);
  const result = await rt.bridge.syncWorkspace(ws.id);
  await refreshShared(ws.serverId);
  if (result?.status === 'CLOSED') throw new Error('이 공유 공간에 대한 접근이 종료됐어요.');
  if (result?.status === 'ERROR') throw new Error(result.error || '동기화하지 못했어요');
  const flush = result?.flush;
  if (flush?.status === 'CONFLICT') {
    if (onConflict) {
      const outbox = await engine.listOutbox(rt.syncDb, ws.serverId);
      const pending = outbox.find(row => row.seq === flush.outboxSeq && operationIds.includes(row.operationId));
      if (pending) onConflict(pending);
    }
    throw Object.assign(new Error(flush.conflicts?.some(isLeaderConflict) ? teamErrorMessage({ code: 'NOT_PROJECT_LEADER' }) : '다른 기기의 수정과 겹쳤어요. 동기화 상태를 확인해 주세요'), { code: 'PROJECT_CONFLICT' });
  }
  if (flush?.status === 'BLOCKED') throw new Error(flush.error || '서버가 저장을 거절했어요');
  if (flush?.status === 'OFFLINE') rt.bridge.requestSync(0);
  return result;
}

async function resolveSharedTableConflict(rt, ws, projectId, seq, choice) {
  if (maybeRuntime() !== rt || rt.store.getCurrentWorkspace().id !== ws.id) throw new Error('공간이 바뀌었어요.');
  guardManage(rt, rt.store.getCurrentWorkspace(), projectId);
  const result = await rt.bridge.resolve(ws.id, seq, choice);
  await refreshShared(ws.serverId);
  if (result?.status === 'OK' && result.flush?.status === 'OFFLINE') {
    rt.bridge.requestSync(0);
    return { pending: choice !== 'use_server' };
  }
  if (result?.status !== 'OK' || result.flush?.status !== 'DONE') throw new Error('동기화를 완료하지 못했어요. 다시 연결한 뒤 확인해 주세요.');
  return { pending: false };
}

export async function findSharedTableCellConflict(projectId, rowKey, key) {
  const { rt, ws } = current();
  guardManage(rt, ws, projectId);
  for (const pending of await engine.listConflicts(rt.syncDb, ws.serverId)) {
    const [item] = pending.items;
    if (!pending.canKeep || pending.items.length !== 1 || item?.entity !== 'projects' || item.id !== projectId) continue;
    const field = item.fields.find(candidate => candidate.field === 'table_properties');
    if (!field?.base || !field.mine || !field.server ||
        !engine.sameValue(field.base.fields, field.mine.fields) || !engine.sameValue(field.mine.fields, field.server.fields)) continue;
    const base = field.base.properties?.[rowKey]?.[key];
    const local = field.mine.properties?.[rowKey]?.[key];
    const remote = field.server.properties?.[rowKey]?.[key];
    if (engine.sameValue(base, local) || engine.sameValue(base, remote) || engine.sameValue(local, remote)) continue;
    return { local, remote, resolve: choice => resolveSharedTableConflict(rt, ws, projectId, pending.outboxSeq, choice) };
  }
  return null;
}

export async function saveSharedProjectTable(projectId, expected, table) {
  const { rt, ws } = current();
  guardManage(rt, ws, projectId);
  const record = await engine.getLocal(rt.syncDb, ws.serverId, 'projects', projectId);
  if (maybeRuntime() !== rt || rt.store.getCurrentWorkspace().id !== ws.id) throw new Error('공간이 바뀌었어요.');
  guardManage(rt, rt.store.getCurrentWorkspace(), projectId);
  const latestTable = record?.data?.table_properties;
  const nextTable = engine.sameValue(latestTable, expected) ? table : engine.mergeTableProperties(expected, table, latestTable);
  if (!latestTable || record.data.deleted_at || record.serverRevision == null || !nextTable) {
    throw new Error('다른 기기에서 표가 바뀌었어요. 최신 값을 확인한 뒤 다시 편집해 주세요.');
  }
  const result = await pushShared(rt, ws, [{
    kind: 'update', entity: 'projects', id: projectId, data: { table_properties: nextTable },
    tableBase: { revision: record.serverRevision, properties: latestTable },
  }], {
    onConflict: pending => {
      const [conflict] = pending.conflicts;
      const remoteTable = conflict?.server?.table_properties;
      if (pending.conflicts.length !== 1 || conflict.reason !== 'REVISION_MISMATCH' || conflict.server?.deleted_at ||
          !engine.sameValue(expected.fields, table.fields) || !engine.sameValue(table.fields, remoteTable?.fields)) return;
      throw Object.assign(new Error('같은 표의 수정이 겹쳤어요.'), {
        remoteTable,
        resolveTableConflict: choice => resolveSharedTableConflict(rt, ws, projectId, pending.seq, choice),
      });
    },
  });
  return { pending: result?.flush?.status === 'OFFLINE' };
}

// ---------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------
function saveNewProject(fields, waitForSync = false, creationId) {
  const { rt, ws } = current();
  const id = creationId ?? randomUUID();
  const me = { accountId: rt.session.id, name: myName(), memberId: randomUUID() };
  const values = pickFields(fields);
  if (ws.personal) {
    const existing = creationId && getProject(id);
    if (existing) return existing;
    const now = Date.now();
    const row = { id, ...values, members: [{ id: me.memberId, name: me.name, role: LEADER_ROLE, accountId: me.accountId }], createdAt: now, updatedAt: now };
    saveList('projects', [row, ...list('projects')]);
    return row;
  }
  guardShared(ws);
  const data = rt.store.serverMap.projectData(values);
  const row = { id, ...values };
  const saving = pushShared(rt, ws, newProjectChanges(id, data, me),
    creationId ? { handoffKey: `project-create:${ws.serverId}:${id}` } : undefined);
  if (waitForSync) return saving.then(
    result => ({ ...row, syncPending: result?.flush?.status === 'OFFLINE' }),
    error => {
      if (maybeRuntime() !== rt || rt.store.getCurrentWorkspace().id !== ws.id || rt.closedSpaces.has(ws.id) || !getProject(id)) throw error;
      alertUser('동기화를 확인해 주세요', messageOf(error));
      return { ...row, syncPending: true };
    },
  );
  background(saving);
  return row;
}

export const addProject = fields => safely(() => saveNewProject(fields));
function startProjectUpdate(id, fields, expected) {
  const { rt, ws } = current();
  const values = pickFields(fields);
  const before = getProject(id);
  verifyProjectSnapshot(before, expected);
  if (ws.personal) {
    saveList('projects', list('projects').map(p => (p.id === id
      ? { ...p, ...values, updatedAt: Math.max(Date.now(), (p.updatedAt ?? 0) + 1) } : p)));
    return null;
  }
  guardManage(rt, ws, id);
  const changed = Object.fromEntries(Object.entries(values).filter(([k, v]) => before[k] !== v));
  if (!Object.keys(changed).length) return null;
  const data = rt.store.serverMap.projectData(changed);
  return pushShared(rt, ws, [{
    kind: 'update', entity: 'projects', id, data,
    ...(expected && before.revision != null && 'progress_status' in data && {
      projectBase: { revision: before.revision, progressStatus: rt.store.serverMap.projectData({ status: before.status }).progress_status },
    }),
  }]);
}

export const updateProject = (id, fields) => safely(() => {
  const saving = startProjectUpdate(id, fields);
  if (saving) background(saving);
  return true;
}, false);

export async function saveProject(fields, { scope, id, expected, creationId } = {}) {
  const { rt, ws } = current();
  if (!scope || scope.workspaceId !== ws.id || scope.accountId !== rt.session.id || rt.closedSpaces.has(ws.id)) {
    throw new Error('프로젝트를 열었던 공간에서 다시 시도해 주세요.');
  }
  const values = typeof fields.title === 'string' ? { ...fields, title: fields.title.trim() } : fields;
  if (!id && !values.title) throw new Error('제목을 입력해 주세요.');
  if ('title' in fields && !values.title) throw new Error('제목을 입력해 주세요.');
  if ('status' in values && !PROJECT_STATUSES.includes(values.status)) throw new Error('프로젝트 상태를 확인해 주세요.');
  if (!id) {
    const project = await saveNewProject(values, true, creationId);
    if (maybeRuntime() !== rt || rt.store.getCurrentWorkspace().id !== ws.id || rt.closedSpaces.has(ws.id)) {
      throw new Error('공간이 바뀌었어요. 저장 결과는 원래 공간에서 확인해 주세요.');
    }
    return { status: project.syncPending ? 'pending' : 'saved', project };
  }
  try {
    const result = await startProjectUpdate(id, values, expected);
    if (maybeRuntime() !== rt || rt.store.getCurrentWorkspace().id !== ws.id || rt.closedSpaces.has(ws.id)) {
      throw new Error('공간이 바뀌었어요. 저장 결과는 원래 공간에서 확인해 주세요.');
    }
    const project = getProject(id);
    if (!project || ('status' in values && project.status !== values.status)) {
      throw new Error('저장된 프로젝트를 확인하지 못했어요. 목록에서 현재 상태를 확인해 주세요.');
    }
    return { status: result?.flush?.status === 'OFFLINE' ? 'pending' : 'saved', project };
  } catch (error) {
    if (error.code === 'PROJECT_CONFLICT') return { status: 'conflict', message: error.message };
    throw error;
  }
}

export const deleteProject = id => safely(() => {
  const { rt, ws } = current();
  if (ws.personal) {
    saveList('projects', list('projects').filter(p => p.id !== id));
    const links = readLinks();
    const drop = map => Object.fromEntries(Object.entries(map).filter(([, p]) => p !== id));
    writeLinks({ memos: drop(links.memos), files: drop(links.files) });
    for (const t of rt.store.getTasks()) if (t.projectId === id) rt.store.updateTask(t.id, { projectId: null, project: '' });
    return true;
  }
  guardManage(rt, ws, id);
  const links = readLinks();
  if (Object.values(links.files).some(p => p === id)) {
    const files = Object.fromEntries(Object.entries(links.files).filter(([, p]) => p !== id));
    writeLinks({ ...links, files });
  }
  background(pushShared(rt, ws, [{ kind: 'delete', entity: 'projects', id }]));
  return true;
}, false);

// ---------------------------------------------------------------------
// Links (one project per item, like the screens show)
// ---------------------------------------------------------------------
function setLinks(projectId, kind, ids) {
  const { rt, ws } = current();
  const k = kindOf(kind);
  if (k === 'tasks') {
    const projectTitle = projectId ? (getProject(projectId)?.title ?? '') : '';
    for (const id of ids) {
      const task = rt.store.getTask(id);
      if (task && ((task.projectId ?? null) !== projectId || (task.project ?? '') !== projectTitle)) {
        rt.store.updateTask(id, { projectId, project: projectTitle });
      }
    }
    return true;
  }
  if (k === 'files' || ws.personal) {
    const links = readLinks();
    const map = { ...links[k] };
    for (const id of ids) { if (projectId) map[id] = projectId; else delete map[id]; }
    writeLinks({ ...links, [k]: map });
    return true;
  }
  guardShared(ws);
  const noteLinks = sharedEntry(rt, ws.serverId).noteLinks;
  const changes = [];
  for (const id of ids) {
    for (const l of noteLinks) {
      if (l.note_id === id && l.project_id !== projectId) changes.push({ kind: 'unlink', entity: 'note_projects', data: { note_id: id, project_id: l.project_id } });
    }
    if (projectId && !noteLinks.some(l => l.note_id === id && l.project_id === projectId)) {
      changes.push({ kind: 'link', entity: 'note_projects', data: { note_id: id, project_id: projectId } });
    }
  }
  background(pushShared(rt, ws, changes, { before: true }));
  return true;
}
export const linkItems = (projectId, kind, ids) => safely(() => setLinks(projectId, kind, ids), false);
export const unlinkItems = (kind, ids) => safely(() => setLinks(null, kind, ids), false);
export const setItemProject = (kind, id, projectId) => safely(() => setLinks(projectId || null, kind, [id]), false);

// 공유 프로젝트의 클라우드 파일 연결 (project_files). 서버에 먼저 맞춘 뒤 보내고, 실패하면 오류를 던짐
function guardLink(ws) {
  guardShared(ws);
  if (ws.roleCode !== 'OWNER' && ws.roleCode !== 'EDITOR') throw new Error('연결 권한이 있는 공간 멤버만 할 수 있어요');
}
export async function linkProjectFiles(projectId, assetIds) {
  const { rt, ws } = current();
  if (ws.personal) throw new Error('공유 프로젝트에서만 클라우드 파일을 연결할 수 있어요');
  guardLink(ws);
  const rows = await engine.listLocal(rt.syncDb, ws.serverId, 'project_files');
  const changes = [...new Set(assetIds)].flatMap(id => projectFileChanges.move(id, projectOfFile(rows, id), projectId));
  await pushShared(rt, ws, changes, { before: true });
}
export async function unlinkProjectFiles(projectId, assetIds) {
  const { rt, ws } = current();
  if (ws.personal) throw new Error('공유 프로젝트에서만 클라우드 파일 연결을 해제할 수 있어요');
  guardManage(rt, ws, projectId);
  const rows = await engine.listLocal(rt.syncDb, ws.serverId, 'project_files');
  const linked = new Set(projectFilesOf(rows, projectId).map(file => file.asset_id));
  const changes = [...new Set(assetIds)].filter(id => linked.has(id)).flatMap(id => projectFileChanges.unlink(projectId, id));
  await pushShared(rt, ws, changes, { before: true });
}

// ---------------------------------------------------------------------
// Team members
// ---------------------------------------------------------------------
function editPersonalMembers(edit) {
  saveList('projects', edit(list('projects')));
  return true;
}

export const updateMember = (projectId, memberId, fields) => safely(() => {
  const { rt, ws } = current();
  const changes = teamChanges.edit(memberId, { name: fields.name, role: fields.role }); // validates both spaces
  if (ws.personal) {
    const data = changes[0].data;
    return editPersonalMembers(rows => rows.map(p => (p.id !== projectId ? p
      : { ...p, members: p.members.map(m => (m.id === memberId ? { ...m, ...data } : m)), updatedAt: Date.now() })));
  }
  guardManage(rt, ws, projectId);
  background(pushShared(rt, ws, changes));
  return true;
}, false);

export const moveMembers = (fromId, toId, ids) => safely(() => {
  const { rt, ws } = current();
  if (ws.personal) {
    return editPersonalMembers(rows => {
      const moving = rows.find(p => p.id === fromId)?.members.filter(m => ids.includes(m.id)) ?? [];
      return rows.map(p => (p.id === fromId ? { ...p, members: p.members.filter(m => !ids.includes(m.id)) }
        : p.id === toId ? { ...p, members: [...p.members, ...moving] } : p));
    });
  }
  guardManage(rt, ws, fromId);
  guardManage(rt, ws, toId);
  background(pushShared(rt, ws, teamChanges.move(ids, toId)));
  return true;
}, false);

export const removeMembers = (projectId, ids) => safely(() => {
  const { rt, ws } = current();
  const members = getProject(projectId)?.members ?? [];
  if (ws.personal) {
    if (wouldRemoveAllLeaders(members, ids)) throw new Error('팀장은 모두 삭제할 수 없어요');
    return editPersonalMembers(rows => rows.map(p => (p.id === projectId ? { ...p, members: p.members.filter(m => !ids.includes(m.id)) } : p)));
  }
  guardManage(rt, ws, projectId);
  background(pushShared(rt, ws, teamChanges.remove(members, ids)));
  return true;
}, false);

// ---------------------------------------------------------------------
// Invites (server only: a personal project has no server record to invite into)
// ---------------------------------------------------------------------
let quota = null;
let quotaLoading = false;
function loadQuota() {
  if (quotaLoading || !maybeRuntime()) return;
  quotaLoading = true;
  const session = maybeRuntime().session.id;
  getProjectInviteQuota(supabase)
    .then(q => { if (maybeRuntime()?.session.id === session) { quota = q; emitRuntime(); } })
    .catch(error => console.warn('[projects] 초대 횟수를 불러오지 못했습니다', error))
    .finally(() => { quotaLoading = false; });
}
// Re-renders when the server quota arrives: { limit, used, remaining } or null while loading
export const useInviteQuota = () => useValue(() => { if (!quota) loadQuota(); return quota; });

export async function addInvite(projectId, { email, method, maxUses = 1 }) {
  const { rt, ws } = current();
  if (ws.personal) throw new Error('개인 공간의 프로젝트는 이 기기에만 있어서 초대할 수 없어요. 공유 공간에서 프로젝트를 만들어 주세요');
  guardManage(rt, ws, projectId);
  // The invite RPC needs the project on the server: push pending saves first.
  await rt.bridge.syncWorkspace(ws.id);
  const record = await engine.getLocal(rt.syncDb, ws.serverId, 'projects', projectId);
  if (!record || record.pending) throw new Error('프로젝트가 아직 서버에 저장되지 않았어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요');
  let invite;
  try { invite = await createProjectInvite(supabase, projectId, { method, email, maxUses }); }
  catch (error) { throw new Error(messageOf(error)); }
  quota = invite.quota ?? quota;
  let mailed = false;
  let mailError = '';
  if (invite.method === 'EMAIL') {
    try { await sendInviteMail(supabase, { code: invite.code }); mailed = true; }
    catch (error) { mailError = inviteMailErrorMessage(error); }
  }
  await rt.bridge.syncWorkspace(ws.id);   // pull the new pending invite row
  await refreshShared(ws.serverId);
  emitRuntime();
  const projectName = getProject(projectId)?.title ?? '';
  return {
    code: invite.code, expiresAt: invite.expires_at, mailed, mailError,
    shareText: projectInviteShareText({ projectName, code: invite.code, expiresAt: invite.expires_at }),
  };
}
