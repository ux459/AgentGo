import type { Plugin } from '@agentgo/core';
import type { ModelEvent, ModelInfo, ModelRequest, Provider } from '@agentgo/contract-provider';
import { listModels, streamChat } from '@agentgo/lib-openai-compat';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/provider-openai',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'openai',
    provides: ['provider'],
  },
  activate({ register, log }) {
    const options = {
      baseUrl: (process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
      apiKey: process.env.OPENAI_API_KEY,
      providerId: 'openai',
    };

    const provider: Provider = {
      id: 'openai',
      listModels: (): Promise<ModelInfo[]> => listModels(options),
      stream: (request: ModelRequest, ctx: { signal: AbortSignal }): AsyncIterable<ModelEvent> =>
        streamChat(request, options, ctx),
    };

    register<Provider>('provider', 'openai', provider);
    log(`已注册 provider openai（${options.baseUrl}）`);
  },
};
