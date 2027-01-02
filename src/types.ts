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
  /** The broker lets the saved password trade; null = not known yet. */
  passwordCanTrade: boolean | null;
  /** This account's own idle timeout in minutes; null = the workspace's setting. */
  sleepAfterMinutes: number | null;
  /** Your own labels on this account. */
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

/** How a copied order is sized. `value` is optional for `balanceRatio` (default 1). */
export interface CopySizing {
  mode: 'multiplier' | 'fixedLot' | 'balanceRatio';
  value?: number;
}

export interface CopyLinkOptions {
  /** Copy only these symbols (the master's names). null = every symbol. */
  symbols?: string[] | null;
  /** The master's symbol name -> the follower's, for names that differ: `{ XAUUSD: 'GOLD' }`. */
  symbolMap?: Record<string, string> | null;
  /** The largest copied order, in lots. */
  maxVolume?: number | null;
  /** Open the opposite side; stop loss and take profit swap places. */
  reverse?: boolean;
  /** Copy stop loss and take profit and every later change (default true). */
  copyStops?: boolean;
  status?: 'active' | 'paused';
}

export interface CreateCopyLinkParams extends CopyLinkOptions {
  /** The master: the account whose trades are copied. */
  sourceAccountId: string;
  /** The follower: the account the trades are copied to. */
  targetAccountId: string;
  sizing: CopySizing;
}

export interface UpdateCopyLinkParams extends CopyLinkOptions {
  sizing?: CopySizing;
}

export interface CopiedPosition {
  sourceTicket: number;
  targetTicket: number | null;
  symbol: string;
  targetSymbol: string | null;
  volume: number | null;
  status: 'opening' | 'open' | 'reducing' | 'closing';
}

/** A master account copied to a follower account (`/v1/copy/links`). */
export interface CopyLink {
  id: string;
  sourceAccountId: string;
  targetAccountId: string;
  sizing: { mode: CopySizing['mode']; value: number };
  symbols: string[] | null;
  symbolMap: Record<string, string> | null;
  maxVolume: number | null;
  reverse: boolean;
  copyStops: boolean;
  /** `stopped`: Zeta stopped the link; `statusReason` says why. Set `active` to start it again. */
  status: 'active' | 'paused' | 'stopped';
  statusReason: string | null;
  createdAt: string;
  /** Only from `copy.get(id)`: the copies open now. */
  positions?: CopiedPosition[];
}

/** One copied action or skip. Also the `data` of a `copy` stream event. */
export interface CopyEvent {
  id: string;
  linkId: string;
  type: 'opened' | 'partially_closed' | 'closed' | 'modified' | 'skipped' | 'failed' | 'stopped';
  sourceTicket: number | null;
  targetTicket: number | null;
  symbol: string | null;
  /** Lots on the follower. */
  volume: number | null;
  /** Why it was skipped, failed or stopped. */
  reason: string | null;
  /** The order on the follower account. */
  orderId: string | null;
  at: string;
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
  /** The workspace is locked to read-only: trading answers 403 read_only_workspace, whatever key is used. */
  readOnlyWorkspace: boolean;
  readOnlyWorkspaceSince: string | null;
}

/** Send `sleepAfterMinutes`, `tags` or both: what is left out stays as it is. */
export interface UpdateAccountParams {
  /** This account's own idle timeout in minutes; null = the workspace's setting. */
  sleepAfterMinutes?: number | null;
  /** The account's labels from now on: this list replaces the one it had (`[]` removes them all). */
  tags?: string[];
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
  /** Your own labels, at most 20. Each: 1-64 characters, letters, digits and `. _ : = / @ + -`, no spaces or commas. */
  tags?: string[];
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
  /** Only accounts that carry this tag; several: only accounts that carry all of them. */
  tag?: string | string[];
  /** Only accounts in this status, e.g. "sleeping" or "auth_failed". */
  status?: AccountStatus;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/** Which accounts a bulk wake or sleep acts on: these ids (1-500), or every account that carries a tag. */
export type BulkSelectParams =
  | { accountIds: string[] }
  | {
    tag: string;
    /** `nextCursor` of the previous answer. */
    cursor?: string;
  };

export interface BulkError {
  /** The same code the single call answers with, e.g. "account_exists". */
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** One account's outcome in a bulk call. `ok: false` never stops the others. */
export interface BulkResult {
  /** Position in the list sent (bulkAdd only). */
  index?: number;
  /** The account; null when none was made. */
  id: string | null;
  ok: boolean;
  /** The account as it is now (when `ok`). */
  account?: Account;
  /** Why this one was not done (when not `ok`). */
  error?: BulkError;
}

export interface BulkAnswer {
  /** One entry per account, in the order sent. */
  data: BulkResult[];
  succeeded: number;
  failed: number;
  /** With `tag`: send it as `cursor` for the next accounts; null = all done. */
  nextCursor?: string | null;
}

// ---------- account data ----------

/** info / positions / orders come from the account's latest snapshot. */
export interface Snapshot<T> {
  asOf: string;
  /** true = older than a few seconds, or the account is not connected. */
  stale: boolean;
  /** Only when true: the terminal could not read everything, so `data` may lack some entries. */
  incomplete?: true;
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
  /** MT5 only: false on a netting account (one position per symbol). May be absent. */
  hedging?: boolean;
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
  /** Stop-limit orders only (MT5): the price of the limit order placed once `price` is reached. */
  stopLimitPrice?: number;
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

/** The whole answer of the quotes endpoint (`quotesAnswer`). */
export interface QuotesAnswer {
  data: Quote[];
  /** Symbols asked for that have no price right now (a closed market, an expired future). Empty when all have one. */
  missing: string[];
}

/** A streamed price (same shape as a quote). */
export type Tick = Quote;

export interface MarginParams {
  symbol: string;
  side: 'buy' | 'sell';
  /** Lots. */
  volume: number;
  /** Work it out at this price (for a pending order). Default: the current ask for a buy, bid for a sell. MT4 always uses the current price. */
  price?: number;
}

/** The margin an order would need, as the account's terminal works it out. */
export interface MarginEstimate {
  symbol: string;
  brokerSymbol: string;
  side: 'buy' | 'sell';
  volume: number;
  /** The price it was worked out at. */
  price: number;
  /** In the account currency. */
  margin: number;
  currency: string;
  /** Free margin now. */
  freeMargin: number;
  /** `freeMargin` minus `margin`. */
  freeMarginAfter: number;
  /** false when `freeMarginAfter` is below zero. */
  enough: boolean;
}

export interface ServerTime {
  /** Now, real UTC (ISO 8601). */
  time: string;
  /** The same moment on the broker's trade server clock: `YYYY-MM-DD HH:MM:SS.mmm`. */
  brokerTime: string;
  /** `brokerTime` minus `time`, in seconds. */
  offsetSeconds: number;
}

export type Timeframe =
  | 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M10' | 'M12' | 'M15' | 'M20' | 'M30'
  | 'H1' | 'H2' | 'H3' | 'H4' | 'H6' | 'H8' | 'H12' | 'D1' | 'W1' | 'MN1';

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

/**
 * A `candle` stream event: one bar of a symbol and timeframe, from the account's terminal.
 * `time` is the bar's open time in UTC, as in `candles()`.
 */
export interface LiveCandle extends Candle {
  symbol: string;
  brokerSymbol: string;
  timeframe: Timeframe;
  /** false: the bar is still forming and is sent again when it changes; true: it is finished, this is its last state. */
  complete: boolean;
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

export interface TicksParams {
  symbol: string;
  /** At most 30 days ago. */
  from: Date | string;
  /** Default: now. */
  to?: Date | string;
  /** 1-10000, default 1000. */
  limit?: number;
}

export interface HistoryTick {
  /** Real UTC time, to the millisecond. */
  time: string;
  bid: number | null;
  ask: number | null;
  /** Last traded price; null where the broker sends none (most forex symbols). */
  last: number | null;
  /** Traded with this tick; 0 when only the quote changed. */
  volume: number;
}

export interface TicksResult {
  symbol: string;
  brokerSymbol: string;
  /** true if the period holds more ticks. */
  truncated: boolean;
  /** `from` of the next page; null on the last one. */
  nextFrom: string | null;
  /** Ticks, oldest first. */
  data: HistoryTick[];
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
  /** Default: 7 days before `to`. At most 90 days per request, unless `position` or `order` is given. */
  from?: Date | string;
  to?: Date | string;
  /** 1-1000, default 500. */
  limit?: number;
  /** Only what belongs to this position (its ticket). Then `from` and `to` are optional and may span any time. */
  position?: number;
  /** Only what belongs to this order (its ticket). Not together with `position`. */
  order?: number;
}

/** The same questions as for deals: a period, or one position or one order. */
export type HistoryOrdersParams = DealsParams;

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
  sl: number | null;
  tp: number | null;
  /**
   * Why the deal happened. MT5: who sent the order (`client` desktop, `mobile`, `web`, `expert` = a program, which
   * includes orders sent through Zeta) or the server acting on a stop loss (`sl`), take profit (`tp`) or stop out (`so`).
   * MT4: `sl`, `tp` or `so` on the closing row, otherwise null.
   */
  reason: 'client' | 'mobile' | 'web' | 'expert' | 'sl' | 'tp' | 'so' | 'rollover' | 'vmargin' | 'split' | 'corporate_action' | 'other' | null;
  /** Real UTC, daylight saving included. */
  time: string;
  comment: string;
  magic: string | null;
}

export interface DealsResult {
  data: Deal[];
  truncated: boolean;
}

/** An order that is finished: filled, cancelled, expired or rejected. */
export interface HistoryOrder {
  ticket: number;
  /** The position it opened, added to or closed; 0 when the order made no deal. */
  positionId: number;
  /** A close-by order: the opposite position. Otherwise null. */
  positionById: number | null;
  symbol: string;
  brokerSymbol: string;
  type: 'buy' | 'sell' | 'buy_limit' | 'sell_limit' | 'buy_stop' | 'sell_stop' | 'buy_stop_limit' | 'sell_stop_limit' | 'close_by' | 'other';
  state: 'started' | 'placed' | 'canceled' | 'partial' | 'filled' | 'rejected' | 'expired' | 'request_add' | 'request_modify' | 'request_cancel' | 'other';
  /** The volume asked for. */
  volume: number;
  filledVolume: number;
  /** The price in the order; null for a market order without one. */
  price: number | null;
  /** A stop-limit order: its limit price. Otherwise null. */
  stopLimitPrice: number | null;
  sl: number | null;
  tp: number | null;
  /** When the order was placed. */
  createdAt: string;
  /** When it was filled, cancelled, expired or rejected. */
  doneAt: string;
  expiration: string | null;
  /**
   * Who or what placed it: `client` desktop, `mobile`, `web`, `expert` = a program (which includes orders sent
   * through Zeta), or the broker acting on a stop loss (`sl`), take profit (`tp`) or stop out (`so`). MT4: null.
   */
  reason: 'client' | 'mobile' | 'web' | 'expert' | 'sl' | 'tp' | 'so' | 'other' | null;
  comment: string;
  magic: string | null;
}

export interface HistoryOrdersResult {
  data: HistoryOrder[];
  truncated: boolean;
}

/** A limit: `percent` of the starting balance, or `amount` in the account currency. Give one. */
export interface RiskLimit {
  percent?: number;
  amount?: number;
}

export type RiskAction = 'notify' | 'close_all';

/** The risk rules as stored (defaults filled in). */
export interface RiskRules {
  /** `reference`: what the day's loss is measured from, the balance or the equity when the day began, or the higher of the two. */
  dailyLoss: (RiskLimit & { reference: 'balance' | 'equity' | 'higher' }) | null;
  /** `mode`: fixed = below the starting balance; trailing = below the highest equity seen. */
  maxDrawdown: (RiskLimit & { mode: 'fixed' | 'trailing' }) | null;
  profitTarget: RiskLimit | null;
  /** null = the balance when the rules were first checked. */
  startingBalance: number | null;
  /** The hour (0-23) the trading day begins, in `timeZone`. */
  dayStartsAt: number;
  timeZone: string;
  /** close_all: close every position, cancel pending orders and refuse new orders until the day ends or `resetRisk()`. */
  action: RiskAction;
}

/** What `setRisk` takes: at least one of `dailyLoss`, `maxDrawdown`, `profitTarget`. Defaults: reference balance, mode fixed, day from 0:00 UTC, action notify. */
export interface RiskRulesInput {
  dailyLoss?: (RiskLimit & { reference?: 'balance' | 'equity' | 'higher' }) | null;
  maxDrawdown?: (RiskLimit & { mode?: 'fixed' | 'trailing' }) | null;
  profitTarget?: RiskLimit | null;
  startingBalance?: number | null;
  dayStartsAt?: number;
  timeZone?: string;
  action?: RiskAction;
}

/** One limit: its size, how much is used and left, and the equity level that breaches it. */
export interface RiskMeter {
  limit: number;
  current: number;
  remaining: number;
  usedPercent: number;
  level: number;
}

export interface RiskState {
  /** The last check; null before the first. */
  asOf: string | null;
  /** true while the account is connected and its rules are being checked. */
  watching: boolean;
  currency: string | null;
  balance: number | null;
  equity: number | null;
  startingBalance: number | null;
  highestEquity: number | null;
  day: { startedAt: string; endsAt: string; startBalance: number; startEquity: number } | null;
  dailyLoss: RiskMeter | null;
  maxDrawdown: RiskMeter | null;
  profitTarget: { target: number; current: number; remaining: number; level: number; reached: boolean; reachedAt: string | null } | null;
  /** Deposits minus withdrawals since tracking began. They are not counted as profit or loss. */
  deposits: number;
  breached: boolean;
  /** `until`: when a daily breach ends (the next trading day); null for a maximum drawdown breach. */
  breach: {
    rule: 'daily_loss' | 'max_drawdown'; at: string; equity: number; balance: number; limit: number; level: number;
    action: RiskAction; until: string | null;
  } | null;
  /** true while new orders are refused (a close_all breach). */
  tradingBlocked: boolean;
  trackingSince: string;
}

/** The risk rules of an account and how close it is to each limit. `rules` and `state` are null when no rules are set. */
export interface AccountRisk {
  accountId: string;
  rules: RiskRules | null;
  state: RiskState | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export type TrailingUnits = 'points' | 'pips' | 'price';

/** What `setTrailingStop` takes. `distance`, `activateAfter` and `step` are in `units`. */
export interface TrailingStopParams {
  /** How far behind the best price the stop loss follows. */
  distance: number;
  /** points (default), pips (10 points where the price has 3 or 5 decimals, else 1 point) or price. */
  units?: TrailingUnits;
  /** Start only once the position is this far in profit. Default 0: at once. */
  activateAfter?: number;
  /** Move the stop only when it can move by at least this much. Default: a tenth of the distance. */
  step?: number;
}

/**
 * The trailing stop of a position: Zeta API moves the stop loss behind the best price the position
 * reaches, and never back.
 */
export interface TrailingStop {
  accountId: string;
  /** The position. */
  ticket: number;
  symbol: string;
  brokerSymbol: string;
  side: 'buy' | 'sell';
  distance: number;
  units: TrailingUnits;
  activateAfter: number;
  step: number;
  /** false while the position has not yet reached `activateAfter`. */
  active: boolean;
  /** The best price seen since the trailing stop was set: highest for a buy, lowest for a sell. */
  bestPrice: number | null;
  /** The last stop loss the trailing stop set; null before the first move. */
  stopLoss: number | null;
  /** How many times the stop loss was moved. */
  moves: number;
  lastMoveAt: string | null;
  /** Set when the last move was refused (it is tried again after 15 seconds, then after longer waits); null otherwise. */
  lastError: { code: string; message: string; at: string } | null;
  createdAt: string;
  updatedAt: string;
}

/** A `risk` stream event. */
export type RiskEvent =
  | { event: 'breach'; rule: 'daily_loss' | 'max_drawdown'; at: string; action: RiskAction; equity: number; limit: number; level: number; state: RiskState }
  | { event: 'target_reached'; at: string; equity: number; level: number; state: RiskState }
  | { event: 'reset'; reason: 'day' | 'manual' | 'rules_changed'; at: string; state: RiskState }
  | {
      event: 'closed'; at: string; rule: string; sweep: number; closed: number; cancelled: number; failed: number;
      orders: { action: 'close' | 'cancel_order'; ticket: number; orderId?: string; status: string; error?: string }[]; state: RiskState;
    };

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
export type OrderType = 'market' | 'limit' | 'stop' | 'stop_limit';
/**
 * How `sl` / `tp` are given. "price": the level itself. The others are a distance from the entry
 * price: "distance" (in price, e.g. 0.0050), "points", "pips" (10 points where the price has 3 or
 * 5 decimals, else 1 point), "money" (what the trade has lost or won there, in the account
 * currency), "balance_percent" (the same as a percentage of the balance).
 */
export type StopUnits = 'price' | 'distance' | 'points' | 'pips' | 'money' | 'balance_percent';

export interface PlaceOrderParams {
  symbol: string;
  side: Side;
  /** Default "market". Give "limit", "stop" or "stop_limit" (MT5 only) together with `price`. */
  type?: OrderType;
  /** Lots, e.g. 0.01. */
  volume: number;
  /** Required for limit / stop / stop_limit, forbidden for market. For stop_limit: the price that wakes the order up. */
  price?: number;
  /** stop_limit only (required there): when the market reaches `price`, a limit order is placed at this price. */
  stopLimitPrice?: number;
  /** Stop loss: a price, or a distance from the entry price when `slUnits` says so. */
  sl?: number;
  /** Take profit: a price, or a distance from the entry price when `tpUnits` says so. */
  tp?: number;
  /** Default "price". The answer always gives `sl` as a price. */
  slUnits?: StopUnits;
  /** Default "price". The answer always gives `tp` as a price. */
  tpUnits?: StopUnits;
  /** Place a stop that is too close at the closest level the broker allows, instead of refusing it. */
  adjustStops?: boolean;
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

/** Closes every open position, or those of one symbol and/or one direction. */
export interface CloseAllPositionsParams {
  /** Only positions of this symbol (the usual name or the broker's own). */
  symbol?: string;
  /** Only positions in this direction. */
  side?: Side;
  /** Set on each closing deal. */
  comment?: string;
}

export interface CloseAllPositionsResult {
  /** One order record per position that was open: look at each `status`. */
  data: Order[];
  /** Positions without an order record: refused before an order was made, or `not_attempted` (send the request again with the same key). */
  errors: Array<{ ticket: number; code: string; message: string }>;
  closed: number;
  /** Not closed, or not known yet: the other records in `data`, plus `errors`. */
  failed: number;
}

/** Omitted = keep, null = remove. */
export interface ModifyPositionParams {
  sl?: number | null;
  tp?: number | null;
  /** How `sl` is given (default "price"); a distance is measured from the position's open price. */
  slUnits?: StopUnits;
  tpUnits?: StopUnits;
  /** Place a stop that is too close at the closest level the broker allows, instead of refusing it. */
  adjustStops?: boolean;
}

export interface ModifyOrderParams {
  price?: number;
  /** A stop-limit order only (MT5): its limit price. */
  stopLimitPrice?: number;
  sl?: number | null;
  tp?: number | null;
  /** How `sl` is given (default "price"); a distance is measured from the order's price after this change. */
  slUnits?: StopUnits;
  tpUnits?: StopUnits;
  expiration?: Date | string | null;
  /** Place a stop that is too close at the closest level the broker allows, instead of refusing it. */
  adjustStops?: boolean;
}

export interface TradeOptions {
  /** 8-128 of letters, digits and _ - : . Generated (UUID) when omitted. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export type OrderStatus = 'pending' | 'sent' | 'filled' | 'partially_filled' | 'placed' | 'done' | 'rejected' | 'unknown';
export type OrderAction = 'place' | 'close' | 'close_by' | 'modify_position' | 'modify_order' | 'cancel_order';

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
  /** Always a price, also when the request gave a distance (`slUnits`). */
  sl: number | null;
  tp: number | null;
  /** Stop-limit orders: the limit price. */
  stopLimitPrice: number | null;
  targetTicket: number | null;
  /** The position ticket (to close it later). */
  position: number | null;
  /** The MT5 order ticket (for a pending order: the ticket to modify / cancel). */
  order: number | null;
  /** null on MT4. */
  deal: number | null;
  fillPrice: number | null;
  filledVolume: number | null;
  /** MT4 partial close or close-by: the rest of the position gets a new ticket. */
  remainingVolume: number | null;
  /** MT5 retcode (MT4: GetLastError code). */
  retcode: number | null;
  error: { code: string; message: string } | null;
  clientRef: string | null;
  comment: string | null;
  magic: string | null;
  /** `adjustStops` changed sl or tp: `sl` / `tp` are the levels in place. */
  stopsAdjusted: boolean;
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

export type ApiKeyScope = 'full' | 'read_only';

/** The key a request was made with (`me().apiKey`). */
export interface MeApiKey {
  id: string;
  prefix: string;
  /** `read_only` keys cannot trade or change accounts. */
  scope: ApiKeyScope;
  /** The only accounts this key works on. Empty = every account of the workspace. */
  accountIds: string[];
  /** When this key stops working. null = it does not expire. */
  expiresAt: string | null;
}

/** The limits that hold for the caller right now; they grow with the workspace's number of accounts. */
export interface MeLimits {
  /** REST requests a minute with this key. */
  requestsPerMinute: number;
  /** Accounts one WebSocket connection may follow. */
  wsAccountsPerConnection: number;
  /** Messages you may send on one WebSocket connection per 10 seconds. */
  wsMessagesPer10s: number;
}

/** Prepaid credit and how long it lasts (`GET /v1/balance`). */
export interface Balance {
  /** Prepaid credit in US dollars; null when this workspace does not pay with credits. */
  balanceUsd: number | null;
  /** true under the level at which the "balance is low" email is sent. */
  low: boolean;
  perAccountHourUsd: number;
  /** Accounts that are not asleep or stopped. */
  awakeAccounts: number;
  /** Hours until the balance is empty if those accounts stay awake; null when none is awake. */
  hoursLeft: number | null;
  /** Automatic top-up is on and not paused. */
  autoTopup: boolean;
}

export interface Me {
  tenant: { id: string; name: string };
  apiKey?: MeApiKey | null;
  limits?: MeLimits;
  [k: string]: unknown;
}

export interface CreateApiKeyParams {
  /** 1-64 characters, for your own reference (e.g. your customer's id). */
  name: string;
  /** The only accounts the key works on: 1 to 50 account ids. */
  accountIds: string[];
  /** `full` (default): read and trade. `read_only`: reads and the live stream only. */
  scope?: ApiKeyScope;
  /** The key stops working this many minutes from now. Default one day, at most 30 days. Send this or `expiresAt`, not both. */
  expiresInMinutes?: number;
  /** The same as a moment in time. */
  expiresAt?: Date | string;
}

export interface ListApiKeysParams {
  /** Only keys limited to this account. */
  accountId?: string;
}

/** A key limited to some accounts (`/v1/keys`). The key itself is never in it: only `prefix`. */
export interface ApiKey {
  id: string;
  name: string | null;
  /** The first 12 characters of the key, safe to display. */
  prefix: string;
  scope: ApiKeyScope;
  /** The only accounts the key works on. */
  accountIds: string[];
  /** When the key stops working. */
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** The answer of `keys.create`: `key` is the full key, shown only this once. */
export interface CreatedApiKey extends ApiKey {
  key: string;
}

export type ConnectLinkStatus = 'open' | 'connecting' | 'refused' | 'connected' | 'expired' | 'revoked' | 'used_up';

/** Every field is optional: a link with nothing fixed lets your customer type the account number, the server and the password. */
export interface CreateConnectLinkParams {
  /**
   * Ask for a new password for this account of yours instead of adding one. Only
   * `expiresInMinutes` and `returnUrl` may come with it.
   */
  accountId?: string;
  /** Default `mt5`. */
  platform?: 'mt5' | 'mt4';
  /** Fix the broker server. Left out: your customer types it. */
  server?: string;
  /** Fix the MetaTrader account number. Left out: your customer types it. */
  login?: number;
  /** `true`: the page asks for the investor (read-only) password and says that you cannot trade. */
  readOnly?: boolean;
  /** Your own reference for the account that is added (e.g. your customer's id). */
  externalRef?: string;
  /** Tags for the account that is added. */
  tags?: string[];
  /** Minutes until the link stops working: 5 to 43,200 (30 days). Default 7 days. */
  expiresInMinutes?: number;
  /** An https address of yours. Once connected, the page shows a button back to it, with `?zeta_link=<link id>` added. */
  returnUrl?: string;
}

export interface ListConnectLinksParams {
  /** 1 to 200. Default 50. */
  limit?: number;
  /** `nextCursor` of the page before. */
  cursor?: string;
}

/** A connect link (`/v1/connect-links`). The address itself is never in it: see `CreatedConnectLink`. */
export interface ConnectLink {
  id: string;
  /**
   * `open`: not used yet. `connecting`: details were typed, the account is logging in.
   * `connected`: done, the account is yours to use. `refused`: the details were not accepted;
   * your customer can correct them on the same page. `used_up`: all tries used.
   * `expired`, `revoked`: the link no longer works.
   */
  status: ConnectLinkStatus;
  /** `add`: a new account. `password`: a new password for an account of yours. */
  purpose: 'add' | 'password';
  /** The account, once details were typed. */
  accountId: string | null;
  platform: 'mt5' | 'mt4';
  server: string | null;
  login: number | null;
  readOnly: boolean;
  externalRef: string | null;
  tags: string[];
  returnUrl: string | null;
  /** How many times details were typed. */
  attempts: number;
  /** Why the last try made no account: the error code `accounts.create` would have answered. Your customer is not shown it. */
  lastError: string | null;
  createdAt: string;
  expiresAt: string;
  connectedAt: string | null;
}

/** The answer of `connectLinks.create`: `url` is the address to send to your customer, shown only this once. */
export interface CreatedConnectLink extends ConnectLink {
  url: string;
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
  /** Only when true: the terminal could not read everything, so `data` may lack some entries. */
  incomplete?: true;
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
  risk: RiskEvent;
  /** Only when the stream asked for `candles`. */
  candle: LiveCandle;
  /** Only when the stream asked for `deals`: a deal made while the stream is open. */
  deal: Deal;
  /** One copied action or skip, on the streams of both linked accounts. */
  copy: CopyEvent;
}

export type StreamEventName = keyof StreamEventMap;
