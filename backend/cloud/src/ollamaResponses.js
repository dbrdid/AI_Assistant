// Responses API 항목 ↔ Ollama /api/chat 메시지 변환 (자체 서버 도구 호출용).
// 대화 상태는 앱이 Responses 형식으로 들고 있고, 이 서버는 상태를 갖지 않는다.
const text = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(part => part?.text ?? '').join('') : '';

export function toOllamaMessages(instructions, input) {
  const messages = [{ role: 'system', content: instructions }];
  const names = new Map();
  for (const item of input) {
    if (item.type === 'function_call') {
      names.set(item.call_id, item.name);
      let args = {};
      try { args = JSON.parse(item.arguments); } catch { /* 모델이 낸 그대로 되돌려도 Ollama는 객체를 요구한다 */ }
      const last = messages.at(-1);
      const call = { function: { name: item.name, arguments: args } };
      if (last.role === 'assistant' && last.tool_calls) last.tool_calls.push(call);
      else messages.push({ role: 'assistant', content: '', tool_calls: [call] });
    } else if (item.type === 'function_call_output') {
      messages.push({ role: 'tool', tool_name: names.get(item.call_id) ?? '', content: String(item.output ?? '') });
    } else if (item.role === 'user' || item.role === 'assistant') {
      messages.push({ role: item.role, content: text(item.content) });
    }
    // reasoning 항목은 Ollama에 없다
  }
  return messages;
}

export function fromOllamaMessage(message, callPrefix) {
  const output = (message?.tool_calls ?? []).map((call, i) => ({
    type: 'function_call', call_id: `${callPrefix}_${i}`, name: call.function?.name ?? '',
    arguments: JSON.stringify(call.function?.arguments ?? {}),
  }));
  const content = String(message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (content) output.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: content }] });
  return output;
}
