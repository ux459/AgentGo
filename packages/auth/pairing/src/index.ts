import { randomBytes } from 'node:crypto';
import type { Plugin } from '@agentgo/core';
import type { AuthGuard, Devices, Pairing, Principal } from '@agentgo/contract-auth';
import type { Bus } from '@agentgo/contract-bus';
import type { ApiHandler } from '@agentgo/contract-protocol';

const TTL_MS = 5 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** pairing 身份只能兑换 token 与探测连通，不能碰任何业务方法 */
const PAIRING_ALLOWED = new Set(['auth.pairing.redeem', 'kernel.ping']);

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/auth-pairing',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'auth.pairing',
    provides: ['auth', 'guard', 'api'],
    requires: ['@agentgo/auth-devices', '@agentgo/bus'],
    api: {
      methods: [
        { name: 'auth.pairing.create', description: '生成一次性配对码（仅本机）', returns: { code: 'string', expiresAt: 'number' } },
        { name: 'auth.pairing.redeem', description: '用配对码兑换设备 token' },
      ],
    },
  },
  activate({ register, use, log }) {
    const devices = use<Devices>('auth', 'auth.devices');
    const bus = use<Bus>('bus', 'bus');
    const codes = new Map<string, number>();

    const prune = (): void => {
      const now = Date.now();
      for (const [code, expiresAt] of codes) {
        if (expiresAt <= now) codes.delete(code);
      }
    };

    const pairing: Pairing = {
      async create(): Promise<{ code: string; expiresAt: number }> {
        prune();
        const bytes = randomBytes(8);
        let code = '';
        for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
        const expiresAt = Date.now() + TTL_MS;
        codes.set(code, expiresAt);
        return { code, expiresAt };
      },
      async verify(code: string): Promise<boolean> {
        prune();
        return codes.has(code.trim().toUpperCase());
      },
      async redeem(code: string, device: { name: string }): Promise<{ token: string; principal: Principal }> {
        prune();
        const key = code.trim().toUpperCase();
        if (!codes.delete(key)) {
          throw Object.assign(new Error('配对码无效或已过期'), { code: 'auth.pairing.invalid_code' });
        }
        const issued = await devices.register(device);
        bus.publish('auth.pairing', 'auth.pairing.redeemed', { deviceId: issued.principal.id });
        return issued;
      },
    };

    register<Pairing>('auth', 'auth.pairing', pairing);

    register<AuthGuard>('guard', 'auth.pairing.guard', {
      allow(methodId: string, principal: Principal): boolean {
        if (!principal.scopes?.includes('pairing')) return true;
        return PAIRING_ALLOWED.has(methodId);
      },
    });

    register<ApiHandler>('api', 'auth.pairing.create', (_params, ctx) => {
      if (ctx.principal?.kind !== 'local') {
        throw Object.assign(new Error('该方法只允许本机身份调用'), { code: 'kernel.unauthorized' });
      }
      return pairing.create();
    });

    register<ApiHandler>('api', 'auth.pairing.redeem', async (params) => {
      if (!isRecord(params) || typeof params.code !== 'string') {
        throw Object.assign(new Error('params.code 必须是字符串'), { code: 'kernel.bad_request' });
      }
      const name = typeof params.name === 'string' ? params.name : '远程设备';
      return pairing.redeem(params.code, { name });
    });

    log('配对码就绪，有效期 5 分钟');
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
