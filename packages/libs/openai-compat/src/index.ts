import type {
  ModelEvent,
  ModelInfo,
  ModelRequest,
  StopReason,
  ToolSpec,
} from '@agentgo/contract-provider';
import { parseSse } from '@agentgo/lib-sse';

export interface CompatOptions {
  /** 端点前缀，例如 https://api.openai.com/v1 */
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  /** 厂商扩展字段，原样并入请求体 */
  extraBody?: Record<string, unknown>;
  /** 错误码前缀，例如 openai */
  providerId: string;
}

interface ToolCallDraft {
  id: string;
  name: string;
  arguments: string;
}

interface StreamChunk {
  model?: string;
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export function providerError(providerId: string, code: string, message: string): Error {
  return Object.assign(new Error(message), { code: `${providerId}.${code}` });
}

/** 内容块 → OpenAI 消息数组；思考块与签名不外传 */
export function buildMessages(request: ModelRequest): unknown[] {
  const messages: unknown[] = [];
  if (request.system) messages.push({ role: 'system', content: request.system });

  for (const message of request.messages) {
    if (message.role === 'user') {
      const results = message.content.filter((block) => block.type === 'tool_result');
      for (const block of results) {
        if (block.type !== 'tool_result') continue;
        messages.push({ role: 'tool', tool_call_id: block.toolUseId, content: block.content });
      }
      const text = message.content
        .filter((block) => block.type === 'text')
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      if (text || results.length === 0) messages.push({ role: 'user', content: text });
      continue;
    }

    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
    const calls = message.content.filter((block) => block.type === 'tool_use');
    if (!text && calls.length === 0) continue;
    const entry: Record<string, unknown> = { role: 'assistant', content: text || null };
    if (calls.length > 0) {
      entry.tool_calls = calls.map((block) =>
        block.type === 'tool_use'
          ? {
              id: block.id,
              type: 'function',
              function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
            }
          : null,
      );
    }
    messages.push(entry);
  }

  return messages;
}

export function buildTools(tools?: ToolSpec[]): unknown[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.input },
  }));
}

export async function listModels(options: CompatOptions): Promise<ModelInfo[]> {
  const response = await fetch(`${options.baseUrl}/models`, { headers: authHeaders(options) });
  if (!response.ok) {
    throw providerError(options.providerId, 'request_failed', `模型列表请求失败: ${response.status} ${response.statusText}`);
  }
  const body = (await response.json()) as { data?: Array<{ id: string }> };
  return (body.data ?? []).map((model) => ({ id: model.id, supportsThinking: false, supportsTools: true }));
}

export async function* streamChat(
  request: ModelRequest,
  options: CompatOptions,
  ctx: { signal: AbortSignal },
): AsyncIterable<ModelEvent> {
  const body = {
    model: request.model,
    messages: buildMessages(request),
    tools: buildTools(request.tools),
    stream: true,
    stream_options: { include_usage: true },
    ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
    ...options.extraBody,
  };

  const response = await fetch(`${options.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(options) },
    body: JSON.stringify(body),
    signal: ctx.signal,
  });

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    throw providerError(
      options.providerId,
      'request_failed',
      `对话请求失败: ${response.status} ${response.statusText} ${detail.slice(0, 500)}`,
    );
  }

  const drafts = new Map<number, ToolCallDraft>();
  let started = false;
  let thinking = false;
  let stopReason: StopReason | undefined;
  let usage: { inputTokens: number; outputTokens: number } | undefined;

  const closeThinking = (): ModelEvent | undefined => {
    if (!thinking) return undefined;
    thinking = false;
    return { type: 'thinking_stop' };
  };

  for await (const frame of parseSse(response.body)) {
    if (frame.data === '[DONE]') break;
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(frame.data) as StreamChunk;
    } catch {
      continue;
    }

    if (!started) {
      started = true;
      yield { type: 'message_start', model: chunk.model ?? request.model };
    }

    const choice = chunk.choices?.[0];
    const delta = choice?.delta;
    if (delta) {
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) {
        thinking = true;
        yield { type: 'thinking_delta', thinking: reasoning };
      }
      if (delta.content) {
        const closed = closeThinking();
        if (closed) yield closed;
        yield { type: 'text_delta', text: delta.content };
      }
      for (const [position, call] of (delta.tool_calls ?? []).entries()) {
        const index = call.index ?? position;
        const draft = drafts.get(index) ?? { id: call.id ?? `call_${index}`, name: '', arguments: '' };
        if (call.id) draft.id = call.id;
        if (call.function?.name) draft.name += call.function.name;
        if (call.function?.arguments) draft.arguments += call.function.arguments;
        drafts.set(index, draft);
      }
    }

    if (choice?.finish_reason) stopReason = mapStopReason(choice.finish_reason);
    if (chunk.usage) {
      usage = {
        inputTokens: chunk.usage.prompt_tokens ?? 0,
        outputTokens: chunk.usage.completion_tokens ?? 0,
      };
    }
  }

  const closed = closeThinking();
  if (closed) yield closed;

  for (const index of [...drafts.keys()].sort((a, b) => a - b)) {
    const draft = drafts.get(index)!;
    yield { type: 'tool_use', id: draft.id, name: draft.name, input: parseInput(draft.arguments) };
  }

  if (usage) yield { type: 'usage', ...usage };
  yield { type: 'message_stop', stopReason: stopReason ?? (drafts.size > 0 ? 'tool_use' : 'end_turn') };
}

function authHeaders(options: CompatOptions): Record<string, string> {
  return {
    ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
    ...options.headers,
  };
}

function mapStopReason(reason: string): StopReason {
  switch (reason) {
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'refusal';
    default:
      return 'end_turn';
  }
}

function parseInput(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
