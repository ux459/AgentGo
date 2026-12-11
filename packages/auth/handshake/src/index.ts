import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { AuthHandshake, Devices, Pairing, Principal } from '@agentgo/contract-auth';

/** pairing 身份：只能用来兑换设备 token */
export const PAIRING_PRINCIPAL: Principal = { kind: 'device', id: 'pairing', scopes: ['pairing'] };

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/auth-handshake',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'auth.handshake',
    provides: ['auth'],
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');

    const handshake: AuthHandshake = {
      async authenticate({ token, pairingCode, remote }): Promise<Principal | null> {
        if (token) {
          const devices = registry.get<Devices>('auth', 'auth.devices');
          return devices ? devices.verify(token) : null;
        }
        if (pairingCode) {
          const pairing = registry.get<Pairing>('auth', 'auth.pairing');
          return pairing && (await pairing.verify(pairingCode)) ? PAIRING_PRINCIPAL : null;
        }
        return isLoopback(remote) ? { kind: 'local', id: 'local' } : null;
      },
    };

    register<AuthHandshake>('auth', 'auth.handshake', handshake);
    log('握手鉴权就绪：token / 配对码 / 回环');
  },
};

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === 'localhost' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address.startsWith('127.')
  );
}
