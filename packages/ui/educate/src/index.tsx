import { useCallback, useEffect, useState } from 'react';
import type {
  ExplainLevel,
  ExplainPlan,
  ProgressItem,
  ProgressStatus,
  Quiz,
  Topic,
  TopicLevel,
} from '@agentgo/contract-educate';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import {
  Badge,
  Button,
  Empty,
  Field,
  Input,
  Panel,
  Row,
  Select,
  Spinner,
  Stack,
  Textarea,
  cx,
  shortId,
  type RouteContribution,
} from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './educate.module.css';

const LEVELS: { value: TopicLevel; label: string }[] = [
  { value: 'basic', label: '基础' },
  { value: 'intermediate', label: '进阶' },
  { value: 'advanced', label: '深入' },
];

const STATUS: Record<ProgressStatus, { label: string; tone: 'neutral' | 'info' | 'warn' | 'ok' }> = {
  new: { label: '未开始', tone: 'neutral' },
  learning: { label: '在学', tone: 'info' },
  review: { label: '该复习', tone: 'warn' },
  mastered: { label: '已掌握', tone: 'ok' },
};

const EXPLAIN_LEVELS: { value: ExplainLevel; label: string }[] = [
  { value: 'intro', label: '入门' },
  { value: 'standard', label: '标准' },
  { value: 'deep', label: '深入' },
];

const TOPICS = new Set([
  'educate.curriculum.updated',
  'educate.progress.updated',
  'educate.quiz.created',
  'educate.quiz.answered',
]);

let kernel: KernelService;
let state: StateService;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function levelLabel(level: TopicLevel): string {
  return LEVELS.find((entry) => entry.value === level)?.label ?? level;
}

function CurriculumPanel({
  topics,
  progress,
  leaseHeld,
  onDone,
  onError,
}: {
  topics: Topic[];
  progress: ProgressItem[];
  leaseHeld: boolean;
  onDone(): void;
  onError(message: string): void;
}) {
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [level, setLevel] = useState<TopicLevel>('basic');
  const [busy, setBusy] = useState<string>();

  const add = async (): Promise<void> => {
    setBusy('add');
    try {
      await kernel.call('educate.curriculum', 'add', {
        sessionId: state.get().sessionId,
        topic: { title, summary: summary || undefined, level },
      });
      setTitle('');
      setSummary('');
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  const remove = async (topicId: string): Promise<void> => {
    setBusy(topicId);
    try {
      await kernel.call('educate.curriculum', 'remove', { sessionId: state.get().sessionId, topicId });
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Panel title="大纲与进度">
      <Stack>
        {topics.length === 0 ? (
          <Empty title="还没有知识点" hint="先加一条，讲解与练习都挂在知识点上。" />
        ) : (
          <ul className={styles.list}>
            {topics.map((topic, index) => {
              const item = progress.find((entry) => entry.topicId === topic.id);
              const mastery = item?.mastery ?? 0;
              return (
                <li key={topic.id} className={styles.topic}>
                  <div className={styles.topicHead}>
                    <span className={styles.topicTitle}>
                      {index + 1}. {topic.title}
                    </span>
                    <Badge tone="neutral">{levelLabel(topic.level)}</Badge>
                    <Badge tone={STATUS[item?.status ?? 'new'].tone}>{STATUS[item?.status ?? 'new'].label}</Badge>
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === topic.id}
                      disabled={!leaseHeld}
                      onClick={() => void remove(topic.id)}
                    >
                      删除
                    </Button>
                  </div>
                  {topic.summary ? <div className={styles.summary}>{topic.summary}</div> : null}
                  <div className={styles.bar}>
                    <span className={styles.barFill} style={{ width: `${Math.round(mastery * 100)}%` }} />
                  </div>
                  <div className={styles.meta}>
                    掌握度 {Math.round(mastery * 100)}% · 作答 {item?.attempts ?? 0} 次，答对 {item?.correct ?? 0} 次
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <Field label="加一个知识点">
          <Input
            value={title}
            placeholder="标题，例如：闭包"
            disabled={!leaseHeld}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Row>
          <Input
            value={summary}
            placeholder="一句话说明（可不填）"
            disabled={!leaseHeld}
            onChange={(event) => setSummary(event.target.value)}
          />
          <Select value={level} disabled={!leaseHeld} onChange={(event) => setLevel(event.target.value as TopicLevel)}>
            {LEVELS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            busy={busy === 'add'}
            disabled={!leaseHeld || title.trim() === ''}
            onClick={() => void add()}
          >
            添加
          </Button>
        </Row>
      </Stack>
    </Panel>
  );
}

function QuizPanel({
  topics,
  quizzes,
  leaseHeld,
  onDone,
  onError,
}: {
  topics: Topic[];
  quizzes: Quiz[];
  leaseHeld: boolean;
  onDone(): void;
  onError(message: string): void;
}) {
  const [topicId, setTopicId] = useState('');
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState('');
  const [answer, setAnswer] = useState('');
  const [given, setGiven] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string>();

  useEffect(() => {
    if (topicId === '' && topics[0]) setTopicId(topics[0].id);
  }, [topics, topicId]);

  const create = async (): Promise<void> => {
    setBusy('create');
    try {
      await kernel.call('educate.quiz', 'create', {
        sessionId: state.get().sessionId,
        topicId,
        question,
        answer,
        options: options
          .split('/')
          .map((option) => option.trim())
          .filter(Boolean),
      });
      setQuestion('');
      setOptions('');
      setAnswer('');
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  const submit = async (quizId: string): Promise<void> => {
    setBusy(quizId);
    try {
      await kernel.call('educate.quiz', 'answer', {
        sessionId: state.get().sessionId,
        quizId,
        answer: given[quizId] ?? '',
      });
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  const titleOf = (id: string): string => topics.find((topic) => topic.id === id)?.title ?? shortId(id);

  return (
    <Panel title="练习">
      <Stack>
        {quizzes.length === 0 ? (
          <div className={styles.hint}>还没有练习题。出题后作答会直接计进掌握度。</div>
        ) : (
          <ul className={styles.list}>
            {quizzes.map((quiz) => (
              <li key={quiz.id} className={styles.quiz}>
                <div className={styles.quizHead}>
                  <span className={styles.quizTopic}>{titleOf(quiz.topicId)}</span>
                  {quiz.answeredAt === undefined ? (
                    <Badge tone="neutral">未作答</Badge>
                  ) : quiz.correct ? (
                    <Badge tone="ok">答对</Badge>
                  ) : (
                    <Badge tone="danger">答错</Badge>
                  )}
                </div>
                <div className={styles.question}>{quiz.question}</div>
                {quiz.options?.length ? (
                  <div className={styles.options}>
                    {quiz.options.map((option) => (
                      <button
                        key={option}
                        type="button"
                        className={cx(styles.option, given[quiz.id] === option && styles.optionActive)}
                        disabled={quiz.answeredAt !== undefined || !leaseHeld}
                        onClick={() => setGiven({ ...given, [quiz.id]: option })}
                      >
                        {option}
                      </button>
                    ))}
                  </div>
                ) : null}
                {quiz.answeredAt === undefined ? (
                  <Row>
                    <Input
                      value={given[quiz.id] ?? ''}
                      placeholder="你的答案"
                      disabled={!leaseHeld}
                      onChange={(event) => setGiven({ ...given, [quiz.id]: event.target.value })}
                    />
                    <Button
                      size="sm"
                      busy={busy === quiz.id}
                      disabled={!leaseHeld || (given[quiz.id] ?? '').trim() === ''}
                      onClick={() => void submit(quiz.id)}
                    >
                      提交
                    </Button>
                  </Row>
                ) : (
                  <div className={styles.meta}>
                    你答：{quiz.given} · 标准答案：{quiz.answer}
                    {quiz.explanation ? ` · ${quiz.explanation}` : ''}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <Field label="出一道题">
          <Select value={topicId} disabled={!leaseHeld || topics.length === 0} onChange={(event) => setTopicId(event.target.value)}>
            {topics.map((topic) => (
              <option key={topic.id} value={topic.id}>
                {topic.title}
              </option>
            ))}
          </Select>
        </Field>
        <Textarea
          value={question}
          rows={2}
          placeholder="题目"
          disabled={!leaseHeld}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <Row>
          <Input
            value={options}
            placeholder="选项，用 / 分隔（可不填）"
            disabled={!leaseHeld}
            onChange={(event) => setOptions(event.target.value)}
          />
          <Input
            value={answer}
            placeholder="标准答案"
            disabled={!leaseHeld}
            onChange={(event) => setAnswer(event.target.value)}
          />
        </Row>
        <Row>
          <Button
            size="sm"
            busy={busy === 'create'}
            disabled={!leaseHeld || topicId === '' || question.trim() === '' || answer.trim() === ''}
            onClick={() => void create()}
          >
            出题
          </Button>
        </Row>
      </Stack>
    </Panel>
  );
}

function ExplainPanel({ topics, onError }: { topics: Topic[]; onError(message: string): void }) {
  const [topic, setTopic] = useState('');
  const [level, setLevel] = useState<ExplainLevel>('standard');
  const [plan, setPlan] = useState<ExplainPlan>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (topic === '' && topics[0]) setTopic(topics[0].title);
  }, [topics, topic]);

  const load = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await kernel.call<{ plan: ExplainPlan }>('educate.explain', 'plan', { topic, level });
      setPlan(result.plan);
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="讲解计划">
      <Stack>
        <Row>
          <Input
            value={topic}
            placeholder="知识点"
            onChange={(event) => setTopic(event.target.value)}
          />
          <Select value={level} onChange={(event) => setLevel(event.target.value as ExplainLevel)}>
            {EXPLAIN_LEVELS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
          <Button size="sm" busy={busy} disabled={topic.trim() === ''} onClick={() => void load()}>
            生成
          </Button>
        </Row>
        {plan ? (
          <ol className={styles.steps}>
            {plan.steps.map((step, index) => (
              <li key={index} className={styles.step}>
                <Badge tone="accent">{step.kind}</Badge>
                <span>{step.text}</span>
              </li>
            ))}
          </ol>
        ) : (
          <div className={styles.hint}>给一个知识点，生成提问链、类比、例子与检查点。</div>
        )}
      </Stack>
    </Panel>
  );
}

function EducatePage() {
  const sessionId = state.use((snapshot) => snapshot.sessionId);
  const leaseHeld = state.use((snapshot) => snapshot.leaseHeld);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [progress, setProgress] = useState<ProgressItem[]>([]);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const reload = useCallback(async (): Promise<void> => {
    if (!sessionId) return;
    setLoading(true);
    try {
      const [curriculum, items, list] = await Promise.all([
        kernel.call<{ topics: Topic[] }>('educate.curriculum', 'get', { sessionId }),
        kernel.call<{ items: ProgressItem[] }>('educate.progress', 'get', { sessionId }),
        kernel.call<{ quizzes: Quiz[] }>('educate.quiz', 'list', { sessionId }),
      ]);
      setTopics(curriculum.topics);
      setProgress(items.items);
      setQuizzes(list.quizzes);
      setError(undefined);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    return kernel.on('*', (event) => {
      if (!TOPICS.has(event.topic)) return;
      const data = event.data as { sessionId?: string };
      if (data.sessionId && data.sessionId !== sessionId) return;
      void reload();
    });
  }, [reload, sessionId]);

  if (!sessionId) {
    return (
      <div className={styles.page}>
        <Empty title="先选一个会话" hint="教育模式的大纲、进度与练习都挂在会话上。" />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      {error ? <div className={styles.error}>{error}</div> : null}
      <div className={styles.columns}>
        <div className={styles.column}>
          <CurriculumPanel
            topics={topics}
            progress={progress}
            leaseHeld={leaseHeld}
            onDone={() => void reload()}
            onError={(message) => setError(message)}
          />
          <ExplainPanel topics={topics} onError={(message) => setError(message)} />
        </div>
        <div className={styles.column}>
          {loading && quizzes.length === 0 && topics.length === 0 ? <Spinner /> : null}
          <QuizPanel
            topics={topics}
            quizzes={quizzes}
            leaseHeld={leaseHeld}
            onDone={() => void reload()}
            onError={(message) => setError(message)}
          />
        </div>
      </div>
    </div>
  );
}

const route: RouteContribution = {
  path: '/educate',
  component: EducatePage,
  nav: { label: '教育', order: 40 },
  chrome: 'plain',
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-educate',
    version: '0.1.0',
    uiApi: '^1.0.0',
    requires: [
      '@agentgo/educate-curriculum',
      '@agentgo/educate-progress',
      '@agentgo/educate-quiz',
      '@agentgo/educate-explain',
    ],
    slots: ['route'],
  },
  activate(ctx: UiHostContext) {
    kernel = ctx.use<KernelService>('kernel');
    state = ctx.use<StateService>('state');
    ctx.register('route', 'educate', route);
    ctx.log('教育面板就绪');
  },
};
