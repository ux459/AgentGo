import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Approval } from '@agentgo/contract-permission';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-ask-user',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'ask.user',
    provides: ['tool'],
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');

    const tool: Tool = {
      name: 'ask.user',
      description: '向用户提问并等待回答；信息不足、方向有歧义时用它，不要猜',
      input: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '要问用户的问题，一句话说清' },
          options: { type: 'array', items: { type: 'string' }, description: '可选的候选项' },
        },
        required: ['question'],
        additionalProperties: false,
      },
      effects: [],
      preview: 'text',
      concurrency: 'exclusive',
      previewText(input: unknown): string {
        return isRecord(input) && typeof input.question === 'string' ? input.question : '';
      },
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.question !== 'string') {
          return failure('ask.user.bad_input', 'params.question 必须是字符串');
        }
        const approval = registry.get<Approval>('approval', 'approval');
        if (!approval) return failure('ask.user.approval_unavailable', '审批通道不可用，无法向用户提问');

        const options = Array.isArray(input.options)
          ? input.options.filter((option): option is string => typeof option === 'string')
          : [];
        const content = options.length > 0 ? `${input.question}\n${options.map((option) => `- ${option}`).join('\n')}` : input.question;

        const outcome = await approval.request(
          {
            sessionId: ctx.sessionId ?? '',
            runId: ctx.runId,
            callId: ctx.callId,
            agentId: ctx.agentId,
            tool: 'ask.user',
            input,
            effects: [],
            kind: 'question',
            risk: 'low',
            preview: { kind: 'text', content },
          },
          { signal: ctx.signal },
        );

        if (outcome.decision !== 'allow') {
          return failure('ask.user.declined', outcome.reason ?? '用户没有回答');
        }
        return { ok: true, output: outcome.answer?.trim() || '（用户没有补充说明）' };
      },
    };

    register<Tool>('tool', 'ask.user', tool);
    log('已注册工具 ask.user');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
