import { homedir } from 'node:os';
import type { Plugin } from '@agentgo/core';

export const desktopAdapterPlugin: Plugin = {
  manifest: {
    name: '@agentgo/adapter-desktop',
    version: '0.1.0',
    coreApi: '^0.1.0',
    provides: ['adapter'],
  },
  activate({ register, log }) {
    register('adapter', 'desktop', {
      platform: 'desktop',
      home: homedir(),
    });
    log('已注册平台适配 desktop');
  },
};
