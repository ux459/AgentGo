import type { KernelConfig, Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type {
  Approval,
  ApprovalOutcome,
  ApprovalRequest,
  ApprovalRequestInput,
  Permission,
} from '@agentgo/contract-permission';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { Lease } from '@agentgo/contract-session';
import { newId } from '@agentgo/lib-ids';

const DEFAULT_TIMEOUT_MS = 300_000;
const SETTLED_LIMIT = 500;

interface Pending {
  request: ApprovalRequest;
  settle(outcome: ApprovalOutcome): void;
}

interface Settled {
  request: ApprovalRequest;
  outcome: ApprovalOutcome;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/approval',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'approval',
    provides: ['approval', 'api'],
    requires: ['@agentgo/bus'],
    api: {
      methods: [
        { name: 'approval.resolve', description: '决定一次审批（需要控制端）' },
        { name: 'approval.list', description: '待决定的审批' },
      ],
      events: [
        { topic: 'approval.requested', description: '审批请求' },
        { topic: 'approval.resolved', description: '审批结果' },
      ],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const config = use<KernelConfig>('config', 'config');
    const bus = use<Bus>('bus', 'bus');
    const timeoutMs = config.approvalTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const pending = new Map<string, Pending>();
    const settled = new Map<string, Settled>();

    const remember = (request: ApprovalRequest, outcome: ApprovalOutcome): void => {
      settled.set(request.approvalId, { request, outcome });
      while (settled.size > SETTLED_LIMIT) {
        const oldest = settled.keys().next().value;
        if (oldest === undefined) break;
        settled.delete(oldest);
      }
    };

    const approval: Approval = {
      id: 'approval',
      request(input: ApprovalRequestInput, ctx: { signal: AbortSignal }): Promise<ApprovalOutcome> {
        const now = Date.now();
        const request: ApprovalRequest = {
          ...input,
          kind: input.kind ?? 'permission',
          approvalId: newId('apr'),
          createdAt: now,
          expiresAt: now + timeoutMs,
        };

        return new Promise<ApprovalOutcome>((resolve) => {
          let done = false;
          const finish = (outcome: ApprovalOutcome): void => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            ctx.signal.removeEventListener('abort', onAbort);
            pending.delete(request.approvalId);
            remember(request, outcome);
            bus.publish('approval', 'approval.resolved', {
              approvalId: request.approvalId,
              sessionId: request.sessionId,
              runId: request.runId,
              callId: request.callId,
              decision: outcome.decision,
              scope: outcome.scope,
              reason: outcome.reason,
            });
            resolve(outcome);
          };
          const onAbort = (): void => finish({ decision: 'deny', scope: 'once', reason: 'cancelled' });
          const timer = setTimeout(
            () => finish({ decision: 'deny', scope: 'once', reason: 'approval_timeout' }),
            timeoutMs,
          );
          ctx.signal.addEventListener('abort', onAbort, { once: true });

          pending.set(request.approvalId, { request, settle: finish });
          bus.publish('approval', 'approval.requested', { request });
        });
      },

      async resolve(approvalId, outcome, ctx): Promise<ApprovalRequest> {
        const waiting = pending.get(approvalId);
        const previous = settled.get(approvalId);
        const request = waiting?.request ?? previous?.request;
        if (!request) {
          throw fail('approval.not_found', `审批不存在或已过期: ${approvalId}`);
        }
        if (previous) {
          if (previous.outcome.decision !== outcome.decision) {
            throw fail('approval.conflict', `审批 ${approvalId} 已决定为 ${previous.outcome.decision}`);
          }
          return request;
        }

        registry.get<Lease>('lease', 'session.lease')?.assert(request.sessionId, ctx.connectionId);

        const scope = request.kind === 'question' ? 'once' : outcome.scope;
        if (outcome.decision === 'allow' && scope !== 'once') {
          await registry
            .get<Permission>('permission', 'permission')
            ?.grant({ scope, tool: request.tool, sessionId: request.sessionId });
        }
        waiting?.settle({ ...outcome, scope });
        return request;
      },

      async list(sessionId?: string): Promise<ApprovalRequest[]> {
        const requests = [...pending.values()].map(({ request }) => request);
        return sessionId ? requests.filter((request) => request.sessionId === sessionId) : requests;
      },

      async cancelForRun(runId: string, reason: string): Promise<void> {
        for (const { request, settle } of [...pending.values()]) {
          if (request.runId === runId) settle({ decision: 'deny', scope: 'once', reason });
        }
      },
    };

    register<Approval>('approval', 'approval', approval);

    register<ApiHandler>('api', 'approval.resolve', async (params, ctx) => {
      if (!isRecord(params) || typeof params.approvalId !== 'string') {
        throw fail('kernel.bad_request', 'params.approvalId 必须是字符串');
      }
      if (params.decision !== 'allow' && params.decision !== 'deny') {
        throw fail('kernel.bad_request', 'params.decision 必须是 allow 或 deny');
      }
      const scope = params.scope;
      if (scope !== undefined && scope !== 'once' && scope !== 'session' && scope !== 'always') {
        throw fail('kernel.bad_request', 'params.scope 必须是 once / session / always');
      }
      const outcome: ApprovalOutcome = {
        decision: params.decision,
        scope: scope ?? 'once',
        reason: typeof params.reason === 'string' ? params.reason : undefined,
        answer: typeof params.answer === 'string' ? params.answer : undefined,
      };
      const request = await approval.resolve(params.approvalId, outcome, {
        connectionId: ctx.connectionId,
        principal: ctx.principal,
      });
      return { request };
    });

    register<ApiHandler>('api', 'approval.list', async (params) => {
      const sessionId = isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : undefined;
      return { requests: await approval.list(sessionId) };
    });

    log(`审批通道就绪，超时 ${Math.round(timeoutMs / 1000)} 秒`);
  },
};

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
