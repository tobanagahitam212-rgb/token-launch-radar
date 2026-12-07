// Shared types for the token radar. No logic lives here, so lib/model.ts and
// lib/farm.ts can both import the contract without a circular import.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/**
 * A row's standing against the house watchlist rule, as a discriminated union so
 * the dashboard can never render a row with no status. The rule itself is the
 * one RULES.txt states: floor, no token recorded, not a wrapped / staked /
 * bridged product, not a versioned name, not an exchange-prefixed name.
 */
export type WatchStatus =
  | { kind: 'watchlist' }
  | { kind: 'below-floor' }
  | { kind: 'off-list'; reason: string };

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row's farm economics, all in dollars unless named. */
export interface FarmEconomics {
  /** The plan's deposit, in dollars. */
  deposit_usd: number;
  /** The modelled airdrop value: (deposit / TVL) x implied x drop share. */
  modelled_drop_usd: number;
  /** Estimated gas for the plan's transactions, on the cheapest chain. */
  fees_usd: number;
  /** Transactions in the plan: setup 2 + one a week over the hold + exit 1. */
  tx_count: number;
  /** T-bill carry on the deposit over the hold, at 4.25% a year. */
  carry_usd: number;
  /** modelled_drop_usd - fees_usd - carry_usd. */
  net_usd: number;
  /** net_usd / 2.75 hands-on hours. */
  net_per_hour_usd: number;
  /** 'farm-now' | 'marginal' | 'skip', from net_per_hour_usd and net_usd. */
  verdict: 'farm-now' | 'marginal' | 'skip';
  /** The drop share at which the plan breaks even, in per cent. */
  break_even_drop_pct: number;
  /** The drop share the plan models, in per cent. */
  drop_share_pct: number;
  /** The 5th percentile of the snapshot's change_7d: the exit trigger. */
  exit_trigger_pct: number;
  /** The cheapest chain the plan runs on, and its gas estimate per transaction. */
  cheapest_chain: string;
  gas_per_tx_usd: number;
  /** Hands-on hours the plan takes: setup and exit plus one weekly action a week over the hold. */
  hours: number;
  /** Hold length in days, from the protocol's age. */
  hold_days: number;
  /** Net dollars at each modelled drop share, in per cent: [2.5, 5, 7.5, 10, 15]. */
  sensitivity_net_usd: number[];
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  watch_status: WatchStatus;
  /** The model's 90% bootstrap rank range: [p5, p95] of the rank over 200 seeded resamples. */
  rank_lo_90: number;
  rank_hi_90: number;
  model: {
    base_usd: number;
    size_curve_usd: number;
    category_residual_log10: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    off_list_multiplier: number;
    age_days: number | null;
    flags: string[];
  };
  farm: FarmEconomics;
  farm_steps: string[];
}

/** The dashboard's compact view of one row; the farm plan is generated in the page from `farm`. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  watch_status: WatchStatus;
  rank_lo_90: number;
  rank_hi_90: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  off_list_multiplier: number;
  category_residual_log10: number;
  flags: string[];
  farm: FarmEconomics;
  /** The 8 farm steps, exactly as board.json carries them, so the page and the board can never disagree. */
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  /** mcap / TVL, the multiple the market itself puts on this protocol. */
  mcap_tvl: number | null;
}

/** One category's benchmark, from the snapshot's own live-token comparables. */
export interface CategoryBenchmark {
  category: string;
  /** Live comparables in the category. */
  n: number;
  /** Median mcap / TVL across the category's live comparables. */
  median_mcap_tvl: number;
  /** The shrunken, clamped log10 residual the model applies, or 0 when n is 0. */
  residual_log10: number;
}

/** Held-out validation of the value model, computed by the same code that ships. */
export interface ValidationNumbers {
  /** 2-fold cross-validation on the live comparables, by slug-hash parity. */
  folds: number;
  /** Live comparables scored held-out. */
  n_held_out: number;
  /** log10 RMSE of the full value model, held out. */
  log_rmse: number;
  /** Median held-out miss, as a multiple (10 ^ median |log10 error|). */
  median_miss_x: number;
  /** The same two numbers for the flat 0.25x multiple the starter used. */
  flat_log_rmse: number;
  flat_median_miss_x: number;
  /** The same two numbers for the size curve alone, held out. */
  curve_log_rmse: number;
  curve_median_miss_x: number;
  /** Share of held-out live comparables whose true mcap lands inside the model's 80% interval. */
  coverage_80_pct: number;
  /** The 5th percentile of the snapshot's change_7d, the farm exit trigger. */
  exit_trigger_pct: number;
}

/** The model's constants, as the dashboard states them. Every number the model uses is here. */
export interface ModelConstants {
  growth_down_weight: number;
  growth_up_weight: number;
  growth_floor_pct: number;
  growth_cap_pct: number;
  maturity_base: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_multiplier: number;
  breadth_per_ln_chain: number;
  off_list_multiplier: number;
  resid_shrink_weight: number;
  resid_clamp_log10: number;
  plan_deposit_usd: number;
  drop_share_pct: number;
  tbill_pct: number;
  farm_now_per_hour_usd: number;
}

export const MODEL: ModelConstants = {
  growth_down_weight: 0.45,
  growth_up_weight: 0.18,
  growth_floor_pct: -60,
  growth_cap_pct: 120,
  maturity_base: 0.85,
  maturity_range: 0.3,
  maturity_days: 1095,
  unknown_age_multiplier: 0.95,
  breadth_per_ln_chain: 0.04,
  off_list_multiplier: 0.1,
  resid_shrink_weight: 8,
  resid_clamp_log10: 0.5,
  plan_deposit_usd: 10_000,
  drop_share_pct: 7.5,
  tbill_pct: 4.25,
  farm_now_per_hour_usd: 25,
};

/** Everything the dashboard needs: the board, the live set, the benchmarks and the validation. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  /** Rows beyond the watchlist: below-floor plus off-list. */
  beyond_watchlist: number;
  live_size: number;
  off_list_size: number;
  /** The fitted size curve: log10(mcap) = intercept + slope x log10(TVL). */
  size_curve: { intercept: number; slope: number; n: number; resid_sd_log10: number };
  categories: CategoryBenchmark[];
  validation: ValidationNumbers;
  /** How many rows each farm verdict holds. */
  farm_verdicts: { farm_now: number; marginal: number; skip: number };
  rows: RadarRow[];
  live: LiveRow[];
}
