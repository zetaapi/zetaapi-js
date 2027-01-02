// GENERATED from ts/src/zeta.ts in the CCXT fork by sdk/scripts/sync-ccxt.py. Do not edit: change the TypeScript and run the script.
// @ts-nocheck
import type { Dict } from 'ccxt';
type List = any[];
import { Exchange as _Exchange } from 'ccxt';

abstract class Exchange extends _Exchange {
    publicGetV1Brokers (params = {}): Promise<Dict | List> {
        return this.request ('v1/brokers', [ 'public' ], 'GET', params, {});
    }

    publicGetV1OpenapiJson (params = {}): Promise<Dict | List> {
        return this.request ('v1/openapi.json', [ 'public' ], 'GET', params, {});
    }

    privateGetV1Me (params = {}): Promise<Dict | List> {
        return this.request ('v1/me', [ 'private' ], 'GET', params, {});
    }

    privateGetV1Accounts (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsId (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdInfo (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/info', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdPositions (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdOrders (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/orders', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdOrdersOrderId (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/orders/{orderId}', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdQuotes (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/quotes', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdCandles (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/candles', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdSymbols (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/symbols', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdHistoryDeals (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/history/deals', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdHistoryOrders (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/history/orders', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdStats (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/stats', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdMargin (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/margin', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdServerTime (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/server-time', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdTicks (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/ticks', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdTrailingStops (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/trailing-stops', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdPositionsTicketTrailingStop (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions/{ticket}/trailing-stop', [ 'private' ], 'GET', params, {});
    }

    privateGetV1AccountsIdRisk (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/risk', [ 'private' ], 'GET', params, {});
    }

    privateGetV1Balance (params = {}): Promise<Dict | List> {
        return this.request ('v1/balance', [ 'private' ], 'GET', params, {});
    }

    privateGetV1Usage (params = {}): Promise<Dict | List> {
        return this.request ('v1/usage', [ 'private' ], 'GET', params, {});
    }

    privatePostV1Accounts (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts', [ 'private' ], 'POST', params, {});
    }

    privatePostV1AccountsIdOrders (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/orders', [ 'private' ], 'POST', params, {});
    }

    privatePostV1AccountsIdPositionsClose (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions/close', [ 'private' ], 'POST', params, {});
    }

    privatePostV1AccountsIdPositionsTicketClose (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions/{ticket}/close', [ 'private' ], 'POST', params, {});
    }

    privatePostV1AccountsIdPositionsTicketCloseBy (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions/{ticket}/close-by', [ 'private' ], 'POST', params, {});
    }

    privatePostV1AccountsIdSleep (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/sleep', [ 'private' ], 'POST', params, {});
    }

    privatePostV1AccountsIdWake (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/wake', [ 'private' ], 'POST', params, {});
    }

    privatePostV1AccountsIdRiskReset (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/risk/reset', [ 'private' ], 'POST', params, {});
    }

    privatePutV1AccountsIdPositionsTicketTrailingStop (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions/{ticket}/trailing-stop', [ 'private' ], 'PUT', params, {});
    }

    privatePutV1AccountsIdRisk (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/risk', [ 'private' ], 'PUT', params, {});
    }

    privatePatchV1AccountsIdPositionsTicket (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions/{ticket}', [ 'private' ], 'PATCH', params, {});
    }

    privatePatchV1AccountsIdOrdersTicket (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/orders/{ticket}', [ 'private' ], 'PATCH', params, {});
    }

    privatePatchV1AccountsIdCredentials (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/credentials', [ 'private' ], 'PATCH', params, {});
    }

    privateDeleteV1AccountsId (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}', [ 'private' ], 'DELETE', params, {});
    }

    privateDeleteV1AccountsIdOrdersTicket (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/orders/{ticket}', [ 'private' ], 'DELETE', params, {});
    }

    privateDeleteV1AccountsIdPositionsTicketTrailingStop (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/positions/{ticket}/trailing-stop', [ 'private' ], 'DELETE', params, {});
    }

    privateDeleteV1AccountsIdRisk (params = {}): Promise<Dict | List> {
        return this.request ('v1/accounts/{id}/risk', [ 'private' ], 'DELETE', params, {});
    }
}

export default Exchange;
