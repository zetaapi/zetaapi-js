<p><a href="https://zetaapi.cloud/"><img src="https://zetaapi.cloud/brand/zeta-logo-light-512.png" width="48" height="48" alt="Zeta API logo"></a></p>

# zetaapi-sdk

Official JavaScript / TypeScript client for the [Zeta API](https://zetaapi.cloud): real MetaTrader 5
(and MT4) terminals in the cloud, read and traded over plain HTTP, Server-Sent Events and WebSocket.

- Zero runtime dependencies. Node 18+ and modern browsers. ESM and CommonJS, full TypeScript types.
- Safe by default: every trade carries an `Idempotency-Key` (generated for you), and only safe requests
  are retried, so a retry never trades twice.
- Live data with automatic reconnect, over SSE (`account.stream()`) or one WebSocket for many accounts.

```bash
npm install zetaapi-sdk
```

## Quickstart: first trade in 5 minutes

You need two things:

1. **An API key**: sign up at [zetaapi.cloud](https://zetaapi.cloud/signup), verify your email, add credits (from $10), create
   a key under **API keys** (it starts with `zk_` and is shown once), then `export ZETA_API_KEY=zk_...`.
   Choose **Read only** there for code that only looks (dashboards, journals): such a key can read
   everything and gets `403 read_only_key` on anything that trades or changes accounts.
2. **A demo MetaTrader account** (login, password, server). No broker needed: the MetaTrader 5 web terminal
   at [web.metatrader.app/terminal](https://web.metatrader.app/terminal) → **Open Demo account** gives you a
   login on server `MetaQuotes-Demo`. Any broker's free MT5 or MT4 demo works too (for MT4 add `platform: 'mt4'`).

```ts
import { Zeta } from 'zetaapi-sdk';

const zeta = new Zeta({ apiKey: process.env.ZETA_API_KEY! });
const { id } = await zeta.accounts.create({ login: 12345678, password: '…', server: 'MetaQuotes-Demo' });
await zeta.accounts.waitUntilConnected(id); // usually 20-55 s

const acc = zeta.account(id);
console.log((await acc.info()).data.balance, await acc.quotes(['EURUSD']));
const stream = acc.stream({ symbols: ['EURUSD'], onTick: (t) => console.log(t.bid, t.ask) });

const order = await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01 });
console.log(order.status, order.position, order.fillPrice);
await acc.closePosition(order.position!);

stream.close();
await zeta.accounts.delete(id); // frees the cloud terminal
```

Ran it before? `accounts.create` throws `ZetaError` `account_exists` with the existing id in
`err.details.accountId`. Forex is closed at weekends: use `BTCUSD` then. The runnable version is
`examples/quickstart.mjs` (shipped in the package: `node_modules/zetaapi-sdk/examples/`). Guides, errors and limits: https://zetaapi.cloud/docs.

That is the whole model: **a client, an account handle, plain objects back.** No terminals, no
connection objects to manage, no deploy step.

## Client

```ts
new Zeta({
  apiKey: 'zk_…',                    // required
  baseUrl: 'https://zetaapi.cloud',  // default
  fetch,                             // optional custom fetch
  maxRetries: 3,                     // retries for safe requests (see "Retries")
  timeoutMs: 60_000,                 // per attempt
  retryBaseMs: 500, retryMaxMs: 8_000,
});
```

Every method takes an optional last argument `{ signal }` (an `AbortSignal`).

## Accounts

| Method | Returns |
|---|---|
| `zeta.accounts.create({ login, password, server, platform?, externalRef?, readOnly?, sleepAfterMinutes? })` | `Account` (status `provisioning`). `readOnly: true` with the account's investor password: reads work, trading answers `403 read_only_account` |
| `zeta.accounts.list({ limit?, cursor?, externalRef? })` | `{ data: Account[], nextCursor }` |
| `zeta.accounts.listAll({ limit?, externalRef? })` | async iterator over every account |
| `zeta.accounts.get(id)` | `Account` |
| `zeta.accounts.updateCredentials(id, { password, server?, readOnly? })` | `Account` (terminal logs in again) |
| `zeta.accounts.sleep(id)` | `Account` with status `sleeping`: the terminal closes and connected time stops counting. Positions stay at the broker; the next data or trading request wakes it. Works with a read-only key |
| `zeta.accounts.update(id, { sleepAfterMinutes })` | `Account`. The account's own idle timeout in minutes (5-120); `null` = the workspace's setting |
| `zeta.accounts.delete(id)` | `void` (terminal stops; positions stay open at the broker) |
| `zeta.accounts.waitUntilConnected(id, { timeoutMs?, intervalMs?, onStatus?, signal? })` | `Account` once `connected` |

### Copy trading: `zeta.copy`

A link copies every trade of a master account to a follower account. Both accounts stay connected
while the link is active.

| Method | Returns |
|---|---|
| `zeta.copy.create({ sourceAccountId, targetAccountId, sizing, symbols?, symbolMap?, maxVolume?, reverse?, copyStops?, status? })` | `CopyLink`. `sizing` is `{ mode: 'multiplier', value: 0.5 }`, `{ mode: 'fixedLot', value: 0.1 }` or `{ mode: 'balanceRatio' }` |
| `zeta.copy.list()` / `zeta.copy.get(linkId)` | The links / one link with its open copies |
| `zeta.copy.update(linkId, { status: 'paused' })` | `CopyLink`. Any setting can be changed; `status: 'active'` starts it again |
| `zeta.copy.delete(linkId)` | Nothing. Copies already open stay open on the follower |
| `zeta.copy.events(linkId, { limit? })` | What was copied and what was skipped, newest first |

`zeta.settings()` returns the workspace's idle timeout (`{ sleepAfterMinutes, sleepAfterMinutesMin, sleepAfterMinutesMax, … }`);
`zeta.updateSettings({ sleepAfterMinutes: 10 })` changes it (`null` = the standard 2 hours).

Reading accounts in short bursts (a journal, a nightly sync)? Request, read, sleep:

```ts
const acc = zeta.account(id);
await acc.info().catch((e) => { if (e.code !== 'account_not_connected') throw e; }); // wakes a sleeping account
await acc.waitUntilConnected();
const [info, deals] = await Promise.all([acc.info(), acc.history.deals({ from: since })]);
await acc.sleep(); // connected time stops counting here
```

`waitUntilConnected` polls every 3 s for up to 10 minutes (a fresh cloud server takes up to ~6 min).
It throws `ZetaError` with code `auth_failed` (wrong login/password/server: Zeta does not retry these),
`account_stopped` (see `err.details.account.statusReason`, e.g. `server_not_found: …`) or `timeout`.

## Account data and trading: `zeta.account(id)`

`zeta.account(id)` makes no request; it is a handle.

| Method | Returns |
|---|---|
| `get()` / `waitUntilConnected(opts)` / `sleep()` | `Account` |
| `info()` | `{ asOf, stale, data: AccountInfo }` (balance, equity, margin, freeMargin, marginLevel, profit, leverage, currency, isDemo) |
| `positions()` | `{ asOf, stale, data: Position[] }` |
| `orders()` | `{ asOf, stale, data: PendingOrder[] }` |
| `quotes(['EURUSD', 'XAUUSD'])` | `Quote[]` (1-20 symbols) |
| `candles({ symbol, timeframe, limit?, from?, to? })` | `{ symbol, brokerSymbol, timeframe, truncated, data: Candle[] }`, oldest first |
| `symbols(search?)` | `SymbolSpec[]` |
| `history.deals({ from?, to?, limit? })` | `{ data: Deal[], truncated }` |
| `stats({ from?, to? })` | `AccountStats`: profit, win rate, profit factor, drawdown, growth, per symbol and per day |
| `risk()` | `AccountRisk`: the account's risk rules and, per limit, what is used, what remains and the equity level that breaches it |
| `setRisk({ dailyLoss?, maxDrawdown?, profitTarget?, startingBalance?, dayStartsAt?, timeZone?, action? })` | `AccountRisk`. Limits are `{ percent: 5 }` (of the starting balance) or `{ amount: 5000 }`; `action` is `notify` or `close_all` |
| `resetRisk()`, `deleteRisk()` | `AccountRisk` after ending a breach and measuring afresh; nothing after removing the rules |
| `placeOrder({ symbol, side, volume, type?, price?, sl?, tp?, deviation?, expiration?, comment?, clientRef?, adjustStops? }, { idempotencyKey? })` | `Order` |
| `closePosition(ticket, { volume?, comment? }, { idempotencyKey? })` | `Order` |
| `modifyPosition(ticket, { sl?, tp?, adjustStops? }, { idempotencyKey? })` | `Order` (omitted = keep, `null` = remove). `adjustStops: true`: a level closer than the broker allows is placed at the closest allowed one |
| `modifyOrder(ticket, { price?, sl?, tp?, expiration?, adjustStops? }, { idempotencyKey? })` | `Order` |
| `cancelOrder(ticket, { idempotencyKey? })` | `Order` |
| `getOrder(orderId)` | `Order` |
| `waitForOrder(orderId, { timeoutMs?, intervalMs? })` | `Order` once its outcome is known |
| `stream({ symbols?, onTick, onAccount, onPositions, onOrders, onStatus, onSubscribed, onRisk, onEvent, onOpen, onError })` | `{ close(), closed }` |

`timeframe`: `M1 M5 M15 M30 H1 H4 D1 W1 MN1`. `from` / `to` / `expiration` take a `Date` or an ISO string.
`type` defaults to `market`; `limit` and `stop` need `price`. Symbols use the usual names (`EURUSD`);
Zeta maps broker suffixes and returns the real name as `brokerSymbol`. `magic` is a decimal string
(64-bit).

Also on the client: `zeta.usage({ from?, to? })` (daily usage), `zeta.me()` (who the key belongs to),
`zeta.brokers()` (every broker Zeta knows).

### Trade results

A trading call resolves with Zeta's `Order` record when the action was executed or is still being
confirmed, and throws a `ZetaError` when it was rejected:

| `order.status` | Meaning |
|---|---|
| `filled`, `partially_filled`, `placed` | done. `order.position` is the ticket to close later; `order.order` a pending order's ticket |
| `done` | modify / cancel applied |
| `sent`, `unknown` | **outcome not known yet** (e.g. the broker timed out). Do **not** place it again with a new key: call `acc.waitForOrder(order.id)` |

```ts
try {
  await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01, sl: 1.09 });
} catch (err) {
  if (err instanceof ZetaError && err.order) console.log('rejected:', err.code, err.order.retcode);
}
```

## Retries and idempotency

- Reads (`GET`) are retried on no answer, `429` and `5xx`, with exponential backoff and jitter
  (`Retry-After` is honoured).
- Trades always send an `Idempotency-Key` (a UUID unless you pass `{ idempotencyKey }`). They are retried
  **with the same key** on no answer, `429` and `5xx`, so Zeta returns the first result instead of trading
  twice. A recorded rejection (`err.order` is set) is never retried: the same key would only replay it.
- A new trade gets a new key. The SDK never retries a trade with a new key.
- `accounts.create`, `updateCredentials` and `delete` are never retried.
- If a trade still fails without an answer, `err.idempotencyKey` holds the key: send the same call again
  with `{ idempotencyKey: err.idempotencyKey }` to learn its outcome safely.

## Errors

Every failure is a `ZetaError`:

```ts
class ZetaError extends Error {
  status: number;      // HTTP status; 0 = no answer (network_error, timeout, connection_lost, aborted)
  code: string;        // branch on this
  message: string;
  details?: object;    // e.g. details.fields for validation_failed, details.order for a rejected trade
  requestId?: string;  // send this to support
  order?: Order;       // the rejected trade's record
  idempotencyKey?: string;
  retryable: boolean;  // 0, 429 or 5xx
}
```

| HTTP | Common codes |
|---|---|
| 400 | `validation_failed` (`details.fields`), `idempotency_key_required`, `invalid_idempotency_key` |
| 401 | `unauthorized` |
| 402 | `payment_required` (no credits yet), `credits_exhausted` |
| 403 | `read_only_key` (a read-only key on a request that trades or changes accounts), `read_only_account` (trading on an account added with the investor password), `risk_limit_breached` (a new order while a `close_all` risk rule is breached), `live_trading_not_allowed`, `account_suspended`, `email_not_verified`, `free_hours_used` (`details.resetsAt`) |
| 404 | `not_found`, `position_not_found`, `order_not_found`, `symbol_not_found` |
| 409 | `account_exists` (`details.accountId`), `external_ref_exists`, `account_limit_reached`, `account_not_connected` (`details.status: "waking"` = it is waking up, poll until connected), `idempotency_key_reused` |
| 422 | the broker rejected the trade (`message` has the reason, `order.retcode` the MT5 code) |
| 429 | `rate_limited` (1,200 requests a minute per client IP; retried for you), `too_many_streams`, `busy` / `too_many_requests` (a refused trade: send it again, which uses a new key) |
| 502 / 503 / 504 | `broker_error`, `snapshot_pending`, `unavailable`, `broker_timeout` |

SDK-side codes (status 0): `network_error`, `timeout`, `aborted`, `connection_lost`, `closed`,
`invalid_idempotency_key`, `validation_failed` (bad ticket), `auth_failed` / `account_stopped`
(from `waitUntilConnected`), `handler_error` (your callback threw), `websocket_unavailable`.

## Risk rules

```ts
const acc = zeta.account(id);
await acc.setRisk({ dailyLoss: { percent: 5 }, maxDrawdown: { percent: 10, mode: 'trailing' }, profitTarget: { percent: 8 }, action: 'close_all' });
const { state } = await acc.risk();
console.log(state?.dailyLoss?.remaining, state?.maxDrawdown?.level, state?.breached);
```

Zeta API checks the rules on every account update, so you do not keep a stream open or do the
arithmetic. Deposits and withdrawals are not counted as profit or loss. On a breach the stream sends a
`risk` event (`onRisk`). With `close_all` every position is closed, pending orders are cancelled and
new orders answer `403 risk_limit_breached` until the trading day ends or you call `resetRisk()`.
A read-only account can use `notify` only. An account with rules stays connected, and connected
time is billed.

## Streaming (SSE)

```ts
const stream = zeta.account(id).stream({
  symbols: ['EURUSD', 'XAUUSD'],               // up to 50 (10 on MT4); optional
  onTick: (t) => console.log(t.symbol, t.bid, t.ask),
  onAccount: ({ data }) => console.log('equity', data.equity),
  onPositions: ({ data }) => console.log(data.length, 'positions'),
  onOrders: ({ data }) => console.log(data.length, 'pending orders'),
  onStatus: ({ status, statusReason }) => console.log(status, statusReason),
  onError: (err, willRetry) => console.warn(err.code, willRetry ? 'reconnecting' : 'stopped'),
});
// later
stream.close();
```

The stream reconnects by itself with backoff (and when nothing, not even the 15 s keepalive, arrives
for 45 s). After each (re)connect the first events bring you up to date. It stops for good on
`400 / 401 / 403 / 404` (`onError(err, false)`). A streamed account does not go to sleep. At most 10
streams per account.

## WebSocket

One connection for many accounts: the same live events, plus trading.

```ts
const ws = zeta.ws(); // Node 22+ / browsers. Node 18/20: zeta.ws({ WebSocket: (await import('ws')).default })

ws.on('tick', (t, accountId) => console.log(accountId, t.symbol, t.bid));
ws.on('positions', ({ data }, accountId) => console.log(accountId, data.length));
await ws.subscribe(accountId, ['EURUSD']);                 // again = replace the symbols
await ws.subscribe(otherId, ['XAUUSD'], { onTick: console.log }); // per-account handlers

const order = await ws.placeOrder(accountId, { symbol: 'EURUSD', side: 'buy', volume: 0.01 });
await ws.closePosition(accountId, order.position!);
await ws.unsubscribe(accountId);
ws.close();
```

| Method | |
|---|---|
| `subscribe(accountId, symbols?, handlers?)` / `unsubscribe(accountId)` | live events |
| `placeOrder`, `closePosition`, `modifyPosition`, `modifyOrder`, `cancelOrder` | same arguments as the REST handle, with `accountId` first; resolve with the `Order`, reject with `ZetaError` |
| `ping()`, `close()`, `connected` | |
| `on(event, fn)` → unsubscribe function; `off(event, fn)` | events: `tick`, `account`, `positions`, `orders`, `status`, `subscribed`, `risk` (`(data, accountId)`), `open`, `close`, `error`, `reconnecting` |

- Auth: the `Authorization` header when you pass a `WebSocket` implementation (the `ws` package), otherwise
  `{ op: "auth" }` as the first message (browsers cannot set headers). Force either with `auth: 'header' | 'message'`.
- Answers are matched to requests by `id`. On a dropped connection the client reconnects with backoff,
  subscribes every account again and resends unanswered requests (trades with the same `idempotencyKey`,
  so nothing executes twice). A bad key (close code 4401) stops it for good.
- Options: `url`, `reconnect` (default true), `maxReconnectDelayMs`, `requestTimeoutMs` (60 s),
  `heartbeatMs` (25 s; an application ping, reconnects when the server goes silent).
- Server limits: 50 accounts per connection, 200 messages per 10 s.

## MT4

Create with `platform: 'mt4'` (where the server enables it). Same API; `retcode` is the MT4 error code,
`deal` is `null`, a partial close moves the rest of the position to a new ticket (`order.remainingVolume`),
candles report `spread` and `volume` as 0, and custom order comments are not sent.

## CCXT interface (`npm install zetaapi-sdk ccxt`)

Code written for [CCXT](https://github.com/ccxt/ccxt) runs on MetaTrader 4 and 5 accounts: the
package carries a CCXT exchange class named `zeta`, with the unified calls CCXT users know.

```ts
import { zeta } from 'zetaapi-sdk/ccxt';

const exchange = new zeta({ apiKey: 'zk_...', uid: '<Zeta account id>' }); // one account on the key: uid is optional
await exchange.loadMarkets();
await exchange.fetchTicker('EUR/USD:USD');               // bid and ask
await exchange.fetchOHLCV('XAU/USD:USD', '1h', undefined, 100);
await exchange.fetchBalance();
const order = await exchange.createOrder('EUR/USD:USD', 'market', 'buy', 0.01, undefined,
  { stopLoss: { triggerPrice: 1.05 }, takeProfit: { triggerPrice: 1.12 } });
await exchange.fetchPositions();
await exchange.closePosition('EUR/USD:USD');
```

- **Symbols.** Every MetaTrader instrument is a margin contract without expiry, so markets are CCXT
  `swap` markets: `EUR/USD:USD`, `XAU/USD:USD`, `US30/USD:USD`. The plain MetaTrader name (`EURUSD`)
  is the market id and works wherever a symbol does.
- **Amounts are lots.** `contractSize` is the size of one lot (100000 for EURUSD).
- **Covered:** `fetchMarkets`, `fetchTicker(s)`, `fetchBidsAsks`, `fetchOHLCV`, `fetchBalance`,
  `fetchLeverage`, `createOrder` (market, limit, and stop with `triggerPrice`), `editOrder`,
  `cancelOrder`, `cancelAllOrders`, `fetchOpenOrders`, `fetchOrder`, `fetchMyTrades`,
  `fetchPositions`, `fetchPosition`, `closePosition`, `closeAllPositions`, `fetchAccounts`.
  MetaTrader has no order book, no public trade list and no last-trade price, so those are not there
  (`exchange.has` says so) and a ticker carries `bid` and `ask`.
- **Errors** are CCXT errors (`InsufficientFunds`, `InvalidOrder`, `MarketClosed`, `BadSymbol`, ...).
- **Orders are safe to retry:** each one carries an idempotency key; pass your own as
  `params.idempotencyKey` and send an interrupted order again with the same key.
- **Not in CCXT, added here:** `addAccount(login, password, server, platform)`,
  `waitUntilConnected()`, `setPositionStops(ticket, stopLoss, takeProfit)`. Every endpoint is also
  there the CCXT way (`exchange.privateGetV1AccountsIdStats({ id })`).
- **Bots that find an exchange by name:** call `register()` from `zetaapi-sdk/ccxt` once and
  `new ccxt.zeta(...)` and `ccxt.exchanges.includes('zeta')` work.

`ccxt` is an optional peer dependency: install it only if you use this entry point. The exchange
code is the same file offered to CCXT itself (`sdk/scripts/sync-ccxt.py` copies it here).

## Examples

- [`examples/quickstart.mjs`](examples/quickstart.mjs): add an account, stream, buy, close, delete.
- [`examples/websocket.mjs`](examples/websocket.mjs): many accounts on one WebSocket.
- [`examples/candles-and-history.mjs`](examples/candles-and-history.mjs): balance, positions, candles, deals.

## Guides

- [Copy trading API](https://zetaapi.cloud/copy-trading-api/) and [many MT4 and MT5 accounts on one API](https://zetaapi.cloud/multiple-mt5-accounts-api/)
- [MT5 Web API, Gateway, Server and Manager API explained](https://zetaapi.cloud/mt5-web-api/)
- [Place, change and close orders](https://zetaapi.cloud/blog/mt5-place-order-python-javascript/)
- [Trade history with stop loss, take profit and close reason](https://zetaapi.cloud/blog/mt5-trade-history-api/)
- [Stream prices over WebSocket](https://zetaapi.cloud/blog/mt5-websocket-api/)
- Build [a trade copier](https://zetaapi.cloud/blog/mt5-trade-copier-api/) or [a trading journal](https://zetaapi.cloud/blog/mt5-trading-journal-api/)
- [Read-only access with the investor password](https://zetaapi.cloud/blog/mt5-investor-password-api/)
- [MT4 and MT5: what differs](https://zetaapi.cloud/blog/mt4-vs-mt5-api/)
- [All guides](https://zetaapi.cloud/blog/), [FAQ](https://zetaapi.cloud/faq/), [pricing](https://zetaapi.cloud/pricing)

## Development

```bash
npm install
npm run typecheck
npm test          # vitest: mocked fetch, a local SSE server and a local WebSocket server
npm run build     # dist/esm + dist/cjs
```
