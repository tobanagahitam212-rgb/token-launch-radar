// The token radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// The board ranks EVERY pre-token protocol in the snapshot (342 of 758), never
// a live-token row: a protocol is pre-token when its record carries no token
// (no market cap, no CoinGecko id, no symbol). Live-token protocols are kept
// apart as the market's own values — they are the comparables the model is
// fitted on, never rows of the ranking.
//
// Implied value follows only from the snapshot's own figures, in five steps:
//
//   1. Size curve. log10(mcap) = a + b x log10(TVL), fitted by least squares
//      on the snapshot's live-token comparables (mcap > 0 and TVL > 0).
//   2. Category residual. Each category's median log-residual against the
//      curve, shrunk toward 0 with prior weight 8 (n / (n + 8)) and clamped
//      to [-0.5, +0.5] in log10, so a one-protocol category cannot swing a row.
//   3. Growth, asymmetric. change_7d is clamped to [-60, +120] per cent;
//      a fall is weighted 0.45, a rise 0.18 — steep drops hurt more than
//      spikes help. Unreported growth counts as 1.0 and is flagged.
//   4. Maturity. 0.85 + 0.30 x min(age, 1095) / 1095; unknown age counts as
//      0.95 and is flagged. Ages are counted from the snapshot's as_of.
//   5. Breadth. 1 + 0.04 x ln(chains).
//
//   implied = 10^(a + b x log10(TVL)) x 10^(category residual) x growth
//             x maturity x breadth x off-list
//
// The off-list factor (x0.10) is a policy overlay, not a fitted value: rows
// that fail the house watchlist's product test (an excluded category, a
// versioned name, a wrapped / staked name, an exchange-prefixed name) are
// discounted and badged, with the undiscounted figure shown in the detail
// view. No protocol name is ever special-cased: the same function scores
// every row, and the same seeded bootstrap scores every rank range.
//
// Validation is computed by this same file, held out: 2-fold cross-validation
// on the live comparables, by slug-hash parity, for the flat 0.25x multiple,
// the size curve alone, and the full value model; plus the share of held-out
// comparables inside the model's 80% prediction interval. Rank ranges come
// from 200 bootstrap resamples of the comparables with a fixed seed.

import { farmEconomics, farmSteps, stepText } from './farm.ts';
import type {
  BoardRow,
  CategoryBenchmark,
  LiveRow,
  ModelConstants,
  RadarData,
  RadarRow,
  Snapshot,
  SnapshotProtocol,
  ValidationNumbers,
  WatchStatus,
} from './types.ts';
import { MODEL } from './types.ts';

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
/** Bootstrap resamples for the rank ranges. */
const BOOTSTRAP_REPS = 200;
/** Fixed seed: the bootstrap is deterministic. */
const BOOTSTRAP_SEED = 0x20261114;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** The house watchlist rule's excluded categories (RULES.txt, the watchlist). */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** A whole word wrapped, staked or staking, in any case. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** A name beginning with an exchange's name. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * A pre-token row's standing against the watchlist rule. Membership is read
 * from the snapshot's own watchlist; the rule is reproduced only to name the
 * reason a row the list leaves out is off it.
 */
export function statusOf(p: SnapshotProtocol, watchlist: ReadonlySet<string>): WatchStatus {
  if (watchlist.has(p.slug)) return { kind: 'watchlist' };
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return { kind: 'off-list', reason: `category: ${p.category}` };
  if (VERSIONED.test(p.name)) return { kind: 'off-list', reason: 'versioned name' };
  if (WRAPPED_WORD.test(p.name)) return { kind: 'off-list', reason: 'wrapped / staked product name' };
  if (EXCHANGE_PREFIX.test(p.name)) return { kind: 'off-list', reason: 'exchange-prefixed name' };
  return { kind: 'below-floor' };
}

/** The fitted size curve, on the snapshot's live-token comparables. */
export interface SizeCurve {
  intercept: number;
  slope: number;
  n: number;
  residSdLog10: number;
}

/** Least-squares fit of log10(mcap) on log10(TVL) over `comps`. */
export function fitSizeCurve(comps: readonly SnapshotProtocol[]): SizeCurve {
  const pts = comps
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({ x: Math.log10(p.tvl_usd), y: Math.log10(p.mcap_usd as number) }));
  const n = pts.length;
  if (n < 3) throw new SnapshotError('snapshot has too few live comparables to fit the size curve');
  let sx = 0;
  let sy = 0;
  for (const pt of pts) {
    sx += pt.x;
    sy += pt.y;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  for (const pt of pts) {
    sxx += (pt.x - mx) * (pt.x - mx);
    sxy += (pt.x - mx) * (pt.y - my);
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = my - slope * mx;
  let ss = 0;
  for (const pt of pts) {
    const r = pt.y - (intercept + slope * pt.x);
    ss += r * r;
  }
  return { intercept, slope, n, residSdLog10: Math.sqrt(ss / Math.max(1, n - 2)) };
}

/** A category's median log-residual against the curve, shrunk and clamped. */
export function categoryResiduals(
  comps: readonly SnapshotProtocol[],
  curve: SizeCurve,
  model: ModelConstants = MODEL,
): Map<string, number> {
  const byCat = new Map<string, number[]>();
  for (const p of comps) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const resid = Math.log10(p.mcap_usd) - (curve.intercept + curve.slope * Math.log10(p.tvl_usd));
    const key = p.category ?? '';
    const arr = byCat.get(key);
    if (arr === undefined) byCat.set(key, [resid]);
    else arr.push(resid);
  }
  const out = new Map<string, number>();
  for (const [key, arr] of byCat) {
    arr.sort((a, b) => a - b);
    const mid = arr.length >> 1;
    const median = arr.length % 2 === 1 ? arr[mid]! : (arr[mid - 1]! + arr[mid]!) / 2;
    const shrunk = median * (arr.length / (arr.length + model.resid_shrink_weight));
    out.set(key, Math.max(-model.resid_clamp_log10, Math.min(model.resid_clamp_log10, shrunk)));
  }
  return out;
}

/** The median of numbers, or null when empty. */
function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The p-th percentile of numbers by nearest rank, or null when empty. */
function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

/** One protocol's scored value, with every factor the dashboard shows. */
export interface ImpliedDetail {
  implied: number;
  sizeCurveUsd: number;
  categoryResidualLog10: number;
  growthPct: number | null;
  growthMultiplier: number;
  maturityMultiplier: number;
  breadthMultiplier: number;
  offListMultiplier: number;
  age: number | null;
  flags: string[];
}

/**
 * The implied value of one protocol: `impliedValue` in the dashboard's words.
 * `applyOffList` is false when the caller scores a live comparable held out
 * for validation — the discount is a policy overlay, not a fitted value.
 */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  curve: SizeCurve,
  residuals: ReadonlyMap<string, number>,
  status: WatchStatus,
  model: ModelConstants = MODEL,
  applyOffList = true,
): ImpliedDetail {
  const age = ageDays(asOf, p.listed_at);
  const flags: string[] = [];
  const sizeCurveUsd = Math.pow(10, curve.intercept + curve.slope * Math.log10(Math.max(1, p.tvl_usd)));
  const catResid = residuals.get(p.category ?? '') ?? 0;

  let growthPct: number | null = null;
  let growthMult = 1;
  if (p.change_7d === null) {
    flags.push('growth unreported');
  } else {
    const raw = p.change_7d;
    growthPct = Math.min(model.growth_cap_pct, Math.max(model.growth_floor_pct, raw));
    if (growthPct !== raw) flags.push(`growth capped: ${fmtPct(raw)} reported, ${fmtPct(growthPct)} used`);
    growthMult = 1 + (growthPct < 0 ? model.growth_down_weight : model.growth_up_weight) * (growthPct / 100);
  }

  let maturityMult: number;
  if (age === null) {
    maturityMult = model.unknown_age_multiplier;
    flags.push('age unknown');
  } else {
    maturityMult = model.maturity_base + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  }

  const breadthMult = 1 + model.breadth_per_ln_chain * Math.log(Math.max(1, p.chains.length));
  const offListMult = applyOffList && status.kind === 'off-list' ? model.off_list_multiplier : 1;
  if (offListMult !== 1) flags.push('off-list: x0.10 discount');

  const implied = Math.max(
    1,
    Math.round(sizeCurveUsd * Math.pow(10, catResid) * growthMult * maturityMult * breadthMult * offListMult),
  );
  return {
    implied,
    sizeCurveUsd: Math.round(sizeCurveUsd),
    categoryResidualLog10: Math.round(catResid * 1e4) / 1e4,
    growthPct,
    growthMultiplier: Math.round(growthMult * 1e4) / 1e4,
    maturityMultiplier: Math.round(maturityMult * 1e4) / 1e4,
    breadthMultiplier: Math.round(breadthMult * 1e4) / 1e4,
    offListMultiplier: offListMult,
    age,
    flags,
  };
}

/** A per-cent figure with one decimal, signed. */
function fmtPct(n: number): string {
  return `${n >= 0 ? '+' : ''}${Math.round(n * 10) / 10}%`;
}

/** A deterministic 32-bit hash of a slug, for the cross-validation folds. */
function slugHash(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A seeded PRNG (mulberry32): the bootstrap is deterministic. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rank rows by implied value, ties by slug: the board's one ordering rule. */
function rankOrder<T extends { implied: number; slug: string }>(scored: readonly T[]): T[] {
  return [...scored].sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/**
 * The 90% bootstrap rank range of every pre-token row: 200 resamples of the
 * live comparables (fixed seed), refit and rescored each time, ranks p5..p95.
 */
export function bootstrapRankRanges(
  preToken: readonly SnapshotProtocol[],
  comps: readonly SnapshotProtocol[],
  asOf: string,
  statuses: ReadonlyMap<string, WatchStatus>,
  model: ModelConstants = MODEL,
): Map<string, { lo: number; hi: number }> {
  const live = comps.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const ranks = new Map<string, number[]>();
  for (const p of preToken) ranks.set(p.slug, []);
  const rand = mulberry32(BOOTSTRAP_SEED);
  for (let rep = 0; rep < BOOTSTRAP_REPS; rep++) {
    const sample: SnapshotProtocol[] = [];
    for (let i = 0; i < live.length; i++) sample.push(live[Math.floor(rand() * live.length)]!);
    let curve: SizeCurve;
    try {
      curve = fitSizeCurve(sample);
    } catch {
      continue;
    }
    const residuals = categoryResiduals(sample, curve, model);
    const scored = preToken.map((p) => ({
      slug: p.slug,
      implied: impliedValue(p, asOf, curve, residuals, statuses.get(p.slug) ?? { kind: 'below-floor' }, model).implied,
    }));
    const ordered = rankOrder(scored);
    ordered.forEach((s, i) => ranks.get(s.slug)!.push(i + 1));
  }
  const out = new Map<string, { lo: number; hi: number }>();
  for (const [slug, arr] of ranks) {
    arr.sort((a, b) => a - b);
    const lo = arr.length === 0 ? 1 : arr[Math.max(0, Math.floor(0.05 * arr.length))]!;
    const hi = arr.length === 0 ? preToken.length : arr[Math.min(arr.length - 1, Math.ceil(0.95 * arr.length) - 1)]!;
    out.set(slug, { lo, hi });
  }
  return out;
}

/** Held-out validation of the value model, by 2-fold cross-validation on the live comparables. */
export function validateModel(snapshot: Snapshot, model: ModelConstants = MODEL): ValidationNumbers {
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const flatErr: number[] = [];
  const curveErr: number[] = [];
  const fullErr: number[] = [];
  const covered: number[] = [];
  for (let fold = 0; fold < 2; fold++) {
    const train = comps.filter((p) => slugHash(p.slug) % 2 !== fold);
    const test = comps.filter((p) => slugHash(p.slug) % 2 === fold);
    const curve = fitSizeCurve(train);
    const residuals = categoryResiduals(train, curve, model);
    const sd = curve.residSdLog10;
    for (const p of test) {
      const actual = Math.log10(p.mcap_usd as number);
      const flat = Math.log10(0.25 * p.tvl_usd);
      const curvePred = curve.intercept + curve.slope * Math.log10(p.tvl_usd);
      const full = impliedValue(p, snapshot.as_of, curve, residuals, { kind: 'below-floor' }, model, false);
      const fullPred = Math.log10(Math.max(1, full.implied));
      flatErr.push(actual - flat);
      curveErr.push(actual - curvePred);
      fullErr.push(actual - fullPred);
      const half = 1.2816 * sd;
      covered.push(actual >= fullPred - half && actual <= fullPred + half ? 1 : 0);
    }
  }
  const rmse = (errs: readonly number[]): number =>
    Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / Math.max(1, errs.length));
  const missX = (errs: readonly number[]): number => {
    const m = medianOf(errs.map((e) => Math.abs(e)));
    return Math.pow(10, m ?? 0);
  };
  const changes = snapshot.protocols
    .map((p) => p.change_7d)
    .filter((c): c is number => typeof c === 'number' && Number.isFinite(c));
  return {
    folds: 2,
    n_held_out: comps.length,
    log_rmse: Math.round(rmse(fullErr) * 1e4) / 1e4,
    median_miss_x: Math.round(missX(fullErr) * 100) / 100,
    flat_log_rmse: Math.round(rmse(flatErr) * 1e4) / 1e4,
    flat_median_miss_x: Math.round(missX(flatErr) * 100) / 100,
    curve_log_rmse: Math.round(rmse(curveErr) * 1e4) / 1e4,
    curve_median_miss_x: Math.round(missX(curveErr) * 100) / 100,
    coverage_80_pct: Math.round((covered.reduce((a, b) => a + b, 0) / Math.max(1, covered.length)) * 1000) / 10,
    exit_trigger_pct: Math.round((percentile(changes, 5) ?? 0) * 100) / 100,
  };
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? Math.round((p.mcap_usd / p.tvl_usd) * 1e4) / 1e4 : null,
    }));
}

/** One category's benchmark, from the snapshot's own live-token comparables. */
export function categoryBenchmarks(snapshot: Snapshot, residuals: ReadonlyMap<string, number>): CategoryBenchmark[] {
  const byCat = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0 || p.category === null) continue;
    const arr = byCat.get(p.category);
    const ratio = p.mcap_usd / p.tvl_usd;
    if (arr === undefined) byCat.set(p.category, [ratio]);
    else arr.push(ratio);
  }
  const out: CategoryBenchmark[] = [];
  for (const [category, ratios] of byCat) {
    const med = medianOf(ratios);
    if (med === null) continue;
    out.push({
      category,
      n: ratios.length,
      median_mcap_tvl: Math.round(med * 1e4) / 1e4,
      residual_log10: Math.round((residuals.get(category) ?? 0) * 1e4) / 1e4,
    });
  }
  out.sort((a, b) => b.median_mcap_tvl - a.median_mcap_tvl || (a.category < b.category ? -1 : 1));
  return out;
}

/** Everything one build needs, fitted once: the board plus the fits it was built from. */
interface BuiltRadar {
  board: BoardRow[];
  curve: SizeCurve;
  residuals: Map<string, number>;
  validation: ValidationNumbers;
}

function buildAll(snapshot: Snapshot, model: ModelConstants): BuiltRadar {
  const watchlist = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter(isPreToken);
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const curve = fitSizeCurve(comps);
  const residuals = categoryResiduals(comps, curve, model);
  const statuses = new Map<string, WatchStatus>();
  for (const p of preToken) statuses.set(p.slug, statusOf(p, watchlist));
  const validation = validateModel(snapshot, model);
  const ranges = bootstrapRankRanges(preToken, comps, snapshot.as_of, statuses, model);

  const scored = preToken.map((p) => {
    const status = statuses.get(p.slug)!;
    const v = impliedValue(p, snapshot.as_of, curve, residuals, status, model);
    const econ = farmEconomics(p, v.implied, v.age, validation.exit_trigger_pct);
    return { p, status, v, econ };
  });
  const ordered = rankOrder(scored.map((s) => ({ ...s, implied: s.v.implied, slug: s.p.slug })));
  const board = ordered.map((s, i) => {
    const range = ranges.get(s.p.slug) ?? { lo: i + 1, hi: i + 1 };
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token',
      age_days: s.v.age,
      implied_value_usd: s.v.implied,
      watch_status: s.status,
      rank_lo_90: range.lo,
      rank_hi_90: range.hi,
      model: {
        base_usd: s.p.tvl_usd,
        size_curve_usd: s.v.sizeCurveUsd,
        category_residual_log10: s.v.categoryResidualLog10,
        growth_pct: s.v.growthPct,
        growth_multiplier: s.v.growthMultiplier,
        maturity_multiplier: s.v.maturityMultiplier,
        breadth_multiplier: s.v.breadthMultiplier,
        off_list_multiplier: s.v.offListMultiplier,
        age_days: s.v.age,
        flags: s.v.flags,
      },
      farm: s.econ,
      farm_steps: farmSteps(s.p, s.v.age, s.econ).map(stepText),
    } satisfies BoardRow;
  });
  return { board, curve, residuals, validation };
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  return buildAll(snapshot, model).board;
}

/** A board row's compact form for data.js. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    watch_status: row.watch_status,
    rank_lo_90: row.rank_lo_90,
    rank_hi_90: row.rank_hi_90,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
    off_list_multiplier: row.model.off_list_multiplier,
    category_residual_log10: row.model.category_residual_log10,
    flags: row.model.flags,
    farm: row.farm,
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const { board, curve, residuals, validation } = buildAll(snapshot, model);
  const live = liveRows(snapshot);
  const beyond = board.filter((r) => r.watch_status.kind !== 'watchlist').length;
  const offList = board.filter((r) => r.watch_status.kind === 'off-list').length;
  const farmVerdicts = {
    farm_now: board.filter((r) => r.farm.verdict === 'farm-now').length,
    marginal: board.filter((r) => r.farm.verdict === 'marginal').length,
    skip: board.filter((r) => r.farm.verdict === 'skip').length,
  };
  const radar: RadarData = {
    as_of: snapshot.as_of,
    // The snapshot's source line carries a URL scheme; the dashboard must
    // not contain one, so the scheme is stripped here. The information
    // (host and fetch time) is kept.
    source: snapshot.source.replace('https://', '').replace('http://', ''),
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    beyond_watchlist: beyond,
    live_size: live.length,
    off_list_size: offList,
    size_curve: {
      intercept: Math.round(curve.intercept * 1e4) / 1e4,
      slope: Math.round(curve.slope * 1e4) / 1e4,
      n: curve.n,
      resid_sd_log10: Math.round(curve.residSdLog10 * 1e4) / 1e4,
    },
    categories: categoryBenchmarks(snapshot, residuals),
    validation,
    farm_verdicts: farmVerdicts,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not a protocol in the snapshot`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'the board repeats a slug';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
