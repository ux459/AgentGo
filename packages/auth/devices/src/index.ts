import { createHash, randomBytes } from 'node:crypto';
import type { Plugin } from '@agentgo/core';
import type { Device, Devices, Principal } from '@agentgo/contract-auth';
import type { Bus } from '@agentgo/contract-bus';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { Store } from '@agentgo/contract-store';
import { newId } from '@agentgo/lib-ids';

const COLLECTION = 'auth.devices';

interface DeviceRecord extends Device {
  tokenHash: string;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/auth-devices',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'auth.devices',
    provides: ['auth', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus'],
    api: {
      methods: [
        { name: 'auth.devices.list', description: '已登记的设备', returns: { devices: 'Device[]' } },
        { name: 'auth.devices.register', description: '登记设备并签发 token（仅本机）' },
        { name: 'auth.devices.revoke', description: '吊销设备（仅本机）' },
      ],
    },
  },
  async activate({ register, use, log }) {
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');

    const all = async (): Promise<DeviceRecord[]> => {
      const { items } = await store.list<DeviceRecord>(COLLECTION, { limit: 1000 });
      return items.map(({ value }) => value);
    };

    const devices: Devices = {
      async register({ name }): Promise<{ token: string; principal: Principal }> {
        const token = `dev_${randomBytes(32).toString('base64url')}`;
        const device: DeviceRecord = {
          id: newId('dev'),
          name: name.trim() || '未命名设备',
          createdAt: Date.now(),
          revoked: false,
          tokenHash: hash(token),
        };
        await store.put(COLLECTION, device.id, device);
        bus.publish('auth.devices', 'auth.devices.registered', { device: publicView(device) });
        return { token, principal: toPrincipal(device) };
      },
      async list(): Promise<Device[]> {
        return (await all()).map(publicView);
      },
      async revoke(id: string): Promise<void> {
        const device = await store.get<DeviceRecord>(COLLECTION, id);
        if (!device) {
          throw Object.assign(new Error(`设备不存在: ${id}`), { code: 'auth.devices.not_found' });
        }
        device.revoked = true;
        await store.put(COLLECTION, id, device);
        bus.publish('auth.devices', 'auth.devices.revoked', { device: publicView(device) });
      },
      async verify(token: string): Promise<Principal | null> {
        const digest = hash(token);
        const device = (await all()).find((entry) => entry.tokenHash === digest);
        if (!device || device.revoked) return null;
        device.lastSeenAt = Date.now();
        await store.put(COLLECTION, device.id, device);
        return toPrincipal(device);
      },
    };

    register<Devices>('auth', 'auth.devices', devices);

    const localOnly = (ctx: { principal?: Principal }): void => {
      if (ctx.principal?.kind !== 'local') {
        throw Object.assign(new Error('该方法只允许本机身份调用'), { code: 'kernel.unauthorized' });
      }
    };

    register<ApiHandler>('api', 'auth.devices.list', (_params, ctx) => {
      localOnly(ctx);
      return devices.list();
    });
    register<ApiHandler>('api', 'auth.devices.register', async (params, ctx) => {
      localOnly(ctx);
      const name = isRecord(params) && typeof params.name === 'string' ? params.name : '未命名设备';
      return devices.register({ name });
    });
    register<ApiHandler>('api', 'auth.devices.revoke', async (params, ctx) => {
      localOnly(ctx);
      if (!isRecord(params) || typeof params.deviceId !== 'string') {
        throw Object.assign(new Error('params.deviceId 必须是字符串'), { code: 'kernel.bad_request' });
      }
      await devices.revoke(params.deviceId);
      return { revoked: params.deviceId };
    });

    log(`设备表就绪，${(await all()).length} 台`);
  },
};

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function publicView(device: DeviceRecord): Device {
  const { tokenHash: _tokenHash, ...view } = device;
  return view;
}

function toPrincipal(device: DeviceRecord): Principal {
  return { kind: 'device', id: device.id, name: device.name, scopes: ['device'] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
