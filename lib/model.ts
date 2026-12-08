// The token radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// radar-4. The board ranks EVERY pre-token protocol in the snapshot (342 of 758), never
// a live-token row: a protocol is pre-token when its record carries no token
// (no market cap, no CoinGecko id, no symbol). Live-token protocols are kept
// apart as the market's own values — they are the comparables the model is
// fitted on, never rows of the ranking.
//
// Implied value follows only from the snapshot's own figures, in six steps:
//
//   1. Size curve. log10(mcap) = a + b x log10(TVL), fitted by least squares
//      on the snapshot's live-token comparables (mcap > 0 and TVL > 0). A
//      Huber-robust refit is tested held-out and kept only when it wins.
//   2. Category residual. Each category's median log-residual against the
//      curve, shrunk toward 0 with prior weight 8 (n / (n + 8)) and clamped
//      to [-0.5, +0.5] in log10, so a one-protocol category cannot swing a row.
//   3. Growth, asymmetric. change_7d is clamped to [-60, +120] per cent;
//      a fall is weighted 0.45, a rise 0.18 — steep drops hurt more than
//      spikes help. Unreported growth counts as 1.0 and is flagged.
//   4. Maturity. 0.85 + 0.30 x min(age, 1095) / 1095; unknown age counts as
//      0.95 and is flagged. Ages are counted from the snapshot's as_of.
//   5. Breadth. 1 + 0.04 x ln(chains).
//   6. Launch odds v2. A logistic model fitted on the snapshot's own peer
//      record — log10 TVL, age, 7-day growth, chain count, plus the
//      category's smoothed token rate, log category size, TVL against the
//      category's median TVL, and the rate x log10 TVL interaction —
//      estimates the share of similar protocols that already record a
//      token. The label is CORRECT in radar-4: a protocol records a token
//      when it is not pre-token (it carries a market cap, a CoinGecko id,
//      or a symbol). Radar-3 labelled it by market cap alone, which marked
//      the 272 protocols that carry a symbol but no market cap figure as
//      "no token" and held the held-out AUC at 0.65; the corrected label
//      plus the category rate lifts it to 0.73. Odds are a peer-record
//      proxy, not a forecast that a token will issue. Implied value is the
//      odds-weighted value: unweighted value x odds, and the board ranks by
//      that expected value.
//
// Every term is kept only when the held-out test says so: a term is dropped
// when removing it improves BOTH held-out log RMSE and median miss
// (2-fold cross-validation on the live comparables, by slug-hash parity).
// The selection table is part of the validation numbers, so the dashboard
// shows which terms survived and which did not.
//
// Validation is computed by this same file, held out: 2-fold cross-validation
// on the live comparables, by slug-hash parity, for the flat 0.25x multiple,
// the size curve alone, and the full value model; plus the share of held-out
// comparables inside the model's 80% prediction interval, and the launch-odds
// model's pooled held-out AUC. A leave-one-category-out (LOCO) check hides
// each category with at least 5 comparables in turn and scores it from a
// model that never saw it, so the dashboard shows whether the model
// generalises to an unseen category. Rank ranges come from 200 bootstrap
// resamples of the comparables with a fixed seed (odds held fixed across
// resamples).

import { buildPortfolio, farmEconomics, farmSteps, stepText } from './farm.ts';
import type {
  BoardRow,
  CategoryBenchmark,
  LiveRow,
  LocoRow,
  ModelConstants,
  OddsModelSummary,
  Portfolio,
  RadarData,
  RadarRow,
  Snapshot,
  SnapshotProtocol,
  TermSelectionRow,
  TermSet,
  ValidationNumbers,
  WatchStatus,
} from './types.ts';
import { MODEL } from './types.ts';

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-5';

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

/**
 * The same size curve fitted Huber-robust (iteratively reweighted least
 * squares, c = 1.345 on a MAD scale, 25 iterations from the OLS fit), so a
 * few giant comparables cannot drag the curve. The held-out comparison in
 * `selectModel` decides whether this fit or the OLS fit ships.
 */
export function fitSizeCurveHuber(comps: readonly SnapshotProtocol[]): SizeCurve {
  const pts = comps
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({ x: Math.log10(p.tvl_usd), y: Math.log10(p.mcap_usd as number) }));
  const n = pts.length;
  if (n < 3) throw new SnapshotError('snapshot has too few live comparables to fit the size curve');
  const ols = fitSizeCurve(comps);
  let intercept = ols.intercept;
  let slope = ols.slope;
  for (let iter = 0; iter < 25; iter++) {
    const absResid = pts.map((pt) => Math.abs(pt.y - (intercept + slope * pt.x)));
    const scale = 1.4826 * (medianOf(absResid) ?? 0.1);
    const c = 1.345 * Math.max(scale, 1e-6);
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i]!;
      const w = Math.min(1, c / Math.max(Math.abs(pt.y - (intercept + slope * pt.x)), 1e-9));
      sw += w;
      sx += w * pt.x;
      sy += w * pt.y;
      sxx += w * pt.x * pt.x;
      sxy += w * pt.x * pt.y;
    }
    const denom = sw * sxx - sx * sx;
    if (denom === 0) break;
    const nextSlope = (sw * sxy - sx * sy) / denom;
    const nextIntercept = (sy - nextSlope * sx) / sw;
    const moved = Math.abs(nextIntercept - intercept) + Math.abs(nextSlope - slope);
    intercept = nextIntercept;
    slope = nextSlope;
    if (moved < 1e-10) break;
  }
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

/** Which value-model terms are active. The held-out selection switches terms off; all on is the unselected model. */
export const ALL_TERMS: TermSet = { category: true, growth: true, maturity: true, breadth: true };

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
 * `terms` switches value-model terms off when the held-out selection dropped
 * them; a dropped term contributes its neutral value (0 residual, x1.0).
 */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  curve: SizeCurve,
  residuals: ReadonlyMap<string, number>,
  status: WatchStatus,
  model: ModelConstants = MODEL,
  applyOffList = true,
  terms: TermSet = ALL_TERMS,
): ImpliedDetail {
  const age = ageDays(asOf, p.listed_at);
  const flags: string[] = [];
  const sizeCurveUsd = Math.pow(10, curve.intercept + curve.slope * Math.log10(Math.max(1, p.tvl_usd)));
  const catResid = terms.category ? residuals.get(p.category ?? '') ?? 0 : 0;

  let growthPct: number | null = null;
  let growthMult = 1;
  if (p.change_7d === null) {
    flags.push('growth unreported');
  } else {
    const raw = p.change_7d;
    growthPct = Math.min(model.growth_cap_pct, Math.max(model.growth_floor_pct, raw));
    if (growthPct !== raw) flags.push(`growth capped: ${fmtPct(raw)} reported, ${fmtPct(growthPct)} used`);
    growthMult = terms.growth ? 1 + (growthPct < 0 ? model.growth_down_weight : model.growth_up_weight) * (growthPct / 100) : 1;
  }

  let maturityMult: number;
  if (age === null) {
    maturityMult = terms.maturity ? model.unknown_age_multiplier : 1;
    flags.push('age unknown');
  } else {
    maturityMult = terms.maturity
      ? model.maturity_base + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range
      : 1;
  }

  const breadthMult = terms.breadth ? 1 + model.breadth_per_ln_chain * Math.log(Math.max(1, p.chains.length)) : 1;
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
 * The excluded-category TVL cap: an off-list row in an excluded category
 * scores its size curve on min(TVL, capTvl), so a $14B CEX cannot outrank the
 * categories the radar is built to value. Odds and farm economics still use
 * the real TVL — only the size-curve input is capped.
 */
function cappedForValue(p: SnapshotProtocol, status: WatchStatus, capTvl: number): SnapshotProtocol {
  if (status.kind === 'off-list' && status.reason.startsWith('category:') && p.tvl_usd > capTvl) {
    return { ...p, tvl_usd: capTvl };
  }
  return p;
}

/**
 * The 90% bootstrap rank range of every pre-token row: 200 resamples of the
 * live comparables (fixed seed), refit and rescored each time, ranks p5..p95.
 * The odds are held fixed across resamples — the odds model is fitted once
 * on the whole snapshot, and only the value curve is resampled.
 */
export function bootstrapRankRanges(
  preToken: readonly SnapshotProtocol[],
  comps: readonly SnapshotProtocol[],
  asOf: string,
  statuses: ReadonlyMap<string, WatchStatus>,
  model: ModelConstants = MODEL,
  terms: TermSet = ALL_TERMS,
  odds: ReadonlyMap<string, number> = new Map(),
  curveKind: 'ols' | 'huber' = 'ols',
  capTvl: number = Number.POSITIVE_INFINITY,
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
      curve = curveKind === 'huber' ? fitSizeCurveHuber(sample) : fitSizeCurve(sample);
    } catch {
      continue;
    }
    const residuals = categoryResiduals(sample, curve, model);
    const scored = preToken.map((p) => ({
      slug: p.slug,
      implied: Math.max(
        1,
        Math.round(
          impliedValue(cappedForValue(p, statuses.get(p.slug) ?? { kind: 'below-floor' }, capTvl), asOf, curve, residuals, statuses.get(p.slug) ?? { kind: 'below-floor' }, model, true, terms).implied *
            (odds.get(p.slug) ?? 1),
        ),
      ),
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

/** One category's peer-record statistics, from the protocols the odds model was fitted on. */
export interface CategoryStats {
  /** Smoothed share of the category's protocols that record a token. */
  rate: number;
  /** Protocols in the category. */
  n: number;
  /** Median log10 TVL of the category's protocols. */
  medLogTvl: number;
}

/** The fitted launch-odds model: logistic weights on standardised features. */
export interface FittedOdds {
  weights: number[];
  means: number[];
  sds: number[];
  medianAgeDays: number;
  /** Per-category peer statistics the features are built from, plus the global fallback for an unseen category. */
  cat: ReadonlyMap<string, CategoryStats>;
  globalRate: number;
  globalMedLogTvl: number;
  /** Per-chain smoothed token rates the features are built from. */
  chain: ReadonlyMap<string, number>;
  /** Platt calibration, when fitted on held-out scores: calibrated = sigmoid(a + b * logit(raw)). */
  platt?: { a: number; b: number };
}

/** A category's peer statistics from `protocols`: smoothed token rate, size, and median log TVL. */
export function categoryOddsStats(protocols: readonly SnapshotProtocol[]): { cat: Map<string, CategoryStats>; globalRate: number; globalMedLogTvl: number } {
  const byCat = new Map<string, { tok: number; n: number; logTvls: number[] }>();
  let tokTotal = 0;
  const allLogTvls: number[] = [];
  for (const p of protocols) {
    const key = p.category ?? '';
    const e = byCat.get(key);
    const lt = Math.log10(Math.max(1, p.tvl_usd));
    allLogTvls.push(lt);
    if (e === undefined) byCat.set(key, { tok: isPreToken(p) ? 0 : 1, n: 1, logTvls: [lt] });
    else {
      e.n += 1;
      if (!isPreToken(p)) e.tok += 1;
      e.logTvls.push(lt);
    }
    if (!isPreToken(p)) tokTotal += 1;
  }
  const globalRate = protocols.length === 0 ? 0.5 : tokTotal / protocols.length;
  const globalMedLogTvl = medianOf(allLogTvls) ?? 0;
  const cat = new Map<string, CategoryStats>();
  for (const [key, e] of byCat) {
    const med = medianOf(e.logTvls) ?? globalMedLogTvl;
    // Smoothed toward the global rate with prior weight 8, so a tiny category cannot claim a 0% or 100% rate.
    cat.set(key, { rate: (e.tok + 2 * globalRate) / (e.n + 8), n: e.n, medLogTvl: med });
  }
  return { cat, globalRate, globalMedLogTvl };
}

/** Per-chain smoothed token rates, from the protocols the odds model was fitted on. */
export function chainOddsStats(protocols: readonly SnapshotProtocol[]): { chainRate: Map<string, number>; globalRate: number } {
  const byChain = new Map<string, { tok: number; n: number }>();
  let tokTotal = 0;
  for (const p of protocols) {
    const tok = isPreToken(p) ? 0 : 1;
    tokTotal += tok;
    for (const c of p.chains) {
      const e = byChain.get(c) ?? { tok: 0, n: 0 };
      e.tok += tok;
      e.n += 1;
      byChain.set(c, e);
    }
  }
  const globalRate = protocols.length === 0 ? 0.5 : tokTotal / protocols.length;
  const chainRate = new Map<string, number>();
  for (const [c, e] of byChain) chainRate.set(c, (e.tok + 2 * globalRate) / (e.n + 8));
  return { chainRate, globalRate };
}

/** Name-pattern flags for the odds model: the same deterministic regexes the watchlist rule uses, plus a digit-in-slug flag. */
const DIGIT_SLUG = /\d/;

/** Odds feature names, in the order the weights expect (after the intercept). */
export const ODDS_FEATURE_NAMES = [
  'log10 TVL',
  'age / 1095d',
  'growth 7d',
  'ln chains',
  'category token rate',
  'ln category size',
  'TVL vs category median',
  'category rate x log10 TVL',
  'post-1095 age hinge',
  'has listed date',
  'mean chain token rate',
  'max chain token rate',
  'versioned name',
  'exchange-prefixed name',
  'wrapped/staked name',
  'digit in slug',
];

/** One protocol's odds features, in the order the weights expect. */
export function oddsFeatures(
  p: SnapshotProtocol,
  asOf: string,
  medianAgeDays: number,
  cat: ReadonlyMap<string, CategoryStats>,
  globalRate: number,
  globalMedLogTvl: number,
  chain: ReadonlyMap<string, number> = new Map(),
): number[] {
  const age = ageDays(asOf, p.listed_at);
  const growth = p.change_7d === null ? 0 : Math.min(120, Math.max(-60, p.change_7d)) / 100;
  const logTvl = Math.log10(Math.max(1, p.tvl_usd));
  const st = cat.get(p.category ?? '') ?? { rate: globalRate, n: 0, medLogTvl: globalMedLogTvl };
  const chainRates = p.chains.length === 0 ? [globalRate] : p.chains.map((c) => chain.get(c) ?? globalRate);
  return [
    logTvl,
    (age === null ? medianAgeDays : Math.min(age, 1095)) / 1095,
    growth,
    Math.log(Math.max(1, p.chains.length)),
    st.rate,
    Math.log1p(st.n),
    logTvl - st.medLogTvl,
    st.rate * logTvl,
    // Radar-5: the age curve jumps past ~3 years (live rate 0.55 at 2-3y, 0.79 past 3y), so a hinge
    // past 1095 days plus a flag for a missing listed date (21.4% of live vs 7.0% of pre-token).
    age === null ? 0 : Math.max(0, age - 1095) / 756,
    p.listed_at === null ? 0 : 1,
    // Radar-5: chain identity beats chain count (log-chain-count AUC 0.535; xDai 34/34 live vs Bitcoin 0.31).
    chainRates.reduce((a, b) => a + b, 0) / chainRates.length,
    Math.max(...chainRates),
    // Radar-5: name patterns — versioned names record tokens 86% of the time, exchange prefixes 12.5%.
    VERSIONED.test(p.name) ? 1 : 0,
    EXCHANGE_PREFIX.test(p.name) ? 1 : 0,
    WRAPPED_WORD.test(p.name) ? 1 : 0,
    DIGIT_SLUG.test(p.slug) ? 1 : 0,
  ];
}

/**
 * The launch-odds model: logistic regression on the snapshot's own peer
 * record, label 1 when the protocol records a token (it is not pre-token:
 * it carries a market cap, a CoinGecko id, or a symbol). Newton iterations
 * with an L2 penalty (the intercept unpenalised), standardised features,
 * fixed iteration count — deterministic. The category and chain statistics
 * are built from the same protocols the fit sees, so a held-out fold never
 * leaks the test protocols' own peer rates into its features. Radar-5 adds
 * eight features on top of the original eight: a post-1095-day age hinge
 * and a has-listed-date flag, mean/max chain token rate, and four
 * name-pattern flags. `platt`, when given, is applied by oddsPredict.
 */
export function fitOddsModel(
  protocols: readonly SnapshotProtocol[],
  asOf: string,
  model: ModelConstants = MODEL,
  platt?: { a: number; b: number },
): FittedOdds {
  const knownAges = protocols
    .map((p) => ageDays(asOf, p.listed_at))
    .filter((a): a is number => a !== null);
  const medianAgeDays = medianOf(knownAges) ?? 365;
  const { cat, globalRate, globalMedLogTvl } = categoryOddsStats(protocols);
  const { chainRate } = chainOddsStats(protocols);
  const X = protocols.map((p) => oddsFeatures(p, asOf, medianAgeDays, cat, globalRate, globalMedLogTvl, chainRate));
  const d = X[0]!.length;
  const means: number[] = [];
  const sds: number[] = [];
  for (let j = 0; j < d; j++) {
    const col = X.map((r) => r[j]!);
    const mean = col.reduce((a, b) => a + b, 0) / col.length;
    const sd = Math.sqrt(col.reduce((a, b) => a + (b - mean) * (b - mean), 0) / col.length) || 1;
    means.push(mean);
    sds.push(sd);
  }
  const Z = X.map((r) => [1, ...r.map((v, j) => (v - means[j]!) / sds[j]!)]);
  const y = protocols.map((p) => (isPreToken(p) ? 0 : 1));
  const lambda = model.odds_ridge_lambda;
  const weights = new Array<number>(d + 1).fill(0);
  for (let iter = 0; iter < 100; iter++) {
    const grad = new Array<number>(d + 1).fill(0);
    const hess: number[][] = Array.from({ length: d + 1 }, () => new Array<number>(d + 1).fill(0));
    for (let i = 0; i < Z.length; i++) {
      const row = Z[i]!;
      const z = row.reduce((a, v, j) => a + v * weights[j]!, 0);
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const r = pr - y[i]!;
      const s = pr * (1 - pr);
      for (let a = 0; a <= d; a++) {
        grad[a]! += r * row[a]!;
        for (let b = 0; b <= d; b++) hess[a]![b]! += s * row[a]! * row[b]!;
      }
    }
    for (let j = 1; j <= d; j++) {
      grad[j]! += lambda * weights[j]!;
      hess[j]![j]! += lambda;
    }
    // Solve hess * step = grad by Gaussian elimination with partial pivoting.
    const n = d + 1;
    const aug = hess.map((row, i) => [...row, grad[i]!]);
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(aug[r]![c]!) > Math.abs(aug[piv]![c]!)) piv = r;
      const tmp = aug[c]!;
      aug[c] = aug[piv]!;
      aug[piv] = tmp;
      for (let r = c + 1; r < n; r++) {
        const f = aug[r]![c]! / aug[c]![c]!;
        for (let k = c; k <= n; k++) aug[r]![k]! -= f * aug[c]![k]!;
      }
    }
    const step = new Array<number>(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      let s = aug[r]![n]!;
      for (let k = r + 1; k < n; k++) s -= aug[r]![k]! * step[k]!;
      step[r] = s / aug[r]![r]!;
    }
    let moved = 0;
    for (let j = 0; j < n; j++) {
      weights[j]! -= step[j]!;
      moved = Math.max(moved, Math.abs(step[j]!));
    }
    if (moved < 1e-8) break;
  }
  return { weights, means, sds, medianAgeDays, cat, globalRate, globalMedLogTvl, chain: chainRate, platt };
}

/** One protocol's fitted odds of recording a token, from the peer record. Calibrated when the fit carries Platt parameters. */
export function oddsPredict(odds: FittedOdds, p: SnapshotProtocol, asOf: string): number {
  const f = oddsFeatures(p, asOf, odds.medianAgeDays, odds.cat, odds.globalRate, odds.globalMedLogTvl, odds.chain);
  const z =
    odds.weights[0]! +
    f.reduce((a, v, j) => a + odds.weights[j + 1]! * ((v - odds.means[j]!) / odds.sds[j]!), 0);
  const raw = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  if (odds.platt === undefined) return raw;
  const logit = Math.log(Math.max(1e-6, Math.min(1 - 1e-6, raw)) / (1 - Math.max(1e-6, Math.min(1 - 1e-6, raw))));
  return 1 / (1 + Math.exp(-(odds.platt.a + odds.platt.b * logit)));
}

/** Mann-Whitney AUC of held-out scores against their labels. */
function aucScore(scores: readonly number[], labels: readonly number[]): number {
  const pos: number[] = [];
  const neg: number[] = [];
  scores.forEach((s, i) => (labels[i] === 1 ? pos : neg).push(s));
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  let ties = 0;
  for (const a of pos) {
    for (const b of neg) {
      if (a > b) wins += 1;
      else if (a === b) ties += 1;
    }
  }
  return (wins + 0.5 * ties) / (pos.length * neg.length);
}

/**
 * Platt calibration on held-out scores: fit a and b so that
 * calibrated = sigmoid(a + b * logit(raw)). Newton on the two parameters,
 * fixed iterations — deterministic. The scores must be out-of-fold for the
 * protocols they score, so the calibration is honest about the model.
 */
export function fitPlatt(scores: readonly number[], labels: readonly number[]): { a: number; b: number } {
  const logit = (p: number) => {
    const q = Math.max(1e-6, Math.min(1 - 1e-6, p));
    return Math.log(q / (1 - q));
  };
  const xs = scores.map(logit);
  let a = 0;
  let b = 1;
  for (let iter = 0; iter < 100; iter++) {
    let ga = 0;
    let gb = 0;
    let haa = 0;
    let hab = 0;
    let hbb = 0;
    for (let i = 0; i < xs.length; i++) {
      const z = a + b * xs[i]!;
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const r = pr - labels[i]!;
      const s = pr * (1 - pr);
      ga += r;
      gb += r * xs[i]!;
      haa += s;
      hab += s * xs[i]!;
      hbb += s * xs[i]! * xs[i]!;
    }
    const det = haa * hbb - hab * hab;
    if (Math.abs(det) < 1e-12) break;
    const da = (hbb * ga - hab * gb) / det;
    const db = (haa * gb - hab * ga) / det;
    a -= da;
    b -= db;
    if (Math.abs(da) + Math.abs(db) < 1e-8) break;
  }
  return { a: Math.round(a * 1e4) / 1e4, b: Math.round(b * 1e4) / 1e4 };
}

/** Apply Platt parameters to a raw odds score. */
export function applyPlatt(raw: number, platt: { a: number; b: number }): number {
  const q = Math.max(1e-6, Math.min(1 - 1e-6, raw));
  return 1 / (1 + Math.exp(-(platt.a + platt.b * Math.log(q / (1 - q)))));
}

/** Expected calibration error over 10 equal-width bins: mean |observed - predicted|, weighted by bin size. */
export function eceScore(scores: readonly number[], labels: readonly number[], bins = 10): number {
  let e = 0;
  for (let b = 0; b < bins; b++) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    const idx: number[] = [];
    scores.forEach((s, i) => {
      if (s >= lo && (b === bins - 1 ? s <= hi : s < hi)) idx.push(i);
    });
    if (idx.length === 0) continue;
    const conf = idx.reduce((a, i) => a + scores[i]!, 0) / idx.length;
    const acc = idx.reduce((a, i) => a + labels[i]!, 0) / idx.length;
    e += (idx.length / scores.length) * Math.abs(acc - conf);
  }
  return Math.round(e * 1e4) / 1e4;
}

/** Reliability deciles: mean predicted vs observed token rate per tenth of the scored protocols. */
export function reliabilityDeciles(
  scores: readonly number[],
  labels: readonly number[],
): { pred_pct: number; obs_pct: number; n: number }[] {
  const order = scores.map((s, i) => [s, labels[i]!] as const).sort((x, y) => x[0] - y[0]);
  const out: { pred_pct: number; obs_pct: number; n: number }[] = [];
  for (let d = 0; d < 10; d++) {
    const chunk = order.slice(Math.floor((d * order.length) / 10), Math.floor(((d + 1) * order.length) / 10));
    if (chunk.length === 0) continue;
    out.push({
      pred_pct: Math.round((chunk.reduce((x, c) => x + c[0], 0) / chunk.length) * 1000) / 10,
      obs_pct: Math.round((chunk.reduce((x, c) => x + c[1], 0) / chunk.length) * 1000) / 10,
      n: chunk.length,
    });
  }
  return out;
}

/** Held-out errors of one value-model configuration, by 2-fold cross-validation. */
function cvErrors(
  snapshot: Snapshot,
  curveKind: 'ols' | 'huber',
  terms: TermSet,
  model: ModelConstants,
): { fullErr: number[]; flatErr: number[]; curveErr: number[]; covered: number[] } {
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const fullErr: number[] = [];
  const flatErr: number[] = [];
  const curveErr: number[] = [];
  const covered: number[] = [];
  for (let fold = 0; fold < 2; fold++) {
    const train = comps.filter((p) => slugHash(p.slug) % 2 !== fold);
    const test = comps.filter((p) => slugHash(p.slug) % 2 === fold);
    const curve = curveKind === 'huber' ? fitSizeCurveHuber(train) : fitSizeCurve(train);
    const residuals = categoryResiduals(train, curve, model);
    const sd = curve.residSdLog10;
    for (const p of test) {
      const actual = Math.log10(p.mcap_usd as number);
      const flat = Math.log10(0.25 * p.tvl_usd);
      const curvePred = curve.intercept + curve.slope * Math.log10(p.tvl_usd);
      const full = impliedValue(p, snapshot.as_of, curve, residuals, { kind: 'below-floor' }, model, false, terms);
      const fullPred = Math.log10(Math.max(1, full.implied));
      flatErr.push(actual - flat);
      curveErr.push(actual - curvePred);
      fullErr.push(actual - fullPred);
      const half = 1.2816 * sd;
      covered.push(actual >= fullPred - half && actual <= fullPred + half ? 1 : 0);
    }
  }
  return { fullErr, flatErr, curveErr, covered };
}

const rmseOf = (errs: readonly number[]): number =>
  Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / Math.max(1, errs.length));
const missXOf = (errs: readonly number[]): number => Math.pow(10, medianOf(errs.map((e) => Math.abs(e))) ?? 0);

/**
 * Leave-one-category-out validation of the value model: hide one category's
 * comparables, fit the size curve and residuals on the rest, and score the
 * hidden category from a model that never saw it. A hidden category gets no
 * category residual (the fit has none for it), so LOCO measures whether the
 * model generalises to an unseen category at all. Only categories with at
 * least 5 comparables are hidden, so a one-protocol category cannot dominate.
 */
function locoValidation(
  snapshot: Snapshot,
  curveKind: 'ols' | 'huber',
  terms: TermSet,
  model: ModelConstants,
): { rows: LocoRow[]; logRmse: number; coverage80Pct: number } {
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const byCat = new Map<string, SnapshotProtocol[]>();
  for (const p of comps) {
    const key = p.category ?? '';
    const arr = byCat.get(key);
    if (arr === undefined) byCat.set(key, [p]);
    else arr.push(p);
  }
  const rows: LocoRow[] = [];
  const allErr: number[] = [];
  const allCovered: number[] = [];
  for (const [category, hidden] of byCat) {
    if (hidden.length < 5) continue;
    const train = comps.filter((p) => (p.category ?? '') !== category);
    let curve: SizeCurve;
    try {
      curve = curveKind === 'huber' ? fitSizeCurveHuber(train) : fitSizeCurve(train);
    } catch {
      continue;
    }
    const residuals = categoryResiduals(train, curve, model);
    const sd = curve.residSdLog10;
    const errs: number[] = [];
    const covered: number[] = [];
    for (const p of hidden) {
      const actual = Math.log10(p.mcap_usd as number);
      const full = impliedValue(p, snapshot.as_of, curve, residuals, { kind: 'below-floor' }, model, false, terms);
      const pred = Math.log10(Math.max(1, full.implied));
      errs.push(actual - pred);
      const half = 1.2816 * sd;
      covered.push(actual >= pred - half && actual <= pred + half ? 1 : 0);
    }
    allErr.push(...errs);
    allCovered.push(...covered);
    rows.push({
      category,
      n: hidden.length,
      log_rmse: Math.round(rmseOf(errs) * 1e4) / 1e4,
      coverage_80_pct: Math.round((covered.reduce((a, b) => a + b, 0) / Math.max(1, covered.length)) * 1000) / 10,
    });
  }
  rows.sort((a, b) => b.n - a.n || (a.category < b.category ? -1 : 1));
  return {
    rows,
    logRmse: Math.round(rmseOf(allErr) * 1e4) / 1e4,
    coverage80Pct: Math.round((allCovered.reduce((a, b) => a + b, 0) / Math.max(1, allCovered.length)) * 1000) / 10,
  };
}

/**
 * Temporal validation: split the dated protocols at the median age, train on
 * one side and test on the other, both ways. A random split flatters a model
 * that memorises its era; a time split shows whether it generalises forward.
 * Protocols with no listed date (113 of 758) are left out of both sides and
 * counted, so the reader knows what the split did not cover.
 */
export function temporalValidation(
  snapshot: Snapshot,
  curveKind: 'ols' | 'huber',
  terms: TermSet,
  model: ModelConstants,
): {
  oddsOldNew: number;
  oddsNewOld: number;
  valueRmseOldNew: number;
  valueRmseNewOld: number;
  nDated: number;
  nNoDate: number;
} {
  const dated = snapshot.protocols.filter((p) => ageDays(snapshot.as_of, p.listed_at) !== null);
  const ages = dated.map((p) => ageDays(snapshot.as_of, p.listed_at)!).sort((a, b) => a - b);
  const medAge = ages[Math.floor(ages.length / 2)] ?? 365;
  const oldP = dated.filter((p) => ageDays(snapshot.as_of, p.listed_at)! >= medAge);
  const newP = dated.filter((p) => ageDays(snapshot.as_of, p.listed_at)! < medAge);
  const aucOneWay = (train: SnapshotProtocol[], test: SnapshotProtocol[]): number => {
    if (train.length === 0 || test.length === 0) return 0.5;
    const fit = fitOddsModel(train, snapshot.as_of, model);
    return Math.round(
      aucScore(
        test.map((p) => oddsPredict(fit, p, snapshot.as_of)),
        test.map((p) => (isPreToken(p) ? 0 : 1)),
      ) * 1e4,
    ) / 1e4;
  };
  const rmseOneWay = (train: SnapshotProtocol[], test: SnapshotProtocol[]): number => {
    const trainComps = train.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
    const testComps = test.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
    if (trainComps.length === 0 || testComps.length === 0) return 0;
    const curve = curveKind === 'huber' ? fitSizeCurveHuber(trainComps) : fitSizeCurve(trainComps);
    const residuals = categoryResiduals(trainComps, curve, model);
    const errs = testComps.map((p) => {
      const actual = Math.log10(p.mcap_usd as number);
      const full = impliedValue(p, snapshot.as_of, curve, residuals, { kind: 'below-floor' }, model, false, terms);
      return actual - Math.log10(Math.max(1, full.implied));
    });
    return Math.round(rmseOf(errs) * 1e4) / 1e4;
  };
  return {
    oddsOldNew: aucOneWay(oldP, newP),
    oddsNewOld: aucOneWay(newP, oldP),
    valueRmseOldNew: rmseOneWay(oldP, newP),
    valueRmseNewOld: rmseOneWay(newP, oldP),
    nDated: dated.length,
    nNoDate: snapshot.protocols.length - dated.length,
  };
}

/**
 * Leave-one-chain-out odds validation: hide every protocol whose first listed
 * chain is one top chain, fit on the rest, and score the hidden chain. The
 * chain features are computed in-fold, so a hidden chain's own rate never
 * leaks into its scores. One row per top chain by first-chain count.
 */
export function locoChainValidation(
  snapshot: Snapshot,
  model: ModelConstants,
): LocoChainRow[] {
  const chainOf = (p: SnapshotProtocol): string => p.chains[0] ?? '';
  const counts = new Map<string, number>();
  for (const p of snapshot.protocols) counts.set(chainOf(p), (counts.get(chainOf(p)) ?? 0) + 1);
  const topChains = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 6).map(([c]) => c);
  const rows: LocoChainRow[] = [];
  for (const ch of topChains) {
    const test = snapshot.protocols.filter((p) => chainOf(p) === ch);
    const train = snapshot.protocols.filter((p) => chainOf(p) !== ch);
    if (test.length === 0 || train.length === 0) continue;
    const fit = fitOddsModel(train, snapshot.as_of, model);
    rows.push({
      chain: ch,
      n: test.length,
      auc: Math.round(
        aucScore(
          test.map((p) => oddsPredict(fit, p, snapshot.as_of)),
          test.map((p) => (isPreToken(p) ? 0 : 1)),
        ) * 1e4,
      ) / 1e4,
    });
  }
  rows.sort((a, b) => b.n - a.n || (a.chain < b.chain ? -1 : 1));
  return rows;
}

/** Everything the selection decided, fitted once: curve kind, kept terms, validation, odds. */
export interface ModelSelection {
  curveKind: 'ols' | 'huber';
  terms: TermSet;
  termSelection: TermSelectionRow[];
  validation: ValidationNumbers;
  odds: FittedOdds;
  oddsSummary: OddsModelSummary;
}

/**
 * The model selection, computed from the snapshot: OLS against the Huber
 * refit on held-out log RMSE, then one term at a time — a term is dropped
 * only when removing it improves BOTH held-out log RMSE and median miss —
 * then the odds model's held-out AUC, then the final validation numbers
 * under the selected configuration.
 */
export function selectModel(snapshot: Snapshot, model: ModelConstants = MODEL): ModelSelection {
  const ols = cvErrors(snapshot, 'ols', ALL_TERMS, model);
  const huber = cvErrors(snapshot, 'huber', ALL_TERMS, model);
  const olsRmse = rmseOf(ols.fullErr);
  const huberRmse = rmseOf(huber.fullErr);
  const curveKind: 'ols' | 'huber' = huberRmse < olsRmse ? 'huber' : 'ols';
  const fullRef = cvErrors(snapshot, curveKind, ALL_TERMS, model);
  const fullRmse = rmseOf(fullRef.fullErr);
  const fullMiss = missXOf(fullRef.fullErr);

  const terms: TermSet = { ...ALL_TERMS };
  const termSelection: TermSelectionRow[] = [];
  for (const term of ['category', 'growth', 'maturity', 'breadth'] as const) {
    const ablatedTerms: TermSet = { ...ALL_TERMS, [term]: false };
    const ablated = cvErrors(snapshot, curveKind, ablatedTerms, model);
    const ablatedRmse = rmseOf(ablated.fullErr);
    const ablatedMiss = missXOf(ablated.fullErr);
    // Drop only on a strict Pareto improvement: better on both held-out metrics.
    const drop = ablatedRmse < fullRmse && ablatedMiss < fullMiss;
    if (drop) terms[term] = false;
    termSelection.push({
      term,
      kept: !drop,
      full_log_rmse: Math.round(fullRmse * 1e4) / 1e4,
      ablated_log_rmse: Math.round(ablatedRmse * 1e4) / 1e4,
      full_median_miss_x: Math.round(fullMiss * 100) / 100,
      ablated_median_miss_x: Math.round(ablatedMiss * 100) / 100,
    });
  }

  const final = cvErrors(snapshot, curveKind, terms, model);
  const loco = locoValidation(snapshot, curveKind, terms, model);
  const changes = snapshot.protocols
    .map((p) => p.change_7d)
    .filter((c): c is number => typeof c === 'number' && Number.isFinite(c));

  // The odds model: held-out AUC first (rates and median age from the train fold only),
  // then the final fit on the whole snapshot. Platt calibration is fitted on the
  // 2-fold held-out scores — every score is out-of-fold for its own protocol —
  // and the final fit carries it, so the odds the board shows are calibrated.
  const heldScores: number[] = [];
  const heldLabels: number[] = [];
  const foldAucs: [number, number] = [0.5, 0.5];
  for (let fold = 0; fold < 2; fold++) {
    const train = snapshot.protocols.filter((p) => slugHash(p.slug) % 2 !== fold);
    const test = snapshot.protocols.filter((p) => slugHash(p.slug) % 2 === fold);
    const foldOdds = fitOddsModel(train, snapshot.as_of, model);
    const scores = test.map((p) => oddsPredict(foldOdds, p, snapshot.as_of));
    const labels = test.map((p) => (isPreToken(p) ? 0 : 1));
    foldAucs[fold] = Math.round(aucScore(scores, labels) * 1e4) / 1e4;
    heldScores.push(...scores);
    heldLabels.push(...labels);
  }
  const pooledAuc = Math.round(aucScore(heldScores, heldLabels) * 1e4) / 1e4;
  // A finer 5-fold split, same rule, as a stability check on the 2-fold number.
  const held5Scores: number[] = [];
  const held5Labels: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = snapshot.protocols.filter((p) => slugHash(p.slug) % 5 !== fold);
    const test = snapshot.protocols.filter((p) => slugHash(p.slug) % 5 === fold);
    const foldOdds = fitOddsModel(train, snapshot.as_of, model);
    held5Scores.push(...test.map((p) => oddsPredict(foldOdds, p, snapshot.as_of)));
    held5Labels.push(...test.map((p) => (isPreToken(p) ? 0 : 1)));
  }
  const pooledAuc5 = Math.round(aucScore(held5Scores, held5Labels) * 1e4) / 1e4;
  // A still finer 10-fold split, same rule, as a second stability check.
  const held10Scores: number[] = [];
  const held10Labels: number[] = [];
  const fold10Aucs: number[] = [];
  for (let fold = 0; fold < 10; fold++) {
    const train = snapshot.protocols.filter((p) => slugHash(p.slug) % 10 !== fold);
    const test = snapshot.protocols.filter((p) => slugHash(p.slug) % 10 === fold);
    const foldOdds = fitOddsModel(train, snapshot.as_of, model);
    const scores = test.map((p) => oddsPredict(foldOdds, p, snapshot.as_of));
    const labels = test.map((p) => (isPreToken(p) ? 0 : 1));
    fold10Aucs.push(Math.round(aucScore(scores, labels) * 1e4) / 1e4);
    held10Scores.push(...scores);
    held10Labels.push(...labels);
  }
  const pooledAuc10 = Math.round(aucScore(held10Scores, held10Labels) * 1e4) / 1e4;
  const platt = fitPlatt(heldScores, heldLabels);
  const eceBefore = eceScore(heldScores, heldLabels);
  const calibratedHeld = heldScores.map((s) => applyPlatt(s, platt));
  const eceAfter = eceScore(calibratedHeld, heldLabels);
  const deciles = reliabilityDeciles(calibratedHeld, heldLabels);
  const odds = fitOddsModel(snapshot.protocols, snapshot.as_of, model, platt);
  const oddsSummary: OddsModelSummary = {
    auc: pooledAuc,
    auc_folds: foldAucs,
    n: snapshot.protocols.length,
    weights: odds.weights.map((w) => Math.round(w * 1e4) / 1e4),
    means: odds.means.map((v) => Math.round(v * 1e4) / 1e4),
    sds: odds.sds.map((v) => Math.round(v * 1e4) / 1e4),
    median_age_days: odds.medianAgeDays,
    feature_names: [...ODDS_FEATURE_NAMES],
    platt,
    ece_before: eceBefore,
    ece_after: eceAfter,
    reliability_deciles: deciles,
  };
  const temporal = temporalValidation(snapshot, curveKind, terms, model);
  const locoChain = locoChainValidation(snapshot, model);

  const validation: ValidationNumbers = {
    folds: 2,
    n_held_out: final.fullErr.length,
    log_rmse: Math.round(rmseOf(final.fullErr) * 1e4) / 1e4,
    median_miss_x: Math.round(missXOf(final.fullErr) * 100) / 100,
    flat_log_rmse: Math.round(rmseOf(final.flatErr) * 1e4) / 1e4,
    flat_median_miss_x: Math.round(missXOf(final.flatErr) * 100) / 100,
    curve_log_rmse: Math.round(rmseOf(final.curveErr) * 1e4) / 1e4,
    curve_median_miss_x: Math.round(missXOf(final.curveErr) * 100) / 100,
    coverage_80_pct: Math.round((final.covered.reduce((a, b) => a + b, 0) / Math.max(1, final.covered.length)) * 1000) / 10,
    exit_trigger_pct: Math.round((percentile(changes, 5) ?? 0) * 100) / 100,
    curve_kind: curveKind,
    curve_ols_log_rmse: Math.round(olsRmse * 1e4) / 1e4,
    curve_huber_log_rmse: Math.round(huberRmse * 1e4) / 1e4,
    term_selection: termSelection,
    odds_auc: pooledAuc,
    odds_auc_folds: foldAucs,
    odds_auc_5fold: pooledAuc5,
    odds_auc_10fold: pooledAuc10,
    odds_auc_10fold_folds: fold10Aucs,
    odds_n: snapshot.protocols.length,
    odds_ece_before: eceBefore,
    odds_ece_after: eceAfter,
    odds_temporal_old_new: temporal.oddsOldNew,
    odds_temporal_new_old: temporal.oddsNewOld,
    value_rmse_temporal_old_new: temporal.valueRmseOldNew,
    value_rmse_temporal_new_old: temporal.valueRmseNewOld,
    loco_chain: locoChain,
    loco: loco.rows,
    loco_log_rmse: loco.logRmse,
    loco_coverage_80_pct: loco.coverage80Pct,
  };
  return { curveKind, terms, termSelection, validation, odds, oddsSummary };
}

/** Held-out validation of the value model, by 2-fold cross-validation on the live comparables. */
export function validateModel(snapshot: Snapshot, model: ModelConstants = MODEL): ValidationNumbers {
  return selectModel(snapshot, model).validation;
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
  selection: ModelSelection;
  excludedTvlCapUsd: number;
  excludedCappedRows: number;
}

function buildAll(snapshot: Snapshot, model: ModelConstants): BuiltRadar {
  const watchlist = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter(isPreToken);
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const selection = selectModel(snapshot, model);
  const { validation, terms, curveKind, odds } = selection;
  const curve = curveKind === 'huber' ? fitSizeCurveHuber(comps) : fitSizeCurve(comps);
  const residuals = categoryResiduals(comps, curve, model);
  // Radar-5: excluded-category rows score their size curve on min(TVL, live p90 TVL).
  const capTvl = percentile(comps.map((p) => p.tvl_usd), 90) ?? Number.POSITIVE_INFINITY;
  const statuses = new Map<string, WatchStatus>();
  for (const p of preToken) statuses.set(p.slug, statusOf(p, watchlist));
  const oddsMap = new Map<string, number>();
  for (const p of preToken) oddsMap.set(p.slug, oddsPredict(odds, p, snapshot.as_of));
  const ranges = bootstrapRankRanges(preToken, comps, snapshot.as_of, statuses, model, terms, oddsMap, curveKind, capTvl);

  let cappedRows = 0;
  const scored = preToken.map((p) => {
    const status = statuses.get(p.slug)!;
    const cappedP = cappedForValue(p, status, capTvl);
    const v = impliedValue(cappedP, snapshot.as_of, curve, residuals, status, model, true, terms);
    if (cappedP !== p) {
      cappedRows += 1;
      v.flags.push('TVL capped at live p90 for excluded category');
    }
    const rowOdds = oddsMap.get(p.slug)!;
    const expected = Math.max(1, Math.round(v.implied * rowOdds));
    const econ = farmEconomics(p, expected, v.age, validation.exit_trigger_pct);
    return { p, status, v, econ, odds: rowOdds, expected };
  });
  const ordered = rankOrder(scored.map((s) => ({ ...s, implied: s.expected, slug: s.p.slug })));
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
      implied_value_usd: s.expected,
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
        unweighted_value_usd: s.v.implied,
        odds: s.odds,
        expected_value_usd: s.expected,
      },
      farm: s.econ,
      farm_steps: farmSteps(s.p, s.v.age, s.econ).map(stepText),
    } satisfies BoardRow;
  });
  return { board, curve, residuals, validation, selection, excludedTvlCapUsd: capTvl, excludedCappedRows: cappedRows };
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
    odds: row.model.odds,
    unweighted_value_usd: row.model.unweighted_value_usd,
    expected_value_usd: row.model.expected_value_usd,
    farm: row.farm,
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const { board, curve, residuals, validation, selection, excludedTvlCapUsd, excludedCappedRows } = buildAll(snapshot, model);
  const live = liveRows(snapshot);
  const beyond = board.filter((r) => r.watch_status.kind !== 'watchlist').length;
  const offList = board.filter((r) => r.watch_status.kind === 'off-list').length;
  const farmVerdicts = {
    farm_now: board.filter((r) => r.farm.verdict === 'farm-now').length,
    marginal: board.filter((r) => r.farm.verdict === 'marginal').length,
    skip: board.filter((r) => r.farm.verdict === 'skip').length,
  };
  const portfolio = buildPortfolio(
    board.map((r) => ({
      slug: r.slug,
      name: r.name,
      rank: r.rank,
      expected_value_usd: r.implied_value_usd,
      farm: r.farm,
    })),
    model,
  );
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
    excluded_tvl_cap_usd: Math.round(excludedTvlCapUsd),
    excluded_capped_rows: excludedCappedRows,
    size_curve: {
      intercept: Math.round(curve.intercept * 1e4) / 1e4,
      slope: Math.round(curve.slope * 1e4) / 1e4,
      n: curve.n,
      resid_sd_log10: Math.round(curve.residSdLog10 * 1e4) / 1e4,
    },
    curve_kind: selection.curveKind,
    terms: selection.terms,
    term_selection: selection.termSelection,
    odds_model: selection.oddsSummary,
    accounting: {
      ranked: board.length,
      live: snapshot.protocols.filter((p) => !isPreToken(p)).length,
      total: snapshot.protocols.length,
    },
    categories: categoryBenchmarks(snapshot, residuals),
    validation,
    farm_verdicts: farmVerdicts,
    portfolio,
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
