import { readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type { Plugin } from '@agentgo/core';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const MAX_RESULTS = 500;
const SKIP = new Set(['.git', 'node_modules']);

const tool: Tool = {
  name: 'fs.glob',
  description: '按 glob 模式查找文件，例如 src/**/*.ts',
  input: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'glob 模式：* 匹配单层，** 匹配任意层，{a,b} 表示多选' },
      cwd: { type: 'string', description: '起始目录，缺省为工作区根目录' },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
  effects: ['read'],
  preview: 'none',
  concurrency: 'safe',
  paths(input: unknown): string[] {
    return [isRecord(input) && typeof input.cwd === 'string' ? input.cwd : '.'];
  },
  async run(input, ctx): Promise<ToolResult> {
    if (!isRecord(input) || typeof input.pattern !== 'string') {
      return failure('fs.glob.bad_input', 'params.pattern 必须是字符串');
    }
    const cwd = typeof input.cwd === 'string' ? input.cwd : '.';
    const root = resolve(ctx.workspace, cwd);

    let matcher: RegExp;
    try {
      matcher = globToRegExp(input.pattern);
    } catch (error) {
      return failure('fs.glob.bad_pattern', error instanceof Error ? error.message : String(error));
    }

    const hits: string[] = [];
    let truncated = false;

    const walk = async (dir: string): Promise<void> => {
      if (truncated) return;
      const entries = await readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (hits.length >= MAX_RESULTS) {
          truncated = true;
          return;
        }
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (SKIP.has(entry.name)) continue;
          await walk(full);
          continue;
        }
        const shown = relative(root, full).split(sep).join('/');
        if (matcher.test(shown)) hits.push(shown);
      }
    };

    try {
      await walk(root);
    } catch (error) {
      return failure('fs.glob.failed', error instanceof Error ? error.message : String(error));
    }

    const body = hits.length === 0 ? '（没有匹配的文件）' : hits.join('\n');
    return { ok: true, output: truncated ? `${body}\n…[结果过多，已截断]` : body };
  },
};

/** 支持 **、*、? 与 {a,b}；其余字符按字面量 */
function globToRegExp(pattern: string): RegExp {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          source += '(?:.*/)?';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '{') {
      const end = pattern.indexOf('}', index);
      if (end < 0) throw new Error('花括号没有闭合');
      const alternatives = pattern.slice(index + 1, end).split(',');
      source += `(?:${alternatives.map((item) => escape(item)).join('|')})`;
      index = end;
    } else {
      source += escape(char);
    }
  }
  return new RegExp(`^${source}$`);
}

function escape(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-glob',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'fs.glob',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register<Tool>('tool', 'fs.glob', tool);
    log('已注册工具 fs.glob');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
