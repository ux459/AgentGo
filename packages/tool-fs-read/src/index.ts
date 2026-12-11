import { readFile } from 'node:fs/promises';
import type { Plugin } from '@agentgo/core';

export const fsReadPlugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-read',
    version: '0.1.0',
    coreApi: '^0.1.0',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register('tool', 'fs.read', {
      description: '读取文本文件内容',
      async run(path: string): Promise<string> {
        return await readFile(path, 'utf8');
      },
    });
    log('已注册工具 fs.read');
  },
};
