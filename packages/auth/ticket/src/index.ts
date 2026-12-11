import { randomBytes } from 'node:crypto';
import type { Plugin } from '@agentgo/core';
import type { Principal, StaticTicket } from '@agentgo/contract-auth';
import type { ApiHandler } from '@agentgo/contract-protocol';

const TTL_MS = 10 * 60 * 1000;

interface Ticket {
  principal: Principal;
  expiresAt: number;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/auth-ticket',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'auth.ticket',
    provides: ['auth', 'api'],
    api: {
      methods: [
        {
          name: 'auth.ticket.issue',
          description: '为当前连接签发静态资源票据',
          returns: { ticket: 'string', expiresAt: 'number' },
        },
      ],
    },
  },
  activate({ register, log }) {
    const tickets = new Map<string, Ticket>();

    const prune = (): void => {
      const now = Date.now();
      for (const [ticket, entry] of tickets) {
        if (entry.expiresAt <= now) tickets.delete(ticket);
      }
    };

    const service: StaticTicket = {
      async issue(principal: Principal): Promise<{ ticket: string; expiresAt: number }> {
        prune();
        const ticket = randomBytes(32).toString('base64url');
        const expiresAt = Date.now() + TTL_MS;
        tickets.set(ticket, { principal, expiresAt });
        return { ticket, expiresAt };
      },
      async verify(ticket: string): Promise<Principal | null> {
        prune();
        return tickets.get(ticket)?.principal ?? null;
      },
    };

    register<StaticTicket>('auth', 'auth.ticket', service);

    register<ApiHandler>('api', 'auth.ticket.issue', async (_params, ctx) => {
      if (!ctx.principal) {
        throw Object.assign(new Error('该方法需要已鉴权的连接'), { code: 'kernel.unauthorized' });
      }
      return service.issue(ctx.principal);
    });

    log('静态资源票据就绪，有效期 10 分钟');
  },
};
