/** Request and response shapes of the Zeta API (see docs/API.md). */

// ---------- accounts ----------

export type Platform = 'mt5' | 'mt4';

export type AccountStatus =
  | 'provisioning'
  | 'connecting'
  | 'connected'
  | 'broker_unreachable'
  | 'auth_failed'
  | 'disconnected'
  | 'stale'
  | 'stopped'
  | 'sleeping';

export interface Account {
  id: string;
  externalRef: string | null;
  platform: Platform | string;
  login: number;
  server: string;
  status: AccountStatus;
  /** e.g. host_starting, waking, broker_lookup, settling, host_offline, broker_not_supported, live_account_not_allowed, deleted. */
  statusReason: string | null;
  isDemo: boolean | null;
  /** Added as read-only (investor password): trading requests are refused. */
  readOnly: boolean;
  /** This account's own idle timeout in minutes; null = the workspace's setting. */
  sleepAfterMinutes: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Workspace settings (`GET /v1/settings`). */
export interface Settings {
  /** Minutes without a data or trading request before an account sleeps; null = never by itself. */
  sleepAfterMinutes: number | null;
  /** true when the workspace chose its own value. */
  sleepAfterMinutesCustom: boolean;
  sleepAfterMinutesDefault: number | null;
  sleepAfterMinutesMin: number;
  sleepAfterMinutesMax: number;
}

export interface UpdateAccountParams {
  /** This account's own idle timeout in minutes; null = the workspace's setting. */
  sleepAfterMinutes: number | null;
}

export interface UpdateSettingsParams {
  /** Minutes, from `sleepAfterMinutesMin` to `sleepAfterMinutesMax`; null = back to the standard value. */
  sleepAfterMinutes: number | null;
}

export interface CreateAccountParams {
  login: number;
  password: string;
  /** Broker server name, exactly as the broker gives it, e.g. "Exness-MT5Trial9". */
  server: string;
  /** Default "mt5". "mt4" only where the server enables it. */
  platform?: Platform;
  /** Your own reference (unique among your active accounts). */
  externalRef?: string;
  /** Read-only account: `password` is the investor password. Trading answers 403 read_only_account. */
  readOnly?: boolean;
  /** This account's own idle timeout in minutes (default: the workspace's setting). */
  sleepAfterMinutes?: number | null;
}

export interface UpdateCredentialsParams {
  password: string;
  server?: string;
  /** true: the new password is the investor password; false: the trading password. Omitted = unchanged. */
  readOnly?: boolean;
}

export interface ListAccountsParams {
  /** 1-200 (server default 50). */
  limit?: number;
  cursor?: string;
  externalRef?: string;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

// ---------- account data ----------

/** info / positions / orders come from the account's latest snapshot. */
export interface Snapshot<T> {
  asOf: string;
  /** true = older than a few seconds, or the account is not connected. */
  stale: boolean;
  data: T;
}

export interface AccountInfo {
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number;
  profit: number;
  leverage: number;
  currency: string;
  isDemo: boolean;
}

export interface Position {
  ticket: number;
  symbol: string;
  brokerSymbol: string;
  side: 'buy' | 'sell';
  volume: number;
  openPrice: number;
  currentPrice: number;
  sl: number | null;
  tp: number | null;
  profit: number;
  swap: number;
  openTime: string;
  comment: string;
  /** MT5 magic number as a decimal string (64-bit); null from older terminals. */
  magic: string | null;
}

export type PendingOrderType = 'buy_limit' | 'sell_limit' | 'buy_stop' | 'sell_stop' | 'buy_stop_limit' | 'sell_stop_limit';

export interface PendingOrder {
  ticket: number;
  symbol: string;
  brokerSymbol: string;
  type: PendingOrderType;
  volume: number;
  price: number;
  sl: number | null;
  tp: number | null;
  createdAt: string;
  expiration: string | null;
  comment: string;
  magic: string | null;
}

export interface Quote {
  symbol: string;
  brokerSymbol: string;
  bid: number;
  ask: number;
  /** In points. */
  spread: number;
  time: string;
}

/** A streamed price (same shape as a quote). */
export type Tick = Quote;

export type Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1' | 'MN1';

export interface CandlesParams {
  symbol: string;
  timeframe: Timeframe;
  /** 1-1000, default 500. */
  limit?: number;
  from?: Date | string;
  to?: Date | string;
}

export interface Candle {
  /** The bar's open time. */
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  tickVolume: number;
  /** 0 on MT4. */
  spread: number;
  /** 0 on MT4. */
  volume: number;
}

export interface CandlesResult {
  symbol: string;
  brokerSymbol: string;
  timeframe: Timeframe;
  /** true if the range held more than `limit` bars (the most recent ones are returned). */
  truncated: boolean;
  /** Bars, oldest first. */
  data: Candle[];
}

export interface SymbolSpec {
  symbol: string;
  brokerSymbol: string;
  description: string;
  digits: number;
  point: number;
  contractSize: number;
  volumeMin: number;
  volumeMax: number;
  volumeStep: number;
  stopsLevel: number;
  tradable: boolean;
  currencyBase: string;
  currencyProfit: string;
}

export interface DealsParams {
  from?: Date | string;
  to?: Date | string;
  /** 1-1000. */
  limit?: number;
}

export interface Deal {
  ticket: number;
  order: number;
  positionId: number;
  symbol: string;
  brokerSymbol: string;
  type: 'buy' | 'sell' | 'balance' | 'credit' | 'charge' | 'correction' | 'bonus' | 'commission' | 'other';
  entry: 'in' | 'out' | 'inout' | 'out_by';
  volume: number;
  price: number;
  profit: number;
  commission: number;
  swap: number;
  fee: number;
  /** Stop loss / take profit: on the `in` deal the levels the position was opened with, on the closing deal the levels it had when it closed. */
  sl?: number | null;
  tp?: number | null;
  /**
   * Why the deal happened. MT5: who sent the order (`client` desktop, `mobile`, `web`, `expert` = a program, which
   * includes orders sent through Zeta) or the server acting on a stop loss (`sl`), take profit (`tp`) or stop out (`so`).
   * MT4: `sl`, `tp` or `so` on the closing row, otherwise null.
   */
  reason?: 'client' | 'mobile' | 'web' | 'expert' | 'sl' | 'tp' | 'so' | 'rollover' | 'vmargin' | 'split' | 'corporate_action' | 'other' | null;
  /** Real UTC, daylight saving included. */
  time: string;
  comment: string;
  magic: string | null;
}

export interface DealsResult {
  data: Deal[];
  truncated: boolean;
}

export interface StatsParams {
  /** Default: 30 days before `to`; at most 366 days back. */
  from?: Date | string;
  /** Default: now. */
  to?: Date | string;
}

/** Trading statistics for a period. Money is in the account currency; a trade is one closing deal. */
export interface AccountStats {
  from: string;
  to: string;
  currency: string | null;
  startBalance: number | null;
  endBalance: number | null;
  deposits: number;
  withdrawals: number;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  commission: number;
  swap: number;
  fee: number;
  /** Return on the balance, deposits and withdrawals taken out. */
  growthPercent: number | null;
  trades: number;
  wonTrades: number;
  lostTrades: number;
  winRatePercent: number | null;
  profitFactor: number | null;
  expectancy: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  bestTrade: number | null;
  worstTrade: number | null;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  volume: number;
  averageHoldingSeconds: number | null;
  /** Largest fall of the balance from a high (closed trades). */
  maxDrawdown: number;
  maxDrawdownPercent: number | null;
  long: { trades: number; wonTrades: number; netProfit: number };
  short: { trades: number; wonTrades: number; netProfit: number };
  bySymbol: { symbol: string; trades: number; wonTrades: number; volume: number; netProfit: number }[];
  daily: { date: string; trades: number; netProfit: number; balance: number | null }[];
  /** true when the account has more deals in the period than one answer reads. */
  truncated: boolean;
}

// ---------- trading ----------

export type Side = 'buy' | 'sell';
export type OrderType = 'market' | 'limit' | 'stop';

export interface PlaceOrderParams {
  symbol: string;
  side: Side;
  /** Default "market". Give "limit" or "stop" together with `price`. */
  type?: OrderType;
  /** Lots, e.g. 0.01. */
  volume: number;
  /** Required for limit / stop, forbidden for market. */
  price?: number;
  sl?: number;
  tp?: number;
  /** Market only: max slippage in points. */
  deviation?: number;
  /** Pending orders only (ISO 8601 or Date). */
  expiration?: Date | string;
  /** MT5 order comment, 1-31 printable ASCII characters. */
  comment?: string;
  /** Your own label (kept by Zeta only, up to 64 characters). */
  clientRef?: string;
}

export interface ClosePositionParams {
  /** Lots for a partial close; omit to close all. */
  volume?: number;
  comment?: string;
}

/** Omitted = keep, null = remove. */
export interface ModifyPositionParams {
  sl?: number | null;
  tp?: number | null;
}

export interface ModifyOrderParams {
  price?: number;
  sl?: number | null;
  tp?: number | null;
  expiration?: Date | string | null;
}

export interface TradeOptions {
  /** 8-128 of letters, digits and _ - : . Generated (UUID) when omitted. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export type OrderStatus = 'pending' | 'sent' | 'filled' | 'partially_filled' | 'placed' | 'done' | 'rejected' | 'unknown';
export type OrderAction = 'place' | 'close' | 'modify_position' | 'modify_order' | 'cancel_order';

/** Zeta's record of a trading action. */
export interface Order {
  id: string;
  action: OrderAction;
  /**
   * filled / partially_filled / placed: done (place, close). done: modify / cancel applied.
   * sent / unknown / pending: outcome not known yet; poll getOrder(id), never retry with a new key.
   */
  status: OrderStatus;
  symbol: string | null;
  brokerSymbol: string | null;
  side: string | null;
  type: string | null;
  volume: number | null;
  price: number | null;
  sl: number | null;
  tp: number | null;
  targetTicket: number | null;
  /** The position ticket (to close it later). */
  position: number | null;
  /** The MT5 order ticket (for a pending order: the ticket to modify / cancel). */
  order: number | null;
  /** null on MT4. */
  deal: number | null;
  fillPrice: number | null;
  filledVolume: number | null;
  /** MT4 partial close: the rest of the position gets a new ticket. */
  remainingVolume: number | null;
  /** MT5 retcode (MT4: GetLastError code). */
  retcode: number | null;
  error: { code: string; message: string } | null;
  clientRef: string | null;
  comment: string | null;
  magic: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---------- usage, me, brokers ----------

export interface UsageParams {
  /** YYYY-MM-DD (UTC) or a Date. */
  from?: Date | string;
  to?: Date | string;
}

export interface UsageDay {
  day: string;
  accountMinutesAwake: number;
  trades: number;
  apiRequests: number;
  /** Charged on top of accountMinutesAwake: a wake-up counts as at least 20 minutes. */
  minimumMinutes: number;
}

export interface Usage {
  from: string;
  to: string;
  data: UsageDay[];
  totals: { accountMinutesAwake: number; trades: number; apiRequests: number; minimumMinutes: number };
}

export interface Me {
  tenant: { id: string; name: string };
  apiKey?: { id: string; prefix: string };
  [k: string]: unknown;
}

export interface Broker {
  id: string;
  name: string;
  platform: string;
  tested: boolean;
  source: 'builtin' | 'discovered' | 'manual' | string;
  servers: string[];
  serverPrefixes: string[];
  listPrefixes?: string[];
}

// ---------- streaming ----------

export interface StatusEvent {
  status: AccountStatus;
  statusReason: string | null;
}

export interface SnapshotEvent<T> {
  asOf: string;
  data: T;
}

export interface SubscribedEvent {
  symbols: string[];
  unknown: string[];
}

/** event name -> data, for both the SSE stream and the WebSocket. */
export interface StreamEventMap {
  status: StatusEvent;
  account: SnapshotEvent<AccountInfo>;
  positions: SnapshotEvent<Position[]>;
  orders: SnapshotEvent<PendingOrder[]>;
  tick: Tick;
  subscribed: SubscribedEvent;
}

export type StreamEventName = keyof StreamEventMap;
