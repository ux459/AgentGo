export interface Principal {
  kind: 'local' | 'device' | 'agent';
  id: string;
  name?: string;
  scopes?: string[];
}

export interface AuthHandshake {
  authenticate(
    input: { token?: string; client?: { name: string; version: string }; remote?: string },
    ctx: { signal: AbortSignal },
  ): Promise<Principal | null>;
}

export interface Pairing {
  /** 生成一次性配对码，短效（默认 5 分钟） */
  create(): Promise<{ code: string; expiresAt: number }>;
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
  list(): Promise<Device[]>;
  revoke(id: string): Promise<void>;
  verify(token: string): Promise<Principal | null>;
}

export interface StaticTicket {
  /** WS 握手通过后签发，用于静态资源请求 */
  issue(principal: Principal): Promise<{ ticket: string; expiresAt: number }>;
  verify(ticket: string): Promise<Principal | null>;
}
