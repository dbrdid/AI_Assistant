import assert from 'node:assert/strict';
import test from 'node:test';
import { runAgent } from '../../frontend/Frontend_UI/src/features/ai/agentLoop.mjs';
import { agentInput } from '../../backend/supabase/functions/ai-gateway/agent.mjs';
import { toOllamaMessages, fromOllamaMessage } from '../../backend/cloud/src/ollamaResponses.js';

const today = '2026-11-30';
const tasks = [{ id: 't1', kind: 'task', title: '장보기', date: today, status: '진행 전', workspaceId: 'w' }];
const services = { workspaceId: 'w', canRead: () => true, isExcluded: () => false, getTasks: () => tasks, getMemos: () => [], getProjects: () => [] };
const context = { memos: [], tasks, projects: [] };
const fc = (name, args, id = name) => ({ type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) });
const say = text => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const scripted = turns => { const seen = []; return { seen, send: async history => { seen.push(structuredClone(history)); return { output: turns.shift() ?? [] }; } }; };
const run = (request, turns, extra = {}) => { const s = scripted(turns);
  return runAgent({ request, today, input: agentInput(request, today), send: s.send, context, services, ...extra }).then(r => ({ ...r, seen: s.seen })); };

test('조회 결과를 돌려준 뒤 변경 제안을 검증해 승인 후보로만 모은다', async () => {
  const r = await run('장보기 완료하고 내일 운동 할 일 추가해줘', [
    [fc('get_item', { kind: 'task', title: '장보기' })],
    [fc('set_item_status', { kind: 'task', title: '장보기', done: true }, 'a'), fc('create_item', { kind: 'task', title: '운동', when: { evidence: '내일', start: { offsetDays: 1, week: null, weekday: null, month: null, day: null, year: null }, end: null, durationDays: null }, start: null }, 'b')],
  ]);
  assert.equal(r.calls, 2);
  assert.match(r.seen[1].at(-1).output, /장보기/);
  assert.deepEqual(r.proposals.map(p => p.name), ['set_item_status', 'create_item']);
  assert.equal(r.proposals[0].taskAction.fields.status, '완료');
});

test('근거 없는 값은 제안하지 않고 재질문으로, 반복·한도는 막는다', async () => {
  // 고칠 수 있는 오류는 모델에 돌려주고, 모델이 되물으면 그 응답 유형을 그대로 쓴다
  const bad = await run('회의 일정 추가해줘', [[fc('create_item', { kind: 'event', title: '회의', when: null, timeEvidence: null, start: null })],
    [fc('respond', { type: 'clarification', message: '언제인가요?' })]]);
  assert.equal(bad.proposals.length, 0);
  assert.deepEqual([bad.codes, bad.reply], [['DATE_MISSING'], { type: 'clarification', message: '언제인가요?' }]);
  assert.match(bad.seen[1].at(-1).output, /DATE_MISSING/);
  const loop = await run('장보기 언제야?', [[fc('get_item', { kind: 'task', title: '장보기' })], [fc('get_item', { kind: 'task', title: '장보기' })], [say('오늘이에요.')]]);
  assert.equal(loop.calls, 3);
  assert.match(loop.seen[2].at(-1).output, /이미/);
  assert.equal(loop.text, '오늘이에요.');
  const injected = await run('장보기 문서 읽어줘', [[fc('delete_item', { kind: 'task', title: '장보기' })]]);
  assert.equal(injected.proposals.length, 0);
});

test('Responses 항목과 Ollama 메시지를 오간다', () => {
  const messages = toOllamaMessages('지침', [{ role: 'user', content: '요청' }, { type: 'reasoning', id: 'r' }, fc('get_item', { kind: 'task', title: '장보기' }, 'c0'),
    { type: 'function_call_output', call_id: 'c0', output: '{"text":"장보기"}' }]);
  assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'assistant', 'tool']);
  assert.equal(messages[2].tool_calls[0].function.arguments.title, '장보기');
  assert.equal(messages[3].tool_name, 'get_item');
  const out = fromOllamaMessage({ content: '<think>x</think>네', tool_calls: [{ function: { name: 'get_item', arguments: { kind: 'task', title: 'a' } } }] }, 'c1');
  assert.deepEqual(out.map(o => o.type), ['function_call', 'message']);
  assert.equal(out[0].call_id, 'c1_0');
  assert.equal(out[1].content[0].text, '네');
});
