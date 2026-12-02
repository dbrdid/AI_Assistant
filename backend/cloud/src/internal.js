import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from './errors.js';
import { fromOllamaMessage, toOllamaMessages } from './ollamaResponses.js';

const isBudget = (b, config) => Number.isSafeInteger(b.maxOutputTokens) && b.maxOutputTokens >= 1 && b.maxOutputTokens <= 16384
  && Number.isSafeInteger(b.timeoutMs) && b.timeoutMs >= 1 && b.timeoutMs <= 120000;
const onlyKeys = (b, keys) => b && typeof b === 'object' && !Object.keys(b).some(k => !keys.includes(k));

export function registerInternal(app, config, fetchImpl = fetch, capacity = { active: 0 }) {
  if (!config.gatewaySecret) return;
  const expected = createHash('sha256').update(config.gatewaySecret).digest();

  // 공통: 게이트웨이 인증, 동시 처리 상한, 시간 제한, 응답 크기 상한. parse가 Ollama 응답을 결과로 바꾼다.
  async function chat(request, reply, b, ollamaBody, parse) {
    const value = request.headers.authorization ?? '';
    const actual = createHash('sha256').update(value.startsWith('Bearer ') ? value.slice(7) : '').digest();
    if (!timingSafeEqual(expected, actual)) throw new ApiError(401, 'UNAUTHORIZED');
    // The host refuses oversized work rather than silently truncating it. Token fit remains a model acceptance gate.
    if (capacity.active >= config.maxConcurrent) throw new ApiError(429, 'SERVER_BUSY');
    capacity.active++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(b.timeoutMs, config.modelTimeoutMs));
    const disconnect = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.on('aborted', disconnect); reply.raw.on('close', disconnect);
    try {
      const res = await fetchImpl(`${config.ollamaBaseUrl}/api/chat`, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: config.model, stream: false, think: false,
          options: { temperature: 0, num_ctx: config.contextTokens, num_predict: Math.min(b.maxOutputTokens, config.outputTokens) }, ...ollamaBody }),
      });
      if (!res.ok || !res.body) { await res.body?.cancel(); throw new ApiError(502, 'MODEL_UNAVAILABLE'); }
      const reader = res.body.getReader(); const chunks = []; let size = 0;
      try {
        while (true) {
          const r = await reader.read(); if (r.done) break;
          size += r.value.byteLength;
          if (size > 262144) { await reader.cancel(); throw new ApiError(502, 'INVALID_MODEL_OUTPUT'); }
          chunks.push(r.value);
        }
      } finally { reader.releaseLock(); }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (controller.signal.aborted || data.done !== true || data.done_reason === 'length'
        || !Number.isSafeInteger(data.prompt_eval_count) || data.prompt_eval_count < 0
        || !Number.isSafeInteger(data.eval_count) || data.eval_count < 0) throw new ApiError(502, 'INVALID_MODEL_OUTPUT');
      return { done: true, model: config.model, output: parse(data.message), usage: { input: data.prompt_eval_count, output: data.eval_count } };
    } catch (error) {
      if (controller.signal.aborted) throw new ApiError(504, 'MODEL_TIMEOUT');
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, 'INVALID_MODEL_OUTPUT');
    } finally {
      clearTimeout(timer); request.raw.off('aborted', disconnect); reply.raw.off('close', disconnect); capacity.active--;
    }
  }

  app.post('/internal/generate', { bodyLimit: 262144 }, async (request, reply) => {
    const b = request.body;
    if (!onlyKeys(b, ['instructions', 'input', 'schema', 'maxOutputTokens', 'timeoutMs'])
      || typeof b.instructions !== 'string' || !b.instructions || b.instructions.length > 20000
      || typeof b.input !== 'string' || !b.input.trim() || b.input.length > config.internalMaxInputChars
      || !b.schema || typeof b.schema !== 'object' || Array.isArray(b.schema) || !isBudget(b, config)) throw unauthorizedOr(request, 'INVALID_REQUEST');
    return chat(request, reply, b, { format: b.schema, messages: [{ role: 'system', content: b.instructions }, { role: 'user', content: b.input }] },
      message => {
        if (typeof message?.content !== 'string') throw new ApiError(502, 'INVALID_MODEL_OUTPUT');
        const output = JSON.parse(message.content);
        if (!output || typeof output !== 'object' || Array.isArray(output)) throw new ApiError(502, 'INVALID_MODEL_OUTPUT');
        return output;
      });
  });

  // AI 채팅 도구 호출: 대화는 Responses 항목 배열로 받고, 도구 호출은 Responses function_call 항목으로 돌려준다
  app.post('/internal/agent', { bodyLimit: 262144 }, async (request, reply) => {
    const b = request.body;
    if (!onlyKeys(b, ['instructions', 'input', 'tools', 'maxOutputTokens', 'timeoutMs'])
      || typeof b.instructions !== 'string' || !b.instructions || b.instructions.length > 20000
      || !Array.isArray(b.input) || !b.input.length || JSON.stringify(b.input).length > config.internalMaxInputChars
      || !Array.isArray(b.tools) || b.tools.length > 30 || !b.tools.every(t => t?.type === 'function' && /^[a-z_]{1,40}$/.test(t.name ?? ''))
      || !isBudget(b, config)) throw unauthorizedOr(request, 'INVALID_REQUEST');
    const tools = b.tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
    return chat(request, reply, b, { messages: toOllamaMessages(b.instructions, b.input), ...(tools.length && { tools }) },
      message => fromOllamaMessage(message, 'c' + Date.now().toString(36)));
  });

  // 형식이 틀린 요청도 비밀값이 맞을 때만 400을 알려 준다(아니면 401)
  function unauthorizedOr(request, code) {
    const value = request.headers.authorization ?? '';
    const actual = createHash('sha256').update(value.startsWith('Bearer ') ? value.slice(7) : '').digest();
    return timingSafeEqual(expected, actual) ? new ApiError(400, code) : new ApiError(401, 'UNAUTHORIZED');
  }
}
