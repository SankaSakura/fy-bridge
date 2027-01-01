// FY accepts one system prompt and one text input per turn.
export function mapTextMessages(messages, invalid) {
  const systems = [];
  const turns = [];
  const pending = new Map();
  let legacyCall = null;
  for (const [index, message] of messages.entries()) {
    const fail = reason => invalid(`第 ${index + 1} 条消息${reason}`);
    if (!message || typeof message !== 'object' || Array.isArray(message)) fail('必须是对象。');
    const { role, name } = message;
    if (!['system', 'developer', 'user', 'assistant', 'tool', 'function'].includes(role)) fail('的角色不受支持。');
    const calls = message.tool_calls ?? [];
    if (!Array.isArray(calls)) fail('的 tool_calls 必须是数组。');
    const hasCalls = calls.length > 0 || message.function_call != null;
    if (hasCalls && role !== 'assistant') fail('的工具调用必须属于 assistant 消息。');
    if (message.tool_call_id != null && role !== 'tool') fail('的 tool_call_id 必须属于 tool 消息。');
    if (message.audio != null) fail('包含 FY 无法处理的音频。');
    if (name != null && typeof name !== 'string') fail('的 name 必须是字符串。');

    let content = message.content ?? (hasCalls ? '' : null);
    if (Array.isArray(content)) {
      content = content.map(part => {
        if (part?.type !== 'text' || typeof part.text !== 'string') fail('含有非文本片段，FY 仅接受文本。');
        return part.text;
      }).join('');
    }
    if (typeof content !== 'string') fail('缺少文本内容。');
    if (role === 'system' || role === 'developer') {
      systems.push(name ? `[${name}]\n${content}` : content);
      // Keep the insertion position of instructions placed inside a conversation.
      if (turns.length) turns.push({ role, system_prompt_number: systems.length });
    } else {
      const turn = name ? { role, name, content } : { role, content };
      if (calls.length) {
        turn.tool_calls = calls.map(call => {
          if (!call || call.type !== 'function' || typeof call.id !== 'string' || !call.id.trim()
            || typeof call.function?.name !== 'string' || !call.function.name.trim()) fail('的工具调用缺少函数名或调用 ID。');
          if (pending.has(call.id)) fail('的工具调用 ID 重复。');
          pending.set(call.id, index);
          return { id: call.id, name: call.function.name, arguments: call.function.arguments };
        });
      }
      if (message.function_call != null) {
        const fn = message.function_call;
        if (calls.length || legacyCall || typeof fn.name !== 'string' || !fn.name.trim()) fail('的旧式函数调用格式无效。');
        legacyCall = { name: fn.name, index };
        turn.function_call = { name: fn.name, arguments: fn.arguments };
      }
      if (role === 'tool') {
        if (typeof message.tool_call_id !== 'string' || !message.tool_call_id.trim()) fail('的工具结果缺少调用 ID。');
        turn.tool_call_id = message.tool_call_id;
        pending.delete(message.tool_call_id);
      }
      if (role === 'function' && legacyCall?.name === name) legacyCall = null;
      turns.push(turn);
    }
  }
  if (pending.size || legacyCall) {
    const index = pending.size ? pending.values().next().value : legacyCall.index;
    invalid(`第 ${index + 1} 条消息的工具调用缺少对应结果。FY 可以读取已完成的工具记录，无法执行待处理的调用。`);
  }
  const system = systems.join('\n\n') || ' ';
  const last = turns.at(-1);
  if (!last && !system.trim()) invalid('请求需要包含非空文本。');
  if (last?.role === 'user' && last.content.trim()) {
    if (turns.length === 1 && !last.name) return { system, query: last.content };
    const history = turns.slice(0, -1);
    const context = { history, current_user: last.content };
    if (last.name) context.current_user_name = last.name;
    return { system, query: '以下 FY_CONTEXT_V1 JSON 按原顺序列出历史消息。system_prompt_number 表示主提示词中对应段落的序号。请结合历史回复 current_user。\n' + JSON.stringify(context) };
  }
  const dialogue = turns.filter(turn => 'content' in turn);
  const prior = dialogue.findLast(turn => turn.content.trim());
  if (!prior && !system.trim()) invalid('请求需要包含非空文本。');
  const instruction = prior?.role === 'assistant'
    ? '请接着最后一条助手消息续写，只输出新增的正文。'
    : '请根据系统指令和已有对话生成下一条助手回复。';
  const query = turns.length
    ? instruction + '\n以下消息保持原顺序，system_prompt_number 表示主提示词中对应段落的序号。\n' + JSON.stringify({ history: turns })
    : instruction;
  return { system, query };
}
