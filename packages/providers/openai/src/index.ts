import type { Plugin } from '@agentgo/core';
import type { ModelEvent, ModelInfo, ModelRequest, Provider } from '@agentgo/contract-provider';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/provider-openai',
    version: '0.0.1',
    coreApi: '^0.0.1',
    namespace: 'openai',
    provides: ['provider'],
  },
  activate({ register, log }) {
    const baseUrl = (process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const apiKey = process.env.OPENAI_API_KEY;

    const provider: Provider = {
      id: 'openai',
      async listModels(): Promise<ModelInfo[]> {
        const response = await fetch(`${baseUrl}/models`, {
          headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
        });
        if (!response.ok) {
          throw providerError('openai.request_failed', `模型列表请求失败: ${response.status} ${response.statusText}`);
        }
        const body = (await response.json()) as { data?: Array<{ id: string }> };
        return (body.data ?? []).map((model) => ({
          id: model.id,
          supportsThinking: false,
          supportsTools: true,
        }));
      },
      async *stream(_request: ModelRequest, _ctx: { signal: AbortSignal }): AsyncIterable<ModelEvent> {
        throw providerError('openai.not_implemented', 'stream 尚未实现');
      },
    };

    register<Provider>('provider', 'openai', provider);
    log('已注册 provider openai');
  },
};

function providerError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
