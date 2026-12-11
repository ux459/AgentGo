import type { Plugin } from '@agentgo/core';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const DEFAULT_MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 30_000;
const USER_AGENT = 'AgentGo/0.0.2 (+https://github.com/ux459/AgentGo)';

const tool: Tool = {
  name: 'web.fetch',
  description: '抓取网页或接口内容并转成纯文本；内网与回环地址不可访问',
  input: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'http 或 https 地址' },
      maxBytes: { type: 'number', description: '最多读取多少字节，缺省 512 KB' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  effects: ['network'],
  preview: 'text',
  concurrency: 'safe',
  previewText(input: unknown): string {
    return isRecord(input) && typeof input.url === 'string' ? `GET ${input.url}` : '';
  },
  async run(input, ctx): Promise<ToolResult> {
    if (!isRecord(input) || typeof input.url !== 'string') {
      return failure('web.fetch.bad_input', 'params.url 必须是字符串');
    }
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      return failure('web.fetch.bad_url', `不是合法地址：${input.url}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return failure('web.fetch.bad_scheme', '只支持 http 与 https');
    }
    if (isPrivateHost(url.hostname)) {
      return failure('web.fetch.blocked_host', `内网与回环地址不可访问：${url.hostname}`);
    }
    const maxBytes =
      typeof input.maxBytes === 'number' ? Math.max(1024, Math.floor(input.maxBytes)) : DEFAULT_MAX_BYTES;

    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    let response: Response;
    try {
      response = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: '*/*' }, signal });
    } catch (error) {
      return failure('web.fetch.failed', error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) {
      return failure('web.fetch.http_error', `${response.status} ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    const body = await readLimited(response, maxBytes);
    const text = contentType.includes('json') ? prettifyJson(body) : contentType.includes('html') ? htmlToText(body) : body;

    return {
      ok: true,
      output: `URL: ${url.href}\nContent-Type: ${contentType || '未知'}\n\n${text}`,
      artifacts: [{ kind: 'url', ref: url.href }],
    };
  },
};

async function readLimited(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size >= maxBytes) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(Math.min(size, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const room = merged.length - offset;
    if (room <= 0) break;
    merged.set(chunk.subarray(0, room), offset);
    offset += Math.min(chunk.length, room);
  }
  const text = new TextDecoder().decode(merged);
  return size > maxBytes ? `${text}\n…[内容已截断]` : text;
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function prettifyJson(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

/** 回环、私网与链路本地地址一律拒绝，避免模型探测内网 */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:');
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-web-fetch',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'web.fetch',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register<Tool>('tool', 'web.fetch', tool);
    log('已注册工具 web.fetch');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
