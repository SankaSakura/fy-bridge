import { mapTextMessages } from './text-messages.mjs';
import { randomUUID } from 'node:crypto';

// Text-only, explicitly lossy role adaptation for the fy bridge.
export const MODEL = 'fy-current';

export { BridgeError } from './protocol-error.mjs';
import { BridgeError } from './protocol-error.mjs';
import { allowed } from './coding.mjs';
import { generationParameters } from './generation-parameters.mjs';

import { ui } from './extension/model-tools.js';
export function mapRequest(body, models = []) {
  const invalid = (message) => { throw new BridgeError(400, 'unsupported_request', message); };
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('请求必须是 JSON 对象。');
  for (const key of Object.keys(body)) if (!allowed.has(key)) invalid(ui.unsupportedParam);
  const target = models.find(m => m.id === body.model);
  if (!target && ![MODEL, 'aifun-current'].includes(body.model)) invalid(ui.unsupported);
  if (body.stream !== undefined && typeof body.stream !== 'boolean') invalid('stream 必须是布尔值。');
  if (body.n !== undefined && body.n !== 1) invalid('仅支持 n=1。');
  if (body.stream_options !== undefined) {
    const options = body.stream_options;
    if (!options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).some(k => k !== 'include_usage')
      || (options.include_usage !== undefined && typeof options.include_usage !== 'boolean')) invalid('仅支持 stream_options.include_usage。');
  }
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 2000) invalid('messages 需要包含 1—2000 条文本消息。');
  const generation = generationParameters(body);
  const { system, query } = mapTextMessages(body.messages, invalid);
  return { target, generation, system, query, stream: body.stream === true, includeUsage: body.stream_options?.include_usage === true };
}

export function completion(text, finishReason = 'stop', model = MODEL, fy_verification) {
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model, fy_verification,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finishReason }],
    // fy points are not model token usage. Never invent token counts.
    usage: null,
  };
}
