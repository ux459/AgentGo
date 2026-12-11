/** SSE 帧：`event` 可选，`data` 可能有多行 */
export interface SseFrame {
  event?: string;
  data: string;
}

/** 把字节流切成 SSE 帧；`[DONE]` 由调用方识别 */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncIterable<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event: string | undefined;
  let data: string[] = [];

  const flush = (): SseFrame | undefined => {
    if (data.length === 0) return undefined;
    const frame: SseFrame = { event, data: data.join('\n') };
    event = undefined;
    data = [];
    return frame;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');

        if (line === '') {
          const frame = flush();
          if (frame) yield frame;
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          event = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
    const tail = flush();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}
