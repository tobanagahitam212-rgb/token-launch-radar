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

/** One category's leave-one-category-out (LOCO) result: the value model fitted without this category, tested on it. */
export interface LocoRow {
  category: string;
  /** Live comparables in the hidden category. */
  n: number;
  /** Held-out log10 RMSE on the hidden category (curve + no category residual, since the category was unseen). */
  log_rmse: number;
  /** Share of the hidden category's comparables inside the model's 80% interval. */
  coverage_80_pct: number;
}

/** One chain's leave-one-chain-out (LOCO-chain) result: the odds model fitted without this chain's protocols, tested on it. */
export interface LocoChainRow {
  chain: string;
  /** Protocols whose first listed chain is this chain. */
  n: number;
  /** Held-out AUC on this chain's protocols. */
  auc: number;
}

/** One row of the farm portfolio: a farm-now or marginal protocol the greedy knapsack picked. */
export interface PortfolioRow {
  slug: string;
  name: string;
  rank: number;
  net_per_hour_usd: number;
  net_usd: number;
  deposit_usd: number;
  hours: number;
  expected_value_usd: number;
}

/** The farm portfolio: the best set of farm-now and marginal rows under a capital and time cap, greedy by net per hour. */
export interface Portfolio {
  rows: PortfolioRow[];
  /** Total net dollars of the selected rows. */
  total_net_usd: number;
  /** Total hands-on hours of the selected rows. */
  total_hours: number;
  /** Total deposit capital of the selected rows. */
  total_capital_usd: number;
  /** The capital cap the greedy fill respected. */
  capital_cap_usd: number;
  /** The hours cap the greedy fill respected. */
  hours_cap: number;
}

/** One row's farm economics, all in dollars unless named. */
export interface FarmEconomics {
  /** The plan's deposit, in dollars: the smallest ladder size that clears $25 net/hour, else the size with the best net/hour. */
  deposit_usd: number;
  /** The smallest ladder deposit that clears $25 net/hour, or null when no ladder size does. */
  min_viable_deposit_usd: number | null;
  /** The modelled airdrop value: (deposit / TVL) x expected value x drop share. */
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
    /** The implied value before the odds weight: the token's value if the record stayed as it is. */
    unweighted_value_usd: number;
    /** The fitted peer-record odds that a protocol of this shape records a token (0..1). */
    odds: number;
    /** The odds-weighted value this row is ranked by; equal to implied_value_usd. */
    expected_value_usd: number;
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
  /** The fitted peer-record odds that a protocol of this shape records a token (0..1). */
  odds: number;
  /** The implied value before the odds weight. */
  unweighted_value_usd: number;
  /** The odds-weighted value this row is ranked by; equal to implied_value_usd. */
  expected_value_usd: number;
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
  /** Which size curve the held-out comparison selected: OLS, or Huber when it wins held-out. */
  curve_kind: 'ols' | 'huber';
  /** Held-out log RMSE of the OLS curve (all terms) and of the Huber curve (all terms). */
  curve_ols_log_rmse: number;
  curve_huber_log_rmse: number;
  /** One row per value-model term: kept unless removing it improves BOTH held-out log RMSE and median miss. */
  term_selection: TermSelectionRow[];
  /** Pooled 2-fold held-out AUC of the launch-odds model. */
  odds_auc: number;
  /** Per-fold held-out AUC of the launch-odds model. */
  odds_auc_folds: [number, number];
  /** Pooled 5-fold held-out AUC of the launch-odds model (same folds, finer split). */
  odds_auc_5fold: number;
  odds_auc_10fold: number;
  odds_auc_10fold_folds: number[];
  /** Protocols the odds model was fitted and validated on. */
  odds_n: number;
  /** Expected calibration error of the raw odds, before Platt calibration (10 bins). */
  odds_ece_before: number;
  /** Expected calibration error after Platt calibration (10 bins). */
  odds_ece_after: number;
  /** Temporal odds validation: train on older-listed protocols, test on newer-listed ones. */
  odds_temporal_old_new: number;
  /** Temporal odds validation, reversed: train on newer-listed, test on older-listed. */
  odds_temporal_new_old: number;
  /** Temporal value validation: size curve trained on older-listed comparables, tested on newer-listed ones. */
  value_rmse_temporal_old_new: number;
  /** Temporal value validation, reversed. */
  value_rmse_temporal_new_old: number;
  /** Leave-one-chain-out odds results, one row per top chain by first-listed-chain count. */
  loco_chain: LocoChainRow[];
  /** Leave-one-category-out results, one row per category with at least 5 live comparables. */
  loco: LocoRow[];
  /** Pooled LOCO log10 RMSE across all hidden-category comparables. */
  loco_log_rmse: number;
  /** Pooled LOCO 80% interval coverage across all hidden-category comparables. */
  loco_coverage_80_pct: number;
}

/** Which value-model terms the held-out selection kept. Breadth is dropped when it helps neither held-out metric. */
export interface TermSet {
  category: boolean;
  growth: boolean;
  maturity: boolean;
  breadth: boolean;
}

/** One term's held-out ablation result. */
export interface TermSelectionRow {
  term: 'category' | 'growth' | 'maturity' | 'breadth';
  kept: boolean;
  full_log_rmse: number;
  ablated_log_rmse: number;
  full_median_miss_x: number;
  ablated_median_miss_x: number;
}

/** The fitted launch-odds model, as the dashboard states it. */
export interface OddsModelSummary {
  /** Pooled 2-fold held-out AUC. */
  auc: number;
  /** Per-fold held-out AUC. */
  auc_folds: [number, number];
  /** Protocols fitted and validated on. */
  n: number;
  /**
   * Logistic weights: [intercept, log10 TVL, age, growth, ln chains, category token rate,
   * ln category size, TVL vs category median, category rate x log10 TVL,
   * post-1095 age hinge, has listed date, mean chain token rate, max chain token rate,
   * versioned name, exchange-prefixed name, wrapped/staked name, digit in slug],
   * on standardised features.
   */
  weights: number[];
  /** Feature means and sds, in the same order as the weights after the intercept. */
  means: number[];
  sds: number[];
  /** Median age in days used when a protocol's listed date is unknown. */
  median_age_days: number;
  /** Feature names, in the same order as the weights after the intercept. */
  feature_names: string[];
  /** Platt calibration fitted on the 2-fold held-out scores: calibrated = sigmoid(a + b * logit(raw)). */
  platt: { a: number; b: number };
  /** Expected calibration error before Platt (10 bins). */
  ece_before: number;
  /** Expected calibration error after Platt (10 bins). */
  ece_after: number;
  /** Reliability deciles of the calibrated odds: mean predicted vs observed token rate. */
  reliability_deciles: { pred_pct: number; obs_pct: number; n: number }[];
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
  /** L2 penalty on the launch-odds logistic fit, keeping its weights finite. */
  odds_ridge_lambda: number;
  /** Ladder sizes the farm plan prices, in dollars, smallest first. */
  deposit_ladder_usd: number[];
  /** Capital cap for the greedy farm portfolio, in dollars. */
  portfolio_capital_cap_usd: number;
  /** Hands-on hours cap for the greedy farm portfolio. */
  portfolio_hours_cap: number;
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
  odds_ridge_lambda: 1,
  deposit_ladder_usd: [50, 100, 250, 500, 1000, 2500, 5000, 10_000],
  portfolio_capital_cap_usd: 25_000,
  portfolio_hours_cap: 10,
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
  /** Excluded-category TVL cap: the 90th percentile of live-comparable TVL; off-list rows in an
   * excluded category score their size curve on min(TVL, cap), so a $14B CEX cannot outrank the
   * categories the radar is built to value. */
  excluded_tvl_cap_usd: number;
  /** Excluded-category rows whose TVL the cap actually bound. */
  excluded_capped_rows: number;
  /** The fitted size curve: log10(mcap) = intercept + slope x log10(TVL). */
  size_curve: { intercept: number; slope: number; n: number; resid_sd_log10: number };
  /** Which size curve the held-out comparison selected. */
  curve_kind: 'ols' | 'huber';
  /** The value-model terms the held-out selection kept. */
  terms: TermSet;
  /** One row per value-model term, with its held-out ablation result. */
  term_selection: TermSelectionRow[];
  /** The fitted launch-odds model, with its held-out AUC. */
  odds_model: OddsModelSummary;
  /** Every protocol accounted for: ranked pre-token rows plus live-token protocols. */
  accounting: { ranked: number; live: number; total: number };
  categories: CategoryBenchmark[];
  validation: ValidationNumbers;
  /** How many rows each farm verdict holds. */
  farm_verdicts: { farm_now: number; marginal: number; skip: number };
  /** The greedy farm portfolio: the best farm-now and marginal rows under the capital and hours caps. */
  portfolio: Portfolio;
  rows: RadarRow[];
  live: LiveRow[];
}
