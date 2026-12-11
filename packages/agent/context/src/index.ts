import type { Plugin } from '@agentgo/core';
import type { BuiltContext, Context, ContextInput } from '@agentgo/contract-agent';
import type { Bus } from '@agentgo/contract-bus';
import type { ContentBlock, ModelMessage } from '@agentgo/contract-provider';
import type { History, Message, SessionBlock } from '@agentgo/contract-session';

const PAGE_LIMIT = 500;
const MAX_MESSAGES = 5000;
const MAX_SUMMARY_CHARS = 2000;
const MAX_LINE_CHARS = 200;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/agent-context',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'context',
    provides: ['context'],
    requires: ['@agentgo/history', '@agentgo/bus'],
    api: {
      events: [{ topic: 'context.compacted', description: '上下文被压缩' }],
    },
  },
  activate({ register, use, log }) {
    const history = use<History>('history', 'history');
    const bus = use<Bus>('bus', 'bus');

    const context: Context = {
      id: 'context',

      async build({ sessionId, system, keepRounds, summarize }: ContextInput): Promise<BuiltContext> {
        const all = await readAll(history, sessionId);
        let kept = all;
        let dropped = 0;
        let compacted = false;

        if (keepRounds !== undefined && keepRounds > 0) {
          const starts = all.flatMap((message, index) => (isRoundStart(message) ? [index] : []));
          if (starts.length > keepRounds) {
            const cut = starts[starts.length - keepRounds];
            const removed = all.slice(0, cut);
            kept = all.slice(cut);
            dropped = removed.length;
            compacted = true;
            if (summarize && kept.length > 0) {
              kept = [withSummary(kept[0], digest(removed)), ...kept.slice(1)];
            }
          }
        }

        if (compacted) {
          bus.publish('context', 'context.compacted', { sessionId, dropped, kept: kept.length });
        }
        return { system, messages: kept.map(toModelMessage), compacted, dropped };
      },
    };

    register<Context>('context', 'context', context);
    log('上下文构建就绪：按轮保留历史，超出部分确定性摘要');
  },
};

async function readAll(history: History, sessionId: string): Promise<Message[]> {
  const messages: Message[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await history.list(sessionId, { limit: PAGE_LIMIT, cursor });
    messages.push(...page.items);
    if (!page.cursor || messages.length >= MAX_MESSAGES) break;
    cursor = page.cursor;
  }
  return messages;
}

/** 一轮从「真正的用户输入」开始；工具结果虽然也是 user 消息，但不能当轮首 */
function isRoundStart(message: Message): boolean {
  return message.role === 'user' && !message.content.some((block) => block.type === 'tool_result');
}

function withSummary(message: Message, summary: string): Message {
  return { ...message, content: [{ type: 'text', text: summary }, ...message.content] };
}

function digest(messages: Message[]): string {
  const lines: string[] = ['（以下是此前对话的摘要，由内核按内容压缩生成）'];
  for (const message of messages) {
    const text = message.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join(' ')
      .trim();
    const tools = message.content
      .filter((block): block is { type: 'tool_use'; id: string; name: string; input: unknown } => block.type === 'tool_use')
      .map((block) => block.name);

    const parts: string[] = [];
    if (text) parts.push(text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text);
    if (tools.length > 0) parts.push(`（调用工具：${tools.join('、')}）`);
    if (parts.length > 0) lines.push(`${message.role === 'user' ? '用户' : '助手'}：${parts.join(' ')}`);
  }
  const body = lines.join('\n');
  return body.length > MAX_SUMMARY_CHARS ? `${body.slice(0, MAX_SUMMARY_CHARS)}\n…` : body;
}

function toModelMessage(message: Message): ModelMessage {
  return { role: message.role, content: message.content.map(toContentBlock) };
}

function toContentBlock(block: SessionBlock): ContentBlock {
  if (block.type === 'tool_result') {
    return { type: 'tool_result', toolUseId: block.toolUseId, content: block.content, isError: block.isError };
  }
  return block;
}
