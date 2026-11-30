// AI 채팅 반복 실행기. 기기 데이터는 기기에만 있으므로 반복은 앱이 진행한다:
// 모델(send) → 조회 도구는 기기에서 실행해 결과를 돌려줌 → 변경 도구는 검증 후 승인 카드 후보로만 모음.
// 대화 상태는 Responses API 항목 배열(input)로 앱이 들고 있고, 게이트웨이는 상태를 갖지 않는다.
import { isReadTool, runTool } from './toolRegistry.mjs';
import { normalizeToolArgs, validateToolCall } from './toolValidator.mjs';

export const AGENT_LIMITS = Object.freeze({ calls: 3, reads: 10, proposals: 10, ms: 30000, outputChars: 4000 });

/**
 * send(input, { last }) → { output: Responses 항목[], usage? }. last면 도구를 더 부르지 않고 답하게 한다.
 * context: { memos, tasks, projects } (검증기용, 현재 공간·AI 제외 반영된 목록), services: 조회 실행기용.
 * 반환: { text, proposals: [{ name, args, command?|taskAction?, document?, warnings }], clarify: [], usage, calls }
 */
export async function runAgent({ request, today, input, send, context, services, limits = AGENT_LIMITS, now = Date.now }) {
  const history = [...input];
  const proposals = [], clarify = [], seen = new Set();
  const usage = { input: 0, cached: 0, output: 0 };
  const started = now();
  let reads = 0, calls = 0, text = '';
  while (calls < limits.calls && now() - started < limits.ms) {
    const last = calls === limits.calls - 1;
    const reply = await send(history, { last });
    calls++;
    for (const key of Object.keys(usage)) usage[key] += reply.usage?.[key] ?? 0;
    const output = (reply.output ?? []).filter(item => ['function_call', 'message', 'reasoning'].includes(item?.type));
    history.push(...output);
    const said = output.filter(item => item.type === 'message').flatMap(item => item.content ?? [])
      .filter(part => part?.type === 'output_text').map(part => part.text).join('').trim();
    if (said) text = said;
    const toolCalls = output.filter(item => item.type === 'function_call');
    if (!toolCalls.length) break;
    let readNow = false;
    for (const call of toolCalls) {
      let args = null;
      try { args = JSON.parse(call.arguments); } catch { /* 아래에서 오류로 돌려줌 */ }
      const key = call.name + ':' + JSON.stringify(args);
      let result;
      // 조회 쪽 오류(인수 오류·반복)는 모델이 지금까지의 결과로 답할 수 있게 한 번 더 부른다
      if (!args || typeof args !== 'object') { result = { error: '인수가 올바른 JSON이 아닙니다.' }; readNow = true; }
      else if (seen.has(key)) { result = { error: '같은 호출을 이미 했습니다. 지금까지의 결과로 답하세요.' }; readNow ||= isReadTool(call.name); }
      else if (isReadTool(call.name)) {
        seen.add(key);
        if (++reads > limits.reads) result = { error: '조회 한도에 도달했습니다. 지금까지의 결과로 답하세요.' };
        else { const r = runTool({ name: call.name, arguments: args }, services); result = r.read ? { text: r.read.text } : r; readNow = true; }
      } else {
        seen.add(key);
        // 날짜는 모델이 아니라 프로그램이 원문 표현으로 계산한다
        const normalized = normalizeToolArgs({ name: call.name, arguments: args }, today);
        args = normalized.call.arguments;
        const verdict = validateToolCall(normalized.call, { request, today, ...context, resolved: normalized.resolved });
        if (!verdict.ok) { clarify.push(verdict.clarify); result = { error: verdict.clarify }; }
        else if (proposals.length >= limits.proposals) result = { error: '한 번에 제안할 수 있는 작업 수를 넘었습니다.' };
        else {
          const r = runTool({ name: call.name, arguments: args });
          if (r.error) result = r;
          else { proposals.push({ name: call.name, args, ...r.proposal, warnings: verdict.warnings }); result = { proposed: true, note: '사용자 승인 대기' }; }
        }
      }
      history.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result).slice(0, limits.outputChars) });
    }
    // 변경 제안만 나온 차례면 모델을 다시 부를 필요가 없다 (호출·비용 절약)
    if (!readNow) break;
  }
  return { text, proposals, clarify: [...new Set(clarify)], usage, calls, history };
}
