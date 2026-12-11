import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Store } from '@agentgo/contract-store';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const COLLECTION = 'todo.items';

interface TodoItem {
  id: string;
  text: string;
  done: boolean;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-todo',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'todo',
    provides: ['tool'],
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');

    const tool: Tool = {
      name: 'todo',
      description: '维护本会话的任务清单：list / set / add / done / remove',
      input: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'set', 'add', 'done', 'remove'], description: '要做的操作' },
          items: {
            type: 'array',
            description: 'set 时给出完整清单，add 时给出要追加的条目',
            items: {
              type: 'object',
              properties: { text: { type: 'string' }, done: { type: 'boolean' } },
              required: ['text'],
            },
          },
          id: { type: 'string', description: 'done / remove 时指定条目 id' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      effects: [],
      preview: 'none',
      concurrency: 'safe',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.action !== 'string') {
          return failure('todo.bad_input', 'params.action 必须是字符串');
        }
        const store = registry.get<Store>('store', 'store');
        if (!store) return failure('todo.store_unavailable', '存储能力不可用');

        const key = ctx.sessionId ?? 'global';
        let items = (await store.get<TodoItem[]>(COLLECTION, key)) ?? [];
        const action = input.action;

        if (action === 'set' || action === 'add') {
          const incoming = parseItems(input.items);
          if (!incoming) return failure('todo.bad_input', 'params.items 必须是 {text, done?} 数组');
          if (action === 'set') {
            items = incoming.map((item, index) => ({ ...item, id: `t${index + 1}` }));
          } else {
            items = [...items, ...incoming.map((item, index) => ({ ...item, id: `t${items.length + index + 1}` }))];
          }
        } else if (action === 'done' || action === 'remove') {
          if (typeof input.id !== 'string') return failure('todo.bad_input', 'params.id 必须是字符串');
          const target = items.find((item) => item.id === input.id);
          if (!target) return failure('todo.not_found', `没有这条任务：${input.id}`);
          if (action === 'done') target.done = true;
          else items = items.filter((item) => item.id !== input.id);
        } else if (action !== 'list') {
          return failure('todo.bad_action', `未知操作：${action}`);
        }

        await store.put(COLLECTION, key, items);
        const done = items.filter((item) => item.done).length;
        const body = items.length === 0 ? '（清单为空）' : items.map((item) => `[${item.done ? 'x' : ' '}] ${item.id} ${item.text}`).join('\n');
        return { ok: true, output: `${done}/${items.length} 已完成\n${body}` };
      },
    };

    register<Tool>('tool', 'todo', tool);
    log('已注册工具 todo');
  },
};

function parseItems(value: unknown): Array<{ text: string; done: boolean }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: Array<{ text: string; done: boolean }> = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.text !== 'string') return undefined;
    items.push({ text: entry.text, done: entry.done === true });
  }
  return items;
}

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
