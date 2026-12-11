import type { Plugin } from '@agentgo/core';

export const openAiProviderPlugin: Plugin = {
  manifest: {
    name: '@agentgo/provider-openai',
    version: '0.1.0',
    coreApi: '^0.1.0',
    provides: ['provider'],
  },
  activate({ register, log }) {
    register('provider', 'openai', {
      baseUrl: 'https://api.openai.com/v1',
      models: [] as string[],
    });
    log('已注册 provider openai');
  },
};
