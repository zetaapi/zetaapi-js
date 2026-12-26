import { closeBody, idempotencyKey, modifyOrderBody, modifyPositionBody, placeBody, ticketPath } from './bodies.js';
import { ZetaError } from './errors.js';
import { DEFAULT_BASE_URL, type FetchLike, HttpClient, type HttpRequest } from './http.js';
import { type StreamHandle, type StreamOptions, openStream } from './sse.js';
import type {
  Account, AccountInfo, AccountRisk, AccountStats, RiskRulesInput, StatsParams, Broker, CopyEvent, CopyLink, CreateCopyLinkParams, UpdateCopyLinkParams, CandlesParams, CandlesResult, ClosePositionParams, CreateAccountParams, DealsParams, DealsResult,
  ListAccountsParams, Me, ModifyOrderParams, ModifyPositionParams, Order, Page, PendingOrder, PlaceOrderParams, Position, Quote,
  Settings, Snapshot, SymbolSpec, TradeOptions, UpdateAccountParams, UpdateCredentialsParams, UpdateSettingsParams, Usage, UsageParams,
} from './types.js';
import { day, iso, query, sleep } from './util.js';
import { ZetaSocket, type ZetaSocketOptions } from './ws.js';

export interface ZetaOptions {
  /** Your API key (`zk_â€¦`). */
  apiKey: string;
  /** Default https://zetaapi.cloud */
  baseUrl?: string;
  /** Custom fetch (default: the global one, Node 18+ and browsers). */
  fetch?: FetchLike;
  /** Retries for safe requests (reads; trades with their Idempotency-Key). Default 3. */
  maxRetries?: number;
  /** Per-attempt timeout. Default 60 s (a trade waits for the broker). */
  timeoutMs?: number;
  /** First retry delay, doubled each time (with jitter). Default 500 ms. */
  retryBaseMs?: number;
  /** Longest retry delay. Default 8 s. */
  retryMaxMs?: number;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface WaitOptions {
  /** Default 10 minutes (a fresh cloud server can take ~6 min; a new broker longer). */
  timeoutMs?: number;
  /** Poll interval. Default 3 s. */
  intervalMs?: number;
  signal?: AbortSignal;
  /** Called on every poll, e.g. to show `statusReason`. */
  onStatus?: (account: Account) => void;
}

const enc = encodeURIComponent;

/**
 * The Zeta API client.
 *
 * ```ts
 * const zeta = new Zeta({ apiKey: process.env.ZETA_API_KEY! });
 * const acc = zeta.account(accountId);
 * acc.stream({ symbols: ['EURUSD'], onTick: (t) => console.log(t.bid, t.ask) });
 * await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 });
 * ```
 */
export class Zeta {
  readonly accounts: Accounts;
  /** Copy trading: link a master account to follower accounts and Zeta copies every trade. */
  readonly copy: CopyLinks;
  /** @internal */
  readonly http: HttpClient;
  private readonly baseUrl: string;

  constructor(opts: ZetaOptions) {
    if (!opts || !opts.apiKey) throw new ZetaError({ status: 0, code: 'missing_api_key', message: 'apiKey is required' });
    const f = opts.fetch ?? (globalThis as { fetch?: FetchLike }).fetch;
    if (!f) throw new ZetaError({ status: 0, code: 'fetch_unavailable', message: 'No fetch: use Node 18+ or pass { fetch }' });
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.http = new HttpClient({
      apiKey: opts.apiKey,
      baseUrl: this.baseUrl,
      fetch: opts.fetch ?? ((input, init) => (globalThis.fetch as FetchLike)(input, init)),
      maxRetries: opts.maxRetries ?? 3,
      timeoutMs: opts.timeoutMs ?? 60_000,
      retryBaseMs: opts.retryBaseMs ?? 500,
      retryMaxMs: opts.retryMaxMs ?? 8_000,
    });
    this.accounts = new Accounts(this.http);
    this.copy = new CopyLinks(this.http);
  }

  /** A handle for one account's data, trading and stream. No request is made. */
  account(id: string): AccountHandle {
    return new AccountHandle(this.http, id);
  }

  /** Daily usage (UTC days, at most 92; default the last 30). */
  async usage(params: UsageParams = {}, opts: RequestOptions = {}): Promise<Usage> {
    return get<Usage>(this.http, `/v1/usage${query({ from: day(params.from), to: day(params.to) })}`, opts);
  }

  /** The tenant and key behind your API key. */
  async me(opts: RequestOptions = {}): Promise<Me> {
    return get<Me>(this.http, '/v1/me', opts);
  }

  /** Workspace settings: the idle timeout in use and the range allowed. */
  async settings(opts: RequestOptions = {}): Promise<Settings> {
    return get<Settings>(this.http, '/v1/settings', opts);
  }

  /** Sets the workspace's idle timeout (minutes without a request before an account sleeps). */
  async updateSettings(params: UpdateSettingsParams, opts: RequestOptions = {}): Promise<Settings> {
    return (await this.http.request<Settings>({ method: 'PATCH', path: '/v1/settings', body: params, retry: 'never', signal: opts.signal })).data;
  }

  /** Every broker Zeta already knows. */
  async brokers(opts: RequestOptions = {}): Promise<Broker[]> {
    return (await get<{ data: Broker[] }>(this.http, '/v1/brokers', opts)).data;
  }

  /** Opens a WebSocket: one connection for many accounts' live data and trading. */
  ws(opts: ZetaSocketOptions = {}): ZetaSocket {
    return new ZetaSocket(this.http.config.apiKey, this.baseUrl, opts);
  }
}

/**
 * Copy links (`zeta.copy`). A link copies every trade of a master account to a follower account:
 * the open, partial closes, the close and stop changes. Both accounts stay connected while the
 * link is active. One master can have many followers, one link each.
 */
export class CopyLinks {
  constructor(private readonly http: HttpClient) {}

  /** Links a master to a follower. Positions the master already holds are not copied. */
  async create(params: CreateCopyLinkParams, opts: RequestOptions = {}): Promise<CopyLink> {
    return (await this.http.request<CopyLink>({ method: 'POST', path: '/v1/copy/links', body: params, retry: 'never', signal: opts.signal })).data;
  }

  async list(opts: RequestOptions = {}): Promise<CopyLink[]> {
    return (await get<{ data: CopyLink[] }>(this.http, '/v1/copy/links', opts)).data;
  }

  /** The link, with `positions`: the copies open now. */
  get(id: string, opts: RequestOptions = {}): Promise<CopyLink> {
    return get<CopyLink>(this.http, `/v1/copy/links/${enc(id)}`, opts);
  }

  /** Changes settings; `{ status: 'paused' }` pauses, `{ status: 'active' }` starts it again. */
  async update(id: string, params: UpdateCopyLinkParams, opts: RequestOptions = {}): Promise<CopyLink> {
    return (await this.http.request<CopyLink>({ method: 'PATCH', path: `/v1/copy/links/${enc(id)}`, body: params, retry: 'never', signal: opts.signal })).data;
  }

  /** Ends the copying. Positions already copied stay open on the follower. */
  async delete(id: string, opts: RequestOptions = {}): Promise<void> {
    await this.http.request<void>({ method: 'DELETE', path: `/v1/copy/links/${enc(id)}`, retry: 'never', signal: opts.signal });
  }

  /** What was copied and what was skipped, newest first (limit 1-200, default 50). */
  async events(id: string, params: { limit?: number } = {}, opts: RequestOptions = {}): Promise<CopyEvent[]> {
    return (await get<{ data: CopyEvent[] }>(this.http, `/v1/copy/links/${enc(id)}/events${query({ limit: params.limit })}`, opts)).data;
  }
}

export class Accounts {
  constructor(private readonly http: HttpClient) {}

  /** Adds an MT5 (or MT4) account. Returns at once with status "provisioning": see waitUntilConnected. */
  async create(params: CreateAccountParams, opts: RequestOptions = {}): Promise<Account> {
    return (await this.http.request<Account>({ method: 'POST', path: '/v1/accounts', body: params, retry: 'never', signal: opts.signal })).data;
  }

  async list(params: ListAccountsParams = {}, opts: RequestOptions = {}): Promise<Page<Account>> {
    return get<Page<Account>>(this.http, `/v1/accounts${query({ limit: params.limit, cursor: params.cursor, externalRef: params.externalRef })}`, opts);
  }

  /** Every account, following `nextCursor`. */
  async *listAll(params: Omit<ListAccountsParams, 'cursor'> = {}, opts: RequestOptions = {}): AsyncGenerator<Account> {
    let cursor: string | undefined;
    do {
      const page = await this.list({ ...params, cursor }, opts);
      for (const a of page.data) yield a;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }

  async get(id: string, opts: RequestOptions = {}): Promise<Account> {
    return get<Account>(this.http, `/v1/accounts/${enc(id)}`, opts);
  }

  /** New password (and optionally server). The terminal restarts and logs in again. */
  async updateCredentials(id: string, params: UpdateCredentialsParams, opts: RequestOptions = {}): Promise<Account> {
    return (await this.http.request<Account>({ method: 'PATCH', path: `/v1/accounts/${enc(id)}/credentials`, body: params, retry: 'never', signal: opts.signal })).data;
  }

  /** The account's own settings: its idle timeout (`null` = the workspace's setting). */
  async update(id: string, params: UpdateAccountParams, opts: RequestOptions = {}): Promise<Account> {
    return (await this.http.request<Account>({ method: 'PATCH', path: `/v1/accounts/${enc(id)}`, body: params, retry: 'never', signal: opts.signal })).data;
  }

  /**
   * Puts the account to sleep now: its terminal closes and connected time stops counting.
   * Positions, stop loss, take profit and pending orders stay at the broker; the next data or
   * trading request wakes it. Safe to repeat; works with a read-only key. Throws ZetaError
   * `order_in_progress` (an order is still being confirmed) or `account_cannot_sleep` (nothing runs).
   */
  async sleep(id: string, opts: RequestOptions = {}): Promise<Account> {
    return (await this.http.request<Account>({ method: 'POST', path: `/v1/accounts/${enc(id)}/sleep`, body: {}, retry: 'safe', signal: opts.signal })).data;
  }

  /** Removes the account (its terminal stops; open positions stay open at the broker). */
  async delete(id: string, opts: RequestOptions = {}): Promise<void> {
    await this.http.request<void>({ method: 'DELETE', path: `/v1/accounts/${enc(id)}`, retry: 'never', signal: opts.signal });
  }

  /**
   * Polls until the account is `connected`. Throws ZetaError `auth_failed` (wrong login,
   * password or server: Zeta does not retry), `account_stopped` (see `details.account.statusReason`)
   * or `timeout`.
   */
  async waitUntilConnected(id: string, opts: WaitOptions = {}): Promise<Account> {
    const deadline = Date.now() + (opts.timeoutMs ?? 600_000);
    const interval = opts.intervalMs ?? 3_000;
    for (;;) {
      const a = await this.get(id, { signal: opts.signal });
      opts.onStatus?.(a);
      if (a.status === 'connected') return a;
      if (a.status === 'auth_failed') {
        throw new ZetaError({ status: 0, code: 'auth_failed', message: 'The broker refused the login, password or server', details: { account: a } });
      }
      if (a.status === 'stopped') {
        throw new ZetaError({ status: 0, code: 'account_stopped', message: `The account was stopped (${a.statusReason ?? 'unknown reason'})`, details: { account: a } });
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new ZetaError({ status: 0, code: 'timeout', message: `Account still "${a.status}" after the timeout`, details: { account: a } });
      }
      try {
        await sleep(Math.min(interval, left), opts.signal);
      } catch {
        throw new ZetaError({ status: 0, code: 'aborted', message: 'Aborted' });
      }
    }
  }
}

/** One account: data, trading and live stream. Create it with `zeta.account(id)`. */
export class AccountHandle {
  readonly history: { deals: (params?: DealsParams, opts?: RequestOptions) => Promise<DealsResult> };

  constructor(private readonly http: HttpClient, readonly id: string) {
    this.history = {
      deals: (params = {}, opts = {}) =>
        get<DealsResult>(this.http, `${this.base}/history/deals${query({ from: iso(params.from), to: iso(params.to), limit: params.limit })}`, opts),
    };
  }

  private get base(): string {
    return `/v1/accounts/${enc(this.id)}`;
  }

  /** The account record (status etc.). */
  get(opts: RequestOptions = {}): Promise<Account> {
    return get<Account>(this.http, this.base, opts);
  }

  waitUntilConnected(opts: WaitOptions = {}): Promise<Account> {
    return new Accounts(this.http).waitUntilConnected(this.id, opts);
  }

  /** Puts the account to sleep now (see `Accounts.sleep`). */
  sleep(opts: RequestOptions = {}): Promise<Account> {
    return new Accounts(this.http).sleep(this.id, opts);
  }

  /** Balance, equity, marginâ€¦ `{ asOf, stale, data }`. */
  info(opts: RequestOptions = {}): Promise<Snapshot<AccountInfo>> {
    return get(this.http, `${this.base}/info`, opts);
  }

  positions(opts: RequestOptions = {}): Promise<Snapshot<Position[]>> {
    return get(this.http, `${this.base}/positions`, opts);
  }

  /** Pending orders. */
  orders(opts: RequestOptions = {}): Promise<Snapshot<PendingOrder[]>> {
    return get(this.http, `${this.base}/orders`, opts);
  }

  /** Live prices for 1-20 symbols. */
  async quotes(symbols: string | string[], opts: RequestOptions = {}): Promise<Quote[]> {
    const csv = Array.isArray(symbols) ? symbols.join(',') : symbols;
    return (await get<{ data: Quote[] }>(this.http, `${this.base}/quotes${query({ symbols: csv })}`, opts)).data;
  }

  /** Trading statistics for a period (default: the last 30 days): profit, win rate, profit factor, drawdown, growth, per symbol and per day. */
  stats(params: StatsParams = {}, opts: RequestOptions = {}): Promise<AccountStats> {
    return get(this.http, `${this.base}/stats${query({ from: iso(params.from), to: iso(params.to) })}`, opts);
  }

  /** The account's risk rules and how close it is to each limit (`rules` and `state` are null when none are set). */
  risk(opts: RequestOptions = {}): Promise<AccountRisk> {
    return get(this.http, `${this.base}/risk`, opts);
  }

  /**
   * Sets or replaces the rules Zeta API checks on every account update: a daily loss limit, a
   * maximum drawdown and a profit target, each as `{ percent }` (of the starting balance) or
   * `{ amount }`. With `action: 'close_all'` a breach closes every position, cancels pending
   * orders and refuses new orders (`risk_limit_breached`) until the trading day ends or `resetRisk()`.
   * An account with rules stays connected, and connected time is billed.
   */
  async setRisk(rules: RiskRulesInput, opts: RequestOptions = {}): Promise<AccountRisk> {
    return (await this.http.request<AccountRisk>({ method: 'PUT', path: `${this.base}/risk`, body: rules, retry: 'safe', signal: opts.signal })).data;
  }

  /** Removes the rules (this also ends a breach). Nothing changes at the broker. */
  async deleteRisk(opts: RequestOptions = {}): Promise<void> {
    await this.http.request<void>({ method: 'DELETE', path: `${this.base}/risk`, retry: 'safe', signal: opts.signal });
  }

  /** Ends a breach and starts measuring again from the account as it is now. */
  async resetRisk(opts: RequestOptions = {}): Promise<AccountRisk> {
    return (await this.http.request<AccountRisk>({ method: 'POST', path: `${this.base}/risk/reset`, body: {}, retry: 'never', signal: opts.signal })).data;
  }

  /** Price history bars, oldest first. */
  candles(params: CandlesParams, opts: RequestOptions = {}): Promise<CandlesResult> {
    const q = query({ symbol: params.symbol, timeframe: params.timeframe, limit: params.limit, from: iso(params.from), to: iso(params.to) });
    return get(this.http, `${this.base}/candles${q}`, opts);
  }

  /** Tradable symbols, optionally filtered. */
  async symbols(search?: string, opts: RequestOptions = {}): Promise<SymbolSpec[]> {
    return (await get<{ data: SymbolSpec[] }>(this.http, `${this.base}/symbols${query({ search })}`, opts)).data;
  }

  /**
   * Places an order (default type "market"). An Idempotency-Key is generated when not given and
   * reused for every automatic retry. Rejections throw ZetaError (`err.order` has the record).
   * `status` "sent" / "unknown" = outcome not known yet: poll getOrder(order.id).
   */
  async placeOrder(params: PlaceOrderParams, opts: TradeOptions = {}): Promise<Order> {
    return this.trade('POST', '/orders', placeBody(params), opts);
  }

  /** Closes a position (all, or `volume` lots). */
  async closePosition(ticket: number, params: ClosePositionParams = {}, opts: TradeOptions = {}): Promise<Order> {
    return this.trade('POST', `/positions/${ticketPath(ticket)}/close`, closeBody(params), opts);
  }

  /** Changes SL / TP: omitted = keep, null = remove. */
  async modifyPosition(ticket: number, params: ModifyPositionParams, opts: TradeOptions = {}): Promise<Order> {
    return this.trade('PATCH', `/positions/${ticketPath(ticket)}`, modifyPositionBody(params), opts);
  }

  /** Changes a pending order's price, SL, TP or expiration. */
  async modifyOrder(ticket: number, params: ModifyOrderParams, opts: TradeOptions = {}): Promise<Order> {
    return this.trade('PATCH', `/orders/${ticketPath(ticket)}`, modifyOrderBody(params), opts);
  }

  async cancelOrder(ticket: number, opts: TradeOptions = {}): Promise<Order> {
    return this.trade('DELETE', `/orders/${ticketPath(ticket)}`, undefined, opts);
  }

  /** A trading action by Zeta's id (e.g. to follow a "sent" / "unknown" one). */
  getOrder(orderId: string, opts: RequestOptions = {}): Promise<Order> {
    return get(this.http, `${this.base}/orders/${enc(orderId)}`, opts);
  }

  /**
   * Polls getOrder until the outcome is known (not pending / sent / unknown).
   * Default timeout 2 minutes, interval 2 s.
   */
  async waitForOrder(orderId: string, opts: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {}): Promise<Order> {
    const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
    for (;;) {
      const o = await this.getOrder(orderId, opts);
      if (!['pending', 'sent', 'unknown'].includes(o.status)) return o;
      if (Date.now() >= deadline) return o;
      await sleep(opts.intervalMs ?? 2_000, opts.signal);
    }
  }

  /**
   * Live events over Server-Sent Events, reconnecting by itself. The first events after each
   * (re)connect bring you up to date.
   */
  stream(opts: StreamOptions = {}): StreamHandle {
    return openStream(this.http, this.id, opts);
  }

  private async trade(method: HttpRequest['method'], path: string, body: unknown, opts: TradeOptions): Promise<Order> {
    const key = idempotencyKey(opts.idempotencyKey);
    const res = await this.http.request<Order>({ method, path: this.base + path, body, idempotencyKey: key, retry: 'idempotent', signal: opts.signal });
    return res.data;
  }
}

async function get<T>(http: HttpClient, path: string, opts: RequestOptions): Promise<T> {
  return (await http.request<T>({ method: 'GET', path, retry: 'safe', signal: opts.signal })).data;
}
