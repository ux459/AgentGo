import type { Plugin } from '@agentgo/core';
import type {
  ModelEvent,
  ModelInfo,
  ModelRequest,
  Provider,
  StopReason,
} from '@agentgo/contract-provider';
import { parseSse } from '@agentgo/lib-sse';

const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const API_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;
const THINKING_BUDGET = 1024;

interface BlockState {
  type: 'text' | 'thinking' | 'tool_use';
  id?: string;
  name?: string;
  json: string;
  signature?: string;
}

interface StreamPayload {
  type: string;
  index?: number;
  message?: { model?: string; usage?: { input_tokens?: number; output_tokens?: number } };
  content_block?: { type: BlockState['type']; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  usage?: { output_tokens?: number };
  error?: { message?: string };
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/provider-anthropic',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'anthropic',
    provides: ['provider'],
  },
  activate({ register, log }) {
    const baseUrl = (process.env.ANTHROPIC_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const apiKey = process.env.ANTHROPIC_API_KEY;

    const headers = (): Record<string, string> => ({
      'content-type': 'application/json',
      'anthropic-version': API_VERSION,
      ...(apiKey ? { 'x-api-key': apiKey } : {}),
    });

    const provider: Provider = {
      id: 'anthropic',
      async listModels(): Promise<ModelInfo[]> {
        const response = await fetch(`${baseUrl}/models`, { headers: headers() });
        if (!response.ok) {
          throw providerError('request_failed', `模型列表请求失败: ${response.status} ${response.statusText}`);
        }
        const body = (await response.json()) as { data?: Array<{ id: string; display_name?: string }> };
        return (body.data ?? []).map((model) => ({
          id: model.id,
          displayName: model.display_name,
          supportsThinking: true,
          supportsTools: true,
        }));
      },
      stream: (request: ModelRequest, ctx: { signal: AbortSignal }): AsyncIterable<ModelEvent> =>
        stream(request, baseUrl, headers(), ctx),
    };

    register<Provider>('provider', 'anthropic', provider);
    log(`已注册 provider anthropic（${baseUrl}）`);
  },
};

async function* stream(
  request: ModelRequest,
  baseUrl: string,
  headers: Record<string, string>,
  ctx: { signal: AbortSignal },
): AsyncIterable<ModelEvent> {
  const thinking = request.thinking === true;
  const body = {
    model: request.model,
    max_tokens: request.maxTokens ?? (thinking ? THINKING_BUDGET * 2 : DEFAULT_MAX_TOKENS),
    messages: buildMessages(request),
    stream: true,
    ...(request.system ? { system: request.system } : {}),
    ...(request.tools?.length
      ? {
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.input,
          })),
        }
      : {}),
    ...(thinking ? { thinking: { type: 'enabled', budget_tokens: THINKING_BUDGET } } : {}),
  };

  const response = await fetch(`${baseUrl}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: ctx.signal,
  });

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    throw providerError('request_failed', `对话请求失败: ${response.status} ${response.statusText} ${detail.slice(0, 500)}`);
  }

  const blocks = new Map<number, BlockState>();
  let started = false;
  let stopReason: StopReason | undefined;
  let inputTokens = 0;
  let outputTokens = 0;

  for await (const frame of parseSse(response.body)) {
    let payload: StreamPayload;
    try {
      payload = JSON.parse(frame.data) as StreamPayload;
    } catch {
      continue;
    }

    switch (payload.type) {
      case 'message_start':
        started = true;
        inputTokens = payload.message?.usage?.input_tokens ?? 0;
        outputTokens = payload.message?.usage?.output_tokens ?? 0;
        yield { type: 'message_start', model: payload.message?.model ?? request.model };
        break;

      case 'content_block_start':
        if (payload.content_block && payload.index !== undefined) {
          blocks.set(payload.index, {
            type: payload.content_block.type,
            id: payload.content_block.id,
            name: payload.content_block.name,
            json: '',
          });
        }
        break;

      case 'content_block_delta': {
        const state = payload.index === undefined ? undefined : blocks.get(payload.index);
        const delta = payload.delta;
        if (!state || !delta) break;
        if (delta.type === 'text_delta' && delta.text) {
          yield { type: 'text_delta', text: delta.text };
        } else if (delta.type === 'thinking_delta' && delta.thinking) {
          yield { type: 'thinking_delta', thinking: delta.thinking };
        } else if (delta.type === 'signature_delta' && delta.signature) {
          state.signature = `${state.signature ?? ''}${delta.signature}`;
        } else if (delta.type === 'input_json_delta' && delta.partial_json) {
          state.json += delta.partial_json;
        }
        break;
      }

      case 'content_block_stop': {
        const state = payload.index === undefined ? undefined : blocks.get(payload.index);
        if (!state) break;
        if (state.type === 'thinking') {
          yield { type: 'thinking_stop', signature: state.signature };
        } else if (state.type === 'tool_use') {
          yield {
            type: 'tool_use',
            id: state.id ?? `call_${payload.index}`,
            name: state.name ?? '',
            input: parseInput(state.json),
          };
        }
        blocks.delete(payload.index!);
        break;
      }

      case 'message_delta':
        if (payload.delta?.stop_reason) stopReason = mapStopReason(payload.delta.stop_reason);
        outputTokens = payload.usage?.output_tokens ?? outputTokens;
        break;

      case 'error':
        throw providerError('stream_failed', payload.error?.message ?? '模型流中断');

      default:
        break;
    }
  }

  if (!started) throw providerError('empty_stream', '模型没有返回任何内容');
  yield { type: 'usage', inputTokens, outputTokens };
  yield { type: 'message_stop', stopReason: stopReason ?? 'end_turn' };
}

/** 工具结果单独成一条 user 消息；思考块只有带签名才回传 */
function buildMessages(request: ModelRequest): unknown[] {
  const messages: unknown[] = [];

  for (const message of request.messages) {
    if (message.role === 'user') {
      const results = message.content.filter((block) => block.type === 'tool_result');
      if (results.length > 0) {
        messages.push({
          role: 'user',
          content: results.map((block) =>
            block.type === 'tool_result'
              ? {
                  type: 'tool_result',
                  tool_use_id: block.toolUseId,
                  content: block.content,
                  ...(block.isError ? { is_error: true } : {}),
                }
              : null,
          ),
        });
      }
      const texts = message.content.filter((block) => block.type === 'text');
      if (texts.length > 0) {
        messages.push({
          role: 'user',
          content: texts.map((block) => ({ type: 'text', text: block.type === 'text' ? block.text : '' })),
        });
      }
      continue;
    }

    const blocks: unknown[] = [];
    for (const block of message.content) {
      if (block.type === 'text' && block.text) {
        blocks.push({ type: 'text', text: block.text });
      } else if (block.type === 'thinking' && block.signature) {
        blocks.push({ type: 'thinking', thinking: block.thinking, signature: block.signature });
      } else if (block.type === 'tool_use') {
        blocks.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} });
      }
    }
    if (blocks.length > 0) messages.push({ role: 'assistant', content: blocks });
  }

  return messages;
}

function mapStopReason(reason: string): StopReason {
  switch (reason) {
    case 'max_tokens':
      return 'max_tokens';
    case 'tool_use':
      return 'tool_use';
    case 'refusal':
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

function providerError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code: `anthropic.${code}` });
}
