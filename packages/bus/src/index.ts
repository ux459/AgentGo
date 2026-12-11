import type { Plugin } from '@agentgo/core';
import { matchesTopic, type Bus, type BusEvent } from '@agentgo/contract-bus';

const DEFAULT_BUFFER = 1024;

interface Subscription {
  pattern: string;
  handler: (event: BusEvent) => void;
}

class EventBus implements Bus {
  readonly id = 'bus';
  private readonly capacity: number;
  private readonly log: (message: string) => void;
  private readonly buffer: BusEvent[] = [];
  private readonly subscriptions = new Set<Subscription>();
  private seq = 0;

  constructor(capacity: number, log: (message: string) => void) {
    this.capacity = capacity;
    this.log = log;
  }

  publish(publisher: string, topic: string, data: unknown): BusEvent {
    if (topic !== publisher && !topic.startsWith(`${publisher}.`)) {
      throw Object.assign(new Error(`topic ${topic} 越出发布方命名空间 ${publisher}`), {
        code: 'bus.namespace_violation',
      });
    }

    this.seq += 1;
    const event: BusEvent = { seq: this.seq, plugin: publisher, topic, data, ts: Date.now() };
    this.buffer.push(event);
    if (this.buffer.length > this.capacity) {
      this.buffer.shift();
    }

    for (const subscription of this.subscriptions) {
      if (!matchesTopic(subscription.pattern, topic)) continue;
      try {
        subscription.handler(event);
      } catch (error) {
        this.log(`订阅者处理 ${topic} 失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return event;
  }

  subscribe(pattern: string, handler: (event: BusEvent) => void): () => void {
    const subscription: Subscription = { pattern, handler };
    this.subscriptions.add(subscription);
    return () => {
      this.subscriptions.delete(subscription);
    };
  }

  replay(since: number): BusEvent[] | undefined {
    if (since > this.seq) return undefined;
    if (since === this.seq) return [];
    const first = this.buffer[0];
    if (!first || since < first.seq - 1) return undefined;
    return this.buffer.filter((event) => event.seq > since);
  }

  lastSeq(): number {
    return this.seq;
  }
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/bus',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'bus',
    provides: ['bus'],
  },
  activate({ register, log }) {
    const configured = Number(process.env.AGENTGO_BUS_BUFFER);
    const capacity = Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : DEFAULT_BUFFER;
    register<Bus>('bus', 'bus', new EventBus(capacity, log));
    log(`事件总线就绪，缓冲 ${capacity} 条`);
  },
};
