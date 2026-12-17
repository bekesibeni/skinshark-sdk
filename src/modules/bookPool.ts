import { SkinsharkError } from '../errors.js';
import type { HttpClient, RequestOptions } from '../internal/http.js';
import type { PoolAccessResponse } from '../types/api.js';

/**
 * The few calls the pool reader makes. An ioredis client fits as is; any client with a raw
 * command call does. Replies may be RESP2 (flat arrays) or RESP3 (maps).
 */
export interface PoolRedisClient {
  call(command: string, ...args: (string | number)[]): Promise<unknown>;
  disconnect(): void;
}

/** ioredis: `import { Redis } from 'ioredis'` and pass `Redis`. */
export type PoolRedisConstructor = new (
  url: string,
  options: { enableReadyCheck: boolean; maxRetriesPerRequest: number | null; lazyConnect?: boolean },
) => PoolRedisClient;

export interface PoolSticker {
  name: string;
  marketHashName: string;
  /** Position on the item, from 0. */
  slot: number;
  /** Empty when the catalog has no icon for it. */
  iconUrl: string;
}

/** One pooled listing, joined from its item, its row and your price. */
export interface PoolListing {
  id: string;
  itemId: string;
  /** `itemId`, or `itemId:Phase_2` for a Doppler phase. */
  itemKey: string;
  phase: string | null;
  name: string | null;
  marketHashName: string | null;
  type: string | null;
  iconUrl: string | null;
  exterior: string | null;
  rarity: string | null;
  color: string | null;
  delivery: 'instant' | 'standard';
  /** USD decimal string, your fee included ("12.34"). */
  price: string;
  /** When the pool was last written (ISO), as of the read that set this listing. */
  updatedAt: string;
  appid: 730;
  status: 'available';
  tradable: true;
  wear?: string;
  paintSeed?: number;
  paintIndex?: number;
  stickers?: PoolSticker[];
  assetId?: string;
  previewToken?: string;
  revertRefundPercent?: number;
  /** SteamID64 of the account holding the item, where the source names it. */
  sellerSteamId?: string;
}

export interface SyncPoolHandlers {
  /** After every (re)load; `pool.listings` is a new Map each time. */
  onReady?: (pool: SyncedPool) => void;
  /** A listing entered the pool or changed (row or price). */
  onUpsert?: (listing: PoolListing) => void;
  onRemove?: (id: string, itemKey: string) => void;
  /** Read, connection and login failures. Only an entitlement refusal (401/403) is fatal. */
  onError?: (err: SkinsharkError | Error, fatal: boolean) => void;
}

export interface SyncPoolOptions {
  Redis: PoolRedisConstructor;
  /** Stream entries per read. Defaults to 1000. */
  batch?: number;
  /** How long one blocking read waits. Defaults to 5 s. */
  blockMs?: number;
  /** Backoff between failed attempts. Defaults: 1 s doubling to 60 s. */
  retry?: { baseDelayMs?: number; maxDelayMs?: number };
}

export interface SyncedPool {
  readonly listings: Map<string, PoolListing>;
  /** Settles after the first load: rejects only on a fatal error before it. */
  readonly ready: Promise<void>;
  close(): void;
}

interface StoredItem {
  itemId: string;
  phase: string | null;
  name: string | null;
  marketHashName: string | null;
  type: string | null;
  iconUrl: string | null;
  exterior: string | null;
  rarity: string | null;
  color: string | null;
}

interface StoredRow {
  id: string;
  delivery: 'instant' | 'standard';
  [k: string]: unknown;
}

const READY_POLL_MS = 2_000;
const CHECK_MS = 10_000;
const ITEM_BATCH = 200;
const SCAN_COUNT = 1_000;

/**
 * GET /market/pool: the caller's read-only login to the pool Redis. Rotating it needs a dashboard
 * session, so the SDK only reads it.
 */
export function poolAccess(http: HttpClient, opts?: RequestOptions): Promise<PoolAccessResponse> {
  return http.request<PoolAccessResponse>('GET', 'market/pool', { opts });
}

function pairs(reply: unknown): [string, string][] {
  if (reply == null) return [];
  if (Array.isArray(reply)) {
    const out: [string, string][] = [];
    for (let i = 0; i + 1 < reply.length; i += 2) out.push([String(reply[i]), String(reply[i + 1])]);
    return out;
  }
  if (reply instanceof Map) return [...reply].map(([k, v]) => [String(k), String(v)]);
  return Object.entries(reply as Record<string, unknown>).map(([k, v]) => [k, String(v)]);
}

type StreamEntry = [id: string, fields: [string, string][]];

function streamEntries(reply: unknown): StreamEntry[] {
  if (reply == null) return [];
  const groups: unknown[] = Array.isArray(reply)
    ? (reply as unknown[]).map((g) => (g as unknown[])[1])
    : Object.values(reply as Record<string, unknown>);
  const out: StreamEntry[] = [];
  for (const entries of groups) {
    for (const e of (entries ?? []) as unknown[]) {
      const [id, fields] = e as [string, unknown];
      out.push([String(id), pairs(fields)]);
    }
  }
  return out;
}

function compareIds(a: string, b: string): number {
  const [am = 0n, as = 0n] = a.split('-').map((x) => BigInt(x));
  const [bm = 0n, bs = 0n] = b.split('-').map((x) => BigInt(x));
  if (am !== bm) return am < bm ? -1 : 1;
  if (as !== bs) return as < bs ? -1 : 1;
  return 0;
}

const stamp = (t: string): string => new Date(Number(t) || Date.now()).toISOString();

function join(itemKey: string, item: StoredItem, rowJson: string, price: string, updatedAt: string): PoolListing {
  const row = JSON.parse(rowJson) as StoredRow;
  return { ...row, ...item, itemKey, price, updatedAt, appid: 730, status: 'available', tradable: true };
}

/**
 * A live copy of the pool from Redis: fetches the login, waits for your prices to be ready, loads
 * every item, then follows the stream. Reloads when the pool is refilled (`gen`), when the stream
 * was trimmed past where it read, and after a login change (NOPERM fetches the login again).
 */
export function syncPool(http: HttpClient, handlers: SyncPoolHandlers, opts: SyncPoolOptions): SyncedPool {
  const batch = opts.batch ?? 1_000;
  const blockMs = opts.blockMs ?? 5_000;
  const baseDelay = opts.retry?.baseDelayMs ?? 1_000;
  const maxDelay = opts.retry?.maxDelayMs ?? 60_000;

  let listings = new Map<string, PoolListing>();
  let items = new Map<string, StoredItem>();
  let closed = false;
  let cmd: PoolRedisClient | null = null;
  let reader: PoolRedisClient | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const { promise: ready, resolve, reject } = Promise.withResolvers<void>();
  ready.catch(() => {});

  const sleep = (ms: number) =>
    new Promise<void>((done) => {
      timer = setTimeout(() => {
        timer = null;
        done();
      }, ms);
    });

  const drop = () => {
    cmd?.disconnect();
    reader?.disconnect();
    cmd = null;
    reader = null;
  };

  const synced: SyncedPool = {
    get listings() {
      return listings;
    },
    ready,
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      drop();
    },
  };

  async function load(c: PoolRedisClient, keys: PoolAccessResponse['keys']): Promise<{ last: string; gen: string }> {
    const tail = streamEntries([[keys.stream, await c.call('XREVRANGE', keys.stream, '+', '-', 'COUNT', 1)]]);
    const last = tail[0]?.[0] ?? '0-0';
    const state = new Map(pairs(await c.call('HGETALL', keys.state)));
    const updatedAt = stamp(state.get('t') ?? '');
    const nextItems = new Map<string, StoredItem>();
    // Paged: one HGETALL of every item holds the pool Redis for over 100 ms.
    let cursor = '0';
    do {
      const [next, page] = (await c.call('HSCAN', keys.items, cursor, 'COUNT', SCAN_COUNT)) as [unknown, unknown];
      cursor = String(next);
      for (const [k, v] of pairs(page)) nextItems.set(k, JSON.parse(v) as StoredItem);
    } while (cursor !== '0');
    const next = new Map<string, PoolListing>();
    const all = [...nextItems];
    for (let i = 0; i < all.length; i += ITEM_BATCH) {
      const slice = all.slice(i, i + ITEM_BATCH);
      const read = await Promise.all(
        slice.flatMap(([ik]) => [c.call('HGETALL', keys.rows + ik), c.call('HGETALL', keys.prices + ik)]),
      );
      slice.forEach(([ik, item], j) => {
        const prices = new Map(pairs(read[j * 2 + 1]));
        for (const [id, rowJson] of pairs(read[j * 2])) {
          const price = prices.get(id);
          if (price !== undefined) next.set(id, join(ik, item, rowJson, price, updatedAt));
        }
      });
    }
    items = nextItems;
    listings = next;
    return { last, gen: state.get('gen') ?? '' };
  }

  async function readItem(c: PoolRedisClient, keys: PoolAccessResponse['keys'], ik: string): Promise<StoredItem | undefined> {
    const held = items.get(ik);
    if (held) return held;
    const raw = await c.call('HGET', keys.items, ik);
    if (raw == null) return undefined;
    const item = JSON.parse(String(raw)) as StoredItem;
    items.set(ik, item);
    return item;
  }

  // Returns when the pool must be loaded again.
  async function follow(
    c: PoolRedisClient,
    r: PoolRedisClient,
    keys: PoolAccessResponse['keys'],
    from: { last: string; gen: string },
  ): Promise<void> {
    let last = from.last;
    let checkedAt = Date.now();
    while (!closed) {
      const entries = streamEntries(
        await r.call('XREAD', 'COUNT', batch, 'BLOCK', blockMs, 'STREAMS', keys.stream, last),
      );
      const latest = new Map<string, { type: string; itemKey: string }>();
      for (const [id, fields] of entries) {
        last = id;
        const f = new Map(fields);
        const data = JSON.parse(f.get('data') ?? '{}') as { id?: string; itemKey?: string };
        if (!data.id || !data.itemKey) continue;
        latest.delete(data.id);
        latest.set(data.id, { type: f.get('type') ?? '', itemKey: data.itemKey });
      }
      if (latest.size > 0) {
        const updatedAt = stamp(String((await c.call('HGET', keys.state, 't')) ?? ''));
        const repriced = (id: string, e: { type: string; itemKey: string }): boolean =>
          e.type === 'price.update' && listings.get(id)?.itemKey === e.itemKey;
        // The whole batch is read at once: one round trip per batch, not per listing.
        const reads = await Promise.all(
          [...latest].map(async ([id, e]) => {
            if (e.type === 'item.remove') return null;
            const [price, rowJson] = await Promise.all([
              c.call('HGET', keys.prices + e.itemKey, id),
              repriced(id, e) ? null : c.call('HGET', keys.rows + e.itemKey, id),
            ]);
            const item = rowJson == null ? undefined : await readItem(c, keys, e.itemKey);
            return { price, rowJson, item };
          }),
        );
        let i = 0;
        for (const [id, e] of latest) {
          const read = reads[i++];
          if (e.type === 'item.remove') {
            if (listings.delete(id)) handlers.onRemove?.(id, e.itemKey);
            continue;
          }
          if (!read || read.price == null) continue;
          const held = listings.get(id);
          if (held && repriced(id, e)) {
            held.price = String(read.price);
            held.updatedAt = updatedAt;
            handlers.onUpsert?.(held);
            continue;
          }
          if (read.rowJson == null || !read.item) continue;
          const listing = join(e.itemKey, read.item, String(read.rowJson), String(read.price), updatedAt);
          listings.set(id, listing);
          handlers.onUpsert?.(listing);
        }
      }
      if (Date.now() - checkedAt < CHECK_MS) continue;
      checkedAt = Date.now();
      if (String((await c.call('HGET', keys.state, 'gen')) ?? '') !== from.gen) return;
      const info = new Map(pairs(await c.call('XINFO', 'STREAM', keys.stream)));
      const trimmed = info.get('max-deleted-entry-id');
      if (trimmed && last !== '0-0' && compareIds(trimmed, last) > 0) return;
    }
  }

  async function run(): Promise<void> {
    let attempt = 0;
    while (!closed) {
      try {
        const access = await poolAccess(http);
        drop();
        const options = { enableReadyCheck: false, maxRetriesPerRequest: null };
        const c = new opts.Redis(access.url, options);
        const r = new opts.Redis(access.url, options);
        cmd = c;
        reader = r;
        while (!closed && String((await c.call('HGET', access.keys.meta, 'ready')) ?? '') !== '1') {
          await sleep(READY_POLL_MS);
        }
        if (closed) return;
        for (;;) {
          const at = await load(c, access.keys);
          attempt = 0;
          handlers.onReady?.(synced);
          resolve();
          await follow(c, r, access.keys, at);
          if (closed) return;
        }
      } catch (err) {
        if (closed) return;
        const e = err as SkinsharkError | Error;
        const fatal = e instanceof SkinsharkError && (e.status === 401 || e.status === 403);
        handlers.onError?.(e, fatal);
        if (fatal) {
          closed = true;
          drop();
          reject(e);
          return;
        }
        // A NOPERM is a moved lane or a rotated password: the next login fetch fixes it.
        const wait = Math.min(maxDelay, baseDelay * 2 ** attempt);
        attempt++;
        await sleep(wait * (0.5 + Math.random() / 2));
      }
    }
  }

  void run();
  return synced;
}

