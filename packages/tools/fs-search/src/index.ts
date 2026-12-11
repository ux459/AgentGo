import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type { Plugin } from '@agentgo/core';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const MAX_FILES = 5000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LINE = 200;
const SKIP = new Set(['.git', 'node_modules']);

const tool: Tool = {
  name: 'fs.search',
  description: '按正则搜索文件内容，返回 路径:行号: 内容',
  input: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '正则表达式' },
      path: { type: 'string', description: '搜索目录，缺省为工作区根目录' },
      glob: { type: 'string', description: '只搜文件名匹配该 glob 的文件，例如 *.ts' },
      maxMatches: { type: 'number', description: '最多返回多少条，缺省 100' },
      caseSensitive: { type: 'boolean', description: '是否区分大小写，缺省 false' },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
  effects: ['read'],
  preview: 'none',
  concurrency: 'safe',
  paths(input: unknown): string[] {
    return [isRecord(input) && typeof input.path === 'string' ? input.path : '.'];
  },
  async run(input, ctx): Promise<ToolResult> {
    if (!isRecord(input) || typeof input.pattern !== 'string') {
      return failure('fs.search.bad_input', 'params.pattern 必须是字符串');
    }
    const path = typeof input.path === 'string' ? input.path : '.';
    const limit = typeof input.maxMatches === 'number' ? Math.max(1, Math.floor(input.maxMatches)) : 100;
    const flags = input.caseSensitive === true ? '' : 'i';

    let matcher: RegExp;
    try {
      matcher = new RegExp(input.pattern, flags);
    } catch (error) {
      return failure('fs.search.bad_pattern', error instanceof Error ? error.message : String(error));
    }
    const glob = typeof input.glob === 'string' ? new RegExp(`^${input.glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`) : undefined;

    const root = resolve(ctx.workspace, path);
    const hits: string[] = [];
    let scanned = 0;
    let truncated = false;

    const walk = async (dir: string): Promise<void> => {
      if (truncated) return;
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (truncated || scanned >= MAX_FILES) return;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP.has(entry.name)) await walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        const shown = relative(root, full).split(sep).join('/');
        if (glob && !glob.test(entry.name)) continue;

        const info = await stat(full).catch(() => undefined);
        if (!info || info.size > MAX_FILE_BYTES) continue;
        const text = await readFile(full, 'utf8').catch(() => undefined);
        if (text === undefined || text.includes('\0')) continue;
        scanned += 1;

        const lines = text.split('\n');
        for (let index = 0; index < lines.length; index += 1) {
          if (!matcher.test(lines[index])) continue;
          hits.push(`${shown}:${index + 1}: ${lines[index].slice(0, MAX_LINE)}`);
          if (hits.length >= limit) {
            truncated = true;
            return;
          }
        }
      }
    };

    try {
      await walk(root);
    } catch (error) {
      return failure('fs.search.failed', error instanceof Error ? error.message : String(error));
    }

    const body = hits.length === 0 ? '（没有匹配）' : hits.join('\n');
    return { ok: true, output: truncated ? `${body}\n…[已达上限 ${limit} 条]` : body };
  },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-search',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'fs.search',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register<Tool>('tool', 'fs.search', tool);
    log('已注册工具 fs.search');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
