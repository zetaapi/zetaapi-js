import { ZetaError, errorFromResponse } from './errors.js';
import type { HttpClient } from './http.js';
import type { StreamEventMap, StreamEventName, Timeframe } from './types.js';
import { backoff, query, sleep } from './util.js';

export interface SseMessage {
  event: string;
  data: string;
  id?: string;
}

/**
 * Incremental Server-Sent Events parser (WHATWG rules): handles \n, \r\n and \r line ends,
 * multi-line `data:`, comment lines (`: keepalive`), `retry:` and frames split across chunks.
 */
export class SseParser {
  private buf = '';
  private event = '';
  private data: string[] = [];
  private id: string | undefined;
  /** Reconnection delay the server asked for (`retry:`), in ms. */
  retryMs: number | undefined;
  lastEventId: string | undefined;

  constructor(
    private readonly onMessage: (m: SseMessage) => void,
    private readonly onComment?: (text: string) => void,
  ) {}

  push(chunk: string): void {
    this.buf += chunk;
    let start = 0;
    for (;;) {
      let i = start;
      while (i < this.buf.length && this.buf[i] !== '\n' && this.buf[i] !== '\r') i++;
      if (i >= this.buf.length) break;
      // A lone \r at the very end may be the first half of \r\n: wait for the next chunk.
      if (this.buf[i] === '\r' && i === this.buf.length - 1) break;
      const line = this.buf.slice(start, i);
      start = this.buf[i] === '\r' && this.buf[i + 1] === '\n' ? i + 2 : i + 1;
      this.line(line);
    }
    this.buf = this.buf.slice(start);
  }

  private line(line: string): void {
    if (line === '') return this.dispatch();
    if (line.startsWith(':')) return this.onComment?.(line.slice(1).trimStart());
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
    else if (field === 'id') {
      if (!value.includes('\0')) this.id = value;
    } else if (field === 'retry') {
      if (/^\d+$/.test(value)) this.retryMs = Number(value);
    }
  }

  private dispatch(): void {
    if (this.id !== undefined) this.lastEventId = this.id;
    if (this.data.length) {
      this.onMessage({ event: this.event || 'message', data: this.data.join('\n'), ...(this.id !== undefined ? { id: this.id } : {}) });
    }
    this.event = '';
    this.data = [];
  }
}

export interface StreamHandlers {
  onTick?: (tick: StreamEventMap['tick']) => void;
  onAccount?: (e: StreamEventMap['account']) => void;
  onPositions?: (e: StreamEventMap['positions']) => void;
  onOrders?: (e: StreamEventMap['orders']) => void;
  onStatus?: (e: StreamEventMap['status']) => void;
  onSubscribed?: (e: StreamEventMap['subscribed']) => void;
  /** A risk rule was breached, a target reached, positions closed, or the rules re-armed. */
  onRisk?: (e: StreamEventMap['risk']) => void;
  /** A live bar (ask for them with `candles`): the forming bar when it changes, and once more with `complete: true` when it is finished. */
  onCandle?: (candle: StreamEventMap['candle']) => void;
  /** A deal made while the stream is open (ask for them with `deals: true`). */
  onDeal?: (deal: StreamEventMap['deal']) => void;
  /** A trade was copied or skipped by a copy link of this account (master or follower). */
  onCopy?: (e: StreamEventMap['copy']) => void;
  /** Every event, including ones this SDK version does not know yet. */
  onEvent?: (name: string, data: unknown) => void;
  /** The stream is connected (again). The first events bring you up to date. */
  onOpen?: () => void;
  /** A failure. `willRetry` false = the stream stopped for good (401, 403, 404, 400). */
  onError?: (err: ZetaError, willRetry: boolean) => void;
}

/** What a stream carries besides the account's own events. */
export interface StreamExtras {
  /** Up to 3 timeframes: `candle` events for every symbol of the stream. Symbols times timeframes: at most 20. Needs symbols. */
  candles?: Timeframe[];
  /** true: a `deal` event for every deal made while the stream is open. */
  deals?: boolean;
}

/** The third argument of `ZetaSocket.subscribe`: per-account handlers, and live candles and deals. */
export interface SubscribeOptions extends StreamHandlers, StreamExtras {}

export interface StreamOptions extends StreamHandlers, StreamExtras {
  /** Up to 50 symbols to receive ticks for (10 on MT4). */
  symbols?: string[];
  signal?: AbortSignal;
  /** Longest wait between reconnects (default 30 s). */
  maxReconnectDelayMs?: number;
  /** Reconnect when nothing (not even a keepalive) arrived for this long (default 45 s; the server sends one every 15 s). */
  idleTimeoutMs?: number;
}

export interface StreamHandle {
  /** Stops the stream; no more callbacks after this. */
  close(): void;
  /** Resolves once the stream has stopped (close(), abort, or a fatal error). */
  readonly closed: Promise<void>;
}

const FATAL = new Set([400, 401, 403, 404]);
/** event name -> the handler that gets it (also used by the WebSocket client). */
export const HANDLERS: Record<StreamEventName, keyof StreamHandlers> = {
  tick: 'onTick', account: 'onAccount', positions: 'onPositions', orders: 'onOrders', status: 'onStatus', subscribed: 'onSubscribed', risk: 'onRisk',
  candle: 'onCandle', deal: 'onDeal', copy: 'onCopy',
};

/** Opens `GET /v1/accounts/{id}/stream` and keeps it open: reconnects with backoff until closed. */
export function openStream(http: HttpClient, accountId: string, opts: StreamOptions = {}): StreamHandle {
  const ctl = new AbortController();
  let stopped = false;
  const stop = () => {
    stopped = true;
    ctl.abort();
  };
  if (opts.signal?.aborted) stop();
  opts.signal?.addEventListener('abort', stop, { once: true });
  const maxDelay = opts.maxReconnectDelayMs ?? 30_000;
  const idleMs = opts.idleTimeoutMs ?? 45_000;
  const path = `/v1/accounts/${encodeURIComponent(accountId)}/stream${query({
    symbols: opts.symbols?.length ? opts.symbols.join(',') : undefined,
    candles: opts.candles?.length ? opts.candles.join(',') : undefined,
    deals: opts.deals ? 'true' : undefined,
  })}`;

  const report = (err: ZetaError, willRetry: boolean) => {
    if (stopped && willRetry) return;
    try {
      opts.onError?.(err, willRetry);
    } catch {
      /* a throwing error handler must not kill the stream */
    }
  };

  const deliver = (m: SseMessage) => {
    if (stopped) return;
    let data: unknown;
    try {
      data = JSON.parse(m.data);
    } catch {
      return report(new ZetaError({ status: 0, code: 'invalid_event', message: `Event "${m.event}" is not JSON` }), true);
    }
    try {
      const key = HANDLERS[m.event as StreamEventName];
      if (key) (opts[key] as ((d: unknown) => void) | undefined)?.(data);
      opts.onEvent?.(m.event, data);
    } catch (e) {
      report(new ZetaError({ status: 0, code: 'handler_error', message: e instanceof Error ? e.message : String(e), cause: e }), true);
    }
  };

  const run = async () => {
    let attempt = 0;
    let retryMs = 1000;
    while (!stopped) {
      const attemptCtl = new AbortController();
      const abortAttempt = () => attemptCtl.abort();
      ctl.signal.addEventListener('abort', abortAttempt, { once: true });
      let idle: ReturnType<typeof setTimeout> | undefined;
      const touch = () => {
        if (idle) clearTimeout(idle);
        idle = setTimeout(() => attemptCtl.abort(), idleMs);
      };
      try {
        touch();
        const res = await http.config.fetch(http.url(path), {
          method: 'GET',
          headers: http.headers({ Accept: 'text/event-stream', 'Cache-Control': 'no-cache' }),
          signal: attemptCtl.signal,
        });
        if (res.status !== 200 || !res.body) {
          let body: unknown;
          try {
            body = JSON.parse(await res.text());
          } catch {
            body = undefined;
          }
          const err = errorFromResponse(res.status, body, res.headers.get('x-request-id'));
          if (FATAL.has(res.status)) {
            report(err, false);
            break;
          }
          throw err;
        }
        try {
          opts.onOpen?.();
        } catch {
          /* ignore */
        }
        let gotEvent = false;
        const parser = new SseParser((m) => {
          if (!gotEvent) {
            gotEvent = true;
            attempt = 0; // a stream that delivered something counts as healthy
          }
          deliver(m);
        });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          touch();
          parser.push(decoder.decode(value, { stream: true }));
          if (parser.retryMs !== undefined) retryMs = parser.retryMs;
          if (stopped) break;
        }
        if (!stopped) report(new ZetaError({ status: 0, code: 'connection_lost', message: 'The stream ended' }), true);
      } catch (e) {
        if (stopped) break;
        const err = e instanceof ZetaError
          ? e
          : new ZetaError({ status: 0, code: attemptCtl.signal.aborted ? 'timeout' : 'network_error', message: e instanceof Error ? e.message : String(e), cause: e });
        report(err, true);
      } finally {
        if (idle) clearTimeout(idle);
        ctl.signal.removeEventListener('abort', abortAttempt);
      }
      if (stopped) break;
      try {
        await sleep(backoff(attempt++, Math.max(retryMs, 250), maxDelay), ctl.signal);
      } catch {
        break;
      }
    }
    stopped = true;
    opts.signal?.removeEventListener('abort', stop);
  };

  const closed = run();
  return { close: stop, closed };
}
