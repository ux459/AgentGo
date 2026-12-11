import { useEffect, useState } from 'react';
import type { BudgetPolicy } from '@agentgo/contract-agent';
import type { Decision, PermissionPolicy } from '@agentgo/contract-permission';
import type { Effect } from '@agentgo/contract-tool';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import {
  Badge,
  Button,
  Field,
  Input,
  Panel,
  Row,
  Select,
  Spinner,
  Stack,
  type RouteContribution,
  type SettingsSectionContribution,
  type SlotReader,
} from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './settings.module.css';

const EFFECTS: Effect[] = ['read', 'edit', 'exec', 'network', 'host'];
const DECISIONS: Decision[] = ['allow', 'ask', 'deny'];

let host: SlotReader;
let kernel: KernelService;
let state: StateService;

function PermissionSection() {
  const policy = state.use((snapshot) => snapshot.policy);
  const [draft, setDraft] = useState<PermissionPolicy>();
  const [tool, setTool] = useState('');
  const [toolDecision, setToolDecision] = useState<Decision>('allow');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(policy ? { defaults: { ...policy.defaults }, tools: { ...policy.tools } } : undefined);
  }, [policy]);

  if (!draft) return <Spinner />;

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await state.get().savePolicy(draft);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack>
      <div className={styles.grid}>
        {EFFECTS.map((effect) => (
          <Field key={effect} label={`${effect} 档`}>
            <Select
              value={draft.defaults[effect]}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  defaults: { ...draft.defaults, [effect]: event.target.value as Decision },
                })
              }
            >
              {DECISIONS.map((decision) => (
                <option key={decision} value={decision}>
                  {decision}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>

      {Object.entries(draft.tools).length > 0 ? (
        <div className={styles.overrides}>
          {Object.entries(draft.tools).map(([name, decision]) => (
            <Row key={name}>
              <span className={styles.mono}>{name}</span>
              <Select
                value={decision}
                onChange={(event) =>
                  setDraft({ ...draft, tools: { ...draft.tools, [name]: event.target.value as Decision } })
                }
              >
                {DECISIONS.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {candidate}
                  </option>
                ))}
              </Select>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const tools = { ...draft.tools };
                  delete tools[name];
                  setDraft({ ...draft, tools });
                }}
              >
                移除
              </Button>
            </Row>
          ))}
        </div>
      ) : null}

      <Row>
        <Input
          value={tool}
          placeholder="工具名，例如 fs.write"
          onChange={(event) => setTool(event.target.value)}
        />
        <Select value={toolDecision} onChange={(event) => setToolDecision(event.target.value as Decision)}>
          {DECISIONS.map((decision) => (
            <option key={decision} value={decision}>
              {decision}
            </option>
          ))}
        </Select>
        <Button
          size="sm"
          disabled={tool.trim().length === 0}
          onClick={() => {
            setDraft({ ...draft, tools: { ...draft.tools, [tool.trim()]: toolDecision } });
            setTool('');
          }}
        >
          添加覆盖
        </Button>
      </Row>

      <Row>
        <span className={styles.hint}>多档副作用取最严；设备身份对非读操作至少需要审批。</span>
        <Button variant="primary" busy={busy} onClick={() => void save()}>
          保存权限
        </Button>
      </Row>
    </Stack>
  );
}

function BudgetSection() {
  const budget = state.use((snapshot) => snapshot.budget);
  const [draft, setDraft] = useState<BudgetPolicy>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(budget ? structuredClone(budget.policy) : undefined);
  }, [budget]);

  if (!draft) return <Spinner />;

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await state.get().saveBudget(draft);
    } finally {
      setBusy(false);
    }
  };

  const usage = budget?.usage;
  const number = (value: string): number => Math.max(1, Number.parseInt(value, 10) || 1);

  return (
    <Stack>
      <div className={styles.grid}>
        <Field label="单次运行 token 上限">
          <Input
            type="number"
            value={draft.run.maxTokens}
            onChange={(event) => setDraft({ ...draft, run: { ...draft.run, maxTokens: number(event.target.value) } })}
          />
        </Field>
        <Field label="单次运行工具调用上限">
          <Input
            type="number"
            value={draft.run.maxToolCalls}
            onChange={(event) =>
              setDraft({ ...draft, run: { ...draft.run, maxToolCalls: number(event.target.value) } })
            }
          />
        </Field>
        <Field label="单个 agent token 上限">
          <Input
            type="number"
            value={draft.agent.maxTokens}
            onChange={(event) => setDraft({ ...draft, agent: { maxTokens: number(event.target.value) } })}
          />
        </Field>
        <Field label="全局 token 上限">
          <Input
            type="number"
            value={draft.global.maxTokens}
            onChange={(event) =>
              setDraft({ ...draft, global: { ...draft.global, maxTokens: number(event.target.value) } })
            }
          />
        </Field>
        <Field label="并发运行上限">
          <Input
            type="number"
            value={draft.global.maxConcurrentRuns}
            onChange={(event) =>
              setDraft({ ...draft, global: { ...draft.global, maxConcurrentRuns: number(event.target.value) } })
            }
          />
        </Field>
      </div>

      <Row>
        <span className={styles.hint}>
          已用 {usage ? `${usage.global.inputTokens + usage.global.outputTokens} tokens` : '—'} · 进行中{' '}
          {usage?.global.activeRuns ?? 0} 个运行
        </span>
        <Button variant="primary" busy={busy} onClick={() => void save()}>
          保存配额
        </Button>
      </Row>
    </Stack>
  );
}

function AboutSection() {
  const principal = kernel.usePrincipal();
  const plugins = kernel.pluginNames();
  return (
    <Stack>
      <Row>
        <span>内核地址</span>
        <span className={styles.mono}>{kernel.url}</span>
      </Row>
      <Row>
        <span>内核契约</span>
        <span className={styles.mono}>{kernel.coreApi ?? '—'}</span>
      </Row>
      <Row>
        <span>当前身份</span>
        <span>
          {principal ? (
            <>
              <Badge tone={principal.kind === 'local' ? 'ok' : 'info'}>{principal.kind}</Badge> {principal.name ?? principal.id}
            </>
          ) : (
            '—'
          )}
        </span>
      </Row>
      <div className={styles.plugins}>
        {plugins.map((name) => (
          <Badge key={name} tone="neutral">
            {name.replace('@agentgo/', '')}
          </Badge>
        ))}
      </div>
    </Stack>
  );
}

const sections: SettingsSectionContribution[] = [
  { id: 'permission', title: '权限', order: 10, component: PermissionSection },
  { id: 'budget', title: '配额', order: 15, component: BudgetSection },
  { id: 'about', title: '关于', order: 100, component: AboutSection },
];

function SettingsPage() {
  const entries = host
    .useSlots('settings.section')
    .map((entry) => entry.contribution as SettingsSectionContribution)
    .sort((a, b) => (a.order ?? 50) - (b.order ?? 50));

  return (
    <div className={styles.page}>
      {entries.map((section) => (
        <Panel key={section.id} title={section.title}>
          <section.component />
        </Panel>
      ))}
    </div>
  );
}

const route: RouteContribution = {
  path: '/settings',
  component: SettingsPage,
  nav: { label: '设置', order: 90 },
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-settings',
    version: '0.1.0',
    uiApi: '^1.0.0',
    slots: ['route', 'settings.section'],
  },
  activate(ctx: UiHostContext) {
    host = ctx.use<SlotReader>('host');
    kernel = ctx.use<KernelService>('kernel');
    state = ctx.use<StateService>('state');
    for (const section of sections) ctx.register('settings.section', section.id, section);
    ctx.register('route', 'settings', route);
    ctx.log('设置页就绪');
  },
};
