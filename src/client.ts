import { closeAllBody, closeBody, closeByBody, idempotencyKey, modifyOrderBody, modifyPositionBody, placeBody, ticketPath, trailingStopBody } from './bodies.js';
import { ZetaError } from './errors.js';
import { DEFAULT_BASE_URL, type FetchLike, HttpClient, type HttpRequest } from './http.js';
import { type StreamHandle, type StreamOptions, openStream } from './sse.js';
import type {
  ApiKey, CreateApiKeyParams, CreatedApiKey, ListApiKeysParams,
  ConnectLink, CreateConnectLinkParams, CreatedConnectLink, ListConnectLinksParams,
  Account, AccountInfo, BulkAnswer, BulkSelectParams, AccountRisk, AccountStats, RiskRulesInput, StatsParams, Broker, CopyEvent, CopyLink, CreateCopyLinkParams, UpdateCopyLinkParams, CandlesParams, CandlesResult, TicksParams, TicksResult, ClosePositionParams, CreateAccountParams, DealsParams, DealsResult, CloseAllPositionsParams, CloseAllPositionsResult, HistoryOrdersParams, HistoryOrdersResult,
  ListAccountsParams, Me, ModifyOrderParams, ModifyPositionParams, Order, Page, PendingOrder, PlaceOrderParams, Position, Quote, QuotesAnswer, Balance,
  Settings, Snapshot, SymbolSpec, TradeOptions, UpdateAccountParams, UpdateCredentialsParams, UpdateSettingsParams, Usage, UsageParams, MarginEstimate, MarginParams, ServerTime,
  TrailingStop, TrailingStopParams,
} from './types.js';
import { compact, day, iso, query, sleep } from './util.js';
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
  /** Keys for your own customers: each works on the accounts you name and nothing else, and expires. */
  readonly keys: ApiKeys;
  /** Connect links: your customer types the MetaTrader password on Zeta's page, not on yours. */
  readonly connectLinks: ConnectLinks;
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
    this.keys = new ApiKeys(this.http);
    this.connectLinks = new ConnectLinks(this.http);
  }

  /** A handle for one account's data, trading and stream. No request is made. */
  account(id: string): AccountHandle {
    return new AccountHandle(this.http, id);
  }

  /** Daily usage (UTC days, at most 92; default the last 30). */
  async usage(params: UsageParams = {}, opts: RequestOptions = {}): Promise<Usage> {
    return get<Usage>(this.http, `/v1/usage${query({ from: day(params.from), to: day(params.to) })}`, opts);
  }

  /**
   * Prepaid credit and the hours it lasts with the accounts awake now. Works with a read-only key;
   * reading it never wakes an account. Poll about once a minute to top up before accounts sleep.
   */
  async balance(opts: RequestOptions = {}): Promise<Balance> {
    return get<Balance>(this.http, '/v1/balance', opts);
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

/**
 * Keys limited to accounts (`zeta.keys`), for a platform with its own customers. Your server makes
 * a key for one customer's account (or up to 50) and hands it to that customer's browser or app;
 * your own key never leaves your server. Such a key reads those accounts, follows their live
 * stream, trades on them (unless `read_only`) and wakes them. Everything else, putting an account
 * to sleep included, answers `403 account_key`, and any other account `404 not_found`.
 *
 * Call these with a `full` key for the whole workspace: a read-only key and a limited key cannot.
 */
export class ApiKeys {
  constructor(private readonly http: HttpClient) {}

  /**
   * Makes a key for `accountIds`. It expires after one day unless `expiresInMinutes` or `expiresAt`
   * says otherwise (at most 30 days). The full key is in `key`, in this answer only.
   */
  async create(params: CreateApiKeyParams, opts: RequestOptions = {}): Promise<CreatedApiKey> {
    const body = compact({ ...params, expiresAt: iso(params.expiresAt) });
    return (await this.http.request<CreatedApiKey>({ method: 'POST', path: '/v1/keys', body, retry: 'never', signal: opts.signal })).data;
  }

  /** The keys limited to accounts that still work, newest first (at most 500). `accountId` narrows it to one account. */
  async list(params: ListApiKeysParams = {}, opts: RequestOptions = {}): Promise<ApiKey[]> {
    return (await get<{ data: ApiKey[] }>(this.http, `/v1/keys${query({ accountId: params.accountId })}`, opts)).data;
  }

  /**
   * Revokes a key by its `id` (not the key itself): requests with it answer 401 from now on and
   * its live streams end. Safe to repeat.
   */
  async revoke(id: string, opts: RequestOptions = {}): Promise<void> {
    await this.http.request<void>({ method: 'DELETE', path: `/v1/keys/${enc(id)}`, retry: 'never', signal: opts.signal });
  }
}

/**
 * Connect links (`zeta.connectLinks`), for a platform whose customers bring their own MetaTrader
 * accounts. Your server makes a link and sends its `url` to the customer; the page on
 * zetaapi.cloud asks for the account number, the server and the password. The password goes from
 * the customer's browser to Zeta: it never passes through your servers, and nothing returns it.
 *
 * A link adds one account, once. A key limited to some accounts cannot make or see links
 * (`403 account_key`); a read-only key can list them.
 */
export class ConnectLinks {
  constructor(private readonly http: HttpClient) {}

  /**
   * Makes a link. Fix what you already know (`login`, `server`, `platform`) and your customer
   * cannot change it; `accountId` asks for a new password for an account of yours instead. It
   * expires after 7 days unless `expiresInMinutes` says otherwise (at most 30 days). The address
   * is in `url`, in this answer only.
   */
  async create(params: CreateConnectLinkParams = {}, opts: RequestOptions = {}): Promise<CreatedConnectLink> {
    return (await this.http.request<CreatedConnectLink>({ method: 'POST', path: '/v1/connect-links', body: compact(params), retry: 'never', signal: opts.signal })).data;
  }

  /** One page of your links, newest first. Follow `nextCursor` for the next page. */
  async list(params: ListConnectLinksParams = {}, opts: RequestOptions = {}): Promise<Page<ConnectLink>> {
    return get<Page<ConnectLink>>(this.http, `/v1/connect-links${query({ limit: params.limit, cursor: params.cursor })}`, opts);
  }

  /** One link: its `status`, and `accountId` from the moment details were typed. */
  async get(id: string, opts: RequestOptions = {}): Promise<ConnectLink> {
    return get<ConnectLink>(this.http, `/v1/connect-links/${enc(id)}`, opts);
  }

  /** Revokes a link by its `id`: its page stops working. An account it already connected stays. */
  async revoke(id: string, opts: RequestOptions = {}): Promise<void> {
    await this.http.request<void>({ method: 'DELETE', path: `/v1/connect-links/${enc(id)}`, retry: 'never', signal: opts.signal });
  }

  /**
   * Polls until the link is no longer `open` or `connecting`, and returns it: `connected` (read
   * `accountId`), `refused` (see `lastError`; your customer can still correct the details on the
   * same page), `used_up`, `expired` or `revoked`. Throws ZetaError `timeout` (the link is in
   * `details.link`). Default timeout 10 minutes, interval 3 s.
   */
  async waitUntilDone(id: string, opts: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {}): Promise<ConnectLink> {
    const deadline = Date.now() + (opts.timeoutMs ?? 600_000);
    const interval = opts.intervalMs ?? 3_000;
    for (;;) {
      const l = await this.get(id, { signal: opts.signal });
      if (l.status !== 'open' && l.status !== 'connecting') return l;
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new ZetaError({ status: 0, code: 'timeout', message: `Connect link still "${l.status}" after the timeout`, details: { link: l } });
      }
      try {
        await sleep(Math.min(interval, left), opts.signal);
      } catch {
        throw new ZetaError({ status: 0, code: 'aborted', message: 'Aborted' });
      }
    }
  }
}

export class Accounts {
  constructor(private readonly http: HttpClient) {}

  /** Adds an MT5 (or MT4) account. Returns at once with status "provisioning": see waitUntilConnected. */
  async create(params: CreateAccountParams, opts: RequestOptions = {}): Promise<Account> {
    return (await this.http.request<Account>({ method: 'POST', path: '/v1/accounts', body: params, retry: 'never', signal: opts.signal })).data;
  }

  async list(params: ListAccountsParams = {}, opts: RequestOptions = {}): Promise<Page<Account>> {
    const tag = Array.isArray(params.tag) ? params.tag.join(',') : params.tag;
    return get<Page<Account>>(this.http, `/v1/accounts${query({ limit: params.limit, cursor: params.cursor, externalRef: params.externalRef, tag, status: params.status })}`, opts);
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

  /**
   * The account's own settings: its idle timeout (`null` = the workspace's setting) and its tags
   * (the list replaces the one it had). What is left out stays as it is.
   */
  async update(id: string, params: UpdateAccountParams, opts: RequestOptions = {}): Promise<Account> {
    return (await this.http.request<Account>({ method: 'PATCH', path: `/v1/accounts/${enc(id)}`, body: params, retry: 'never', signal: opts.signal })).data;
  }

  /** Replaces the account's tags (`[]` removes them all). */
  setTags(id: string, tags: string[], opts: RequestOptions = {}): Promise<Account> {
    return this.update(id, { tags }, opts);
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

  /**
   * Wakes a sleeping account now, without waiting for the first data request. Returns at once with
   * status "provisioning": see waitUntilConnected. An account that is not asleep is returned
   * unchanged. Safe to repeat; works with a read-only key.
   */
  async wake(id: string, opts: RequestOptions = {}): Promise<Account> {
    return (await this.http.request<Account>({ method: 'POST', path: `/v1/accounts/${enc(id)}/wake`, body: {}, retry: 'safe', signal: opts.signal })).data;
  }

  /**
   * Adds 1 to 100 accounts in one call, each exactly as in `create`. Never throws for one account:
   * read `ok` on each entry of `data` (`index` is its position in the list sent). A malformed
   * entry refuses the whole call (400 `validation_failed`) and adds nothing. Not sent twice:
   * after a timeout, list your accounts before sending it again.
   */
  async bulkAdd(accounts: CreateAccountParams[], opts: RequestOptions = {}): Promise<BulkAnswer> {
    return (await this.http.request<BulkAnswer>({ method: 'POST', path: '/v1/bulk/accounts', body: { accounts }, retry: 'never', signal: opts.signal })).data;
  }

  /**
   * Wakes many sleeping accounts: `{ accountIds }` (1 to 500) or `{ tag }`, every account that
   * carries the tag, 500 per call. While the answer has a `nextCursor`, call again with it as
   * `cursor`. Safe to repeat; works with a read-only key.
   */
  bulkWake(params: BulkSelectParams, opts: RequestOptions = {}): Promise<BulkAnswer> {
    return this.bulkAct('wake', params, opts);
  }

  /**
   * Puts many accounts to sleep now: `{ accountIds }` (1 to 500) or `{ tag }`, every running
   * account that carries the tag, 500 per call. While the answer has a `nextCursor`, call again
   * with it as `cursor`. Safe to repeat; works with a read-only key.
   */
  bulkSleep(params: BulkSelectParams, opts: RequestOptions = {}): Promise<BulkAnswer> {
    return this.bulkAct('sleep', params, opts);
  }

  private async bulkAct(action: 'wake' | 'sleep', params: BulkSelectParams, opts: RequestOptions): Promise<BulkAnswer> {
    return (await this.http.request<BulkAnswer>({ method: 'POST', path: `/v1/bulk/accounts/${action}`, body: compact(params), retry: 'safe', signal: opts.signal })).data;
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
  readonly history: {
    /** Executed deals, oldest first: of a period, or with `position` or `order` (a ticket) of that position or order only. */
    deals: (params?: DealsParams, opts?: RequestOptions) => Promise<DealsResult>;
    /** Finished orders (filled, cancelled, expired or rejected), oldest first. Orders still waiting are in `orders()`. */
    orders: (params?: HistoryOrdersParams, opts?: RequestOptions) => Promise<HistoryOrdersResult>;
  };

  constructor(private readonly http: HttpClient, readonly id: string) {
    const asked = (p: DealsParams): string =>
      query({ from: iso(p.from), to: iso(p.to), limit: p.limit, position: p.position, order: p.order });
    this.history = {
      deals: (params = {}, opts = {}) => get<DealsResult>(this.http, `${this.base}/history/deals${asked(params)}`, opts),
      orders: (params = {}, opts = {}) => get<HistoryOrdersResult>(this.http, `${this.base}/history/orders${asked(params)}`, opts),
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

  /** Wakes the account now (see `Accounts.wake`). */
  wake(opts: RequestOptions = {}): Promise<Account> {
    return new Accounts(this.http).wake(this.id, opts);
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

  /** Live prices for 1-20 symbols. A symbol without a price right now is left out: see `quotesAnswer`. */
  async quotes(symbols: string | string[], opts: RequestOptions = {}): Promise<Quote[]> {
    return (await this.quotesAnswer(symbols, opts)).data;
  }

  /**
   * Live prices for 1-20 symbols, with `missing`: the symbols asked for that have no price right
   * now (a closed market, an expired future). When none has a price the call rejects with `no_price` (409).
   */
  async quotesAnswer(symbols: string | string[], opts: RequestOptions = {}): Promise<QuotesAnswer> {
    const csv = Array.isArray(symbols) ? symbols.join(',') : symbols;
    const a = await get<{ data: Quote[]; missing?: string[] }>(this.http, `${this.base}/quotes${query({ symbols: csv })}`, opts);
    return { data: a.data, missing: a.missing ?? [] };
  }

  /**
   * The margin an order would need, before it is sent. Worked out by the account's terminal; nothing is sent to the
   * broker. `price` is for a pending order; default: the current ask (buy) or bid (sell). MT4 always uses the current
   * price. A broker that raises its margin at times (weekends, news) may take more when the order is placed.
   */
  margin(params: MarginParams, opts: RequestOptions = {}): Promise<MarginEstimate> {
    const { symbol, side, volume, price } = params;
    return get(this.http, `${this.base}/margin${query({ symbol, side, volume, price })}`, opts);
  }

  /**
   * The time now (real UTC) and what the broker's trade server shows for it. Every time in the API is already real
   * UTC: use this to match a broker statement or the MetaTrader window.
   */
  serverTime(opts: RequestOptions = {}): Promise<ServerTime> {
    return get(this.http, `${this.base}/server-time`, opts);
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

  /**
   * Sets or replaces the trailing stop of an open position: Zeta API moves its stop loss to
   * `distance` behind the best price the position reaches, and never back. The price is checked
   * about every 2 seconds; the stop loss itself is held by the broker. The account must be
   * connected, and stays connected (connected time is billed) while it has a trailing stop. It ends
   * when the position is closed or with `removeTrailingStop`. Setting it again starts from the
   * current price.
   */
  async setTrailingStop(ticket: number, params: TrailingStopParams, opts: RequestOptions = {}): Promise<TrailingStop> {
    const path = `${this.base}/positions/${ticketPath(ticket)}/trailing-stop`;
    return (await this.http.request<TrailingStop>({ method: 'PUT', path, body: trailingStopBody(params), retry: 'safe', signal: opts.signal })).data;
  }

  /** The trailing stop of a position. Rejects with `not_found` (404) when it has none. */
  trailingStop(ticket: number, opts: RequestOptions = {}): Promise<TrailingStop> {
    return get(this.http, `${this.base}/positions/${ticketPath(ticket)}/trailing-stop`, opts);
  }

  /** The trailing stops of the account, one per position that has one. */
  async trailingStops(opts: RequestOptions = {}): Promise<TrailingStop[]> {
    return (await get<{ data: TrailingStop[] }>(this.http, `${this.base}/trailing-stops`, opts)).data;
  }

  /** Stops trailing. The stop loss stays at the broker where it is. Rejects with `not_found` (404) when the position has no trailing stop. */
  async removeTrailingStop(ticket: number, opts: RequestOptions = {}): Promise<void> {
    await this.http.request<void>({ method: 'DELETE', path: `${this.base}/positions/${ticketPath(ticket)}/trailing-stop`, retry: 'never', signal: opts.signal });
  }

  /** Price history bars, oldest first. */
  candles(params: CandlesParams, opts: RequestOptions = {}): Promise<CandlesResult> {
    const q = query({ symbol: params.symbol, timeframe: params.timeframe, limit: params.limit, from: iso(params.from), to: iso(params.to) });
    return get(this.http, `${this.base}/candles${q}`, opts);
  }

  /**
   * Tick history (MT5), oldest first: the first `limit` ticks from `from` on. While `truncated` is
   * true, pass `nextFrom` as `from` for the next page.
   */
  ticks(params: TicksParams, opts: RequestOptions = {}): Promise<TicksResult> {
    const q = query({ symbol: params.symbol, from: iso(params.from), to: iso(params.to), limit: params.limit });
    return get(this.http, `${this.base}/ticks${q}`, opts);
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

  /**
   * Closes a position against an opposite position of the same symbol (`by` is its ticket). The
   * smaller volume leaves both, and the spread is paid once instead of twice. For MT4 accounts
   * and MT5 hedging accounts. `remainingVolume` is what is left of position `ticket`.
   */
  async closePositionBy(ticket: number, by: number, opts: TradeOptions = {}): Promise<Order> {
    return this.trade('POST', `/positions/${ticketPath(ticket)}/close-by`, closeByBody(by), opts);
  }

  /**
   * Closes every open position, or those of one `symbol` and/or one `side`. One order record per
   * position that was open; one that cannot be closed does not stop the others and does not
   * throw: look at each record's `status`. The same key sent again closes nothing twice.
   * The server may work on it for about 90 s, so this call waits at least 100 s for the answer.
   */
  async closeAllPositions(params: CloseAllPositionsParams = {}, opts: TradeOptions = {}): Promise<CloseAllPositionsResult> {
    const key = idempotencyKey(opts.idempotencyKey);
    const res = await this.http.request<CloseAllPositionsResult>({
      method: 'POST', path: `${this.base}/positions/close`, body: closeAllBody(params), idempotencyKey: key, retry: 'idempotent', signal: opts.signal,
      timeoutMs: Math.max(this.http.config.timeoutMs, 100_000),
    });
    return res.data;
  }

  /** Changes SL / TP: omitted = keep, null = remove. */
  async modifyPosition(ticket: number, params: ModifyPositionParams, opts: TradeOptions = {}): Promise<Order> {
    return this.trade('PATCH', `/positions/${ticketPath(ticket)}`, modifyPositionBody(params), opts);
  }

  /** Changes a pending order's price, stop-limit price, SL, TP or expiration. */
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
   * (re)connect bring you up to date. `candles: ['M1', 'H1']` adds live bars of every symbol
   * given (`onCandle`), `deals: true` adds every deal made while the stream is open (`onDeal`).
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
