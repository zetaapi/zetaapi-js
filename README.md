<p><a href="https://zetaapi.cloud/"><img src="https://zetaapi.cloud/brand/zeta-logo-light-512.png" width="48" height="48" alt="Zeta API logo"></a></p>

# zetaapi-sdk

Official JavaScript / TypeScript client for the [Zeta API](https://zetaapi.cloud): real MetaTrader 5
(and MT4) terminals in the cloud, read and traded over plain HTTP, Server-Sent Events and WebSocket.

- Zero runtime dependencies. Node 18+ and modern browsers. ESM and CommonJS, full TypeScript types.
  Your workspace's own key must never reach a browser: give the browser a
  [key limited to accounts](#keys-for-your-own-customers).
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
   Keep this key on your server. For your customers' browsers and apps, see
   [Keys for your own customers](#keys-for-your-own-customers).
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

## Keys for your own customers

You run a platform and each of your customers has an account. Your own key must never reach a
browser or an app: it can do everything in your workspace. Make a key limited to the customer's
account on your server and hand that one over.

```ts
// On your server, with your own key
const zeta = new Zeta({ apiKey: process.env.ZETA_API_KEY! });
const { key, expiresAt } = await zeta.keys.create({
  name: `customer ${customerId}`,
  accountIds: [accountId],   // 1 to 50 accounts
  expiresInMinutes: 60,      // or expiresAt: a Date; default one day, at most 30 days
});
// Send `key` to that customer's browser. It is shown only now.

// In the customer's browser, with the key your server sent
const ws = new Zeta({ apiKey: key }).ws();
await ws.subscribe(accountId, ['EURUSD'], { onTick: (t) => console.log(t.bid, t.ask) });
await ws.placeOrder(accountId, { symbol: 'EURUSD', side: 'buy', volume: 0.01 });
```

A key limited to accounts can read those accounts, follow their live data, trade on them and wake
them. With `scope: 'read_only'` it can only read and follow. It cannot:

- add, change or delete accounts
- put an account to sleep
- change passwords or risk rules
- see any other account (`404 not_found`)
- read the balance, usage or settings of your workspace

Those answer `403 account_key`. The key expires after one day unless you say otherwise, and after
30 days at most; an expired key answers `401 unauthorized`. Create these keys with a full key for the
whole workspace: a read-only key and a limited key cannot create keys. Revoking the key that made it
revokes it too.

| Method | Returns |
|---|---|
| `zeta.keys.create({ name, accountIds, scope?, expiresInMinutes?, expiresAt? })` | `CreatedApiKey`: the key's record plus `key`, the full key, in this answer only. Send `expiresInMinutes` or `expiresAt`, not both |
| `zeta.keys.list({ accountId? })` | `ApiKey[]`: the keys limited to accounts that still work, newest first, at most 500 |
| `zeta.keys.revoke(keyId)` | Nothing. Takes the `id`, not the key. Requests with the key answer 401 from now on and its live streams end. Safe to repeat |

`zeta.me()` tells a key what it is: `apiKey.accountIds` (empty = every account) and `apiKey.expiresAt`.

## Connect links

For a platform whose customers bring their own MetaTrader accounts. You make a link and send it to
your customer. They type the account number, the server and the password on a page on zetaapi.cloud.
The password goes from their browser to Zeta and never passes through your servers.

```ts
const link = await zeta.connectLinks.create({ externalRef: 'customer-8812' });
// Send link.url to your customer. It is shown only now.
const done = await zeta.connectLinks.waitUntilDone(link.id);
if (done.status === 'connected') console.log(done.accountId); // an ordinary account from here on
```

`waitUntilDone` returns once the link is `connected`, `refused` (see `lastError`), `used_up`,
`expired` or `revoked`, and throws `ZetaError` `timeout` after 10 minutes (`{ timeoutMs, intervalMs }`).
Also: `zeta.connectLinks.list({ limit?, cursor? })`, `.get(id)` and `.revoke(id)`.

## Accounts

| Method | Returns |
|---|---|
| `zeta.accounts.create({ login, password, server, platform?, externalRef?, readOnly?, sleepAfterMinutes?, tags? })` | `Account` (status `provisioning`). `readOnly: true` with the account's investor password: reads work, trading answers `403 read_only_account` |
| `zeta.accounts.list({ limit?, cursor?, externalRef?, tag?, status? })` | `{ data: Account[], nextCursor }`. `tag`: one tag or a list (accounts that carry all of them); `status`: e.g. `'sleeping'` |
| `zeta.accounts.listAll({ limit?, externalRef?, tag?, status? })` | async iterator over every account |
| `zeta.accounts.get(id)` | `Account` |
| `zeta.accounts.updateCredentials(id, { password, server?, readOnly? })` | `Account` (terminal logs in again) |
| `zeta.accounts.sleep(id)` | `Account` with status `sleeping`: the terminal closes and connected time stops counting. Positions stay at the broker; the next data or trading request wakes it. Works with a read-only key |
| `zeta.accounts.wake(id)` | `Account`. Wakes a sleeping account now (status `provisioning` until it is connected); an account that is not asleep is returned unchanged. Works with a read-only key |
| `zeta.accounts.update(id, { sleepAfterMinutes?, tags? })` | `Account`. `sleepAfterMinutes`: the account's own idle timeout in minutes (5-120), `null` = the workspace's setting. `tags`: the new list, which replaces the old one. Send at least one of the two |
| `zeta.accounts.setTags(id, tags)` | `Account`. The same as `update(id, { tags })`; `[]` removes every tag |
| `zeta.accounts.bulkAdd(accounts)` | `BulkAnswer`. Adds 1 to 100 accounts, each as in `create`. Not sent again after a timeout |
| `zeta.accounts.bulkWake({ accountIds } \| { tag, cursor? })` | `BulkAnswer`. Wakes up to 500 sleeping accounts per call |
| `zeta.accounts.bulkSleep({ accountIds } \| { tag, cursor? })` | `BulkAnswer`. Puts up to 500 accounts to sleep per call |
| `zeta.accounts.delete(id)` | `void` (terminal stops; positions stay open at the broker) |
| `zeta.accounts.waitUntilConnected(id, { timeoutMs?, intervalMs?, onStatus?, signal? })` | `Account` once `connected` |

### Tags and many accounts at once

A tag is your own label on an account (at most 20 per account; letters, digits and `. _ : = / @ + -`,
no spaces or commas). List by tag, or wake and sleep every account that carries one.

```ts
// Add 3 accounts with a tag in one call
const added = await zeta.accounts.bulkAdd([
  { login: 1001, password: 'pw-1', server: 'Broker-Server', tags: ['cohort:2027-01'] },
  { login: 1002, password: 'pw-2', server: 'Broker-Server', tags: ['cohort:2027-01'] },
  { login: 1003, password: 'pw-3', server: 'Broker-Server', tags: ['cohort:2027-01'] },
]);
for (const r of added.data) {
  if (!r.ok) console.log(`account ${r.index} was not added: ${r.error?.code}`);
}

// List by tag
for await (const a of zeta.accounts.listAll({ tag: 'cohort:2027-01' })) console.log(a.id, a.status);

// Sleep every account with the tag
let cursor: string | undefined;
do {
  const page = await zeta.accounts.bulkSleep({ tag: 'cohort:2027-01', cursor });
  console.log(`${page.succeeded} asleep, ${page.failed} not`);
  cursor = page.nextCursor ?? undefined;
} while (cursor);
```

A bulk call answers `{ data, succeeded, failed, nextCursor? }` with one entry per account:
`{ index?, id, ok, account?, error? }`. One account that fails does not stop the others and does
not throw: read `ok` and `error.code` (the same codes the single calls use). Only a malformed
request throws, and then nothing is done. A key limited to accounts cannot make bulk calls.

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
| `get()` / `waitUntilConnected(opts)` / `sleep()` / `wake()` | `Account` |
| `info()` | `{ asOf, stale, data: AccountInfo }` (balance, equity, margin, freeMargin, marginLevel, profit, leverage, currency, isDemo) |
| `positions()` | `{ asOf, stale, data: Position[] }` |
| `orders()` | `{ asOf, stale, data: PendingOrder[] }` |
| `quotes(['EURUSD', 'XAUUSD'])` | `Quote[]` (1-20 symbols) |
| `quotesAnswer(['EURUSD', 'XAUUSD'])` | `{ data: Quote[], missing: string[] }`: the same prices, plus the symbols asked for that have no price right now (a closed market, an expired future) |
| `margin({ symbol, side, volume, price? })` | `MarginEstimate`: the margin an order would need, before it is sent: `margin` (account currency), `price` (the price it was worked out at), `freeMargin`, `freeMarginAfter`, `enough`. Nothing is sent to the broker. `price` is for a pending order (default: the current ask or bid); MT4 always uses the current price. A broker that raises its margin at times (weekends, news) may take more when the order is placed |
| `serverTime()` | `ServerTime`: `time` (now, real UTC), `brokerTime` (the same moment on the broker's trade server clock), `offsetSeconds`. Every time in the API is already real UTC; this is for matching a broker statement or the MetaTrader window |
| `ticks({ symbol, from, to?, limit? })` | `{ symbol, brokerSymbol, truncated, nextFrom, data: HistoryTick[] }`, oldest first. MT5 only, up to 30 days back; pass `nextFrom` as `from` for the next page |
| `candles({ symbol, timeframe, limit?, from?, to? })` | `{ symbol, brokerSymbol, timeframe, truncated, data: Candle[] }`, oldest first |
| `symbols(search?)` | `SymbolSpec[]` |
| `history.deals({ from?, to?, limit?, position?, order? })` | `{ data: Deal[], truncated }`, oldest first. Default: the last 7 days, 500 deals; at most 90 days and 1000 deals. With `position` or `order` (a ticket, not both): only the deals of that position or order, from any time |
| `history.orders({ from?, to?, limit?, position?, order? })` | `{ data: HistoryOrder[], truncated }`: orders that are filled, cancelled, expired or rejected, oldest first by the time they were finished. Same period rules; with `position` or `order`: the orders of that position, or that one order. Orders still waiting are in `orders()` |
| `stats({ from?, to? })` | `AccountStats`: profit, win rate, profit factor, drawdown, growth, per symbol and per day |
| `risk()` | `AccountRisk`: the account's risk rules and, per limit, what is used, what remains and the equity level that breaches it |
| `setRisk({ dailyLoss?, maxDrawdown?, profitTarget?, startingBalance?, dayStartsAt?, timeZone?, action? })` | `AccountRisk`. Limits are `{ percent: 5 }` (of the starting balance) or `{ amount: 5000 }`; `action` is `notify` or `close_all` |
| `resetRisk()`, `deleteRisk()` | `AccountRisk` after ending a breach and measuring afresh; nothing after removing the rules |
| `setTrailingStop(ticket, { distance, units?, activateAfter?, step? })` | `TrailingStop`. The stop loss follows the best price of the position, `distance` behind it. `units` is `points` (default), `pips` or `price` |
| `trailingStop(ticket)`, `trailingStops()` | `TrailingStop` of one position (`not_found` when it has none); `TrailingStop[]` of the account |
| `removeTrailingStop(ticket)` | nothing. The stop loss stays at the broker where it is |
| `placeOrder({ symbol, side, volume, type?, price?, stopLimitPrice?, sl?, tp?, slUnits?, tpUnits?, deviation?, expiration?, comment?, clientRef?, adjustStops? }, { idempotencyKey? })` | `Order` |
| `closePosition(ticket, { volume?, comment? }, { idempotencyKey? })` | `Order` |
| `closePositionBy(ticket, by, { idempotencyKey? })` | `Order`: closes a position against an opposite position of the same symbol (`by` is its ticket). For MT4 accounts and MT5 hedging accounts |
| `closeAllPositions({ symbol?, side?, comment? }, { idempotencyKey? })` | `CloseAllPositionsResult`: `{ data: Order[], errors, closed, failed }`. Every open position, or those of one symbol and/or side |
| `modifyPosition(ticket, { sl?, tp?, slUnits?, tpUnits?, adjustStops? }, { idempotencyKey? })` | `Order` (omitted = keep, `null` = remove). `adjustStops: true`: a level closer than the broker allows is placed at the closest allowed one |
| `modifyOrder(ticket, { price?, stopLimitPrice?, sl?, tp?, slUnits?, tpUnits?, expiration?, adjustStops? }, { idempotencyKey? })` | `Order` |
| `cancelOrder(ticket, { idempotencyKey? })` | `Order` |
| `getOrder(orderId)` | `Order` |
| `waitForOrder(orderId, { timeoutMs?, intervalMs? })` | `Order` once its outcome is known |
| `stream({ symbols?, candles?, deals?, onTick, onAccount, onPositions, onOrders, onStatus, onSubscribed, onRisk, onCandle, onDeal, onCopy, onEvent, onOpen, onError })` | `{ close(), closed }` |

`timeframe`: `M1 M2 M3 M4 M5 M6 M10 M12 M15 M20 M30 H1 H2 H3 H4 H6 H8 H12 D1 W1 MN1`, on MT4 accounts too.
`from` / `to` / `expiration` take a `Date` or an ISO string.
`type` defaults to `market`; `limit`, `stop` and `stop_limit` need `price`. Symbols use the usual names (`EURUSD`);
Zeta maps broker suffixes and returns the real name as `brokerSymbol`. `magic` is a decimal string
(64-bit).

Also on the client:

| Method | Returns |
|---|---|
| `zeta.balance()` | `Balance`: `balanceUsd` (prepaid credit), `low`, `perAccountHourUsd`, `awakeAccounts`, `hoursLeft`, `autoTopup`. Reading it never wakes an account |
| `zeta.usage({ from?, to? })` | Daily usage |
| `zeta.me()` | Who the key belongs to |
| `zeta.brokers()` | Every broker Zeta knows |

### Stops as a distance, stop-limit, close-by, close all

```ts
// Stop loss 50 pips from the entry price, take profit at 1% of the balance.
const order = await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01, sl: 50, slUnits: 'pips', tp: 1, tpUnits: 'balance_percent' });
console.log(order.sl, order.tp); // always prices

// Stop-limit (MT5): at 1.1000 a buy limit is placed at 1.0990.
await acc.placeOrder({ symbol: 'EURUSD', side: 'buy', volume: 0.01, type: 'stop_limit', price: 1.1, stopLimitPrice: 1.099 });

await acc.closePositionBy(buyTicket, sellTicket); // the smaller volume leaves both positions
const result = await acc.closeAllPositions({ symbol: 'EURUSD' }); // or { side: 'buy' }, or nothing for every position
console.log(result.closed, result.failed, result.data.map((o) => o.status));
```

- `slUnits` / `tpUnits`: `price` (default), `distance` (in price, for example 0.0050), `points`, `pips`,
  `money` (account currency) or `balance_percent`. The distance is measured from the entry price: the price a
  market order is sent at, a pending order's own price, a position's open price.
- MetaTrader 4 has no stop-limit orders: an MT4 account rejects with `ZetaError` `not_available_on_mt4`.
- `closeAllPositions` does not throw when one position cannot be closed: the others are still closed, and
  each record in `data` has its own `status` and `error`.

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
- Also sent again on no answer, `429` and `5xx`, because repeating them changes nothing: `sleep`, `wake`,
  `bulkWake`, `bulkSleep`, `setRisk`, `deleteRisk` and `setTrailingStop`. A `setTrailingStop` sent again
  starts from the current price.
- Never sent again: `accounts.create`, `accounts.bulkAdd`, `accounts.update`, `accounts.updateCredentials`,
  `accounts.delete`, `keys.create`, `keys.revoke`, `connectLinks.create`, `connectLinks.revoke`,
  `copy.create`, `copy.update`, `copy.delete`, `updateSettings`, `resetRisk` and `removeTrailingStop`.
  After a timeout, read the state before you send one of them again.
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
| 403 | `read_only_key` (a read-only key on a request that trades or changes accounts), `account_key` (a [key limited to accounts](#keys-for-your-own-customers) on anything but its own accounts' data and trading), `read_only_account` (trading on an account added with the investor password), `risk_limit_breached` (a new order while a `close_all` risk rule is breached), `live_trading_not_allowed`, `account_suspended`, `email_not_verified`, `free_hours_used` (`details.resetsAt`) |
| 404 | `not_found`, `position_not_found`, `order_not_found`, `symbol_not_found` |
| 409 | `account_exists` (`details.accountId`), `external_ref_exists`, `account_limit_reached`, `account_not_connected` (`details.status: "waking"` = it is waking up, poll until connected), `idempotency_key_reused`, `too_many_trailing_stops` (an account can have 200) |
| 422 | the broker rejected the trade (`message` has the reason, `order.retcode` the MT5 code) |
| 429 | `rate_limited` (6,000 requests a minute per API key, more for workspaces with over 200 accounts; retried for you), `too_many_streams`, `busy` / `too_many_requests` (a refused trade: send it again, which uses a new key) |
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

## Trailing stop

```ts
const acc = zeta.account(id);
await acc.setTrailingStop(ticket, { distance: 200 });                                 // 200 points behind the best price
await acc.setTrailingStop(ticket, { distance: 20, units: 'pips', activateAfter: 10 }); // start once 10 pips in profit
const ts = await acc.trailingStop(ticket);
console.log(ts.active, ts.bestPrice, ts.stopLoss, ts.moves, ts.lastError);
await acc.removeTrailingStop(ticket);
```

Zeta API moves the stop loss of the position to `distance` behind the best price it reaches (the
highest for a buy, the lowest for a sell) and never back, and it never loosens a tighter stop you
set yourself. The price is checked on every account update, about every 2 seconds, so you do not
keep a stream open. A move is sent only when the stop can move by at least `step` (default: a tenth
of the distance). Each move is an ordinary change of the stop loss, listed with the account's
orders as `modify_position` with `clientRef` `trailing_stop`. The stop loss itself is held by the
broker, so the position keeps its last stop when the account is not connected; the stop does not
move while the account is asleep. MT4 and MT5 alike.

The account must be connected to set one (`409 account_not_connected` otherwise) and stays
connected while it has one, and connected time is billed. A trailing stop ends when the position is
closed or with `removeTrailingStop`; setting it again replaces it and starts from the current
price. A `distance` closer than the broker allows for the symbol answers `400 validation_failed`.
A move the broker refuses shows in `lastError` and is tried again after 15 seconds, then after
longer waits (up to 10 minutes). An account can
have up to 200 (`409 too_many_trailing_stops`).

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

An account with a copy link also gets a `copy` event (`onCopy`) for every trade copied or skipped,
on the master's stream and on the follower's.

Live candles and deals are off unless you ask for them:

```ts
zeta.account(id).stream({
  symbols: ['EURUSD', 'XAUUSD'],
  candles: ['M1', 'H1'],                       // up to 3 timeframes; symbols times timeframes at most 20
  deals: true,
  onCandle: (c) => console.log(c.symbol, c.timeframe, c.time, c.close, c.complete),
  onDeal: (d) => console.log(d.ticket, d.symbol, d.entry, d.profit),
});
```

- `candle` (`LiveCandle`): `symbol, brokerSymbol, timeframe, time, open, high, low, close, tickVolume, spread,
  volume, complete`. The bar that is forming is sent when the stream opens and again when it changed, at most
  once a second per symbol and timeframe (`complete: false`). When the next bar has started, the finished
  bar is sent once more with `complete: true`, then the new one. A quiet market sends nothing. The bars are
  the broker's own, from the account's terminal; `time` is the bar's open time in UTC, as in `candles()`.
  Candles need symbols: without them the API answers `400 validation_failed`.
- `deal` (`Deal`): the same object as one item of `deals()`, for every deal made while the stream is open
  (opening, closing, balance operations), about a second or two after the trade. Deals made before the
  stream opened are not sent: read `deals()` for those.

## WebSocket

One connection for many accounts: the same live events, plus trading.

```ts
const ws = zeta.ws(); // Node 22+ / browsers. Node 18/20: zeta.ws({ WebSocket: (await import('ws')).default })

ws.on('tick', (t, accountId) => console.log(accountId, t.symbol, t.bid));
ws.on('positions', ({ data }, accountId) => console.log(accountId, data.length));
await ws.subscribe(accountId, ['EURUSD']);                 // again = replace the symbols
await ws.subscribe(otherId, ['XAUUSD'], { onTick: console.log }); // per-account handlers
await ws.subscribe(thirdId, ['EURUSD'], { candles: ['M1'], deals: true, onCandle: console.log, onDeal: console.log });

const order = await ws.placeOrder(accountId, { symbol: 'EURUSD', side: 'buy', volume: 0.01 });
await ws.closePosition(accountId, order.position!);
await ws.unsubscribe(accountId);
ws.close();
```

| Method | |
|---|---|
| `subscribe(accountId, symbols?, options?)` / `unsubscribe(accountId)` | live events. `options`: the handlers (`onTick` ... `onDeal`, `onCopy`), plus `candles` (timeframes) and `deals: true` as on the SSE stream |
| `placeOrder`, `closePosition`, `closePositionBy`, `modifyPosition`, `modifyOrder`, `cancelOrder` | same arguments as the REST handle, with `accountId` first; resolve with the `Order`, reject with `ZetaError`. `closeAllPositions` is REST only |
| `ping()`, `close()`, `connected` | |
| `on(event, fn)` → unsubscribe function; `off(event, fn)` | events: `tick`, `account`, `positions`, `orders`, `status`, `subscribed`, `risk`, `candle`, `deal`, `copy` (`(data, accountId)`), `open`, `close`, `error`, `reconnecting` |

- Auth: the `Authorization` header when you pass a `WebSocket` implementation (the `ws` package), otherwise
  `{ op: "auth" }` as the first message (browsers cannot set headers). Force either with `auth: 'header' | 'message'`.
- Answers are matched to requests by `id`. On a dropped connection the client reconnects with backoff,
  subscribes every account again and resends unanswered requests (trades with the same `idempotencyKey`,
  so nothing executes twice). A bad key (close code 4401) stops it for good.
- Options: `url`, `reconnect` (default true), `maxReconnectDelayMs`, `requestTimeoutMs` (60 s),
  `heartbeatMs` (25 s; an application ping, reconnects when the server goes silent).
- Server limits: 50 accounts per connection, or every account of your workspace up to 1,000; 500 messages per 10 s.

## MT4

Create with `platform: 'mt4'` (where the server enables it). Same API; `retcode` is the MT4 error code,
`deal` is `null`, a partial close or a close-by moves the rest of the position to a new ticket (`order.remainingVolume`),
MetaTrader 4 has no stop-limit orders, candles report `spread` and `volume` as 0, and custom order comments are not sent.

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
  `fetchLeverage`, `fetchTime`, `createOrder` (market, limit, stop = market with `triggerPrice`,
  stop-limit = limit with `triggerPrice`, MT5 accounts), `editOrder`, `cancelOrder`,
  `cancelAllOrders`, `fetchOpenOrders`, `fetchOrder`, `fetchClosedOrders`, `fetchCanceledOrders`,
  `fetchCanceledAndClosedOrders`, `fetchMyTrades`,
  `fetchPositions`, `fetchPosition`, `closePosition`, `closeAllPositions`, `fetchAccounts`.
  MetaTrader has no order book, no public trade list and no last-trade price, so those are not there
  (`exchange.has` says so) and a ticker carries `bid` and `ask`.
- **Errors** are CCXT errors (`InsufficientFunds`, `InvalidOrder`, `MarketClosed`, `BadSymbol`, ...).
- **Orders are safe to retry:** each one carries an idempotency key; pass your own as
  `params.idempotencyKey` and send an interrupted order again with the same key.
- **Not in CCXT, added here:** `addAccount(login, password, server, platform)`,
  `waitUntilConnected()`, `setPositionStops(ticket, stopLoss, takeProfit)`.
- **Finished orders** are listed by the time they ended. On an MT4 account a trade and its order are one
  record, so a filled order shows once its trade is closed. `editOrder` on a limit order first looks
  the order up, so a new limit price never moves the trigger of a stop-limit order; an order it cannot
  find within about three seconds raises `OrderNotFound` and nothing is changed.
- **Candles** come in all 21 MetaTrader timeframes (`1m 2m 3m 4m 5m 6m 10m 12m 15m 20m 30m 1h 2h 3h 4h
  6h 8h 12h 1d 1w 1M`), on MT4 accounts too.
- **Everything else is one line away the CCXT way:** trailing stops, close-by and the margin estimate
  have no unified CCXT call, so use the endpoint methods, for example
  `exchange.privateGetV1AccountsIdMargin({ id, symbol: 'EURUSD', side: 'buy', volume: 0.1 })` or
  `exchange.privatePutV1AccountsIdPositionsTicketTrailingStop({ ... })`, or `zeta.account(id)` of the
  native client in the same package.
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
