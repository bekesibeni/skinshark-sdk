import { afterEach, describe, expect, it, vi } from 'vitest';
import nock from 'nock';
import { Skinshark, type PoolRedisConstructor, type SyncedPool } from '../../src/index.js';

const BASE = 'https://api.skinshark.gg';
const API_KEY = 'sk_test_pool';
const ITEM = 'a3f09c1d5e7b2468';
const L1 = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001';
const L2 = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002';
const KEYS = {
  items: 'pool:items',
  rows: 'pool:rows:full:',
  prices: 'pool:l:lane:p:',
  stream: 'pool:stream',
  state: 'pool:state',
  meta: 'pool:l:lane:meta',
};

const hashes = new Map<string, Map<string, string>>();
let stream: [string, string[]][] = [];
let seq = 0;
const urls: string[] = [];

function hset(key: string, field: string, value: string) {
  const h = hashes.get(key) ?? new Map<string, string>();
  h.set(field, value);
  hashes.set(key, h);
}

function event(type: string, id: string) {
  stream.push([`${++seq}-0`, ['type', type, 'data', JSON.stringify({ id, itemKey: ITEM })]]);
}

class FakeRedis {
  constructor(url: string) {
    urls.push(url);
  }

  async call(command: string, ...args: (string | number)[]): Promise<unknown> {
    const a = args.map(String);
    switch (command) {
      case 'HGET':
        return hashes.get(a[0] as string)?.get(a[1] as string) ?? null;
      case 'HGETALL':
        if (a[0] === KEYS.items) throw new Error('HGETALL of every item');
        return [...(hashes.get(a[0] as string) ?? new Map())].flat();
      case 'HSCAN': {
        const all = [...(hashes.get(a[0] as string) ?? new Map())];
        const at = Number(a[1]);
        const next = at + 1 < all.length ? String(at + 1) : '0';
        return [next, (all[at] ?? []).flat()];
      }
      case 'XREVRANGE':
        return stream.slice(-1).map(([id, f]) => [id, f]);
      case 'XINFO':
        return ['length', stream.length, 'max-deleted-entry-id', '0-0'];
      case 'XREAD': {
        const after = a[a.length - 1] as string;
        const pending = stream.filter(([id]) => Number(id.split('-')[0]) > Number(after.split('-')[0]));
        if (pending.length === 0) {
          await new Promise((r) => setTimeout(r, 5));
          return null;
        }
        return [[KEYS.stream, pending]];
      }
      default:
        throw new Error(`unexpected ${command}`);
    }
  }

  disconnect() {}
}

const Redis = FakeRedis as unknown as PoolRedisConstructor;

function seed() {
  hashes.clear();
  stream = [];
  seq = 0;
  urls.length = 0;
  hset(KEYS.meta, 'ready', '1');
  hset(KEYS.state, 't', '1761746400000');
  hset(KEYS.state, 'gen', '1');
  hset(
    KEYS.items,
    ITEM,
    JSON.stringify({
      itemId: ITEM,
      phase: null,
      name: 'AK-47 | Redline (Field-Tested)',
      marketHashName: 'AK-47 | Redline (Field-Tested)',
      type: 'Rifle',
      iconUrl: null,
      exterior: 'Field-Tested',
      rarity: 'Classified',
      color: '#d32ce6',
    }),
  );
  hset(KEYS.rows + ITEM, L1, JSON.stringify({ id: L1, delivery: 'instant', wear: '0.152', paintSeed: 77 }));
  hset(KEYS.prices + ITEM, L1, '12.10');
  event('item.add', L1);
}

function access() {
  nock(BASE)
    .get('/market/pool')
    .reply(200, {
      requestId: 'p1',
      success: true,
      data: {
        url: 'rediss://m_x:pw@pool.skinshark.gg:6390',
        host: 'pool.skinshark.gg',
        port: 6390,
        tls: true,
        username: 'm_x',
        password: 'pw',
        level: 'full',
        depth: 100,
        instantMin: 30,
        keys: KEYS,
      },
    });
}

let pool: SyncedPool | null = null;

afterEach(() => {
  pool?.close();
  pool = null;
  nock.cleanAll();
});

describe('market.syncPool', () => {
  it('loads every listing joined with its item and price, then follows the stream', async () => {
    seed();
    access();
    const sdk = new Skinshark({ apiKey: API_KEY, retries: false });
    const removed: string[] = [];
    pool = sdk.market.syncPool({ onRemove: (id) => removed.push(id) }, { Redis, blockMs: 5 });
    await pool.ready;

    expect(urls).toEqual(['rediss://m_x:pw@pool.skinshark.gg:6390', 'rediss://m_x:pw@pool.skinshark.gg:6390']);
    expect(pool.listings.get(L1)).toMatchObject({
      id: L1,
      itemKey: ITEM,
      name: 'AK-47 | Redline (Field-Tested)',
      delivery: 'instant',
      price: '12.10',
      wear: '0.152',
      paintSeed: 77,
      appid: 730,
      status: 'available',
      tradable: true,
    });

    hset(KEYS.rows + ITEM, L2, JSON.stringify({ id: L2, delivery: 'standard' }));
    hset(KEYS.prices + ITEM, L2, '11.95');
    event('item.add', L2);
    hset(KEYS.prices + ITEM, L1, '12.40');
    event('price.update', L1);
    await vi.waitFor(() => expect(pool?.listings.get(L2)?.price).toBe('11.95'));
    await vi.waitFor(() => expect(pool?.listings.get(L1)?.price).toBe('12.40'));

    hashes.get(KEYS.prices + ITEM)?.delete(L1);
    event('item.remove', L1);
    await vi.waitFor(() => expect(pool?.listings.has(L1)).toBe(false));
    expect(removed).toEqual([L1]);
  });

  it('pages the items hash with HSCAN and loads every item on every page', async () => {
    seed();
    const other = 'b4e10d2e6f8c3579';
    const l3 = '0193f2a0-0000-8000-8000-000000000003';
    hset(
      KEYS.items,
      other,
      JSON.stringify({ itemId: other, phase: null, name: 'M4A4 | Howl', marketHashName: 'M4A4 | Howl' }),
    );
    hset(KEYS.rows + other, l3, JSON.stringify({ id: l3, delivery: 'standard' }));
    hset(KEYS.prices + other, l3, '900.00');
    access();
    const sdk = new Skinshark({ apiKey: API_KEY, retries: false });
    pool = sdk.market.syncPool({}, { Redis, blockMs: 5 });
    await pool.ready;

    expect(pool.listings.get(L1)?.price).toBe('12.10');
    expect(pool.listings.get(l3)).toMatchObject({ itemKey: other, name: 'M4A4 | Howl', price: '900.00' });
  });

  it('stops for good when the account has no market data', async () => {
    seed();
    nock(BASE)
      .get('/market/pool')
      .reply(403, {
        requestId: 'p2',
        success: false,
        error: { code: 2005, key: 'MARKET_DATA_NOT_ENABLED', message: 'no' },
      });
    const sdk = new Skinshark({ apiKey: API_KEY, retries: false });
    const errors: boolean[] = [];
    pool = sdk.market.syncPool({ onError: (_e, fatal) => errors.push(fatal) }, { Redis });
    await expect(pool.ready).rejects.toMatchObject({ key: 'MARKET_DATA_NOT_ENABLED' });
    expect(errors).toEqual([true]);
    expect(urls).toEqual([]);
  });
});
