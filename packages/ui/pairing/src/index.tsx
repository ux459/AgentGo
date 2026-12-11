import { useEffect, useState, type FormEvent } from 'react';
import type { Device } from '@agentgo/contract-auth';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import {
  Badge,
  Button,
  Empty,
  Input,
  Panel,
  Row,
  Spinner,
  Stack,
  formatTime,
  type RouteContribution,
} from '@agentgo/ui-kit';
import styles from './pairing.module.css';

let kernel: KernelService;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function Gate() {
  const status = kernel.useStatus();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  if (status === 'connecting') {
    return (
      <div className={styles.gate}>
        <div className={styles.mark}>AgentGo</div>
        <div className={styles.row}>
          <Spinner />
          <span>正在连接内核…</span>
        </div>
      </div>
    );
  }

  if (status !== 'unauthorized') {
    return (
      <div className={styles.gate}>
        <div className={styles.mark}>AgentGo</div>
        <div>内核连接已断开</div>
        {kernel.error ? <div className={styles.error}>{kernel.error}</div> : null}
        <Button variant="primary" onClick={() => void kernel.connect()}>
          重新连接
        </Button>
      </div>
    );
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const value = code.trim();
    if (!value) return;
    setBusy(true);
    try {
      await kernel.connect({ pairingCode: value });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className={styles.gate} onSubmit={(event) => void submit(event)}>
      <div className={styles.mark}>AgentGo</div>
      <h1 className={styles.title}>配对这台设备</h1>
      <p className={styles.hint}>在运行内核的电脑上打开「配对」页，生成一次性配对码后填在这里。</p>
      <Input
        value={code}
        placeholder="配对码"
        autoFocus
        onChange={(event) => setCode(event.target.value)}
        className={styles.codeInput}
      />
      {kernel.error ? <div className={styles.error}>{kernel.error}</div> : null}
      <Button variant="primary" busy={busy} type="submit" disabled={code.trim().length === 0}>
        连接
      </Button>
    </form>
  );
}

function PairingPage() {
  const principal = kernel.usePrincipal();
  const isLocal = principal?.kind === 'local';
  const [code, setCode] = useState<{ code: string; expiresAt: number }>();
  const [devices, setDevices] = useState<Device[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const loadDevices = async (): Promise<void> => {
    try {
      setDevices(await kernel.call<Device[]>('auth.devices', 'list'));
      setError(undefined);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  useEffect(() => {
    if (isLocal) void loadDevices();
  }, [isLocal]);

  if (!isLocal) {
    return (
      <div className={styles.page}>
        <Panel title="这台设备">
          <Stack>
            <Row>
              <span>身份</span>
              <Badge tone="info">{principal?.kind ?? '未知'}</Badge>
            </Row>
            <Row>
              <span>名称</span>
              <span>{principal?.name ?? principal?.id ?? '—'}</span>
            </Row>
            <p className={styles.hint}>设备 token 保存在浏览器里；在电脑上撤销后需要重新配对。</p>
          </Stack>
        </Panel>
      </div>
    );
  }

  const create = async (): Promise<void> => {
    setBusy(true);
    try {
      setCode(await kernel.call<{ code: string; expiresAt: number }>('auth.pairing', 'create'));
      setError(undefined);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (deviceId: string): Promise<void> => {
    try {
      await kernel.call('auth.devices', 'revoke', { deviceId });
      await loadDevices();
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  return (
    <div className={styles.page}>
      <Panel title="生成配对码">
        <Stack>
          <p className={styles.hint}>配对码 5 分钟内有效，只能使用一次。</p>
          {code ? <div className={styles.code}>{code.code}</div> : null}
          {code ? <div className={styles.hint}>有效期至 {formatTime(code.expiresAt)}</div> : null}
          {error ? <div className={styles.error}>{error}</div> : null}
          <Row>
            <span />
            <Button variant="primary" busy={busy} onClick={() => void create()}>
              生成配对码
            </Button>
          </Row>
        </Stack>
      </Panel>

      <Panel title="已登记的设备">
        {devices.length === 0 ? (
          <Empty title="还没有设备" hint="生成配对码后，在手机或另一台电脑上打开界面即可配对。" />
        ) : (
          <Stack>
            {devices.map((device) => (
              <Row key={device.id}>
                <span>
                  {device.name} · {formatTime(device.createdAt)}
                </span>
                {device.revoked ? (
                  <Badge tone="neutral">已撤销</Badge>
                ) : (
                  <Button size="sm" variant="danger" onClick={() => void revoke(device.id)}>
                    撤销
                  </Button>
                )}
              </Row>
            ))}
          </Stack>
        )}
      </Panel>
    </div>
  );
}

const route: RouteContribution = {
  path: '/pairing',
  component: PairingPage,
  nav: { label: '配对', order: 95 },
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-pairing',
    version: '0.0.2',
    uiApi: '^1.0.0',
    slots: ['app.gate', 'route'],
  },
  activate(ctx: UiHostContext) {
    kernel = ctx.use<KernelService>('kernel');
    ctx.register('app.gate', 'pairing', Gate);
    ctx.register('route', 'pairing', route);
    ctx.log('配对界面就绪');
  },
};
