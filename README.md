# Token Launch Radar

[![Bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/tobanagahitam212-rgb/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/tobanagahitam212-rgb/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A radar for the make.fun bounty [Build the best token launch radar](https://make.fun/bounty/token-radar-01). It ranks all 342 pre-token protocols in the DefiLlama snapshot of 14 November 2026 by odds-weighted implied token value, and gives each one a concrete, costed farm plan.

## What it does

- Ranks every pre-token protocol (342 rows), including all 40 watchlist slugs, 158 below the floor, and 144 off-list rows that fail the watchlist product test. Live-token protocols never enter the ranking, and all 758 protocols are accounted for (342 ranked + 416 live-token).
- Values each protocol from the market's own evidence: a size curve fitted on the snapshot's 128 live-token comparables, adjusted by category residual, 7-day growth, and age, then weighted by a fitted launch-odds model (held-out AUC 0.73). Every model term survived a held-out selection test; chain breadth was dropped, and a Huber-robust refit was tested and not adopted. A leave-one-category-out check hides each category in turn and scores it from a model that never saw it.
- Scores every farm plan in dollars: modelled drop, estimated gas, T-bill carry, net per hands-on hour, break-even drop share, and a sensitivity table — on a deposit sized to the protocol by a $50–$10,000 ladder. An exact knapsack farm portfolio picks the best farm-now and marginal rows under a $25,000 capital cap and a 10-hour cap.
- Ships a no-network dashboard (index.html, app.css, app.js) with a sortable and filterable board with quick-filter chips (Farm now, Watchlist), a detail view per protocol, a head-to-head compare panel, an odds-vs-value spotlight, a top 10 to farm this week, a scatter of TVL against implied value, and category benchmark bars.

## Quick start

```sh
node --version   # needs Node 22 or later
node main.ts --input /path/to/snapshot.json --output ./out
```

`main.ts` reads a snapshot in the format of `input/snapshot.json` from the bounty kit, writes `board.json`, `data.js`, and `dossier.json` to the output directory, and copies `dashboard/` and `screenshots/` there. Open `out/dashboard/index.html` in a browser. The output is deterministic: two runs on the same snapshot are byte-identical.

## The model

The value function is `impliedValue` in `lib/model.ts`, and the odds function is `fitOddsModel` in the same file:

```
unweighted = 10^(3.02 + 0.52 x log10(TVL))
           x 10^(category residual)
           x growth factor x maturity factor
           x off-list factor
implied    = unweighted x launch odds
```

- **Size curve.** Fitted at runtime on the snapshot's own live-token comparables (log10(mcap) = 3.02 + 0.52 x log10(TVL), residual SD 0.91 in log10). A slope below 1 means implied value grows slower than TVL, so small protocols carry more value per TVL dollar. A Huber-robust refit was tested held-out (log RMSE 0.9165 against 0.9141 for OLS) and not adopted.
- **Category residual.** Per-category median log-residual against the curve, shrunk toward zero with prior weight 8 and clamped to plus or minus 0.5 in log10. Categories with one or two comparables barely move the value.
- **Growth.** Asymmetric and clamped: the 7-day change is clamped to -60% / +120%. Falls multiply by 0.45, rises by 0.18. Two rows have no growth on record and are flagged; one row reports +4,448% and is flagged with the cap stated.
- **Maturity.** 0.85 + 0.30 x min(age, 1095) / 1095. Rows with no listing date take 0.95 and are flagged.
- **Chain breadth.** Dropped by the held-out selection: removing it improves both held-out log RMSE (0.9141 to 0.9139) and median miss (x3.42 to x3.39). The selection rule is strict: a term is dropped only when removing it improves both metrics. Growth and maturity are kept because removing either improves RMSE but worsens the median miss; category is kept because removing it worsens both.
- **Off-list factor.** Rows that fail the watchlist product test take a further x0.10 policy discount, stated on the row, with the undiscounted figure in the detail view. This is a policy choice, not a market claim: without it the top of the board would be exchanges and bridges, which the watchlist excludes by design. Radar-5 adds a second policy overlay for excluded categories (CEX, bridges, liquid staking and restaking): their size curve scores min(TVL, $1,105,503,667), the 90th percentile of live-comparable TVL, because the x0.10 discount alone still let $14B exchanges outrank the categories the radar is built to value. The cap binds 18 rows; odds and farm economics still use the real TVL.
- **Launch odds.** A logistic model on sixteen features — the original eight (log10 TVL, age, 7-day growth, ln(chains), the category's smoothed token rate, log category size, TVL against the category's median TVL, and the rate × log10 TVL interaction) plus a post-1095-day age hinge, a has-listed-date flag, mean and max chain token rate, and four name-pattern flags (versioned name, exchange-prefixed name, wrapped/staked name, digit in slug) — fitted on the snapshot's own peer record. The label is the corrected one: a protocol records a token when it is not pre-token (it carries a market cap, a CoinGecko id, or a symbol). Radar-3 labelled it by market cap alone, which marked the 272 protocols that carry a symbol but no market cap figure as "no token" and held the held-out AUC at 0.65; the corrected label plus the peer features lift it to 0.7752 over 2 folds (0.7768, 0.7762), 5-fold 0.7971, 10-fold 0.7973, n = 758. The strongest weight is the rate × log10 TVL interaction, then the mean chain token rate. The odds are Platt-calibrated on the held-out scores (a = -0.05, b = 0.60): expected calibration error falls from 0.092 to 0.034. The odds are a peer-record proxy, not a forecast that a token will issue.

No protocol name is special-cased anywhere. Ages are counted from the snapshot date, never from today.

## Validation (held out, 2-fold, n = 128)

| Model | log10 RMSE | Median miss |
| --- | --- | --- |
| Flat 0.25x multiple | 0.990 | x4.91 |
| Size curve alone | 0.914 | x3.51 |
| Full model (breadth dropped) | 0.914 | x3.39 |

The 80% prediction interval covers 82.8% of held-out comparables, against 80% nominal. Rank ranges come from 200 bootstrap resamples with a fixed seed, odds held fixed. Leave-one-category-out validation hides each of the 9 categories with at least 5 comparables in turn: pooled log RMSE 0.9307, 80% coverage 80.7% — the model generalises to an unseen category. Read honestly: the full model beats the flat multiple clearly and beats the curve alone on median miss, but ties it on RMSE. The launch-odds model is stronger than radar-3's (AUC 0.78 against 0.65) because its label was corrected and peer features added; it re-ranks the board by expected value but does not pretend to predict issuance. The dashboard says so too. Time-split validation is harsher, as it should be: training on older-listed protocols and testing on newer ones gives odds AUC 0.6905, reversed 0.7347, and value log RMSE 0.9957 / 0.94 against 0.9139 on a random split. Leave-one-chain-out odds AUCs run 0.69–0.90 by chain (Bitcoin 0.69, Hyperliquid L1 0.70, Base 0.90).

Top of the board: Polymarket International $55,401,099 (unweighted $69,253,084 x odds 80.0%), Steakhouse Financial $31,592,740, USDD $29,989,840. Farm verdicts: 70 farm now, 49 marginal, 223 skip, of 342. The farm portfolio holds 6 rows, net $471 over 9.82 hands-on hours on $25,000 of capital (caps $25,000 and 10 hours). The best farm net per hour is small protocols, which follows from the size curve slope being below 1.

## Farm economics

Plan deposit from the $50–$10,000 ladder (the smallest size that clears $25 net per hands-on hour, else the size with the best net per hour), drop share 7.5%. Modelled drop = (deposit / TVL) x expected value x drop share, minus estimated gas (transactions on the cheapest chain, labelled as estimates) and T-bill carry at 4.25% over the hold. Verdict: farm now at $25 or more net per hands-on hour, marginal above zero, skip below zero. Each row carries 8 steps in a first, weekly, before-exit shape, with explicit cost and time. The portfolio is an exact two-dimensional knapsack fill (dynamic programming over $100 capital units and 0.01 h units); a greedy ordering wastes a cap when the other cap binds first (net-per-hour greedy $249, dominant-resource greedy $440, exact fill $471).

## Layout

```
main.ts                 Entry point: read snapshot, write board, data, dossier.
lib/types.ts            Shared types and model constants (one source of truth).
lib/model.ts            Snapshot parsing, impliedValue, launch odds, term selection, bootstrap, validation, board.
lib/farm.ts             Farm economics and farm steps.
vendor/makefun-board.ts Dossier builder, vendored from the bounty kit.
dashboard/              index.html, app.css, app.js (no network, no framework).
screenshots/            1-board.png, 2-detail.png, 3-filtered.png (1440x900).
LICENSE                 MIT.
```

## License

MIT. See LICENSE.
