import { ZetaError, errorFromResponse } from './errors.js';
import { backoff, isNode, sleep } from './util.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const SDK_VERSION = '0.1.10';
export const DEFAULT_BASE_URL = 'https://zetaapi.cloud';

export interface HttpConfig {
  apiKey: string;
  baseUrl: string;
  fetch: FetchLike;
  maxRetries: number;
  timeoutMs: number;
  retryBaseMs: number;
  retryMaxMs: number;
}

/**
 * - `safe`: a read (GET); retried on no answer, 429 and 5xx.
 * - `idempotent`: a trade carrying an Idempotency-Key; retried with the SAME key on no answer,
 *   429 and 5xx, unless the answer is a recorded outcome (`details.order`), which a retry
 *   would only replay.
 * - `never`: anything else (creating an account, changing credentials, deleting).
 */
export type RetryMode = 'safe' | 'idempotent' | 'never';

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  idempotencyKey?: string;
  retry: RetryMode;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface HttpResponse<T> {
  status: number;
  data: T;
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

export class HttpClient {
  constructor(readonly config: HttpConfig) {}

  url(path: string): string {
    return this.config.baseUrl.replace(/\/+$/, '') + path;
  }

  headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { Authorization: `Bearer ${this.config.apiKey}`, Accept: 'application/json', ...extra };
    if (isNode()) h['User-Agent'] = `zeta-sdk-js/${SDK_VERSION}`;
    return h;
  }

  async request<T>(req: HttpRequest): Promise<HttpResponse<T>> {
    const { maxRetries, retryBaseMs, retryMaxMs } = this.config;
    for (let attempt = 0; ; attempt++) {
      let err: ZetaError;
      let retryAfterMs: number | undefined;
      try {
        return await this.once<T>(req);
      } catch (e) {
        if (!(e instanceof ZetaError)) throw e;
        err = e;
        retryAfterMs = (e as ZetaError & { retryAfterMs?: number }).retryAfterMs;
      }
      if (attempt >= maxRetries || !shouldRetry(req.retry, err)) throw withKey(err, req.idempotencyKey);
      const wait = Math.min(retryMaxMs, Math.max(retryAfterMs ?? 0, backoff(attempt, retryBaseMs, retryMaxMs)));
      try {
        await sleep(wait, req.signal);
      } catch {
        throw withKey(new ZetaError({ status: 0, code: 'aborted', message: 'Request aborted' }), req.idempotencyKey);
      }
    }
  }

  private async once<T>(req: HttpRequest): Promise<HttpResponse<T>> {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, req.timeoutMs ?? this.config.timeoutMs);
    const onAbort = () => ctl.abort();
    if (req.signal?.aborted) ctl.abort();
    req.signal?.addEventListener('abort', onAbort, { once: true });

    const extra: Record<string, string> = {};
    if (req.body !== undefined) extra['Content-Type'] = 'application/json';
    if (req.idempotencyKey) extra['Idempotency-Key'] = req.idempotencyKey;

    let res: Response;
    let text: string;
    try {
      res = await this.config.fetch(this.url(req.path), {
        method: req.method,
        headers: this.headers(extra),
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        signal: ctl.signal,
      });
      text = await res.text();
    } catch (e) {
      if (req.signal?.aborted) throw new ZetaError({ status: 0, code: 'aborted', message: 'Request aborted', cause: e });
      if (timedOut) throw new ZetaError({ status: 0, code: 'timeout', message: 'No answer before the timeout', cause: e });
      throw new ZetaError({ status: 0, code: 'network_error', message: e instanceof Error ? e.message : String(e), cause: e });
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    }

    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    if (res.status >= 200 && res.status < 300) {
      if (text && body === undefined) {
        throw new ZetaError({ status: res.status, code: 'invalid_response', message: 'The answer was not JSON' });
      }
      return { status: res.status, data: body as T };
    }
    const err = errorFromResponse(res.status, body, res.headers.get('x-request-id'));
    const ra = res.headers.get('retry-after');
    if (ra && /^\d+(\.\d+)?$/.test(ra)) (err as ZetaError & { retryAfterMs?: number }).retryAfterMs = Number(ra) * 1000;
    throw err;
  }
}

export function shouldRetry(mode: RetryMode, err: ZetaError): boolean {
  if (mode === 'never') return false;
  if (err.code === 'aborted' || err.code === 'invalid_response') return false;
  const transient = err.status === 0 || RETRY_STATUS.has(err.status);
  if (!transient) return false;
  // A recorded trade outcome (e.g. a "busy" rejection) is replayed for the same key: retrying cannot change it.
  if (mode === 'idempotent' && err.order) return false;
  return true;
}

function withKey(err: ZetaError, key: string | undefined): ZetaError {
  if (!key || err.idempotencyKey) return err;
  return new ZetaError({
    status: err.status, code: err.code, message: err.message, requestId: err.requestId,
    details: { ...(err.details ?? {}), idempotencyKey: key }, cause: (err as { cause?: unknown }).cause,
  });
}
