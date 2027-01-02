import { closeBody, closeByBody, idempotencyKey, modifyOrderBody, modifyPositionBody, placeBody, ticketPath } from './bodies.js';
import { ZetaError } from './errors.js';
import { HANDLERS, type StreamHandlers, type SubscribeOptions } from './sse.js';
import type {
  ClosePositionParams, ModifyOrderParams, ModifyPositionParams, Order, PlaceOrderParams, StreamEventMap, StreamEventName, Timeframe, TradeOptions,
} from './types.js';
import { backoff } from './util.js';

/** The part of the WebSocket API the client uses (browser WebSocket, Node 22 WebSocket, or the `ws` package). */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WebSocketConstructor = new (url: string, protocolsOrOptions?: any, options?: any) => WebSocketLike;

export interface ZetaSocketOptions {
  /**
   * WebSocket implementation. Default: the global `WebSocket` (browsers, Node 22+).
   * On older Node pass the `ws` package: `zeta.ws({ WebSocket: (await import('ws')).default })`.
   */
  WebSocket?: WebSocketConstructor;
  /**
   * `header`: `Authorization` header on the connection request (needs the `ws` package).
   * `message`: `{op:"auth"}` as the first message (works everywhere).
   * Default: `header` when a WebSocket implementation is passed in, `message` with the global one.
   */
  auth?: 'header' | 'message';
  /** Default: the client's baseUrl with ws(s):// and /v1/ws. */
  url?: string;
  /** Reconnect (and subscribe again) when the connection drops. Default true. */
  reconnect?: boolean;
  maxReconnectDelayMs?: number;
  /** How long a request waits for its answer (default 60 s). */
  requestTimeoutMs?: number;
  /** An application ping every this many ms; no message for 2.5x this = reconnect. Default 25 s; 0 = off. */
  heartbeatMs?: number;
}

export type ZetaSocketEvents = {
  [K in StreamEventName]: (data: StreamEventMap[K], accountId: string) => void;
} & {
  /** Connected and authenticated (again). Subscriptions are being restored. */
  open: () => void;
  close: (info: { code: number; reason: string; willReconnect: boolean }) => void;
  error: (err: ZetaError) => void;
  reconnecting: (info: { attempt: number; delayMs: number }) => void;
};

interface Pending {
  msg: Record<string, unknown>;
  resolve: (v: { data: unknown; status?: number }) => void;
  reject: (e: ZetaError) => void;
  timer: ReturnType<typeof setTimeout>;
  sent: boolean;
}

const OPEN = 1;

/**
 * One connection for many accounts: live events plus trading. Reconnects by itself and
 * subscribes again; requests in flight across a reconnect are sent again (trades with the
 * same idempotencyKey, so nothing is executed twice).
 */
export class ZetaSocket {
  private ws: WebSocketLike | null = null;
  private authed = false;
  private closedByUser = false;
  private attempt = 0;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly subs = new Map<string, { symbols: string[] | undefined; candles: Timeframe[] | undefined; deals: boolean; handlers: StreamHandlers | undefined }>();
  private readonly listeners = new Map<string, Set<(...a: unknown[]) => void>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private lastMessageAt = 0;
  /** The upgrade was answered 401 (wrong key in the header). */
  private refused = false;
  /** The key already holds as many connections as it may: the close that follows (4429) is final. */
  private tooMany: ZetaError | undefined;
  private readonly impl: WebSocketConstructor;
  private readonly authMode: 'header' | 'message';
  private readonly url: string;

  constructor(private readonly apiKey: string, baseUrl: string, private readonly opts: ZetaSocketOptions = {}) {
    const impl = opts.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
    if (!impl) {
      throw new ZetaError({
        status: 0, code: 'websocket_unavailable',
        message: 'No WebSocket implementation: use Node 22+ or pass the "ws" package as { WebSocket }',
      });
    }
    this.impl = impl;
    this.authMode = opts.auth ?? (opts.WebSocket ? 'header' : 'message');
    this.url = opts.url ?? baseUrl.replace(/\/+$/, '').replace(/^http/, 'ws') + '/v1/ws';
    this.connect();
  }

  /** true while connected and authenticated. */
  get connected(): boolean {
    return this.authed && this.ws?.readyState === OPEN;
  }

  on<E extends keyof ZetaSocketEvents>(event: E, fn: ZetaSocketEvents[E]): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn as (...a: unknown[]) => void);
    return () => this.off(event, fn);
  }

  off<E extends keyof ZetaSocketEvents>(event: E, fn: ZetaSocketEvents[E]): void {
    this.listeners.get(event)?.delete(fn as (...a: unknown[]) => void);
  }

  /**
   * Live events for an account: the current state at once, then every change. Calling it
   * again replaces the symbols, candles and deals. The handlers in `options` get only this account's events.
   * `candles: ['M1', 'H1']` adds `candle` events for every symbol given (up to 3 timeframes, symbols times
   * timeframes at most 20); `deals: true` adds a `deal` event for every deal made from then on.
   */
  async subscribe(accountId: string, symbols?: string[], options?: SubscribeOptions): Promise<{ accountId: string; symbols: string[] }> {
    const candles = options?.candles?.length ? [...options.candles] : undefined;
    const sub = { symbols, candles, deals: options?.deals === true, handlers: options as StreamHandlers | undefined };
    const before = this.subs.get(accountId);
    this.subs.set(accountId, sub);
    try {
      const r = await this.request({ op: 'subscribe', accountId, ...subscribeFields(sub) });
      return r.data as { accountId: string; symbols: string[] };
    } catch (e) {
      // A refused subscription (not found, too many) must not come back on reconnect. A refused
      // replacement leaves the earlier stream running on the server: keep that one.
      if (e instanceof ZetaError && e.status >= 400 && e.status < 500 && this.subs.get(accountId) === sub) {
        if (before) this.subs.set(accountId, before);
        else this.subs.delete(accountId);
      }
      throw e;
    }
  }

  async unsubscribe(accountId: string): Promise<void> {
    this.subs.delete(accountId);
    await this.request({ op: 'unsubscribe', accountId });
  }

  // In every trade the body comes first: op, accountId, ticket and idempotencyKey always win.
  async placeOrder(accountId: string, params: PlaceOrderParams, opts: TradeOptions = {}): Promise<Order> {
    return this.trade({ ...placeBody(params), op: 'order', accountId, idempotencyKey: idempotencyKey(opts.idempotencyKey) });
  }

  async closePosition(accountId: string, ticket: number, params: ClosePositionParams = {}, opts: TradeOptions = {}): Promise<Order> {
    ticketPath(ticket);
    return this.trade({ ...closeBody(params), op: 'close', accountId, ticket, idempotencyKey: idempotencyKey(opts.idempotencyKey) });
  }

  /** Closes a position against an opposite position of the same symbol (`by` is its ticket). */
  async closePositionBy(accountId: string, ticket: number, by: number, opts: TradeOptions = {}): Promise<Order> {
    ticketPath(ticket);
    return this.trade({ ...closeByBody(by), op: 'closeBy', accountId, ticket, idempotencyKey: idempotencyKey(opts.idempotencyKey) });
  }

  async modifyPosition(accountId: string, ticket: number, params: ModifyPositionParams, opts: TradeOptions = {}): Promise<Order> {
    ticketPath(ticket);
    return this.trade({ ...modifyPositionBody(params), op: 'modifyPosition', accountId, ticket, idempotencyKey: idempotencyKey(opts.idempotencyKey) });
  }

  async modifyOrder(accountId: string, ticket: number, params: ModifyOrderParams, opts: TradeOptions = {}): Promise<Order> {
    ticketPath(ticket);
    return this.trade({ ...modifyOrderBody(params), op: 'modifyOrder', accountId, ticket, idempotencyKey: idempotencyKey(opts.idempotencyKey) });
  }

  async cancelOrder(accountId: string, ticket: number, opts: TradeOptions = {}): Promise<Order> {
    ticketPath(ticket);
    return this.trade({ op: 'cancelOrder', accountId, ticket, idempotencyKey: idempotencyKey(opts.idempotencyKey) });
  }

  async ping(): Promise<void> {
    await this.request({ op: 'ping' });
  }

  /** Closes the connection for good; pending requests fail with `closed`. */
  close(): void {
    this.closedByUser = true;
    clearTimeout(this.reconnectTimer);
    this.stopHeartbeat();
    this.failAll(new ZetaError({ status: 0, code: 'closed', message: 'The socket was closed' }));
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      try {
        ws.close(1000, 'client closed');
      } catch {
        /* ignore */
      }
    }
    this.emit('close', { code: 1000, reason: 'client closed', willReconnect: false });
  }

  // ---------- internals ----------

  private async trade(msg: Record<string, unknown>): Promise<Order> {
    try {
      const r = await this.request(msg);
      return r.data as Order;
    } catch (e) {
      if (e instanceof ZetaError && !e.idempotencyKey) {
        throw new ZetaError({
          status: e.status, code: e.code, message: e.message, requestId: e.requestId,
          details: { ...(e.details ?? {}), idempotencyKey: msg.idempotencyKey },
        });
      }
      throw e;
    }
  }

  private request(body: Record<string, unknown>): Promise<{ data: unknown; status?: number }> {
    if (this.closedByUser) return Promise.reject(new ZetaError({ status: 0, code: 'closed', message: 'The socket was closed' }));
    const id = this.nextId++;
    const msg = { ...body, id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ZetaError({ status: 0, code: 'timeout', message: `No answer to "${String(body.op)}" in time` }));
      }, this.opts.requestTimeoutMs ?? 60_000);
      const p: Pending = { msg, resolve, reject, timer, sent: false };
      this.pending.set(id, p);
      if (this.connected) this.sendPending(id, p);
    });
  }

  private sendPending(id: number, p: Pending): void {
    p.sent = true;
    this.raw(p.msg);
    void id;
  }

  private raw(msg: unknown): void {
    try {
      this.ws?.send(JSON.stringify(msg));
    } catch (e) {
      this.emit('error', new ZetaError({ status: 0, code: 'network_error', message: e instanceof Error ? e.message : String(e) }));
    }
  }

  private connect(): void {
    if (this.closedByUser) return;
    let ws: WebSocketLike;
    try {
      ws = this.authMode === 'header'
        ? new this.impl(this.url, { headers: { Authorization: `Bearer ${this.apiKey}` } })
        : new this.impl(this.url);
    } catch (e) {
      this.emit('error', new ZetaError({ status: 0, code: 'network_error', message: e instanceof Error ? e.message : String(e) }));
      return this.scheduleReconnect();
    }
    this.ws = ws;
    this.authed = false;
    ws.onopen = () => {
      this.lastMessageAt = Date.now();
      if (this.authMode === 'header') this.onAuthed();
      else ws.send(JSON.stringify({ op: 'auth', id: '__auth', key: this.apiKey }));
    };
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onerror = (ev) => {
      // onclose follows and handles it. The ws package reports a refused upgrade as
      // "Unexpected server response: 401": a wrong key, which reconnecting cannot fix.
      const e = ev as { message?: unknown; error?: { message?: unknown } } | null;
      if (/\b401\b/.test(String(e?.message ?? e?.error?.message ?? ''))) this.refused = true;
    };
    ws.onclose = (ev) => this.onClose(ws, ev.code, ev.reason);
  }

  private onAuthed(): void {
    this.authed = true;
    this.attempt = 0;
    this.startHeartbeat();
    this.emit('open');
    const pendingSubscribes = new Set<string>();
    for (const p of this.pending.values()) if (p.msg.op === 'subscribe') pendingSubscribes.add(String(p.msg.accountId));
    for (const [accountId, s] of this.subs) {
      if (pendingSubscribes.has(accountId)) continue;
      this.raw({ op: 'subscribe', id: `__resub:${accountId}`, accountId, ...subscribeFields(s) });
    }
    for (const [id, p] of this.pending) this.sendPending(id, p);
  }

  private onMessage(raw: unknown): void {
    this.lastMessageAt = Date.now();
    let msg: Record<string, unknown>;
    try {
      const text = typeof raw === 'string' ? raw : String(raw);
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type === 'result') return this.onResult(msg);
    if (msg.type === 'ready') return;
    const type = msg.type as StreamEventName;
    const accountId = String(msg.accountId ?? '');
    this.emit(type, msg.data, accountId);
    const h = this.subs.get(accountId)?.handlers;
    if (h) {
      const key = HANDLERS[type];
      try {
        if (key) (h[key] as ((d: unknown) => void) | undefined)?.(msg.data);
        h.onEvent?.(type, msg.data);
      } catch (e) {
        this.emit('error', new ZetaError({ status: 0, code: 'handler_error', message: e instanceof Error ? e.message : String(e) }));
      }
    }
  }

  private onResult(msg: Record<string, unknown>): void {
    const id = msg.id;
    const error = msg.error as { code?: string; message?: string; status?: number; details?: Record<string, unknown> } | undefined;
    const toError = () =>
      new ZetaError({
        status: typeof error?.status === 'number' ? error.status : 0,
        code: error?.code ?? 'error',
        message: error?.message ?? 'Request failed',
        details: error?.details,
      });
    if (id === '__auth') {
      if (msg.ok) return this.onAuthed();
      const err = toError();
      if (err.status) return void this.emit('error', err);
      // The answer to auth carries no status: a wrong key is 401, too many connections 429.
      const status = err.code === 'unauthorized' ? 401 : err.code === 'too_many_connections' ? 429 : 0;
      const known = new ZetaError({ status, code: err.code, message: err.message, details: err.details });
      if (err.code === 'too_many_connections') this.tooMany = known;
      this.emit('error', known);
      return;
    }
    if (typeof id === 'string' && id.startsWith('__resub:')) {
      if (!msg.ok) {
        const accountId = id.slice('__resub:'.length);
        const err = toError();
        if (err.status >= 400 && err.status < 500) this.subs.delete(accountId);
        this.emit('error', err);
      }
      return;
    }
    if (typeof id !== 'number') return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve({ data: msg.data, status: typeof msg.status === 'number' ? msg.status : undefined });
    else p.reject(toError());
  }

  private onClose(ws: WebSocketLike, code: number, reason: string): void {
    if (ws !== this.ws) return;
    this.ws = null;
    this.authed = false;
    this.stopHeartbeat();
    for (const p of this.pending.values()) p.sent = false;
    if (code === 4401 || this.refused) {
      // Wrong key: reconnecting would only fail again.
      this.refused = false;
      const err = new ZetaError({ status: 401, code: 'unauthorized', message: reason || 'Invalid or missing API key' });
      this.closedByUser = true;
      this.failAll(err);
      this.emit('error', err);
      this.emit('close', { code, reason, willReconnect: false });
      return;
    }
    if (this.tooMany) {
      // Too many connections for this key: another attempt would be refused the same way.
      const err = this.tooMany;
      this.tooMany = undefined;
      this.closedByUser = true;
      this.failAll(err);
      this.emit('close', { code, reason, willReconnect: false });
      return;
    }
    const willReconnect = !this.closedByUser && this.opts.reconnect !== false;
    this.emit('close', { code, reason, willReconnect });
    if (willReconnect) this.scheduleReconnect();
    else this.failAll(new ZetaError({ status: 0, code: 'connection_lost', message: `Connection closed (${code})` }));
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || this.opts.reconnect === false) return;
    const delayMs = backoff(this.attempt++, 500, this.opts.maxReconnectDelayMs ?? 30_000);
    this.emit('reconnecting', { attempt: this.attempt, delayMs });
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const every = this.opts.heartbeatMs ?? 25_000;
    if (!every) return;
    this.heartbeat = setInterval(() => {
      const ws = this.ws;
      if (!ws) return;
      if (Date.now() - this.lastMessageAt > every * 2.5) {
        // Dead connection: drop it without waiting for TCP to notice.
        ws.onclose = null;
        ws.onmessage = null;
        try {
          ws.close(4000, 'heartbeat timeout');
        } catch {
          /* ignore */
        }
        this.onClose(ws, 4000, 'heartbeat timeout');
        return;
      }
      this.raw({ op: 'ping', id: '__hb' });
    }, every);
    (this.heartbeat as { unref?: () => void }).unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  private failAll(err: ZetaError): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch {
        /* listeners must not break the socket */
      }
    }
  }
}

/** The fields of a subscribe message: only what was asked for is sent. */
function subscribeFields(s: { symbols: string[] | undefined; candles: Timeframe[] | undefined; deals: boolean }): Record<string, unknown> {
  return { ...(s.symbols ? { symbols: s.symbols } : {}), ...(s.candles ? { candles: s.candles } : {}), ...(s.deals ? { deals: true } : {}) };
}
