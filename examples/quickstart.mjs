// Zero to first trade: add a demo account, wait for it, read it, stream EURUSD, buy 0.01 lot, close it, clean up.
//
//   npm install zetaapi-sdk
//   ZETA_API_KEY=zk_... MT_LOGIN=12345678 MT_PASSWORD=... MT_SERVER=MetaQuotes-Demo node quickstart.mjs
//
// Optional: MT_PLATFORM=mt4 for an MT4 account, SYMBOL=BTCUSD at weekends (forex is closed), KEEP=1 to keep the account.
import { Zeta, ZetaError } from 'zetaapi-sdk';

const env = (name, fallback) => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Set ${name} (see the comment at the top of this file)`);
  return v;
};
const symbol = env('SYMBOL', 'EURUSD');
const zeta = new Zeta({ apiKey: env('ZETA_API_KEY') });
const t0 = Date.now();
const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

const login = Number(env('MT_LOGIN', process.env.MT5_LOGIN));
const password = env('MT_PASSWORD', process.env.MT5_PASSWORD);
const server = env('MT_SERVER', process.env.MT5_SERVER ?? 'MetaQuotes-Demo');

// 1. Add the account, or reuse it (with the password and server given now) if this login was added before.
let id;
try {
  ({ id } = await zeta.accounts.create({ login, password, server, platform: process.env.MT_PLATFORM }));
} catch (err) {
  if (!(err instanceof ZetaError && err.code === 'account_exists')) throw err;
  id = String(err.details?.accountId);
  console.log('this login is already added, reusing', id);
  // A login that failed before gets the password and server given now (this restarts its terminal).
  const { status } = await zeta.accounts.get(id);
  if (status === 'auth_failed' || status === 'stopped') await zeta.accounts.updateCredentials(id, { password, server });
}

// 2. Wait until connected (throws auth_failed, account_stopped or timeout).
try {
  await zeta.accounts.waitUntilConnected(id, { onStatus: (a) => console.log(elapsed(), 'status:', a.status, a.statusReason ?? '') });
} catch (err) {
  if (!(err instanceof ZetaError)) throw err;
  const reason = err.details?.account?.statusReason ?? '';
  console.error(`\n${err.code}: ${err.message} ${reason}`);
  if (err.code === 'auth_failed') console.error('Check MT_LOGIN, MT_PASSWORD and MT_SERVER (exactly as the broker wrote it), then run again.');
  if (err.code === 'account_stopped') console.error('See https://zetaapi.cloud/docs/accounts for what this status means.');
  process.exit(1);
}
console.log(elapsed(), 'connected');
const acc = zeta.account(id);

// 3. Read the account and a price, and stream live events while we trade.
const { data: info } = await acc.info();
console.log('balance', info.balance, info.currency, 'equity', info.equity, 'demo', info.isDemo);
console.log('quote', await acc.quotes([symbol]));
const stream = acc.stream({
  symbols: [symbol],
  onTick: (t) => console.log('tick', t.symbol, t.bid, t.ask),
  onPositions: ({ data }) => console.log('positions now', data.length),
});

// 4. Buy 0.01 lot. The SDK sends an Idempotency-Key, so its retries never trade twice.
const order = await acc.placeOrder({ symbol, side: 'buy', volume: 0.01 });
console.log(elapsed(), 'order', order.status, 'position', order.position, 'at', order.fillPrice);
if (order.status === 'sent' || order.status === 'unknown') await acc.waitForOrder(order.id);

// 5. Close it a few seconds later, then clean up.
await new Promise((r) => setTimeout(r, 3000));
if (order.position) {
  const close = await acc.closePosition(order.position);
  console.log(elapsed(), 'closed', close.status, 'at', close.fillPrice);
}
stream.close();
if (!process.env.KEEP) {
  await zeta.accounts.delete(id); // frees the cloud terminal; positions would stay open at the broker
  console.log('account removed');
}
