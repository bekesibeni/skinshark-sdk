import { Agent as HttpAgent } from 'node:http';
import { type AgentOptions, Agent as HttpsAgent } from 'node:https';
import got, {
  HTTPError,
  RequestError,
  TimeoutError,
  type Got,
  type Method,
  type OptionsOfTextResponseBody,
  type OptionsOfUnknownResponseBody,
  type Response,
  type RetryFunction,
} from 'got';
import { SkinsharkError } from '../errors.js';
import { META_SYMBOL, type ResponseMeta } from '../meta.js';
import type { Envelope } from '../types/api.js';
import type { ErrorKey } from '../types/errors.js';

export interface SkinsharkClientOptions {
  apiKey: string;
  webhookSecret?: string;
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  retries?: false | { max?: number; baseDelayMs?: number };
  debug?: boolean | DebugHook;
  /** Extra options for the connection pool, such as `lookup`, `ca` or `maxSockets`. */
  agent?: AgentOptions;
}

export type DebugEvent =
  | { type: 'request'; method: string; url: string; headers: Record<string, string> }
  | { type: 'response'; method: string; url: string; status: number; durationMs: number; requestId?: string }
  | { type: 'retry'; method: string; url: string; attempt: number; reason: string }
  | { type: 'error'; method: string; url: string; key: string; status: number; requestId?: string };

export type DebugHook = (event: DebugEvent) => void;

export interface RequestOptions {
  onBehalfOf?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: false | { max?: number; baseDelayMs?: number };
  headers?: Record<string, string>;
}

interface CallContext extends Record<string, unknown> {
  onBehalfOf?: string | undefined;
  idempotencyKey?: string | undefined;
  retryBaseDelayMs?: number | undefined;
  startedAt?: number | undefined;
  debug?: DebugHook | undefined;
}

export type QueryParams = Record<string, string | number | boolean | undefined> | object;

export interface RawFetchInit {
  query?: QueryParams | undefined;
  body?: unknown;
  /** Defaults to 'text'. */
  responseType?: 'text' | 'buffer' | undefined;
  /** Statuses returned rather than thrown — `[304]` for a conditional GET. */
  acceptStatus?: readonly number[] | undefined;
  opts?: RequestOptions | undefined;
}

export interface RawResponse<B extends string | Buffer = string> {
  status: number;
  headers: Record<string, string>;
  body: B;
}

export interface InternalRequestInit {
  query?: QueryParams | undefined;
  body?: unknown;
  opts?: RequestOptions | undefined;
}

const REDACTED = '<redacted>';
// Node's default agent drops an idle socket after 5 s, so a call after a quiet spell paid a new TLS
// handshake. Kept under the 400 s the edge holds an idle connection; fifo keeps several warm.
const KEEP_ALIVE = { keepAlive: true, maxFreeSockets: 8, scheduling: 'fifo', timeout: 300_000 } as const;

// got accepts undefined to clear an inherited delay; its types only admit a number.
const NO_TIMEOUT = { request: undefined } as unknown as { request: number };
// Replaced at build time by tsdown/vitest `define`. Stays in sync with package.json automatically.
declare const __SDK_VERSION__: string;
const SDK_VERSION = __SDK_VERSION__;

// Idempotent by HTTP semantics — safe to retry without an idempotency key.
const IDEMPOTENT_METHODS: Method[] = ['GET', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'];
// When the caller supplies an Idempotency-Key, retrying these is also safe.
const KEYED_RETRY_METHODS: Method[] = ['GET', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'POST', 'PATCH'];

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = k.toLowerCase() === 'api-key' ? REDACTED : v;
  }
  return out;
}

function parseRetryAfter(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function pickRateLimit(headers: Record<string, string | string[] | undefined>): ResponseMeta['rateLimit'] {
  const limit = headers['x-ratelimit-limit'];
  const remaining = headers['x-ratelimit-remaining'];
  const reset = headers['x-ratelimit-reset'];
  if (!limit && !remaining && !reset) return undefined;
  const out: NonNullable<ResponseMeta['rateLimit']> = {};
  if (typeof limit === 'string') out.limit = Number(limit);
  if (typeof remaining === 'string') out.remaining = Number(remaining);
  if (typeof reset === 'string') {
    // @fastify/rate-limit emits seconds-until-reset (relative), not Unix epoch.
    const s = Number(reset);
    if (Number.isFinite(s)) out.resetAt = new Date(Date.now() + s * 1000);
  }
  return out;
}

function buildSearchParams(query: QueryParams | undefined): Record<string, string> | undefined {
  if (!query) return undefined;
  let out: Record<string, string> | undefined;
  for (const k in query as Record<string, unknown>) {
    const v = (query as Record<string, unknown>)[k];
    if (v === undefined || v === null || v === '') continue;
    (out ??= {})[k] = String(v);
  }
  return out;
}

function flattenHeaders(raw: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k in raw) {
    const v = raw[k];
    out[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
  }
  return out;
}

export function makeResponseMeta(
  requestId: string,
  status: number,
  rawHeaders: Record<string, string | string[] | undefined>,
): ResponseMeta {
  const meta: ResponseMeta = {
    requestId,
    status,
    // Headers are computed on first access and cached. Most consumers never
    // read them, so the eager Object.fromEntries was wasted work.
    get headers(): Record<string, string> {
      const out = flattenHeaders(rawHeaders);
      Object.defineProperty(this, 'headers', { value: out, writable: false, configurable: false });
      return out;
    },
  } as ResponseMeta;
  const rl = pickRateLimit(rawHeaders);
  if (rl) meta.rateLimit = rl;
  return meta;
}

// Everything on an error envelope besides code/key/message is per-error detail the caller may
// act on, e.g. `listingIds` on LISTING_NOT_FOUND.
function errorMeta(errInfo: Envelope<unknown>['error']): Record<string, unknown> | undefined {
  if (!errInfo) return undefined;
  const { code: _code, key: _key, message: _message, ...rest } = errInfo;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

export function attachMeta<T>(value: T, meta: ResponseMeta): T {
  if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
    Object.defineProperty(value as object, META_SYMBOL, {
      value: meta,
      enumerable: false,
      writable: false,
      configurable: true,
    });
  }
  return value;
}

export class HttpClient {
  readonly client: Got;
  readonly defaults: Pick<RequestOptions, 'onBehalfOf'>;
  /** Without the trailing slash, e.g. `https://api.skinshark.gg`. */
  readonly baseUrl: string;
  private readonly debug: DebugHook | undefined;
  private readonly calculateDelay: RetryFunction;

  constructor(opts: SkinsharkClientOptions, defaults: Pick<RequestOptions, 'onBehalfOf'> = {}) {
    this.defaults = defaults;
    this.baseUrl = (opts.baseUrl ?? 'https://api.skinshark.gg').replace(/\/+$/, '');
    const baseUrl = this.baseUrl + '/';
    const ua = opts.userAgent ?? `@skinshark/sdk/${SDK_VERSION} (+https://skinshark.gg)`;
    const apiKey = opts.apiKey;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const retryCfg = opts.retries === false ? false : opts.retries ?? {};
    const debug = typeof opts.debug === 'function' ? opts.debug
      : opts.debug === true ? ((e: DebugEvent) => console.debug('[skinshark]', e))
      : undefined;
    this.debug = debug;
    const defaultBaseDelayMs = retryCfg === false ? 200 : retryCfg.baseDelayMs ?? 200;
    this.calculateDelay = ({ attemptCount, retryOptions, error, computedValue }) => {
      if (attemptCount > (retryOptions.limit ?? 3)) return 0;
      // Floor at 1ms — got treats 0 as "stop retrying".
      const retryAfter = parseRetryAfter(error.response?.headers['retry-after'] as string | undefined);
      if (retryAfter !== undefined) return Math.max(1, Math.min(retryAfter, 60_000));
      const ctx = (error.options?.context ?? {}) as CallContext;
      const base = ctx.retryBaseDelayMs ?? defaultBaseDelayMs;
      const exp = base * 2 ** (attemptCount - 1);
      const jitter = Math.random() * base;
      return Math.max(1, Math.min(exp + jitter, computedValue));
    };

    const agentOptions = { ...KEEP_ALIVE, ...opts.agent };
    this.client = got.extend({
      prefixUrl: baseUrl,
      responseType: 'json',
      throwHttpErrors: true,
      agent: { http: new HttpAgent(agentOptions), https: new HttpsAgent(agentOptions) },
      // 0 disables the timeout.
      timeout: timeoutMs > 0 ? { request: timeoutMs } : NO_TIMEOUT,
      retry:
        retryCfg === false
          ? { limit: 0 }
          : {
              limit: retryCfg.max ?? 3,
              statusCodes: [408, 429, 500, 502, 503, 504],
              // Default to HTTP-idempotent methods only. Per-request retry
              // expands to POST/PATCH when an Idempotency-Key is present.
              methods: IDEMPOTENT_METHODS,
              backoffLimit: 8000,
              calculateDelay: this.calculateDelay,
            },
      hooks: {
        beforeRequest: [
          (options) => {
            const ctx = (options.context ?? {}) as CallContext;
            ctx.startedAt = Date.now();
            options.context = ctx;
            options.headers['api-key'] = apiKey;
            options.headers['user-agent'] = ua;
            // Raw fetches declare their own Accept; typed calls never set one.
            options.headers['accept'] ??= 'application/json';
            if (ctx.onBehalfOf) options.headers['On-Behalf-Of'] = ctx.onBehalfOf;
            if (ctx.idempotencyKey) options.headers['Idempotency-Key'] = ctx.idempotencyKey;
            if (debug) {
              debug({
                type: 'request',
                method: String(options.method),
                url: String(options.url),
                headers: redactHeaders(options.headers as Record<string, string>),
              });
            }
          },
        ],
        beforeRetry: [
          (error, retryCount) => {
            if (debug) {
              debug({
                type: 'retry',
                method: String(error.options?.method ?? ''),
                url: String(error.options?.url ?? ''),
                attempt: retryCount ?? 0,
                reason: error.code ?? error.name,
              });
            }
          },
        ],
        afterResponse: [
          (response) => {
            const ctx = (response.request.options.context ?? {}) as CallContext;
            if (debug) {
              const env = response.body as Envelope<unknown> | undefined;
              debug({
                type: 'response',
                method: String(response.request.options.method),
                url: String(response.request.options.url),
                status: response.statusCode,
                durationMs: ctx.startedAt ? Date.now() - ctx.startedAt : 0,
                ...(env?.requestId !== undefined ? { requestId: env.requestId } : {}),
              });
            }
            return response;
          },
        ],
      },
    });
  }

  /**
   * Returns a thin proxy that injects default `onBehalfOf` (and any other
   * future defaults) into every request. Caller-supplied options still
   * override per call. Used by `sdk.as(id)` to bind a sub-user once.
   */
  withDefaults(defaults: Pick<RequestOptions, 'onBehalfOf'>): HttpClient {
    const proxy = Object.create(this) as HttpClient;
    Object.defineProperty(proxy, 'defaults', {
      value: { ...this.defaults, ...defaults },
      writable: false,
      configurable: false,
    });
    return proxy;
  }

  private buildOptions(
    method: Method,
    mergedOpts: RequestOptions,
    init: { query?: QueryParams | undefined; body?: unknown },
  ): OptionsOfUnknownResponseBody {
    const searchParams = buildSearchParams(init.query);
    const ctx: CallContext = {
      onBehalfOf: mergedOpts.onBehalfOf,
      idempotencyKey: mergedOpts.idempotencyKey,
      retryBaseDelayMs: mergedOpts.retries ? mergedOpts.retries.baseDelayMs : undefined,
      debug: this.debug,
    };

    const options: OptionsOfUnknownResponseBody = {
      method,
      context: ctx,
      ...(searchParams ? { searchParams } : {}),
      ...(init.body !== undefined ? { json: init.body as Record<string, unknown> } : {}),
      ...(mergedOpts.signal ? { signal: mergedOpts.signal } : {}),
      ...(mergedOpts.timeoutMs !== undefined
        ? { timeout: mergedOpts.timeoutMs > 0 ? { request: mergedOpts.timeoutMs } : NO_TIMEOUT }
        : {}),
      ...(mergedOpts.headers ? { headers: mergedOpts.headers } : {}),
    };

    if (mergedOpts.retries === false) {
      options.retry = { limit: 0 };
    } else if (mergedOpts.retries) {
      // calculateDelay too: a client built with `retries: false` has none to inherit.
      options.retry = {
        limit: mergedOpts.retries.max ?? 3,
        calculateDelay: this.calculateDelay,
        ...(mergedOpts.idempotencyKey ? { methods: KEYED_RETRY_METHODS } : {}),
      };
    } else if (mergedOpts.idempotencyKey) {
      // Default retry config is in effect. Expand methods to include POST/PATCH
      // since the idempotency key makes a retry safe.
      options.retry = { methods: KEYED_RETRY_METHODS };
    }
    return options;
  }

  /**
   * The envelope-free path: status, headers and the body as sent, for routes that never emit
   * `{ success, data }` — artifact exports, NDJSON, anything that hijacks the reply. A 3xx is a
   * result rather than a failure here, so a conditional GET can act on its own 304.
   */
  async fetchRaw<B extends string | Buffer = string>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
    path: string,
    init: RawFetchInit = {},
  ): Promise<RawResponse<B>> {
    const mergedOpts: RequestOptions = { ...this.defaults, ...(init.opts ?? {}) };
    // StrictOptions omits responseType on purpose - got only surfaces it through the per-shape
    // option types, and this is the one call that picks a shape other than JSON.
    const requestOptions = {
      ...this.buildOptions(method, mergedOpts, init),
      responseType: init.responseType ?? 'text',
    } as OptionsOfTextResponseBody;

    let response: Response<unknown>;
    try {
      response = (await this.client(path.replace(/^\/+/, ''), requestOptions)) as Response<unknown>;
    } catch (e) {
      if (e instanceof HTTPError && init.acceptStatus?.includes(e.response.statusCode)) {
        response = e.response;
      } else {
        throw mapError(e, method, path, this.debug);
      }
    }

    return {
      status: response.statusCode,
      headers: flattenHeaders(response.headers),
      body: response.body as B,
    };
  }

  async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
    path: string,
    init: InternalRequestInit = {},
  ): Promise<T> {
    const requestOptions = this.buildOptions(method, { ...this.defaults, ...(init.opts ?? {}) }, init);

    try {
      // Strip leading slash since got's prefixUrl expects relative paths.
      const relativePath = path.replace(/^\/+/, '');
      const response = await this.client(relativePath, requestOptions);
      const envelope = response.body as unknown as Envelope<T> | undefined;
      const requestId = envelope?.requestId ?? '';

      if (!envelope || envelope.success !== true) {
        const errInfo = envelope?.error;
        throw new SkinsharkError({
          code: errInfo?.code ?? 0,
          key: (errInfo?.key as ErrorKey | undefined) ?? 'SDK_INVALID_RESPONSE',
          message: errInfo?.message ?? 'Server returned an unsuccessful envelope',
          status: response.statusCode,
          requestId,
          meta: errorMeta(errInfo),
        });
      }

      const data = envelope.data;
      if (data === undefined || data === null) return data as T;
      return attachMeta(data, makeResponseMeta(requestId, response.statusCode, response.headers));
    } catch (e) {
      throw mapError(e, method, path, this.debug);
    }
  }
}

// A raw fetch reads the body as text or bytes, so an error envelope arrives unparsed - the key
// and code are still in there, and they are what callers branch on.
function envelopeOf(body: unknown): Envelope<unknown> | undefined {
  const text = typeof body === "string" ? body : Buffer.isBuffer(body) ? body.toString("utf8") : null;
  if (text === null) return body as Envelope<unknown> | undefined;
  try {
    return JSON.parse(text) as Envelope<unknown>;
  } catch {
    return undefined;
  }
}

function mapError(
  e: unknown,
  method: string,
  path: string,
  debug: DebugHook | undefined,
): unknown {
  if (e instanceof SkinsharkError) {
    if (debug) {
      debug({
        type: 'error', method, url: path,
        key: e.key, status: e.status,
        ...(e.requestId !== undefined ? { requestId: e.requestId } : {}),
      });
    }
    return e;
  }

  if (e instanceof HTTPError) {
    const body = envelopeOf(e.response.body);
    const status = e.response.statusCode;
    const errInfo = body?.error;
    const requestId = body?.requestId;
    const retryAfter = parseRetryAfter(e.response.headers['retry-after'] as string | undefined);
    const wrapped = new SkinsharkError({
      code: errInfo?.code ?? 0,
      key: (errInfo?.key as ErrorKey | undefined) ?? (status === 429 ? 'RATE_LIMITED' : 'SDK_INVALID_RESPONSE'),
      message: errInfo?.message ?? `HTTP ${status}`,
      status,
      requestId,
      retryAfterMs: retryAfter,
      meta: errorMeta(errInfo),
      cause: e,
    });
    if (debug) {
      debug({
        type: 'error', method, url: path,
        key: wrapped.key, status: wrapped.status,
        ...(wrapped.requestId !== undefined ? { requestId: wrapped.requestId } : {}),
      });
    }
    return wrapped;
  }

  if (e instanceof TimeoutError) {
    return new SkinsharkError({
      code: 0,
      key: 'SDK_TIMEOUT',
      message: 'Request timed out',
      cause: e,
    });
  }

  if (e instanceof RequestError) {
    const aborted = e.code === 'ERR_CANCELED' || (e.cause as Error | undefined)?.name === 'AbortError';
    return new SkinsharkError({
      code: 0,
      key: aborted ? 'SDK_ABORTED' : 'SDK_NETWORK',
      message: e.message,
      cause: e,
    });
  }

  return e;
}
