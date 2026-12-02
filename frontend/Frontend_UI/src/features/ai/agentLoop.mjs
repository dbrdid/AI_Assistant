// AI 채팅 반복 실행기. 기기 데이터는 기기에만 있으므로 반복은 앱이 진행한다:
// 모델(send) → 조회 도구는 기기에서 실행해 결과를 돌려줌 → 변경 도구는 정규화·검증 후 승인 카드 후보로만 모음.
// 검증 실패는 오류 코드로 나눈다: 프로그램이 확정할 수 있는 값(날짜·시각)은 바로 고치고, 고칠 수 있는 해석 오류는
// 같은 호출 예산 안에서 모델에 돌려 다시 고치게 하며, 나머지(의도 없음·대상 모호 등)만 사용자에게 되묻는다.
// 대화 상태는 Responses API 항목 배열로 앱이 들고 있고, 게이트웨이는 상태를 갖지 않는다.
import { isReadTool, runTool } from './toolRegistry.mjs';
import { normalizeToolArgs, validateToolCall } from './toolValidator.mjs';

export const AGENT_LIMITS = Object.freeze({ calls: 3, reads: 10, proposals: 10, ms: 30000, outputChars: 4000 });

/**
 * send(input, { last }) → { output: Responses 항목[], usage? }. last면 도구를 더 부르지 않고 답하게 한다.
 * context: { memos, tasks, projects } (검증기용, 현재 공간·AI 제외 반영), services: 조회 실행기용.
 * 반환: { reply: { type, message }, proposals, clarify, codes, fixes, calls, usage, history }
 *   reply.type: answer | clarification | unsupported | proposal
 */
export async function runAgent({ request, today, input, send, context, services, limits = AGENT_LIMITS, now = Date.now }) {
  const history = [...input];
  const proposals = [], clarify = [], codes = [], fixes = [], seen = new Set();
  const usage = { input: 0, cached: 0, output: 0 };
  const started = now();
  let reads = 0, calls = 0, text = '', reply = null;
  while (calls < limits.calls && now() - started < limits.ms) {
    const last = calls === limits.calls - 1;
    const response = await send(history, { last });
    calls++;
    for (const key of Object.keys(usage)) usage[key] += response.usage?.[key] ?? 0;
    const output = (response.output ?? []).filter(item => ['function_call', 'message', 'reasoning'].includes(item?.type));
    history.push(...output);
    const said = output.filter(item => item.type === 'message').flatMap(item => item.content ?? [])
      .filter(part => part?.type === 'output_text').map(part => part.text).join('').trim();
    if (said) text = said;
    const toolCalls = output.filter(item => item.type === 'function_call');
    if (!toolCalls.length) break;
    let again = false;   // 조회 결과나 고칠 수 있는 오류를 모델에 돌려줘야 함
    clarify.length = 0;  // 지난 차례의 되물음은 이번 차례 결과로 바뀐다
    for (const call of toolCalls) {
      let args = null;
      try { args = JSON.parse(call.arguments); } catch { /* 아래에서 오류로 돌려줌 */ }
      const key = call.name + ':' + JSON.stringify(args);
      let result;
      if (!args || typeof args !== 'object') { result = { error: 'INVALID_SCHEMA: 인수가 올바른 JSON이 아닙니다.' }; again = true; codes.push('INVALID_SCHEMA'); }
      else if (seen.has(key)) { result = { error: '같은 호출을 이미 했습니다. 지금까지의 결과로 답하세요.' }; again ||= isReadTool(call.name); }
      else if (call.name === 'respond') { seen.add(key); reply = runTool({ name: call.name, arguments: args }).reply ?? null; result = { ok: true }; }
      else if (isReadTool(call.name)) {
        seen.add(key);
        if (++reads > limits.reads) result = { error: '조회 한도에 도달했습니다. 지금까지의 결과로 답하세요.' };
        else { const r = runTool({ name: call.name, arguments: args }, services); result = r.read ? { text: r.read.text } : r; again = true; }
      } else {
        seen.add(key);
        const normalized = normalizeToolArgs({ name: call.name, arguments: args }, today);
        fixes.push(...normalized.fixes);
        args = normalized.call.arguments;
        const verdict = validateToolCall(normalized.call, { request, ...context });
        if (!verdict.ok) {
          codes.push(verdict.code);
          result = { error: `${verdict.code}: ${verdict.clarify}` };
          if (verdict.recoverable && !last) again = true;
          else clarify.push(verdict.clarify);
        } else if (proposals.length >= limits.proposals) result = { error: '한 번에 제안할 수 있는 작업 수를 넘었습니다.' };
        else {
          const r = runTool({ name: call.name, arguments: args });
          if (r.error) { result = { error: 'INVALID_SCHEMA: ' + r.error }; codes.push('INVALID_SCHEMA'); again = true; }
          else { proposals.push({ name: call.name, args, ...r.proposal, warnings: verdict.warnings }); result = { proposed: true, note: '사용자 승인 대기' }; }
        }
      }
      history.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result).slice(0, limits.outputChars) });
    }
    if (reply || !again) break;
  }
  // 고칠 수 있던 오류가 예산 안에 고쳐지지 않았으면 사용자에게 되묻는다
  if (!proposals.length && !reply && !clarify.length && codes.length) clarify.push('요청을 정확히 처리하지 못했어요. 날짜·대상·내용을 조금 더 구체적으로 알려 주세요.');
  const finalReply = proposals.length ? { type: 'proposal', message: text }
    : clarify.length ? { type: 'clarification', message: [...new Set(clarify)].join(' ') }
    : reply ?? { type: 'answer', message: text };
  return { reply: finalReply, text, proposals, clarify: [...new Set(clarify)], codes, fixes, usage, calls, history };
}
