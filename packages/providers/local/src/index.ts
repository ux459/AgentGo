import type { Plugin } from '@agentgo/core';
import type { ModelEvent, ModelInfo, ModelRequest, Provider } from '@agentgo/contract-provider';
import { listModels, streamChat } from '@agentgo/lib-openai-compat';

const DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1';
const THINKING = /think|reason|qwq|deepseek-r1/i;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/provider-local',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'local',
    provides: ['provider'],
  },
  activate({ register, log }) {
    const options = {
      baseUrl: (process.env.LOCAL_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
      apiKey: process.env.LOCAL_API_KEY,
      providerId: 'local',
    };

    const provider: Provider = {
      id: 'local',
      async listModels(): Promise<ModelInfo[]> {
        return (await listModels(options)).map((model) => ({
          ...model,
          supportsThinking: THINKING.test(model.id),
        }));
      },
      stream: (request: ModelRequest, ctx: { signal: AbortSignal }): AsyncIterable<ModelEvent> =>
        streamChat(request, options, ctx),
    };

    register<Provider>('provider', 'local', provider);
    log(`已注册 provider local（${options.baseUrl}）`);
  },
};
