/**
 * MetaTrader 4 and 5 accounts behind the CCXT interface. Needs the `ccxt` package next to this one.
 *
 * ```ts
 * import { zeta } from 'zetaapi-sdk/ccxt';
 * const exchange = new zeta({ apiKey: 'zk_...', uid: '<Zeta account id>' });
 * await exchange.loadMarkets();
 * await exchange.fetchTicker('EUR/USD:USD');
 * await exchange.createOrder('EUR/USD:USD', 'market', 'buy', 0.01);
 * ```
 *
 * Every MetaTrader instrument is a margin contract without expiry, so markets are CCXT `swap`
 * markets: `EUR/USD:USD`, `XAU/USD:USD`, `US30/USD:USD`. The amount of an order is in lots and
 * `contractSize` is the size of one lot. The plain MetaTrader name (`EURUSD`) is the market id
 * and is accepted wherever a symbol is.
 *
 * The exchange code (`generated.ts`, `abstract.ts`) is written once in CCXT's own TypeScript;
 * `sdk/scripts/sync-ccxt.py` copies it here. Do not edit those two files.
 */
import ccxt, { AuthenticationError, NetworkError, RequestTimeout } from 'ccxt';
import type { Dict, Order } from 'ccxt';

import { SDK_VERSION } from '../http.js';
import Generated from './generated.js';

/** Leave a stop as it is (the default of `setPositionStops`). */
export const KEEP = 'keep' as const;
type Stop = number | null | typeof KEEP;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The CCXT exchange, plus three calls CCXT has no name for. */
export class zeta extends Generated {
  /** Names this package in the User-Agent; without it CCXT sends the one of a Chrome browser. */
  override describe(): any {
    return this.deepExtend(super.describe(), { userAgent: `zetaapi-js/${SDK_VERSION} (ccxt)` });
  }

  /** Add a MetaTrader account to Zeta and use it from now on. Then `waitUntilConnected()`. */
  async addAccount(login: number | string, password: string, server: string, platform: 'mt5' | 'mt4' = 'mt5', params: Dict = {}): Promise<Dict> {
    const account = (await this.privatePostV1Accounts({ login, password, server, platform, ...params })) as Dict;
    this.options['accountId'] = account['id'];
    return account;
  }

  /** Wait until the account is connected to its broker. */
  async waitUntilConnected(timeoutSeconds = 300, params: Dict = {}): Promise<Dict> {
    const id = await this.getAccountId(params);
    const end = Date.now() + timeoutSeconds * 1000;
    for (;;) {
      let account: Dict | undefined;
      try {
        account = (await this.privateGetV1AccountsId({ id })) as Dict;
      } catch (e) {
        if (!(e instanceof NetworkError)) throw e; // a dropped connection: ask again
      }
      const status = account?.['status'];
      if (status === 'connected') return account as Dict;
      if (status === 'auth_failed') throw new AuthenticationError(`${this.id} the broker refused the login: ${JSON.stringify(account)}`);
      if (Date.now() > end) throw new RequestTimeout(`${this.id} account is still ${String(status)} after ${timeoutSeconds} s`);
      await sleep(2000);
    }
  }

  /** Change the stop loss and take profit of an open position (`null` removes one). */
  async setPositionStops(ticket: number | string, stopLoss: Stop = KEEP, takeProfit: Stop = KEEP, params: Dict = {}): Promise<Order> {
    const { accountId: _accountId, ...query } = params;
    const request: Dict = { id: await this.getAccountId(params), ticket, ...query };
    if (stopLoss !== KEEP) request['sl'] = stopLoss;
    if (takeProfit !== KEEP) request['tp'] = takeProfit;
    return this.parseOrder((await this.privatePatchV1AccountsIdPositionsTicket(request)) as Dict);
  }
}

export { zeta as Zeta };

/**
 * Make `ccxt.zeta` exist, for programs that look an exchange up by name (`new ccxt[id]()`,
 * `ccxt.exchanges.includes(id)`), such as trading bots built on CCXT. Call it once at start-up.
 */
export function register(): void {
  const lib = ccxt as unknown as { exchanges: string[]; zeta?: unknown };
  lib.zeta = zeta;
  if (!lib.exchanges.includes('zeta')) lib.exchanges.push('zeta');
}
