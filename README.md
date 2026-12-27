# @skinshark/sdk

Official TypeScript SDK for the [SkinShark](https://skinshark.gg) Merchant API.

Server-to-server. ESM-only. Node 22+ (also runs on Bun via Node compat).

```bash
npm install @skinshark/sdk
```

## Quickstart

```ts
import { Skinshark } from '@skinshark/sdk';

const sdk = new Skinshark({
  apiKey: process.env.SKINSHARK_API_KEY!,
  webhookSecret: process.env.SKINSHARK_WH_SECRET!,  // optional, enables sdk.verifyWebhook(...)
});

// Merchant context — runs as your account
const profile = await sdk.account.get();
const stats = await sdk.account.stats({ from: '2026-01-01T00:00:00Z' });

// Sub-user context — bind once, then call as that user
const user = await sdk.as('your-external-id-or-uuid');
const trade = await user.market.buy(
  [{ listingId, maxPrice: '5.00' }],
  'order-7421',
);
```

## Concepts

### Two contexts

Every endpoint runs as either **the merchant** or **a sub-user**. The merchant
manages sub-users + sees aggregate state; sub-users do the actual buying.

```ts
// Merchant-only
sdk.account.get()                // GET /merchant
sdk.users.list({ status: 'active' })
sdk.users.fund('u-1', { amount: '50.00' })
sdk.users.defund('u-1', { amount: '20.00' })
sdk.trades.list({ status: 'completed' })

// Actor-context — runs as merchant by default
sdk.market.search({ q: 'AK' })          // merchant searches as itself
sdk.wallet.balance()                    // merchant's own wallet
sdk.market.buy(items, 'order-1')        // merchant buys for itself
```

### Switching to a sub-user

Two equivalent forms:

```ts
// 1) Scoped client — best for many calls per sub-user
const u = await sdk.as('user-42');
await u.market.buy(items, 'order-1');
await u.wallet.balance();
await u.deposits.crypto.address();

// 2) Per-call option — best for one-off calls
await sdk.market.buy(items, 'order-1', { onBehalfOf: 'user-42' });
```

`sdk.as(id)` validates ownership at bind time (hits `GET /merchant/users/{id}`)
and throws `SkinsharkError` with key `USER_NOT_FOUND` if
the ref is bogus or belongs to a different merchant. Resolved fields are cached
on the returned client:

```ts
u.id          // SubUserUuid (UUID)
u.externalId  // your external id, if you set one
u.email
u.steamId
u.currency    // 'USD' | null
u.balance     // spot wallet snapshot
u.status      // 'active' | 'suspended' | 'deleted'
await u.refresh();   // re-fetch and update fields
```

## API surface

```bash
sdk
├── account.{get,fees,stats,wallet,ledger}                      merchant-only
├── users.{list,create,get,delete,suspend,reactivate,
│         fund,wallet,ledger,trades}                            merchant-only
├── trades.{list,get}                                           merchant-only (aggregate)
├── payouts.{address,balances,quote,withdraw,
│           getWithdrawal,listWithdrawals}                      merchant-only (crypto)
├── profile.get                                                 actor-context
├── tradeUrls.{list,add,update,delete}                          actor-context
├── wallet.{balance,transactions}                               actor-context
├── deposits
│   └── crypto.{address,declareVat,quote}                       actor-context
├── market
│   ├── suggest, search, customSearch, item, prices             (catalog)
│   ├── listings, listing
│   ├── buy(items, externalId?, opts?)                          externalId doubles as idempotency key
│   ├── quickBuy(body, externalId?, opts?)
│   ├── watch(handlers, opts?) → { watch, unwatch, close }       live listing state (WebSocket)
│   ├── removals(handlers, opts?) → { close }                   every removal, merchant only
│   ├── export / loadExport / stream / syncExport / syncPrices  pool export + stream, merchant only
│   ├── pool / syncPool                                          the pool read live from Redis, merchant only
│   ├── sell.{prices,inventory,create(items, externalId?, opts?)}  sell to a SkinShark bot
│   └── trades.{list,get,cancelItem,cancel}                     actor's own trades
├── raw.{get,post,put,patch,delete,request}                     untyped escape hatch
├── raw.fetch({ path, opts, responseType?, acceptStatus? })     envelope-free (NDJSON, 304)
├── as(ref) → ScopedClient                                      sub-user-bound view
├── health()                                                    auth/connectivity check
├── newIdempotencyKey()                                         UUIDv4 generator
├── verifyWebhook(rawBody, headers, opts?)                      uses ctor webhookSecret
└── request<T>({ method, path, query, body, opts })             alias for raw.request

verifyWebhook(rawBody, headers, { secret, toleranceSeconds? })  standalone (no client)
loadBook(export, opts?) / applyBookFrame(map, frame) / decodeBookFrame(wire)  export/stream helpers
isError(e, key) / isAuthError / isRateLimited / isValidationError / isTransient
meta(response) → { requestId, status, headers, rateLimit }
```

## Buying listings

```ts
// Specific listings (1–10) with per-item price ceilings
const trade = await sdk.market.buy(
  [
    { listingId: 'uuid-of-listing', maxPrice: '5.50' },
    { listingId: 'uuid-of-other',   maxPrice: '12.00' },
  ],
  'order-7421',                        // your correlation id (positional, optional)
  { onBehalfOf: 'user-42', tradeUrl: 'https://steamcommunity.com/...' },
);

// externalId is also the idempotency key: a repeat returns the first trade. Omit it and
// the SDK generates one, so its own retries never buy twice.

// A listing known to be gone is refused before any money moves; err.meta.listingIds
// names exactly the dead ids. With fallback: 'same_item', a listing that dies later is
// replaced by the cheapest copy of the same item at or under maxPrice.
await sdk.market.buy([{ listingId: 'uuid-of-listing', maxPrice: '5.50', fallback: 'same_item' }]);

// minRevertRefundPercent: never fill below this refund share on a buyer revert, on this listing or on
// any fallback or failover. A listing that names no share counts as 0; one already under it is
// refused with REVERT_REFUND_BELOW_MINIMUM before any money moves.
await sdk.market.buy([
  { listingId: 'uuid-of-listing', maxPrice: '5.50', fallback: 'same_item', minRevertRefundPercent: 70 },
]);

// Quick-buy: server picks N cheapest matching listings
const filled = await sdk.market.quickBuy(
  { itemId: 'item-id', maxPrice: '5.00', amount: 20, delivery: 'instant' },
  'order-7422',
  { onBehalfOf: 'user-42' },
);

// Doppler phase buy, priced against the phase floor.
const phaseBuy = await sdk.market.quickBuy(
  { itemId: 'bayonet-doppler-fn', maxPrice: '1900.00', amount: 1, delivery: 'standard', phase: 'Ruby' },
  'order-7423',
  { onBehalfOf: 'user-42' },
);
```

## Selling to a bot

Buy CS2 items back from a user into a SkinShark-operated bot; the payout is credited
from house treasury. Price the user, submit at the exact quote (cent-exact lock), then
the user accepts a single Steam offer. See the [Selling guide](https://skinshark.gg/docs/guides/selling).

```ts
const u = sdk.as('user-42');

// 1. Price the user's inventory — only `accepted` items can be sold
const inv = await u.market.sell.inventory();
const sellable = inv.items.filter((i) => i.accepted);

// 2. Submit at the exact quoted price
const sale = await u.market.sell.create(
  sellable.map((i) => ({ id: i.id, price: i.price.toFixed(2) })),
  'sell-7424',                         // your correlation id (optional)
);
// sale.status === 'initiated' — the user now accepts the Steam offer from the bot.

// Or just read the payout book without touching the inventory:
const book = await u.market.sell.prices({ search: 'AK-47 | Redline' });
```

## Price feed

```ts
// Per-item floors after fee: `instant` (auto-deliver) and `standard`.
// Either may be null when there's no live listing.
const page = await sdk.market.prices({ page: 1, limit: 100 });
for (const p of page.items) {
  console.log(p.itemId, p.marketHashName, p.instant, p.standard);
  // Doppler items also carry `phases` — per-phase standard prices, after fee.
  if (p.phases) console.log(p.phases); // e.g. { 'Phase 1': 402.26, Ruby: 1875.92 }
}

// Whole catalog in one response (large payload):
const all = await sdk.market.prices({ limit: -1 });
```

## Live market

```ts
// Live-market browse page: top-of-book blocks, most-liquid then priciest,
// with the sub-user's fee applied. Each block's `id` is buyable via
// `market.buy`. Page through it — `limit` is 1–1000.
const feed = await sdk.market.live({ page: 1, limit: 100 });
for (const block of feed.items) {
  console.log(block.id, block.marketHashName, block.price, block.updatedAt);
}
```

### Watching listings

`market.watch()` holds a WebSocket that reports the state of the listings you
show, then pushes price changes and removals as they happen. It mints its own
ticket, reconnects with backoff, and re-sends the watch set after every
reconnect — the `onState` answer covers anything that died meanwhile.

```ts
const w = sdk.as('user-42').market.watch({
  onState:   (ls) => ls.forEach((l) => l.alive ? show(l) : drop(l.listingId)),
  onUpdated: (ls) => ls.forEach((l) => reprice(l.listingId, l.price)),
  onRemoved: (ls) => ls.forEach((l) => drop(l.listingId)),
  onError:   (e, fatal) => { if (isError(e, 'WATCH_LIMIT')) trim(); },
});
w.watch(cartListingIds);   // up to 500 ids for a sub-user, 20,000 for the merchant
w.unwatch(['uuid-of-listing']);
w.close();
```

Merchants serving the whole book can take every removal instead:

```ts
const feed = sdk.market.removals({ onRemoved: (ls) => ls.forEach((l) => evict(l.listingId)) });
```

Both use Node's global `WebSocket` (Node 22+). Pass `{ WebSocket }` from the
`ws` package to get permessage-deflate, which cuts the removals feed about 4x.

## Market export and stream

Merchants with the market-data entitlement can hold the market's pool: the 100 cheapest listings
of every item and Doppler phase (at least 30 instant when the item has that many), as an export
(gzipped NDJSON shards on short-lived links) plus a websocket of one-second frames that resumes
from the export's `(epoch, seq)`, or read live from Redis (below). Prices are fee-inclusive for your tier, in integer cents
(`priceCents`); detail (wear, seed, stickers, asset id…) depends on your level.

The simplest form keeps a `Map<listingId, BookListing>` current on its own: export, load (bytes,
sha256 and row counts checked), stream, and a full reload whenever the server resyncs.

```ts
const book = sdk.market.syncExport({
  onFrame: (frame, b) => console.log(frame.seq, b.listings.size),
  onResync: () => console.log('reloading'),
  onError: (e, fatal) => { if (fatal) console.error('book stopped', e); },
});
await book.ready;                       // first load done; throws MARKET_DATA_NOT_ENABLED etc.
const l = book.listings.get(listingId); // { id, itemId, name?, phase, priceCents, instant, detail? }
book.close();
```

`syncExport` follows every listing by default (the `listings` firehose entitlement); pass
`{ items: ['<16-hex item id>', …] }` to load and follow only those, and `channels: ['listings', 'prices']`
to also get per-item tops on `onFrame`. `name` comes from the export, so a listing a frame added has none until the next load.

When you only need prices, `syncPrices` takes the same options and handlers but keeps one number per
listing instead of the whole row, which is a fraction of the memory:

```ts
const book = sdk.market.syncPrices({ onError: (e) => console.error(e) });
await book.ready;
const cents = book.prices.get(listingId); // fee-inclusive integer USD cents, undefined when not listed
book.close();
```

The parts are usable on their own:

```ts
// Conditional export: null while the build behind the ETag is still the latest.
const ex = await sdk.market.export({ ifNoneMatch: lastEtag });
if (ex) {
  lastEtag = ex.etag;
  const { epoch, seq, listings } = await sdk.market.loadExport(ex, { concurrency: 8 });

  const stream = sdk.market.stream(
    {
      onFrame: (f) => applyBookFrame(listings, f), // adds, price moves, removals
      onResync: () => { /* drop the map, export + load again, open a new stream */ },
    },
    { channels: ['listings'], resume: { epoch, seq } },
  );
}
```

The stream mints its own ticket, decodes `msgpack` (the default) and `json` to the same frame
shape, reconnects with backoff, resumes from the last frame it applied (also after a
`SLOW_CONSUMER` close), drops duplicates, and treats a frame from another epoch as a resync. A seq
jump is only treated as a gap (and reconnected over) when you take `prices` plus the whole
`listings` firehose, because the server skips frames that hold nothing for a filtered
subscription. `stream.subscribe(channels, items)` changes the subscription in place. The stream
host defaults to `wss://stream.<api host without "api.">`; pass `url` to override.

`depth: 'all'` makes `listings` carry every eligible listing at any depth instead of the pool
(one copy per physical item), as deltas only: no export holds that view, so open the stream
without `resume` and keep what it delivers. Its replay window is shorter than the pool's, so a
resume from far back gets `onResync`. `syncExport` always follows the pool.

### The pool from Redis

`sdk.market.pool()` returns your read-only Redis login (`url`, `keys`, …). `syncPool` does the rest:
it waits for your prices to be ready, loads every item, follows the stream, and reloads when the
pool is refilled, when the stream was trimmed past it, or after a login change. Pass a Redis client
class; the SDK has no Redis dependency of its own.

```ts
import { Redis } from 'ioredis';

const pool = sdk.market.syncPool(
  {
    onUpsert: (l) => console.log(l.id, l.price),  // a listing entered the pool or changed
    onRemove: (id) => console.log('gone', id),
  },
  { Redis },
);
await pool.ready;
const l = pool.listings.get(listingId); // { id, itemId, itemKey, name, delivery, price, wear?, … }
pool.close();
```

Rotate the Redis password from the dashboard; the next read after a rotation fetches the new
login on its own.

## Creating sub-users

```ts
// externalId is your stable id for this user. POSTing the same externalId
// + matching email/steamId is idempotent — the existing user is returned.
const created = await sdk.users.create({
  email: 'a@x.com',
  externalId: 'customer_42',
});

if (created.idempotent) {
  // POST replayed an existing customer_42; no new sub-user was created.
}

// Different email + same externalId → 409 EXTERNAL_ID_TAKEN.
```

## Funding sub-users

```ts
// Idempotency-Key auto-generated as UUIDv4
const tx = await sdk.users.fund('user-42', { amount: '50.00' });

// Bring your own key (e.g. matches your DB transaction id) so retries
// from your side are also idempotent end-to-end
const tx2 = await sdk.users.fund('user-42', { amount: '50.00' }, {
  idempotencyKey: 'tx-abc123',
});

if (tx2.idempotent) {
  // Replay of a previous successful call with the same key.
}
```

Take money back from a sub-user (the reverse of `fund`). It works on a
suspended sub-user too, so you can freeze one and then empty its wallet; money
held in its open buys is never touched.

```ts
await sdk.users.suspend('user-42');
const back = await sdk.users.defund('user-42', { amount: '50.00' });
```

## Deposits

```ts
// Self-hosted crypto: EVM, Tron, Solana. `addresses` has one entry per live chain family;
// Solana opens an account per coin, so name the coin the user picked to list it.
const addr = await u.deposits.crypto.address({ token: 'USDC' });
const solana = addr.addresses.find((a) => a.family === 'solana'); // pay `solana.address`
const cQuote = await u.deposits.crypto.quote({ token: 'USDT', amount: 100 });
```

## Payouts

Crypto payouts always draw from the **merchant's** custody balance, so `payouts`
is a merchant-only module (`sdk.payouts` — it's not on the scoped client). To
attribute a payout to a sub-user, pass the `forSubUser` body field; do **not**
use `onBehalfOf`. Every `*Cents` field is a USD-cent string (`"5000"` = $50.00).

```ts
// Fund custody — one shared EVM forwarder across all EVM chains, plus Tron/Solana in `addresses`
const { address, chains, tokens, addresses } = await sdk.payouts.address();

// Per-(chain, token) custody balances, in USD cents
const { balances } = await sdk.payouts.balances();

// Advisory live network-fee quote + 24h gas stats (not a commitment)
const q = await sdk.payouts.quote({
  chain: 'base', token: 'USDC', amountCents: '5000',
});
q.liveFeeUsdCents;       // current fee estimate
q.liveTotalDebitCents;   // amount + fee that would be debited
q.liveReceiveCents;      // what the destination would receive

// Pass the fee on to the recipient: it comes out of the amount instead of on top
const net = await sdk.payouts.quote({
  chain: 'ethereum', token: 'USDC', amountCents: '5000', feeFrom: 'amount',
});
net.liveReceiveCents;    // 5000 − fee ("0" if the fee takes it all)
net.liveTotalDebitCents; // 5000
q.stats24h;              // { min, p25, avg, p75, max } fee over the last 24h

// Request a payout — externalId is the idempotency key
const w = await sdk.payouts.withdraw({
  chain: 'base',
  token: 'USDC',
  destination: '0xRecipient...',
  amountCents: '5000',
  externalId: 'payout-7421',   // replaying the same value returns the original
  forSubUser: 'user-42',       // optional attribution (UUID or your externalId)
  maxFeeUsdCents: '50',        // optional — reject (don't fail open) if the live fee exceeds this
  feeFrom: 'balance',          // optional — 'amount' takes the fee out of amountCents
});
w.id;        // WithdrawalId
w.status;    // 'pending_callback' | 'queued' | 'broadcast' | 'confirmed' | 'refunded'

// Fetch one, or list (cursor-paginated)
const detail = await sdk.payouts.getWithdrawal(w.id);
const page = await sdk.payouts.listWithdrawals({ status: 'confirmed', limit: 50 });
page.items;        // PayoutWithdrawalDetail[]
page.nextCursor;   // pass back as { cursor } for the next page, or null when done
```

Supported chains are `ethereum`, `base`, `arbitrum`, `optimism`, `bsc`; tokens
are `USDT` and `USDC`.

## Webhooks

Configure your webhook URL + secret in the merchant dashboard. Pass the secret
to the constructor, then verify inbound requests via `sdk.verifyWebhook(...)`:

```ts
import { Skinshark, isError } from '@skinshark/sdk';
import express from 'express';

const sdk = new Skinshark({
  apiKey: process.env.SKINSHARK_API_KEY!,
  webhookSecret: process.env.SKINSHARK_WH_SECRET!,
});

const app = express();

// IMPORTANT: pass the RAW body bytes — JSON middleware would re-stringify and
// break the signature.
app.post('/webhooks/skinshark',
  express.raw({ type: 'application/json' }),
  (req, res) => {
    try {
      const event = sdk.verifyWebhook(req.body, req.headers);

      switch (event.type) {
        case 'trade.completed':  /* event.data.trade */ break;
        case 'trade.failed':     /* items[].error — a TradeFailureCode */ break;
        case 'trade.canceled':   /* canceled before delivery — full refund */ break;
        case 'trade.declined':   /* buyer declined or let the offer expire — full refund */ break;
        case 'item.active':      /* multi-item trades: event.data.item.offerId is this item's offer */ break;
        case 'deposit.completed':/* event.data.deposit */ break;
        // ...
      }

      res.status(204).end();
    } catch (e) {
      if (isError(e, 'INVALID_SIGNATURE')) return res.status(401).end();
      throw e;
    }
  },
);
```

Per-call override (e.g. during secret rotation, or when one client serves
multiple webhook endpoints with different secrets):

```ts
sdk.verifyWebhook(req.body, req.headers, {
  secret: process.env.SKINSHARK_WH_SECRET_NEW!,
  toleranceSeconds: 60,  // tighter replay window than the 300s default
});
```

Or use the standalone `verifyWebhook` if you don't want to instantiate a client
(serverless cold-start handlers, edge functions):

```ts
import { verifyWebhook } from '@skinshark/sdk';

const event = verifyWebhook(req.body, req.headers, {
  secret: process.env.SKINSHARK_WH_SECRET!,
});
```

## Trade outcomes

A buy trade ends in one of five terminal states (each item carries its own; the
trade status rolls them up):

| Status | Meaning | Refund |
| --- | --- | --- |
| `completed` | Items delivered and the hold released. | — |
| `failed` | The purchase couldn't be placed/delivered. `items[].error` carries a `TradeFailureCode`. | Full |
| `canceled` | Canceled before delivery — by the platform, or by the user while still `pending`. | Full |
| `declined` | The buyer declined the Steam offer or let it expire. | Full |
| `reverted` | Delivered, then rolled back; the trade's `revertedBy` says by whom. | Full on a seller revert; the listing's `revertRefundPercent` of the price on a buyer revert |

On a `failed` or `declined` item, `error` is one of `LISTING_UNAVAILABLE`, `PRICE_CHANGED`,
`TRADE_URL_INVALID`, `STEAM_ACCOUNT_RESTRICTED`, `MARKET_UNAVAILABLE`,
`PURCHASE_FAILED`, `NO_LISTING_AT_PRICE`, `BUYER_TRADE_RESTRICTED`,
`OFFER_NOT_ACCEPTED` (the buyer declined or ignored the Steam offer),
`SELLER_FAILED` (bought, but the seller never delivered — buy again). The optional
`errorDetail` carries the raw reason for debugging, with no market named — treat it as
opaque, don't branch on it.

## Cancelling

```ts
await sk.market.trades.cancelItem(tradeRef, itemRef);  // one item
await sk.market.trades.cancel(tradeRef);               // every cancellable item
```

`tradeRef` is the trade id or your `externalId`. `itemRef` is `TradeItem.id` or the per-item
`externalId` you supplied at buy time:

```ts
await sk.market.buy([{ listingId, maxPrice: '12.50', externalId: 'my-item-1' }]);
await sk.market.quickBuy({ itemId, maxPrice: '12.50', amount: 3, delivery: 'standard',
                           externalIds: ['unit-a', 'unit-b', 'unit-c'] });
```

For quick buys this is the only way to tell your units apart: fills arrive over time and in no
fixed order, and a quick-buy item never has a listing id of its own.

An item is cancellable only while `initiated` or `pending`, once the order reached the supplier,
and no earlier than **30 minutes** after creation — before that you get `TRADE_CANCEL_TOO_SOON`
(2041) with `cancellableAt`. Anything else is `TRADE_NOT_CANCELLABLE` (2040). Both calls are
best-effort; `cancel()` returns per-item outcomes and still resolves `200` when some are refused.

## Enum casing

All status/type enums on the wire are **lowercase**:

```bash
TradeStatus    initiated / pending / active / hold / completed / failed / canceled / declined / reverted
TradeType      buy / sell
RevertedBy     supplier / user
DeliveryMode   standard / instant
```

Other lowercase enums:

```bash
UserStatus      active / suspended / deleted
WalletStatus    active / suspended / closed
DepositStatus   initiated / pending / completed / partial / expired / cancelled / refunded / failed
WalletType      spot / earnings
TwoFactorMethod email / totp

PayoutWithdrawalStatus  pending_callback / queued / broadcast / confirmed / refunded
CryptoEvmChain          ethereum / base / arbitrum / optimism / bsc
```

(Currency / token symbols like `USD`, `USDT`, `USDC` are uppercase per
their domain convention. CS2 community labels like `StatTrak` and `Phase 1`
keep their natural casing.)

## Errors

A single `SkinsharkError` class is thrown for every failure. Use the discriminated
`key` for branching, the `code` (numeric) for logs, and the typed guards for groups.

```ts
import {
  Skinshark, SkinsharkError,
  isError, isAuthError, isRateLimited, isValidationError, isTransient,
} from '@skinshark/sdk';

try {
  await sdk.market.buy(items, 'order-1', { onBehalfOf: 'u-1' });
} catch (e) {
  if (!(e instanceof SkinsharkError)) throw e;

  console.error({
    key: e.key,
    code: e.code,
    status: e.status,
    requestId: e.requestId,    // include in support tickets
    retryAfterMs: e.retryAfterMs,
    meta: e.meta,              // per-error detail, e.g. { listingIds } on LISTING_NOT_FOUND
  });

  if (isError(e, 'INSUFFICIENT_BALANCE')) {/* refill */}
  if (isError(e, 'PRICE_MISMATCH'))       {/* refresh listing */}
  if (isError(e, 'TRADEURL_REQUIRED'))    {/* prompt user */}
  if (isAuthError(e))                     {/* rotate key, check IP allowlist */}
  if (isRateLimited(e))                   {await sleep(e.retryAfterMs ?? 1000);}
  if (isValidationError(e))               {/* probably a programmer error */}
  if (isTransient(e))                     {/* same call can succeed after a backoff */}
}
```

## Response metadata

The unwrapped response is the data you want. The envelope's `requestId` and
HTTP details live on a non-enumerable Symbol — read them via `meta()`:

```ts
import { meta } from '@skinshark/sdk';

const profile = await sdk.account.get();
const m = meta(profile);
m?.requestId   // 'req-...'
m?.status      // 200
m?.rateLimit   // { limit, remaining, resetAt } if the response carried it
```

## Configuration

```ts
new Skinshark({
  apiKey: '...',                  // required
  webhookSecret: '...',           // optional — enables sdk.verifyWebhook() without per-call secret
  baseUrl: 'https://api.skinshark.gg',  // default
  timeoutMs: 30_000,              // per-request, default 30s; 0 disables
  retries: { max: 3, baseDelayMs: 200 },   // 429 + 5xx with Retry-After honored
  // retries: false,              // disable
  userAgent: '@my-app/1.2.3',
  debug: true,                    // or (event) => myLogger(event)
});
```

### Performance tuning (Node only)

Connections stay open between calls for up to 5 minutes. To change the pool, or to set your own
`lookup` or `ca`, pass Node's `https.AgentOptions` as `agent`; they go on top of the defaults:

```ts
new Skinshark({ apiKey: '...', agent: { maxSockets: 50 } });
```

## Type-only imports

The wire types are also reachable from a subpath that has no runtime cost:

```ts
import type { Trade, MarketListing, BuyBody, ErrorKey } from '@skinshark/sdk/types';
```

## Escape hatch

`sdk.raw` calls any endpoint by path — including ones this SDK doesn't wrap yet —
through the same pipeline as every typed method: `api-key`, `On-Behalf-Of`,
`Idempotency-Key`, retries, envelope unwrap (you get `data`, not the envelope),
`SkinsharkError` mapping and `meta()`. You never have to drop to `fetch`.

```ts
const stats = await sdk.raw.get('/internal/whatever', { since: '2026-08-01' });
const created = await sdk.raw.post('/internal/whatever', { name: 'x' });
```

Return type is `unknown` by default — pass a shape when you have one:

```ts
interface Coverage { items: number; covered: number }

const coverage = await sdk.raw.get<Coverage>('/internal/coverage');
const res = await sdk.raw.post<{ id: string }>(
  '/internal/jobs',
  { kind: 'reprice' },
  { idempotencyKey: sdk.newIdempotencyKey(), timeoutMs: 60_000 },
);
```

A scoped client exposes the same thing with `On-Behalf-Of` already bound:

```ts
const user = await sdk.as('customer-42');
await user.raw.post('/internal/whatever', { name: 'x' }); // sends On-Behalf-Of
```

`put`, `patch` and `delete` are there too. `raw.request({ method, path, query, body, opts })`
is the only form that takes a query string and a body together; `sdk.request(...)`
is an alias for it.

### Envelope-free routes

Not every route returns `{ success, data }` — an artifact export writes NDJSON straight to the
socket, with no envelope to unwrap and nothing `JSON.parse` can read whole. `raw.fetch` is the
path for those: it hands back the status, the headers and the body exactly as sent.

```ts
const res = await sdk.raw.fetch({
  path: '/some/export',
  opts: { headers: { accept: 'application/x-ndjson' } },
});

res.status;          // 200
res.headers.etag;    // '"lane-7"'
res.body;            // string — one JSON document per line
```

Gzip is transparent as always; `body` is already decompressed. Pass
`responseType: 'buffer'` for a binary artifact.

A conditional GET's `304` comes back as a result rather than an error, so an ETag poll can act
on it:

```ts
const res = await sdk.raw.fetch({
  path: '/some/export',
  opts: { headers: { 'if-none-match': etag } },
});
if (res.status === 304) return; // unchanged
```

`4xx`/`5xx` still map to `SkinsharkError` with the envelope's key intact. `acceptStatus`
widens what comes back as a result instead — `acceptStatus: [404]` to handle a missing artifact
yourself.

## License

Proprietary. See LICENSE.
