import { getAllMemos, memoTitle } from '../memos/MemoStore';
import { getAgendaProjectsAcrossWorkspaces } from '../projects/ProjectStore';
import { getAllTasks } from '../tasks/TaskStore';
import { addNotice } from '../notices/NoticeStore';
import { maybeRuntime, readPreference, runtimeSubscribe, writePreference } from '../hooks';
import { ROUTES } from '../../navigation/routes';
import { agendaChangeSegments, agendaNoticeKey, diffAgendaSnapshots } from './agendaNoticeDiff.mjs';

const SNAPSHOT_KEY = 'agenda-notice-snapshots';
const DEBOUNCE_MS = 1400;
const RETRY_MS = 500;
const KIND_LABELS = { memo: '메모', task: '일정과 할 일', file: '파일' };
const CHANGE_LABELS = { added: '안건 추가', changed: '내용 바뀜', removed: '삭제' };

function agendaItem(item) {
  return {
    kind: item.kind,
    id: item.id,
    title: item.title || '(제목 없음)',
    body: item.body ?? '',
    fields: item.fields ?? null,
  };
}

async function collectSnapshot(rt) {
  const workspaces = rt.store.getWorkspaces().filter(workspace => !rt.closedSpaces.has(workspace.id));
  const snapshot = Object.fromEntries(workspaces.map(workspace => [workspace.id, {}]));
  const memos = new Map(getAllMemos().map(memo => [`${memo.workspaceId}:${memo.id}`, memo]));
  const tasks = new Map(getAllTasks().map(task => [`${task.workspaceId}:${task.id}`, task]));
  const projects = await getAgendaProjectsAcrossWorkspaces();
  if (maybeRuntime() !== rt) return null;

  for (const project of projects) {
    const items = {};
    for (const id of project.links.memos) {
      const memo = memos.get(`${project.workspaceId}:${id}`);
      if (memo) items[`memo:${id}`] = agendaItem({ kind: 'memo', id, title: memoTitle(memo), body: memo.body });
    }
    for (const id of project.links.tasks) {
      const task = tasks.get(`${project.workspaceId}:${id}`);
      if (!task || task.deletedAt) continue;
      const when = `${task.date}${task.start ? ` ${task.start}` : ''}, ${task.status}`;
      items[`task:${id}`] = agendaItem({
        kind: 'task',
        id,
        title: task.title,
        body: task.desc ? `${when}\n${task.desc}` : when,
        fields: {
          date: task.date ?? '',
          start: task.start ?? '',
          endDate: task.endDate ?? '',
          status: task.status ?? '',
          assignee: task.assignee ?? '',
          place: task.place ?? '',
          desc: task.desc ?? '',
        },
      });
    }
    const files = new Map((project.files ?? []).map(file => [file.id, file]));
    for (const id of project.links.files) {
      const file = files.get(id);
      if (file) items[`file:${id}`] = agendaItem({
        kind: 'file',
        id,
        title: file.name,
        body: '',
      });
    }
    snapshot[project.workspaceId][project.id] = {
      title: project.title || '(제목 없음)',
      items,
    };
  }
  return { snapshot, workspaceIds: workspaces.map(workspace => workspace.id) };
}

function syncReady(workspace, result, state) {
  if (workspace.personal) return true;
  const pull = result?.pull?.status;
  const status = state?.workspaces?.[workspace.id];
  return result?.status === 'OK'
    && ['OK', 'UP_TO_DATE', 'RESYNCED'].includes(pull)
    && result.flush?.status === 'DONE'
    && !result.handOff
    && status?.waiting === 0
    && status.pending === 0
    && status.conflicts === 0
    && status.failed === 0
    && !status.lastError;
}

function noticeFor(change) {
  const action = CHANGE_LABELS[change.status];
  const itemKind = KIND_LABELS[change.kind] ?? '안건';
  const before = change.before;
  const after = change.after;
  const excerpt = value => String(value ?? '').slice(0, 300);
  const detectedAt = Date.now();
  return {
    key: agendaNoticeKey(change),
    kind: 'agenda',
    title: `${change.projectTitle} ${action}`,
    body: `${itemKind}, ${change.title}`,
    route: ROUTES.AgendaCompare,
    params: {
      workspaceId: change.workspaceId,
      projectId: change.projectId,
      projectTitle: change.projectTitle,
      detectedAt,
      agendaChange: {
        key: change.itemKey,
        kind: change.kind,
        id: change.id,
        status: change.status,
        title: change.title,
        titleBefore: excerpt(before?.title),
        bodyBefore: excerpt(before?.body),
        bodyAfter: excerpt(after?.body),
        titleChanged: !!before && !!after && before.title !== after.title,
        bodyChanged: !!before && !!after && before.body !== after.body,
        hasBefore: !!before,
        detectedAt,
        segments: agendaChangeSegments(change),
      },
    },
    at: detectedAt,
  };
}

let activeStop = null;

export function startAgendaNoticeEngine() {
  if (activeStop) return activeStop;
  const rt = maybeRuntime();
  if (!rt) return () => {};
  let active = true;
  let running = false;
  let rerun = false;
  let timer = null;
  let unsubscribe;

  const schedule = (delay = DEBOUNCE_MS) => {
    if (!active) return;
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  };

  async function run() {
    timer = null;
    if (!active || maybeRuntime() !== rt) return;
    if (running) { rerun = true; return; }
    if (rt.bridge.isSyncing()) { schedule(RETRY_MS); return; }
    running = true;
    try {
      const syncState = await rt.bridge.status();
      if (!active || maybeRuntime() !== rt) return;
      const collected = await collectSnapshot(rt);
      if (!active || maybeRuntime() !== rt || !collected) return;
      if (rt.bridge.isSyncing()) { schedule(RETRY_MS); return; }

      const workspaceList = rt.store.getWorkspaces();
      const readyWorkspaceIds = workspaceList
        .filter(workspace => syncReady(workspace, rt.lastAgendaSyncResults?.[workspace.id], syncState))
        .map(workspace => workspace.id);
      const inaccessibleWorkspaceIds = workspaceList
        .filter(workspace => rt.closedSpaces.has(workspace.id))
        .map(workspace => workspace.id);
      const previous = readPreference(SNAPSHOT_KEY, null);
      const previouslyTracked = Object.keys(previous ?? {});
      for (const workspaceId of previouslyTracked) {
        if (!workspaceList.some(workspace => workspace.id === workspaceId)) inaccessibleWorkspaceIds.push(workspaceId);
      }

      const result = diffAgendaSnapshots(previous, collected.snapshot, {
        readyWorkspaceIds,
        inaccessibleWorkspaceIds,
      });
      for (const change of result.changes) addNotice(noticeFor(change));
      if (previous === null || JSON.stringify(previous) !== JSON.stringify(result.snapshot)) {
        writePreference(SNAPSHOT_KEY, result.snapshot);
      }
    } catch (error) {
      console.warn('[agenda-notices] 안건 변경을 확인하지 못했습니다', error);
    } finally {
      running = false;
      if (rerun) { rerun = false; schedule(); }
    }
  }

  unsubscribe = runtimeSubscribe((domain, detail) => {
    if (domain === 'prefs' && (detail === SNAPSHOT_KEY || detail === 'notices')) return;
    schedule();
  });
  activeStop = () => {
    active = false;
    clearTimeout(timer);
    unsubscribe();
    activeStop = null;
  };

  schedule(0);
  void rt.bridge.syncAll().then(result => {
    if (!active || maybeRuntime() !== rt) return;
    rt.lastAgendaSyncResults = result;
    schedule(0);
  }).catch(error => {
    if (!active) return;
    console.warn('[agenda-notices] 시작 동기화를 완료하지 못했습니다', error);
    schedule(0);
  });

  return activeStop;
}
