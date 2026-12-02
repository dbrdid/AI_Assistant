import test from 'node:test';
import assert from 'node:assert/strict';
import { agendaChangeSegments } from '../../frontend/Frontend_UI/src/data/agenda/agendaNoticeDiff.mjs';
import {
  agendaChangeSelectionKey,
  agendaChangeReport,
  isAgendaChangeQuestion,
  selectedAgendaChanges,
  selectAgendaChangesForQuestion,
  summarizeAgendaChanges,
} from '../../frontend/Frontend_UI/src/services/ai/agendaChangeSummary.mjs';
import { pullUntilAgendaWorkspaceIsCurrent } from '../../frontend/Frontend_UI/src/integration/agendaWorkspaceFreshness.mjs';

const policy = {
  route: 'external',
  allowedProviders: ['external'],
  consent: { external: true },
  excluded: false,
};

function fixture(overrides = {}) {
  const changes = [{
    id: 'memo-1',
    kind: 'memo',
    status: 'changed',
    title: '회의 준비',
    titleBefore: '회의 준비',
    bodyBefore: '시작 문장\n이전 결정\n중간 문장\n이전 담당\n마지막 문장',
    bodyAfter: '시작 문장\n새 결정\n중간 문장\n새 담당\n마지막 문장',
    hasBefore: true,
    projectTitle: '수업 준비',
    workspaceId: 'workspace-1',
    detectedAt: '2026-11-29T04:05:00.000Z',
  }];
  const calls = [];
  return {
    changes,
    calls,
    summarize: input => summarizeAgendaChanges(input, {
      getPolicy: async () => overrides.policy ?? policy,
      resolveSource: async change => overrides.resolveSource === null ? null : ({
        record: { id: change.id, revision: 1 },
        workspaceId: change.workspaceId,
        serverWorkspaceId: 'server-workspace-1',
        policy: overrides.sourcePolicy ?? policy,
      }),
      verifySources: async () => {
        if (overrides.verifyError) throw overrides.verifyError;
      },
      invokeAI: async request => {
        calls.push(request);
        if (overrides.aiError) throw overrides.aiError;
        return {
          text: '회의 준비 메모의 문단 2와 문단 4가 바뀌었어요.',
          remaining: 8,
        };
      },
    }),
  };
}

test('block diff separates multiple edits without sending detection timestamps', async () => {
  const t = fixture();
  const segments = agendaChangeSegments(t.changes[0]);
  assert.deepEqual(segments.map(segment => segment.location), ['문단 2', '문단 4']);
  const result = await t.summarize({ changes: t.changes, projectTitle: '수업 준비' });
  assert.equal(t.calls.length, 1);
  assert.match(t.calls[0].sources[0].text, /수업 준비, 메모 회의 준비, 내용 변경/);
  assert.match(t.calls[0].sources[0].text, /이전: 이전 결정[\s\S]*이후: 새 결정/);
  assert.match(t.calls[0].sources[0].text, /이전: 이전 담당[\s\S]*이후: 새 담당/);
  assert.doesNotMatch(t.calls[0].sources[0].text, /시작 문장|중간 문장|마지막 문장/);
  assert.doesNotMatch(t.calls[0].sources[0].text, /감지한 날짜|실제 수정 시각/);
  assert.equal(Object.hasOwn(t.calls[0].sources[0], 'date'), false);
  assert.doesNotMatch(t.calls[0].question, /감지한 날짜|감지 시각|실제 수정 시각/);
  assert.match(result.text, /문단 2와 문단 4/);
  assert.doesNotMatch(result.text, /감지 시각|실제 수정 시각/);
  assert.doesNotMatch(result.report, /감지한 날짜|실제 수정 시각/);
  assert.equal(result.text, result.summary);
  assert.doesNotMatch(result.text, /감지된 변경 기록:/);
});

test('missing external AI consent returns the code-built list without calling AI', async () => {
  const t = fixture({ policy: { ...policy, consent: {} } });
  const result = await t.summarize({ changes: t.changes });
  assert.equal(t.calls.length, 0);
  assert.match(result.text, /이전: 이전 결정/);
  assert.match(result.text, /전송 동의가 없어/);
});

test('a change without a prior snapshot is omitted instead of listing unknown content', async () => {
  const change = {
    ...fixture().changes[0],
    status: 'changed',
    hasBefore: false,
    bodyBefore: '',
    bodyAfter: '새로 감지한 문장',
  };
  assert.deepEqual(agendaChangeSegments(change), []);
  const report = agendaChangeReport([change]);
  assert.equal(report, '요약할 수 있는 변경 내용이 없습니다.');
  assert.doesNotMatch(report, /알 수 없음|새로 감지한 문장/);

  const t = fixture();
  const result = await t.summarize({ changes: [change] });
  assert.equal(t.calls.length, 0);
  assert.equal(result.text, '요약할 수 있는 변경 내용이 없습니다.');
});

test('adding an agenda item reports only the project link, not unchanged item content', async () => {
  const added = {
    id: 'memo-new',
    kind: 'memo',
    status: 'added',
    title: '수업 준비',
    bodyAfter: '2026년 12월 7일 수업 준비\n팀 별 발표준비',
    projectTitle: '수업 준비',
    segments: [
      { location: '제목', before: '', after: '수업 준비' },
      { location: '문단 1', before: '', after: '2026년 12월 7일 수업 준비' },
    ],
  };
  const segments = agendaChangeSegments(added);
  assert.deepEqual(segments, [{
    location: '프로젝트 안건',
    before: '',
    after: '추가됨',
  }]);
  const report = agendaChangeReport([added]);
  assert.match(report, /^메모, 추가/);
  assert.doesNotMatch(report, /수업 준비, 메모/);
  assert.match(report, /위치: 프로젝트 안건\n변경: 추가됨/);
  assert.doesNotMatch(report, /연결되지 않음|연결됨|이전:/);
  assert.doesNotMatch(report, /위치: 제목|문단 1|2026년 12월 7일|팀 별 발표준비/);

  const t = fixture();
  const result = await t.summarize({ changes: [added] });
  assert.equal(t.calls.length, 0);
  assert.match(result.text, /위치: 프로젝트 안건\n변경: 추가됨/);
  assert.doesNotMatch(result.text, /연결되지 않음|연결됨|이전:|알 수 없음/);
  assert.doesNotMatch(result.text, /위치: 제목|문단 1|2026년 12월 7일|팀 별 발표준비/);
});

test('an inaccessible source is omitted from both AI input and the local response', async () => {
  const t = fixture({ resolveSource: null });
  const result = await t.summarize({ changes: t.changes });
  assert.equal(t.calls.length, 0);
  assert.match(result.text, /현재 접근 가능한 안건 변경 기록이 없습니다/);
  assert.doesNotMatch(result.text, /이전 결정|새 결정/);
});

test('a permission loss during freshness verification omits that workspace from the fallback', async () => {
  const t = fixture({
    verifyError: Object.assign(new Error('공간 접근 상태를 확인하지 못해 변경 내용을 보내지 않았어요'), {
      code: 'SOURCE_UNAVAILABLE',
      workspaceId: 'workspace-1',
    }),
  });
  const result = await t.summarize({ changes: t.changes });
  assert.equal(t.calls.length, 0);
  assert.match(result.text, /현재 접근 가능한 안건 변경 기록이 없습니다/);
  assert.doesNotMatch(result.text, /이전 결정|새 결정/);
});

test('AI failure preserves the detected changes and surfaces the failure', async () => {
  const t = fixture({ aiError: new Error('network unavailable') });
  const result = await t.summarize({ changes: t.changes });
  assert.equal(t.calls.length, 1);
  assert.match(result.text, /이전: 이전 담당/);
  assert.match(result.text, /AI 요약에 실패했어요: network unavailable/);
});

test('AI-chat dispatch is limited to explicit change questions', () => {
  assert.equal(isAgendaChangeQuestion('수업 준비 프로젝트에서 뭐가 바뀌었어?'), true);
  assert.equal(isAgendaChangeQuestion('수업 준비 프로젝트 일정 알려줘'), false);
  // 변경 요청과 안건·프로젝트와 상관없는 문장은 AI 작업 경로로 보낸다
  assert.equal(isAgendaChangeQuestion('다음 주 월요일 3시 리어설 일정 추가해줘'), false);
  assert.equal(isAgendaChangeQuestion('수업 준비 프로젝트에 할 일 추가해줘'), false);
  assert.equal(isAgendaChangeQuestion('시험공부 문서 제목 바꿔줘'), false);
  assert.equal(isAgendaChangeQuestion('어제 추가된 안건 알려줘'), true);
  assert.equal(isAgendaChangeQuestion('프로젝트 변경 사항 요약해줘'), true);
});

test('generic changed-project questions include notices instead of filtering by the word before 프로젝트', () => {
  const notice = (projectTitle, id, detectedAt) => ({
    kind: 'agenda',
    title: `${projectTitle} · 내용 바뀜`,
    at: detectedAt,
    params: {
      workspaceId: 'workspace-1',
      projectTitle,
      detectedAt,
      agendaChange: { id, kind: 'memo', status: 'changed', title: id },
    },
  });
  const notices = [
    notice('수업 준비', '메모 A', 3),
    notice('수업 준비', '메모 B', 2),
    notice('행사 준비', '메모 C', 1),
  ];

  const generic = selectAgendaChangesForQuestion(notices, '변경된 프로젝트 있냐고');
  assert.equal(generic.projectTitle, null);
  assert.deepEqual(generic.changes.map(change => change.id), ['메모 A', '메모 B', '메모 C']);

  const specific = selectAgendaChangesForQuestion(notices, '수업 준비 프로젝트에서 뭐가 바뀌었어?');
  assert.equal(specific.projectTitle, '수업 준비');
  assert.deepEqual(specific.changes.map(change => change.id), ['메모 A', '메모 B']);

  const unknown = selectAgendaChangesForQuestion(notices, '없는 프로젝트에 뭐가 바뀌었어?');
  assert.equal(unknown.changes.length, 0);
});

test('only checked agenda changes are selected for the summary request', () => {
  const changes = [
    { key: 'memo:1', kind: 'memo', id: '1', status: 'changed' },
    { key: 'memo:2', kind: 'memo', id: '2', status: 'added' },
  ];
  assert.deepEqual(
    selectedAgendaChanges(changes, new Set([agendaChangeSelectionKey(changes[1])])),
    [changes[1]],
  );
});

test('shared workspace access is current only after a complete zero-change pull', async () => {
  const outcomes = [
    { status: 'OK', applied: 500, lastSeq: 500 },
    { status: 'OFFLINE', error: 'network unavailable' },
  ];
  const result = await pullUntilAgendaWorkspaceIsCurrent(async () => outcomes.shift());
  assert.deepEqual(result, { status: 'UNAVAILABLE' });
});

test('a complete pull refreshes after partial pages and rejects closed or unstable workspaces', async () => {
  const outcomes = [
    { status: 'RESYNCED', lastSeq: 20 },
    { status: 'OK', applied: 2, lastSeq: 22 },
    { status: 'OK', applied: 0, lastSeq: 22 },
  ];
  assert.deepEqual(
    await pullUntilAgendaWorkspaceIsCurrent(async () => outcomes.shift()),
    { status: 'READY' },
  );
  assert.deepEqual(
    await pullUntilAgendaWorkspaceIsCurrent(async () => ({ status: 'CLOSED' })),
    { status: 'CLOSED' },
  );
  assert.deepEqual(
    await pullUntilAgendaWorkspaceIsCurrent(async () => ({ status: 'OK', applied: 1, lastSeq: 1 }), 2),
    { status: 'UNAVAILABLE' },
  );
});
