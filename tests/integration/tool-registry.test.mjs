import assert from 'node:assert/strict';
import test from 'node:test';
import { TOOLS, openAiTools, ollamaTools, runTool } from '../../frontend/Frontend_UI/src/features/ai/toolRegistry.mjs';
import { readReply } from '../../frontend/Frontend_UI/src/integration/aiGateway.mjs';

test('변경 도구는 실행하지 않고 기존 승인 경로가 읽는 명령 모양으로만 바뀐다', () => {
  const calls = {
    create_document: { title: '회의록' }, rename_document: { document: '회의록', title: '주간 회의' },
    add_block: { document: '회의록', type: '제목', text: '결정 사항' }, set_favorite: { document: '회의록', on: true },
    move_document: { document: 'Test1', parent: '회의록' }, rename_item: { kind: 'task', title: '포스터 제출', newTitle: '포스터 최종 제출' },
    reschedule_item: { kind: 'event', title: '낭독회', when: null, date: '2026-12-03', start: '16:00' }, delete_item: { kind: 'event', title: '낭독회' },
    set_priority: { title: '포스터 제출', priority: '높음' }, set_alarm: { kind: 'task', title: '포스터 제출', alarm: '10분 전' },
    create_project: { title: '신제품 출시' }, set_project_status: { project: '신제품 출시', status: '진행 중' },
    assign_project: { task: '포스터 제출', project: '신제품 출시' }, open_screen: { screen: '캘린더' },
  };
  for (const [name, args] of Object.entries(calls)) {
    const { proposal } = runTool({ name, arguments: args });
    assert.equal(readReply(proposal.command, 'chat').command, proposal.command, name);
  }
  assert.equal(runTool({ name: 'create_document', arguments: { title: null } }).proposal.command, '문서 만들기: 제목 없는 문서');
  assert.deepEqual(runTool({ name: 'create_item', arguments: { kind: 'event', title: '시험공부', when: null, date: '2026-12-07', endDate: '2026-12-13', start: null } }).proposal.taskAction,
    { action: 'create', kind: 'event', fields: { kind: 'event', title: '시험공부', date: '2026-12-07', endDate: '2026-12-13' } });
  assert.match(runTool({ name: 'nope', arguments: {} }).error, /없는 도구/);
  assert.match(runTool({ name: 'delete_item', arguments: { kind: 'task' } }).error, /title 없음/);
});

test('조회 도구는 기존 실행기로 AI 제외·다른 공간 항목을 거른다', () => {
  const tasks = [
    { id: 't1', kind: 'task', title: '장보기', date: '2026-11-30', status: '진행 전', workspaceId: 'w' },
    { id: 't2', kind: 'task', title: '비밀', date: '2026-11-30', status: '진행 전', workspaceId: 'w' },
    { id: 't3', kind: 'task', title: '남의 것', date: '2026-11-30', status: '진행 전', workspaceId: 'other' },
  ];
  const services = { workspaceId: 'w', canRead: () => true, isExcluded: id => id === 't2', getTasks: () => tasks, getMemos: () => [], getProjects: () => [] };
  const { read } = runTool({ name: 'list_items', arguments: { kind: 'task', from: '2026-11-30', before: '2026-12-01', status: 'open' } }, services);
  assert.deepEqual(read.sources.map(s => s.id), ['t1']);
});

test('도구 스키마는 strict 규칙(모든 속성 필수)을 지키고 공급자 형식으로 나온다', () => {
  for (const t of TOOLS) assert.deepEqual(t.parameters.required, Object.keys(t.parameters.properties), t.name);
  assert.equal(openAiTools()[0].type, 'function');
  assert.equal(ollamaTools()[0].function.name, TOOLS[0].name);
});
