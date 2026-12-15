import type {
  ListingId, TradeId, ItemId, WithdrawalId, TradeUrlId,
  WalletId, TransactionId, SubUserUuid, MerchantId, SubUserRef, TradeRef,
} from './branded.js';

// ── Envelope ─────────────────────────────────────────────────────────
export interface Envelope<T> {
  requestId: string;
  success: boolean;
  data?: T;
  error?: { code: number; key: string; message: string; [k: string]: unknown };
}

// ── Enums (mirror prisma/schema.prisma) ──────────────────────────────
export type Currency = 'USD';
export type UserStatus = 'active' | 'suspended' | 'deleted';
export type Role = 'user' | 'merchant' | 'admin';
export type TwoFactorMethod = 'email' | 'totp';
export type WalletType = 'spot' | 'earnings' | 'vat';
export type WalletStatus = 'active' | 'suspended' | 'closed';
export type TradeStatus = 'initiated' | 'pending' | 'active' | 'hold' | 'completed' | 'failed' | 'canceled' | 'declined' | 'reverted';
/** `buy` = purchased on the market; `sell` = sold to a SkinShark bot for a payout. */
export type TradeType = 'buy' | 'sell';
/** Stable partner-facing failure code, set on a trade item's `error` when its `status` is `failed` or `declined`. */
export type TradeFailureCode = 'LISTING_UNAVAILABLE' | 'NO_LISTING_AT_PRICE' | 'PRICE_CHANGED' | 'TRADE_URL_INVALID' | 'STEAM_ACCOUNT_RESTRICTED' | 'BUYER_TRADE_RESTRICTED' | 'OFFER_NOT_ACCEPTED' | 'MARKET_UNAVAILABLE' | 'SELLER_FAILED' | 'PURCHASE_FAILED';
export type DepositStatus = 'initiated' | 'pending' | 'completed' | 'partial' | 'expired' | 'cancelled' | 'refunded' | 'failed';
export type CryptoEvmChain = 'ethereum' | 'base' | 'arbitrum' | 'optimism' | 'bsc';
export type CryptoChain = CryptoEvmChain | 'tron' | 'solana';
export type CryptoAddressFamily = 'evm' | 'tron' | 'solana';
export type CryptoStableToken = 'USDT' | 'USDC';
export type CryptoNativeToken = CryptoStableToken | 'NATIVE';
export type DopplerPhase = 'Phase 1' | 'Phase 2' | 'Phase 3' | 'Phase 4' | 'Ruby' | 'Sapphire' | 'Black Pearl' | 'Emerald';
export type ItemCategory = 'Normal' | 'StatTrak' | 'Souvenir';
export type SearchSort = 'relevance' | 'nameAsc' | 'nameDesc' | 'priceAsc' | 'priceDesc';
/** Named storefront orders. Any string is accepted, so a newer profile needs no SDK release. */
export type StorefrontProfile = 'bestDeals' | 'bestDeals20' | (string & {});
export type DeliveryMode = 'standard' | 'instant';

// ── Merchant profile / fees / stats ──────────────────────────────────
export interface MerchantProfile {
  id: MerchantId;
  email: string;
  emailVerified: boolean;
  country: string | null;
  roles: string[];
  twoFactorEnabled: boolean;
  twoFactorMethod: string | null;
  /** Your cut on each sub-user buy, added to what they pay; paid into your earnings wallet. */
  buyFeeBps: number;
  /** Your cut on each sub-user sell, taken off the payout quote; paid once the sell completes. */
  sellFeeBps: number;
  wallets: {
    spot: { currency: string; balance: number } | null;
    earnings: { currency: string; balance: number } | null;
  };
  createdAt: string;
}

/** Your own cuts on your sub-users' trades, paid into your earnings wallet. */
export interface FeesResponse {
  buyFeeBps: number;
  sellFeeBps: number;
}

export interface StatsResponse {
  totals: {
    tradeCount: number;
    gmv: number;
    gmvCents: number;
    feesEarnedCents: number;
    feesEarned: number;
    /** Sub-users with a trade in the window; `bySubUser` lists only the top 10. */
    tradingSubUsers: number;
    spotBalance: number;
    earningsBalance: number;
    currency: string | null;
  };
  bySubUser: Array<{
    subUserId: string;
    email: string | null;
    externalId: string | null;
    tradeCount: number;
    gmvCents: number;
    gmv: number;
    balance: number;
    feesContributedCents: number;
  }>;
  byStatus: Record<string, number>;
}

// ── Sub-users ────────────────────────────────────────────────────────
export interface SubUserListItem {
  id: SubUserUuid;
  email: string | null;
  steamId: string | null;
  externalId: string | null;
  status: UserStatus;
  currency: Currency | null;
  balance: number;
  createdAt: string;
}

export interface SubUserListResponse {
  items: SubUserListItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface CreateSubUserBody {
  email?: string;
  steamId?: string;
  externalId?: string;
  currency?: Currency;
}

export interface CreateSubUserResponse {
  id: SubUserUuid;
  email: string | null;
  steamId: string | null;
  externalId: string | null;
  status: UserStatus;
  createdAt: string;
  currency: Currency;
  /** True when the response replays a prior create with the same externalId. */
  idempotent: boolean;
}

export interface SubUserResponse {
  id: SubUserUuid;
  email: string | null;
  steamId: string | null;
  externalId: string | null;
  status: UserStatus;
  createdAt: string;
  wallet: {
    type: WalletType;
    status: WalletStatus;
    currency: Currency | null;
    balance: number;
  } | null;
}

export interface FundBody {
  /** Decimal in the merchant's currency, e.g. "5.50". */
  amount: string;
}

export interface FundResponse {
  transactionId: TransactionId;
  idempotent: boolean;
}

// ── Wallet ───────────────────────────────────────────────────────────
export interface WalletBalance {
  currency: Currency;
  balance: number;
}

export interface MerchantWallet {
  walletId: WalletId;
  type: WalletType;
  currency: Currency;
  balance: number;
}

export interface TransactionItem {
  id: string;
  type: string;
  description: string;
  status: 'posted' | 'reversed';
  amount: number;
  occurredAt: string;
  externalRef: string | null;
}

export interface TransactionHistory {
  items: TransactionItem[];
  nextCursor: string | null;
  /** Set only when the request asked for a numbered `page`. */
  total?: number;
  page?: number;
  totalPages?: number;
}

// ── Deposits — Self-hosted crypto (EVM, Tron, Solana) ───────────────
/** One deposit address per chain family. `address` is what the sender pays to. */
export interface CryptoAddressEntry {
  family: CryptoAddressFamily;
  chains: CryptoChain[];
  /** `0x…` on EVM, `T…` on Tron, a wallet on Solana. */
  address: string;
  tokens: CryptoStableToken[];
  /** Solana only: the token account each coin lands in, by symbol. */
  tokenAccounts?: Partial<Record<CryptoStableToken, string>>;
}

interface CryptoAddressSet<TToken> {
  /** The EVM address, the same on every EVM chain. */
  address: string;
  chains: CryptoEvmChain[];
  tokens: TToken[];
  /** Every live chain family, EVM first. */
  addresses: CryptoAddressEntry[];
}

export type CryptoAddressResponse = CryptoAddressSet<CryptoNativeToken>;

export interface CryptoAddressQuery {
  /** The coin to list a Solana address for; without it Solana is left out. */
  token?: CryptoStableToken;
}

export interface CryptoVatDeclarationBody {
  /** Basis points (2550 = 25.5%); 0 = no VAT. */
  vatBps: number;
  /** ISO 3166-1 alpha-2; omit for outside the EU. */
  vatCountry?: string;
}

export interface CryptoVatDeclarationResponse extends CryptoAddressResponse {
  vat: { bps: number; country: string | null };
}

export interface CryptoQuoteBody {
  token: CryptoStableToken;
  amount: number;
}

export interface CryptoQuoteChainPreview {
  feeCents: number;
  receiveAmountUsd: number;
  receiveAmount: number;
  /** EVM chains only: Tron charges a flat fee and Solana none. */
  gasGwei?: number;
}

export interface CryptoQuoteResponse {
  token: string;
  amount: number;
  walletCurrency: Currency;
  exchangeRate: number;
  feeBps: number;
  /** Live chains only. */
  chains: Partial<Record<CryptoChain, CryptoQuoteChainPreview>>;
}

// ── Partner crypto payout custody ────────────────────────────────────
export type PayoutToken = CryptoStableToken;

export type PayoutWithdrawalStatus =
  | 'pending_callback'
  | 'queued'
  | 'broadcast'
  | 'confirmed'
  | 'refunded';

/** Solana lists every coin with its token account. */
export type PayoutAddressResponse = CryptoAddressSet<PayoutToken>;

export interface PayoutBalance {
  chain: string;
  token: string;
  tokenAddress: string;
  balanceCents: string;
}

export interface PayoutBalancesResponse {
  balances: PayoutBalance[];
}

/**
 * Who pays the network fee. `balance` (default): debited from custody on top of `amountCents`.
 * `amount`: taken out of `amountCents`, so the destination receives `amountCents − fee`.
 */
export type PayoutFeeFrom = 'balance' | 'amount';

export interface PayoutQuoteBody {
  chain: CryptoChain;
  token: PayoutToken;
  amountCents: string;
  /** Default `balance`. */
  feeFrom?: PayoutFeeFrom;
}

export interface PayoutQuoteStats24h {
  minFeeUsdCents: string;
  p25FeeUsdCents: string;
  avgFeeUsdCents: string;
  p75FeeUsdCents: string;
  maxFeeUsdCents: string;
}

export interface PayoutQuoteResponse {
  chain: string;
  token: string;
  amountCents: string;
  feeFrom: PayoutFeeFrom;
  liveFeeUsdCents: string;
  /** What leaves custody: `amountCents + fee` (`balance`) or `amountCents` (`amount`). */
  liveTotalDebitCents: string;
  /** What reaches the destination: `amountCents` (`balance`) or `amountCents − fee` (`amount`), never below `"0"`. */
  liveReceiveCents: string;
  stats24h: PayoutQuoteStats24h;
  computedAt: string;
}

export interface PayoutWithdrawBody {
  chain: CryptoChain;
  token: PayoutToken;
  /** The chain's own format: `0x…`, `T…`, or a Solana wallet (never a token account). */
  destination: string;
  amountCents: string;
  /** Idempotency key — replaying the same value returns the original withdrawal. */
  externalId: string;
  /** Sub-user UUID or merchant externalId; attribution only, funds come from merchant custody. */
  forSubUser?: string;
  /** Reject (not just fail-open) if the live network fee exceeds this ceiling. */
  maxFeeUsdCents?: string;
  /**
   * Default `balance`. With `amount` the fee comes out of `amountCents`: the withdrawal's
   * `amountCents` is then what is sent, and a fee that takes it all is `CRYPTO_PAYOUT_FEE_EXCEEDS_AMOUNT`.
   */
  feeFrom?: PayoutFeeFrom;
}

export interface PayoutWithdrawResponse {
  id: WithdrawalId;
  status: PayoutWithdrawalStatus;
  chain: string;
  token: string;
  destination: string;
  amountCents: string;
  feeCents: string;
  externalId: string;
  forUserId: string | null;
  forUserExternalId: string | null;
  createdAt: string;
}

export interface PayoutWithdrawalDetail {
  id: WithdrawalId;
  status: PayoutWithdrawalStatus;
  chain: string | null;
  token: string | null;
  tokenAddress: string | null;
  destination: string | null;
  amountCents: string;
  feeCents: string;
  txHash: string | null;
  failureReason: string | null;
  externalId: string | null;
  forUserId: string | null;
  forUserExternalId: string | null;
  callbackAttempts: number;
  createdAt: string;
  broadcastAt: string | null;
  confirmedAt: string | null;
}

export interface PayoutWithdrawalListResponse {
  items: PayoutWithdrawalDetail[];
  nextCursor: string | null;
  /** Set only when the request asked for a numbered `page`. */
  total?: number;
  page?: number;
  totalPages?: number;
}

export interface PayoutWithdrawalListQuery {
  status?: PayoutWithdrawalStatus;
  chain?: CryptoChain;
  forUserId?: string;
  limit?: number;
  cursor?: string;
  /** A numbered page instead of a cursor: adds `total`, `page` and `totalPages` to the response. */
  page?: number;
  /** Free-text search. */
  q?: string;
}

// ── Sub-user profile + Steam trade URLs ──────────────────────────────
export interface UserProfile {
  id: SubUserUuid;
  email: string;
  emailVerified: boolean;
  country: string | null;
  roles: Role[];
  twoFactorEnabled: boolean;
  twoFactorMethod: TwoFactorMethod | null;
  steam: {
    steamId: string;
    personaName: string | null;
    avatarUrl: string | null;
    profileUrl: string | null;
    tradeUrl: string;
  } | null;
  discord: {
    discordId: string;
    username: string;
    avatar: string | null;
  } | null;
  wallet: {
    currency: Currency;
    balance: number;
  } | null;
  createdAt: string;
}

export interface AddTradeUrlBody {
  url: string;
}

export interface UpdateTradeUrlBody {
  url?: string;
  isPrimary?: boolean;
}

export interface TradeUrlResponse {
  id: TradeUrlId;
  url: string;
  steamId: string;
  personaName: string | null;
  avatarUrl: string | null;
  profileUrl: string | null;
  isPrimary: boolean;
  createdAt: string;
}

export type TradeUrlListResponse = TradeUrlResponse[];

// ── Catalog ──────────────────────────────────────────────────────────
export interface SuggestionItem {
  id: ItemId;
  marketHashName: string;
  iconUrl: string;
  rarity?: string;
  rarityColor?: string;
  itemType?: string;
}

export type SuggestionsResponse = SuggestionItem[];

export interface SearchResultItem {
  id: ItemId;
  name: string;
  marketHashName: string;
  itemType?: string;
  iconUrl?: string;
  weapon?: string;
  wear?: string;
  rarity?: string;
  rarityColor?: string;
  category?: ItemCategory;
  collection?: string;
  floatRange?: [number, number];
  /**
   * Both prices are fee-applied. `standard` is the overall lowest (manual);
   * `instant` is the auto-deliver floor, null when no instant
   * listing exists. Omitted entirely when the item has no market price.
   */
  price?: { standard: number; instant: number | null };
  listingsCount?: number;
  steamPrice?: number;
}

export interface SearchResponse {
  items: SearchResultItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface MarketPrice {
  itemId: ItemId;
  marketHashName: string;
  instant: number | null; // auto-deliver floor, after fee
  standard: number | null; // blended floor across every priced market (matches search price), after fee
  /**
   * Per-Doppler-phase floors, after fee. Present only for phased items. Each phase carries both
   * delivery tiers, folded independently across markets — `instant` is null when no market lists
   * that phase for instant delivery.
   */
  phases?: Partial<Record<DopplerPhase, { standard: number; instant: number | null }>>;
}

export interface MarketPricesResponse {
  items: MarketPrice[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ItemDetail {
  id: ItemId;
  name: string;
  marketHashName: string;
  itemType: string | null;
  iconUrl: string | null;
  weapon?: string;
  wear?: string;
  rarity?: string;
  rarityColor?: string;
  category?: string;
  collection?: string;
  floatRange?: [number, number];
  floatBuckets?: Array<{ min: number; max: number }>;
  paintIndex?: number;
  description: string | null;
  tags?: string[];
  containedItems?: string[];
  phases?: Array<{ name: string; iconUrl: string | null }>;
  price: number | null;
  listingsCount: number | null;
  instantListingsCount: number | null;
  steamPrice: number | null;
}

export interface ItemDetailResponse {
  item: ItemDetail;
}

// ── Listings ─────────────────────────────────────────────────────────
export interface MarketListing {
  id: ListingId;
  /** Steam asset id of the listed item; null when the listing carries none. */
  assetId: string | null;
  classId: string | null;
  instanceId: string | null;
  price: number;
  /** Steam reference price, USD; null when we have no quote for the item. */
  referencePrice: number | null;
  name: string;
  marketHashName: string;
  type: string;
  iconUrl: string;
  exterior?: string;
  rarity?: string;
  collection?: string;
  color?: string;
  /** Float value as a string. */
  wear?: string | null;
  paintSeed?: number | null;
  doppler?: { status: number; name: string; paintIndex?: number };
  fade?: { percentage: number };
  hardened?: { status: number; name: string };
  stickers?: Array<{
    name: string;
    marketHashName?: string;
    slot: number;
    wear?: number;
    iconUrl: string;
  }>;
  charm?: { name: string; marketHashName?: string; pattern?: string; iconUrl: string };
  /**
   * Bare hex inspect token (replaces the old `inspectUrl`). Rebuild the in-game
   * link as `steam://run/730//+csgo_econ_action_preview%20${previewToken}`.
   * Null when the listing carries no link and one couldn't be synthesized.
   */
  previewToken: string | null;
  delivery?: string;
  /**
   * Share of the price (integer 0–100) refunded if the buyer rolls the trade back after delivery; a
   * seller rollback always refunds in full. Absent when the market does not say for this listing.
   */
  revertRefundPercent?: number;
  /**
   * Item listing reads only. False when no quick buy would take this row (priced far under every
   * other market, so almost always already sold): a quick-buy `maxPrice` copied from it is refused
   * with `PRICE_BELOW_MINIMUM`. The row can still be bought by its `id`.
   */
  quickBuyable?: boolean;
}

export interface ListingsResponse {
  items: MarketListing[];
  total: number;
}

// ── Live market feed (GET /market) ───────────────────────────────────
/** A listing minus buy-flow pricing, with one fee-inclusive price. */
export type MarketFeedBlock = Omit<MarketListing, 'price' | 'referencePrice'> & {
  /** Decimal USD as a string, e.g. "5.42". */
  price: string;
  updatedAt: string;
};

export interface MarketFeedResponse {
  items: MarketFeedBlock[];
  total: number;
  page: number;
  limit: number;
}


// ── Live socket (GET /market/live) ───────────────────────────────────
export interface LiveReady {
  scope: 'watch' | 'removals';
  /** Ids this socket may watch at once (watch scope only). */
  limit?: number;
}

export interface LiveListingState {
  listingId: ListingId | string;
  /** False when sold, delisted, held by an order in flight, or refused by `buy`. */
  alive: boolean;
  /** Decimal, with the ticket owner's fee. Present while alive. */
  price?: number;
  delivery?: DeliveryMode;
}

export interface LiveListingUpdated {
  listingId: ListingId | string;
  price: number;
}

export interface LiveListingRemoved {
  listingId: ListingId | string;
  itemId?: ItemId | string;
}

// ── Partner book (GET /market/export, /market/stream) ──────
/** What a merchant's market-data entitlement shows per listing. */
export type BookDataLevel = 'minimal' | 'extended' | 'full';

export type BookStreamEncoding = 'json' | 'msgpack';

export type BookChannel = 'prices' | 'listings';
/** `pool`: the listings channel carries the pool. `all`: every eligible listing at any depth, one copy per physical item, as deltas only (no export holds it). */
export type BookDepth = 'pool' | 'all';

/** One gzipped NDJSON object of a build. Check `bytes`, `sha256` and `rows` after download. */
export interface BookShardLink {
  /** Short-lived signed link; it lapses at the export's `expiresAt`. */
  url: string;
  rows: number;
  bytes: number;
  /** Hex SHA-256 of the gzipped bytes. */
  sha256: string;
}

export interface BookExportResponse {
  /** The build's position: resume the stream from `(epoch, seq)` after loading it. */
  epoch: string;
  seq: number;
  builtAt: string;
  listings: number;
  level: BookDataLevel;
  /** The build's shards. Each line is a whole listing at your level, price fee-inclusive ("12.34"). */
  files: BookShardLink[];
  expiresAt: string;
  stream: { path: string; encodings: BookStreamEncoding[] };
}

/** GET /market/pool: a read-only login to the pool Redis, priced for your account. */
export interface PoolAccessResponse {
  /** `rediss://user:password@host:port`: connect with it as is, with no INFO-based ready check. */
  url: string;
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string;
  level: BookDataLevel;
  /** Most listings held per item and phase. */
  depth: number;
  /** Instant listings held per item and phase when it has that many. */
  instantMin: number;
  keys: {
    /** Hash: item key → item JSON. */
    items: string;
    /** Prefix: + item key is a hash of listing id → listing JSON at your level. */
    rows: string;
    /** Prefix: + item key is a hash of listing id → your price ("12.34"). */
    prices: string;
    /** Stream: `type` (item.add, price.update, item.remove) and `data` `{ id, itemKey }`. */
    stream: string;
    /** Hash: `t`, `frozen`, `depth`, `instantMin`, `gen`. */
    state: string;
    /** Hash: `ready` is `1` once your prices are complete. */
    meta: string;
  };
}

/** Per-listing detail. Minimal: wear and seed. Extended adds paint index and stickers; full adds the rest. */
export interface BookDetail {
  wear?: number;
  seed?: number;
  paintIndex?: number;
  stickers?: string[];
  assetId?: string;
  inspect?: string;
  revertRefundPercent?: number;
  /** SteamID64 of the account holding the item, where the source names it. */
  sellerSteamId?: string;
}

/** The stream's first message, before any subscribe. `epoch` is null until the book has one. */
export interface BookHello {
  epoch: string | null;
  seq: number;
  level: BookDataLevel;
  /** Whether `listings` may be subscribed without naming items. */
  firehose: boolean;
  /** Most items one subscribe may name. */
  itemCap: number;
}

// ── Trades ───────────────────────────────────────────────────────────
export interface BuyItem {
  /** From `MarketListing.id`. Provide exactly one of `listingId` or `listingRawId`. */
  listingId?: ListingId | string;
  /** Raw listing id. Alternative to `listingId`. */
  listingRawId?: string;
  /** Decimal max acceptable unit price, e.g. "5.50". */
  maxPrice: string;
  /** Your own ref for this item. Unique per request; addressable on cancel. */
  externalId?: string;
  /** `same_item`: if the listing is gone by purchase time, buy the cheapest other listing of the
   *  same item, phase and delivery tier at or under `maxPrice` instead. Default `none`. */
  fallback?: 'none' | 'same_item';
  /** Never fill below this `revertRefundPercent`, on this listing or on any fallback or failover. Default: no minimum. */
  minRevertRefundPercent?: number;
}

export interface BuyBody {
  items: BuyItem[];
  tradeUrl?: string;
  externalId?: string;
}

export interface BuyResponse {
  id: TradeId;
  status: TradeStatus;
  itemCount: number;
  totalPrice: number;
  createdAt: string;
}

export interface QuickBuyBody {
  itemId: ItemId | string;
  /** Decimal max acceptable unit price, e.g. "5.50". */
  maxPrice: string;
  amount: number;
  delivery: DeliveryMode;
  /** Doppler phase to buy. Priced against that phase's floor for the requested delivery mode; combines with either. Many phases have no instant listing — check `phases[].instant` on `market.prices()` first. */
  phase?: DopplerPhase;
  tradeUrl?: string;
  externalId?: string;
  /** One ref per requested unit, applied in order. Must be exactly `amount` entries. */
  externalIds?: string[];
  /** Never fill below this `revertRefundPercent`, on any market. Default: no minimum. */
  minRevertRefundPercent?: number;
}

export interface QuickBuyResponse {
  id: TradeId;
  status: TradeStatus;
  requestedCount: number;
  itemCount: number;
  totalPrice: number;
  createdAt: string;
}

export interface TradeItem {
  /** Stable per-item handle. Pass this — or your own `externalId` — when cancelling. */
  id: string;
  /** Your own per-item ref, when you supplied one at buy time. Also accepted by cancel. */
  externalId?: string;
  name: string | null;
  marketHashName: string | null;
  type: string | null;
  iconUrl: string | null;
  price: number;
  exterior?: string;
  rarity?: string;
  color?: string;
  phase?: string;
  wear?: string;
  paintSeed?: number;
  stickers?: Array<{ name: string; slot: number; wear?: number; iconUrl: string }>;
  charm?: { name: string; pattern?: string; iconUrl: string };
  delivery?: string;
  status?: TradeStatus;
  tradable?: boolean;
  /**
   * Steam trade offer carrying this item, once one is sent. Items delivered together share one
   * offer; a multi-item trade can arrive as several. If the offer is re-sent, this is the latest.
   */
  offerId?: string;
  /** Set when `status` is `failed` or `declined` — one of the stable TradeFailureCode values. */
  error?: TradeFailureCode;
  /** Raw reason for debugging, with no market named (e.g. "market:ITEM_SOLD item already sold"). Not stable — don't switch on it. */
  errorDetail?: string;
  /**
   * Quick buys only. On a `failed` item whose book moved above your `maxPrice` before it filled: the
   * fee-inclusive USD price a quick buy for the same item would have to bid when it failed — the same
   * figure a synchronous `PRICE_BELOW_MINIMUM` returns as `meta.minPrice`. Absent when your bid still
   * cleared (the listing was simply taken first).
   */
  minPrice?: number;
  /**
   * Listing buys only. On a `failed` item with error `PRICE_CHANGED`, when the listing was repriced
   * above your `maxPrice` before it filled: what the same listing costs now, fee-inclusive like
   * `price`. Send a new buy for the listing with a `maxPrice` at or above it to buy it anyway.
   * Absent when the market refused without naming the new price.
   */
  newPrice?: number;
  /**
   * Present only on refunded buy items (failed/canceled/declined/reverted): what was returned to your
   * balance, in the trade currency. Equals `price` on everything except a buyer revert after delivery
   * (`reverted` with the trade's `revertedBy: 'user'`), which returns the share the listing's
   * `revertRefundPercent` named, possibly 0. Sell items never carry it.
   */
  refundAmount?: number;
  /** The buyer-revert refund share of the order actually placed. Absent until it fills, or if unknown. Sell items never carry it. */
  revertRefundPercent?: number;
}

export interface Trade {
  id: TradeId;
  type: TradeType;
  userId: string;
  steamId: string;
  tradeUrl: string;
  /** Single-item trades only. A multi-item trade can span several offers: read `items[].offerId`. */
  offerId?: string;
  externalId?: string;
  status: TradeStatus;
  game: string;
  items: TradeItem[];
  summary: { total: number; delivered: number; completed: number; failed: number };
  totalPrice: number;
  currency: Currency;
  holdEndDate?: string;
  settledAt?: string;
  revertedBy?: 'supplier' | 'user';
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TransactionListResponse {
  items: Trade[];
  nextCursor: string | null;
}

export interface MerchantTradeListResponse {
  items: Trade[];
  nextCursor: string | null;
  /** Set only when the request asked for a numbered `page`. */
  total?: number;
  page?: number;
  totalPages?: number;
}

/**
 * `cancel_requested`: the supplier only took a request the seller may still beat by delivering.
 * The item stays `pending` and refunds in full once the seller's side cancels.
 */
export type CancelItemStatus = 'cancelled' | 'cancel_requested' | 'failed';

export interface CancelItemResponse {
  itemId: string;
  status: CancelItemStatus;
}

export interface CancelTradeItemOutcome {
  itemId: string;
  externalId?: string;
  status: CancelItemStatus;
  /** Stable error key when the cancel was refused. */
  reason?: string;
}

export interface CancelTradeResponse {
  tradeId: TradeId;
  requested: number;
  cancelled: number;
  /** Items whose cancel is only a request so far. */
  cancelRequested: number;
  failed: number;
  items: CancelTradeItemOutcome[];
}

// ── Sell (own-bots) ──────────────────────────────────────────────────
/** GET market/sell/prices */
export interface SellPricesQuery {
  search?: string;
  /** 1–5000. */
  limit?: number;
}

export interface SellPrice {
  marketHashName: string;
  /** What we pay for this item, USD. */
  deposit: number;
  /** Whether the item is currently buyable by our bots. */
  accepted: boolean;
}

export type SellPricesResponse = SellPrice[];

/** GET market/sell/inventory */
export interface SellInventoryQuery {
  /** Optional; must belong to the user's linked Steam account. */
  tradeUrl?: string;
  /** Force a fresh inventory read instead of the cache. */
  refresh?: boolean;
}

export interface SellInventoryItem {
  /** Encoded item id — pass straight to `sell.create` items[].id. */
  id: string;
  /** Raw Steam asset id. */
  assetid: string;
  name: string;
  marketHashName: string;
  type: string;
  /** Raw Steam icon hash. */
  iconUrl: string;
  tradable: boolean;
  /** Platform reference price, USD; absent when unknown. */
  marketPrice?: number;
  /** What we pay for this item, USD. Send this exact value as the sell price. */
  price: number;
  /** True when a payout quote exists AND the item is tradable. Only accepted items can be sold. */
  accepted: boolean;
  exterior?: string;
  rarity?: string;
  color?: string;
  previewToken?: string;
  /** Float value as a string. */
  wear?: string;
  paintSeed?: number;
  doppler?: { status: number; name: string; paintIndex?: number };
  stickers?: Array<{ name: string; slot: number; wear?: number; iconUrl: string }>;
  charm?: { name: string; pattern?: string; iconUrl: string };
}

export interface SellInventory {
  items: SellInventoryItem[];
  currency: Currency;
  count: number;
}

export interface SellItem {
  /** From `SellInventoryItem.id`. Provide exactly one of `id` or `assetid`. */
  id?: string;
  /** Raw Steam asset id. Alternative to `id`. */
  assetid?: string;
  /** USD decimal — must equal the live quote (`SellInventoryItem.price` / `SellPrice.deposit`) to the cent, e.g. "12.50". */
  price: string;
}

export interface SellBody {
  /** 1–100 items. */
  items: SellItem[];
  /** Must belong to the user's linked Steam account. Omit to use their saved trade URL. */
  tradeUrl?: string;
  externalId?: string;
}

export interface SellResponse {
  id: TradeId;
  status: TradeStatus;
  itemCount: number;
  /** Payout in the wallet currency, at a locked FX rate. */
  totalPrice: number;
  currency: Currency;
  createdAt: string;
}

// ── Filter shapes used by list/search endpoints ──────────────────────
export interface ListSubUsersQuery {
  page?: number;
  limit?: number;
  status?: UserStatus;
  search?: string;
  externalId?: string;
}

export interface ListUserLedgerQuery {
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
  /** A numbered page instead of a cursor: adds `total`, `page` and `totalPages` to the response. */
  page?: number;
  /** Free-text search. */
  q?: string;
}

export interface ListLedgerQuery extends ListUserLedgerQuery {
  type?: WalletType;
}

export interface ListUserTransactionsQuery {
  type?: string;
  cursor?: string;
  limit?: number;
}

export interface ListMerchantTradesQuery {
  type?: TradeType;
  status?: TradeStatus;
  subUserId?: SubUserRef;
  itemName?: string;
  externalId?: string;
  offerId?: string;
  tradeId?: TradeRef;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
  /** A numbered page instead of a cursor: adds `total`, `page` and `totalPages` to the response. */
  page?: number;
  /** Free-text search. */
  q?: string;
}

export interface ListSubUserTradesQuery {
  type?: TradeType;
  status?: TradeStatus;
  itemName?: string;
  externalId?: string;
  offerId?: string;
  tradeId?: TradeRef;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
  /** A numbered page instead of a cursor: adds `total`, `page` and `totalPages` to the response. */
  page?: number;
  /** Free-text search. */
  q?: string;
}

export interface SearchQuery {
  q?: string;
  weapon?: string;
  rarity?: string;
  wear?: string;
  category?: ItemCategory;
  itemType?: string;
  tags?: string;
  paintIndex?: number;
  collection?: string;
  priceMin?: number;
  priceMax?: number;
  sort?: SearchSort;
  /**
   * A named order for the default grid (no `q`, `sort` relevance), e.g. `bestDeals` or
   * `bestDeals20`. A missing or unknown profile returns the default order, never an error.
   */
  profile?: StorefrontProfile;
  page?: number;
  limit?: number;
}

/** What a custom search can weigh. Entries with no data for a field score 0 on it. */
export type SearchWeight = 'price' | 'liquidity' | 'popularity' | 'discount' | 'listings';

/** Lists match any of their values, up to 50. Prices are in dollars, fee included. */
export interface CustomSearchFilters {
  weapon?: string | string[];
  rarity?: string | string[];
  wear?: string | string[];
  category?: string | string[];
  item_type?: string | string[];
  collection?: string | string[];
  tags?: ('Normal' | 'StatTrak' | 'Souvenir')[];
  paint_index?: number;
  phase?: DopplerPhase;
  min_price?: number;
  max_price?: number;
  min_listings?: number;
}

export interface CustomSearchBody {
  q?: string;
  /**
   * The order: each field's percentile among the matching entries times its weight (-10 to 10),
   * summed, highest first. A negative weight prefers low values. `{ price: 1 }` is highest to lowest.
   * Omit for the default order.
   */
  weights?: Partial<Record<SearchWeight, number>>;
  /** Item ids shown first, in this order, up to 100. They still have to match the filters. */
  pinned?: string[];
  filters?: CustomSearchFilters;
  page?: number;
  limit?: number;
}

export interface MarketPricesQuery {
  page?: number;
  /** 1–500 per page, or -1 to return the whole catalog in one response. */
  limit?: number;
}

export interface MarketLiveQuery {
  page?: number;
  /** 1–100 per page. There is no whole-feed form — page through it. */
  limit?: number;
}

export interface ListListingsQuery {
  page?: number;
  limit?: number;
  market?: number;
  /** Filter offers by delivery mode; omit for both. */
  delivery?: DeliveryMode;
  phase?: DopplerPhase;
  wearMin?: number;
  wearMax?: number;
}

export interface ListMarketTradesQuery {
  type?: TradeType;
  cursor?: string;
  limit?: number;
  status?: TradeStatus;
}

export interface StatsQuery {
  from?: string;
  to?: string;
}
