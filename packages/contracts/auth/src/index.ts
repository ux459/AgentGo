export interface Principal {
  kind: 'local' | 'device' | 'agent';
  id: string;
  name?: string;
  scopes?: string[];
}

export interface AuthHandshake {
  authenticate(
    input: {
      token?: string;
      /** 一次性配对码：换取只允许兑换 token 的 pairing 身份 */
      pairingCode?: string;
      client?: { name: string; version: string };
      remote?: string;
    },
    ctx: { signal: AbortSignal },
  ): Promise<Principal | null>;
}

export interface Pairing {
  /** 生成一次性配对码，短效（默认 5 分钟） */
  create(): Promise<{ code: string; expiresAt: number }>;
  /** 校验配对码是否仍然有效，不消费 */
  verify(code: string): Promise<boolean>;
  /** 兑换设备 token；配对码用后即焚 */
  redeem(code: string, device: { name: string }): Promise<{ token: string; principal: Principal }>;
}

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt?: number;
  revoked: boolean;
}

export interface Devices {
  /** 登记一台设备并签发长期 token */
  register(device: { name: string }): Promise<{ token: string; principal: Principal }>;
  list(): Promise<Device[]>;
  revoke(id: string): Promise<void>;
  verify(token: string): Promise<Principal | null>;
}

export interface StaticTicket {
  /** WS 握手通过后签发，用于静态资源请求 */
  issue(principal: Principal): Promise<{ ticket: string; expiresAt: number }>;
  verify(ticket: string): Promise<Principal | null>;
}

/** 传输分发前的拦截钩子；所有已注册的 guard 都放行才分发 */
export interface AuthGuard {
  allow(methodId: string, principal: Principal): boolean;
}
