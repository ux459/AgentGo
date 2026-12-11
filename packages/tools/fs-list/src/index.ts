import { readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Plugin } from '@agentgo/core';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const MAX_ENTRIES = 500;

const tool: Tool = {
  name: 'fs.list',
  description: '列出目录内容，可指定递归深度',
  input: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目录路径，缺省为工作区根目录' },
      depth: { type: 'number', description: '递归深度，1 表示只列当前层，缺省 1，上限 8' },
    },
    additionalProperties: false,
  },
  effects: ['read'],
  preview: 'none',
  concurrency: 'safe',
  paths(input: unknown): string[] {
    return [isRecord(input) && typeof input.path === 'string' ? input.path : '.'];
  },
  async run(input, ctx): Promise<ToolResult> {
    if (!isRecord(input)) return failure('fs.list.bad_input', 'params 必须是对象');
    const path = typeof input.path === 'string' ? input.path : '.';
    if (input.depth !== undefined && typeof input.depth !== 'number') {
      return failure('fs.list.bad_input', 'params.depth 必须是数字');
    }
    const depth = typeof input.depth === 'number' ? Math.max(1, Math.min(8, Math.floor(input.depth))) : 1;
    const root = resolve(ctx.workspace, path);

    const lines: string[] = [];
    let truncated = false;

    const walk = async (dir: string, level: number): Promise<void> => {
      if (truncated) return;
      const entries = await readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (lines.length >= MAX_ENTRIES) {
          truncated = true;
          return;
        }
        const full = join(dir, entry.name);
        const shown = relative(ctx.workspace, full) || '.';
        if (entry.isDirectory()) {
          lines.push(`${shown}/`);
          if (level < depth) await walk(full, level + 1);
        } else if (entry.isSymbolicLink()) {
          lines.push(`${shown} -> 链接`);
        } else {
          const info = await stat(full).catch(() => undefined);
          lines.push(`${shown}  ${info ? `${info.size} B` : '?'}`);
        }
      }
    };

    try {
      await walk(root, 1);
    } catch (error) {
      return failure('fs.list.failed', error instanceof Error ? error.message : String(error));
    }

    const body = lines.length === 0 ? '（空目录）' : lines.join('\n');
    return { ok: true, output: truncated ? `${body}\n…[条目过多，已截断]` : body };
  },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-list',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'fs.list',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register<Tool>('tool', 'fs.list', tool);
    log('已注册工具 fs.list');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
