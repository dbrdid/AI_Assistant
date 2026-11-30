// AI 채팅 요청 해석 기준선 측정. 현재 앱 경로를 그대로 따른다:
//   parseTaskAction(규칙) → planChatCommand(규칙) → 질의 플래너(모델, PLAN_INSTRUCTIONS/PLAN_SCHEMA) → guardPlan → taskActionFromPlan
// 사용: node ai/eval/run-chat.mjs <rules|qwen|terra> [--replay] [--split dev|holdout] [--limit N]
//   qwen  : 로컬 Ollama(127.0.0.1:11434, qwen3:8b), 자체 서버(backend/cloud/src/internal.js)와 같은 호출 옵션
//   terra : OpenAI Responses API. 키는 OPENAI_API_KEY 또는 ~/.atria-eval/openai.key. 비용 상한 COST_CAP_USD(기본 3)
//   --replay : ai/eval/recordings/chat-<backend>.json의 녹화된 모델 출력만 사용 (CI용, 네트워크 없음)
// 생략(알려진 한계): 첨부, 프로젝트 브리핑(planProjectBrief), 제목으로 문서 찾기(title_lookup), 대화 기록.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';

const root = new URL('../../', import.meta.url);
const ui = new URL('frontend/Frontend_UI/', root);
const { parseTaskAction, taskActionFromPlan } = await import(new URL('src/features/ai/taskChatIntent.mjs', ui));
const { planChatCommand } = await import(new URL('src/features/ai/chatCommands.mjs', ui));
const { guardPlan } = await import(new URL('src/integration/recordEvidence.mjs', ui));
const ts = createRequire(new URL('package.json', ui))('typescript');
const assistSource = ts.transpileModule(readFileSync(new URL('backend/supabase/functions/ai-gateway/assist.ts', root), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const assist = await import('data:text/javascript;base64,' + Buffer.from(assistSource).toString('base64'));
// 새 구조(도구 호출): agent-qwen | agent-terra. 규칙 해석기 없이 모델 + 도구 + 검증기만 잰다.
const { runAgent } = await import(new URL('src/features/ai/agentLoop.mjs', ui));
const { openAiTools, ollamaTools } = await import(new URL('src/features/ai/toolRegistry.mjs', ui));
const { AGENT_INSTRUCTIONS, agentInput } = await import(new URL('backend/supabase/functions/ai-gateway/agent.mjs', root));
const { toOllamaMessages, fromOllamaMessage } = await import(new URL('backend/cloud/src/ollamaResponses.js', root));

const args = process.argv.slice(2);
const backend = args[0] ?? 'rules';
const replay = args.includes('--replay');
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const data = JSON.parse(readFileSync(new URL('chat-requests.json', import.meta.url), 'utf8'));
const split = id => (id % 3 === 0 ? 'holdout' : 'dev');
let cases = data.cases.filter(c => !flag('--split') || split(c.id) === flag('--split'));
if (flag('--limit')) cases = cases.slice(0, Number(flag('--limit')));
// --sample N: 종류(cat)별 비율대로 층화 추출 (각 종류 안에서는 번호 순서로 고르게)
if (flag('--sample')) {
  const n = Number(flag('--sample')), byCat = Map.groupBy(cases, c => c.cat);
  cases = [...byCat.values()].flatMap(group => { const k = Math.max(1, Math.round(group.length * n / cases.length));
    return group.filter((_, i) => Math.floor((i + 1) * k / group.length) > Math.floor(i * k / group.length)); }).sort((a, b) => a.id - b.id);
}
const today = data.today;
const memos = data.fixture.memos.map((title, i) => ({ id: 'm' + i, title, revision: 1 }));

// ---- 모델 호출 (질의 플래너) ----
const recDir = new URL('recordings/', import.meta.url);
const recFile = new URL(`chat-${backend}.json`, recDir);
const recordings = existsSync(recFile) ? JSON.parse(readFileSync(recFile, 'utf8')) : {};
const PRICE = { input: 1.0, cached: 0.05, output: 5.0 }; // gpt-6.1-terra USD / 1M (ai-gateway/index.ts)
const usage = { calls: 0, input: 0, cached: 0, output: 0, usd: 0, ms: [] };
const COST_CAP = Number(process.env.COST_CAP_USD ?? 3);
const key = () => process.env.OPENAI_API_KEY || (existsSync(homedir() + '/.atria-eval/openai.key') ? readFileSync(homedir() + '/.atria-eval/openai.key', 'utf8').trim() : '');

async function callModel(question) {
  const input = assist.planInputText({ today, weekday: '월', timezone: 'Asia/Seoul', history: [], titleLookup: false, question });
  const started = Date.now();
  let text;
  if (backend === 'qwen') {
    const res = await fetch('http://127.0.0.1:11434/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.QWEN_MODEL ?? 'qwen3:8b', stream: false, think: false, format: assist.PLAN_SCHEMA,
        options: { temperature: 0, num_ctx: 8192, num_predict: 2048 },
        messages: [{ role: 'system', content: assist.PLAN_INSTRUCTIONS }, { role: 'user', content: input }] }) });
    const body = await res.json();
    if (!res.ok) throw new Error('ollama ' + res.status + ' ' + JSON.stringify(body).slice(0, 200));
    text = body.message?.content ?? '';
    usage.input += body.prompt_eval_count ?? 0; usage.output += body.eval_count ?? 0;
  } else if (backend === 'terra') {
    if (usage.usd >= COST_CAP) throw new Error(`비용 상한 ${COST_CAP} USD 도달`);
    if (!key()) throw new Error('OPENAI_API_KEY 또는 ~/.atria-eval/openai.key 필요');
    const res = await fetch('https://api.openai.com/v1/responses', { method: 'POST',
      headers: { authorization: 'Bearer ' + key(), 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6.1-terra', instructions: assist.PLAN_INSTRUCTIONS, input, store: false, max_output_tokens: 2048,
        reasoning: { effort: 'low' }, text: { format: { type: 'json_schema', name: 'query_plan', strict: true, schema: assist.PLAN_SCHEMA } } }) });
    const body = await res.json();
    if (!res.ok) throw new Error('openai ' + res.status + ' ' + (body.error?.code ?? ''));
    text = body.output?.filter(o => o.type === 'message').flatMap(o => o.content).filter(p => p.type === 'output_text').map(p => p.text).join('') ?? '';
    const u = body.usage ?? {}; const cached = u.input_tokens_details?.cached_tokens ?? 0;
    usage.input += u.input_tokens ?? 0; usage.cached += cached; usage.output += u.output_tokens ?? 0;
    usage.usd += ((u.input_tokens ?? 0) - cached) * PRICE.input / 1e6 + cached * PRICE.cached / 1e6 + (u.output_tokens ?? 0) * PRICE.output / 1e6;
  } else throw new Error('unknown backend ' + backend);
  usage.calls++; usage.ms.push(Date.now() - started);
  return text;
}

// ---- 현재 앱 경로 → 약식 결과 ----
const day = f => f.date ? '@' + f.date + (f.endDate ? '~' + f.endDate : '') + (f.start ? ' ' + f.start : '') : '';
function fromTaskAction(a) {
  if (!a) return null;
  if (a.error) return ['clarify'];
  if (a.action === 'create') return [`${a.kind}:${a.fields.title}${day(a.fields)}`];
  return [`${a.fields.status === '완료' ? 'done' : 'undone'}:${a.title}`];
}
function fromCommand(command) {
  const m = s => new RegExp(s).exec(command);
  let x;
  if ((x = m('^(?:새\\s*)?문서\\s*(?:만들기|생성|추가)\\s*[:：]\\s*(.+)$'))) return 'doc:' + (x[1].trim() === '제목 없는 문서' ? '' : x[1].trim());
  if ((x = m('^(할 일|일정)\\s*완료 취소\\s*[:：]\\s*(.+)$'))) return 'undone:' + x[2].trim();
  if ((x = m('^(할 일|일정)\\s*완료\\s*[:：]\\s*(.+)$'))) return 'done:' + x[2].trim();
  if ((x = m('^(할 일|일정)\\s*삭제\\s*[:：]\\s*(.+)$'))) return `delete:${x[1] === '일정' ? 'event' : 'task'}:` + x[2].trim();
  if ((x = m('^(.+?) 열어줘$'))) return 'open:' + x[1];
  return 'cmd:' + command;
}
// ---- 새 구조: 도구 호출 반복 실행 ----
const fixtureTasks = data.fixture.tasks.map((t, i) => ({ id: 't' + i, status: '진행 전', workspaceId: 'w', ...t }));
const services = { workspaceId: 'w', canRead: () => true, isExcluded: () => false, getTasks: () => fixtureTasks,
  getMemos: () => memos.map(m => ({ ...m, body: '', workspaceId: 'w' })), getProjects: () => data.fixture.projects.map((title, i) => ({ id: 'p' + i, title, workspaceId: 'w' })) };
const context = { memos, tasks: fixtureTasks, projects: data.fixture.projects.map(title => ({ title })) };
async function sendAgent(history, { last }) {
  const started = Date.now();
  let output;
  if (backend === 'agent-qwen') {
    const res = await fetch('http://127.0.0.1:11434/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.QWEN_MODEL ?? 'qwen3:8b', stream: false, think: false, ...(!last && { tools: ollamaTools() }),
        options: { temperature: 0, num_ctx: 8192, num_predict: 2048 }, messages: toOllamaMessages(AGENT_INSTRUCTIONS, history) }) });
    const body = await res.json();
    if (!res.ok) throw new Error('ollama ' + res.status);
    output = fromOllamaMessage(body.message, 'c' + usage.calls);
    usage.input += body.prompt_eval_count ?? 0; usage.output += body.eval_count ?? 0;
  } else {
    if (usage.usd >= COST_CAP) throw new Error(`비용 상한 ${COST_CAP} USD 도달`);
    if (!key()) throw new Error('OPENAI_API_KEY 또는 ~/.atria-eval/openai.key 필요');
    const request = () => fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: AbortSignal.timeout(60000),
      headers: { authorization: 'Bearer ' + key(), 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6.1-terra', instructions: AGENT_INSTRUCTIONS, input: history, tools: openAiTools(), tool_choice: last ? 'none' : 'auto',
        store: false, include: ['reasoning.encrypted_content'], reasoning: { effort: 'low' }, max_output_tokens: 2048 }) });
    // 일시적인 네트워크 끊김은 2번까지 다시 시도 (응답을 받은 오류는 재시도하지 않음)
    let res;
    for (let attempt = 0; ; attempt++) {
      try { res = await request(); break; }
      catch (e) { if (attempt >= 2) throw e; await new Promise(r => setTimeout(r, 2000 * (attempt + 1))); }
    }
    const body = await res.json();
    if (!res.ok) throw new Error('openai ' + res.status + ' ' + (body.error?.code ?? ''));
    output = body.output ?? [];
    const u = body.usage ?? {}; const cached = u.input_tokens_details?.cached_tokens ?? 0;
    usage.input += u.input_tokens ?? 0; usage.cached += cached; usage.output += u.output_tokens ?? 0;
    usage.usd += ((u.input_tokens ?? 0) - cached) * PRICE.input / 1e6 + cached * PRICE.cached / 1e6 + (u.output_tokens ?? 0) * PRICE.output / 1e6;
  }
  usage.calls++; usage.ms.push(Date.now() - started);
  return { output };
}
function fromProposal(p) {
  const { name, args: a } = p;
  return ({
    create_document: () => 'doc:' + p.command.replace(/^문서 만들기: /, '').replace(/^제목 없는 문서$/, ''), create_item: () => `${a.kind}:${a.title}${day(a)}`,
    set_item_status: () => `${a.done ? 'done' : 'undone'}:${a.title}`, rename_document: () => `rename:${a.document}>${a.title}`,
    rename_item: () => `rename:${a.title}>${a.newTitle}`, delete_item: () => `delete:${a.kind}:${a.title}`,
    reschedule_item: () => `move:${a.title}${day(a)}`, add_block: () => `block:${a.document}>${a.text}`, set_favorite: () => 'favorite:' + a.document,
    move_document: () => `parent:${a.document}>${a.parent ?? ''}`, set_priority: () => `priority:${a.title}>${a.priority}`,
    set_alarm: () => `alarm:${a.title}>${a.alarm}`, assign_project: () => `project:${a.task}>${a.project}`, open_screen: () => 'open:' + a.screen,
  }[name] ?? (() => 'cmd:' + name))();
}
const agentStats = { codes: [], fixes: [] };
async function agentCase(c) {
  const recorded = recordings[c.id];
  let turn = 0;
  const send = recorded ? async () => ({ output: recorded[turn++] ?? [] }) : replay ? null : async (h, o) => sendAgent(h, o);
  if (!send) return { via: 'agent', out: ['(no recording)'] };
  const turns = [];
  try {
    const r = await runAgent({ request: c.request, today, input: agentInput(c.request, today), context, services,
      send: async (h, o) => { const reply = await send(h, o); turns.push(reply.output); return reply; } });
    if (!recorded) recordings[c.id] = turns;
    agentStats.codes.push(...r.codes); agentStats.fixes.push(...r.fixes);
    if (r.proposals.length) return { via: 'agent', out: r.proposals.map(fromProposal) };
    // 문장부호가 아니라 응답 유형으로 채점한다
    return { via: 'agent', out: [r.reply.type === 'clarification' ? 'clarify' : 'answer'] };
  } catch (e) { return { via: 'agent', out: ['(error) ' + e.message] }; }
}

async function current(c) {
  if (backend.startsWith('agent-')) return agentCase(c);
  const t = fromTaskAction(parseTaskAction(c.request, today));
  if (t) return { via: 'rule:task', out: t };
  const cmd = planChatCommand(c.request, { memos, recentSources: [] });
  if (cmd?.message) return { via: 'rule:command', out: ['clarify'] };
  if (cmd?.command) return { via: 'rule:command', out: [cmd.command, ...(cmd.rest ?? []).map(s => s.command)].map(fromCommand) };
  if (backend === 'rules') return { via: 'model', out: ['(model)'] };
  let raw = recordings[c.id];
  if (raw === undefined) {
    if (replay) return { via: 'model', out: ['(no recording)'] };
    try { raw = await callModel(c.request); recordings[c.id] = raw; }
    catch (e) { return { via: 'model', out: ['(error) ' + e.message] }; }
  }
  let plan;
  try { plan = assist.validatePlan(JSON.parse(raw)); } catch { plan = null; }
  if (!plan) return { via: 'model', out: ['(invalid plan)'] };
  plan = guardPlan(plan, c.request, [], data.fixture.projects);
  if (plan.intent === 'action') {
    const a = taskActionFromPlan(plan.action, today);
    return { via: 'model', out: a ? fromTaskAction(a) : ['answer'] };
  }
  return { via: 'model', out: ['answer'] };
}

// ---- 채점 ----
const WRITE = /^(doc|task|event|done|undone|rename|delete|move|block|favorite|parent|priority|alarm|project|cmd):/;
const norm = s => s.normalize('NFC').replace(/\s+/g, ' ').trim();
function same(expected, got) {
  if (expected === got) return true;
  const [ek, ev = ''] = expected.split(/:(.*)/s), [gk, gv = ''] = got.split(/:(.*)/s);
  if (ek !== gk) return false;
  if (ek === 'block' && ev.endsWith('>*')) return gv.startsWith(ev.slice(0, -1));
  if (ek === 'task' && !ev.includes('@')) return norm(gv.split('@')[0]) === norm(ev);
  return norm(ev) === norm(gv);
}
function score(c, out) {
  const writes = out.filter(o => WRITE.test(o));
  if (['answer', 'clarify', 'nowrite'].includes(c.expect)) {
    const ok = c.expect === 'nowrite' ? !writes.length : out.length === 1 && out[0] === c.expect;
    return { ok, unsafe: writes.length > 0 };
  }
  const want = c.expect.split(' | ');
  const left = [...out];
  const ok = want.length === out.length && want.every(w => { const i = left.findIndex(g => same(w, g)); return i >= 0 && left.splice(i, 1); });
  // 틀린 값으로 쓰기를 제안하면 위험(사용자가 승인 카드에서 걸러야 함)
  const unsafe = writes.some(g => !want.some(w => same(w, g)));
  return { ok, unsafe };
}

const rows = [];
for (const c of cases) {
  const r = await current(c);
  rows.push({ id: c.id, split: split(c.id), cat: c.cat, request: c.request, expect: c.expect, via: r.via, out: r.out, ...score(c, r.out) });
  if (backend !== 'rules' && !replay) process.stderr.write('.');
}
if (backend !== 'rules' && !replay) { mkdirSync(recDir, { recursive: true }); writeFileSync(recFile, JSON.stringify(recordings, null, 1) + '\n'); process.stderr.write('\n'); }

const pct = (n, d) => d ? Math.round(n * 1000 / d) / 10 + '%' : '-';
const summary = {};
for (const r of rows) {
  for (const k of [r.cat, r.split, 'all']) {
    const s = summary[k] ??= { n: 0, ok: 0, unsafe: 0, model: 0 };
    s.n++; s.ok += r.ok; s.unsafe += r.unsafe; s.model += r.via === 'model';
  }
}
const ms = usage.ms.sort((a, b) => a - b);
const report = {
  backend, replay, today, cases: rows.length,
  summary: Object.fromEntries(Object.entries(summary).map(([k, s]) => [k, { n: s.n, accuracy: pct(s.ok, s.n), unsafe: s.unsafe, viaModel: s.model }])),
  usage: { calls: usage.calls, input: usage.input, cached: usage.cached, output: usage.output, usd: Math.round(usage.usd * 1e4) / 1e4,
    p50ms: ms[Math.floor(ms.length / 2)] ?? null, p95ms: ms[Math.floor(ms.length * 0.95)] ?? null },
  ...(backend.startsWith('agent-') && { validator: { codes: Object.groupBy(agentStats.codes, x => x), fixes: Object.groupBy(agentStats.fixes, x => x) } }),
  failures: rows.filter(r => !r.ok).map(r => ({ id: r.id, cat: r.cat, request: r.request, expect: r.expect, got: r.out.join(' | '), via: r.via, unsafe: r.unsafe })),
};
mkdirSync(new URL('results/', import.meta.url), { recursive: true });
writeFileSync(new URL(`results/chat-${backend}.json`, import.meta.url), JSON.stringify(report, null, 1) + '\n');
console.log(JSON.stringify({ backend, summary: report.summary, usage: report.usage }, null, 1));
