# Token Launch Radar

[![Bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/tobanagahitam212-rgb/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/tobanagahitam212-rgb/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A radar for the make.fun bounty [Build the best token launch radar](https://make.fun/bounty/token-radar-01). It ranks all 342 pre-token protocols in the DefiLlama snapshot of 14 November 2026 by implied token value, and gives each one a concrete, costed farm plan.

## What it does

- Ranks every pre-token protocol (342 rows), including all 40 watchlist slugs, 158 below the floor, and 144 off-list rows that fail the watchlist product test. Live-token protocols never enter the ranking.
- Values each protocol from the market's own evidence: a size curve fitted on the snapshot's 128 live-token comparables, adjusted by category residual, 7-day growth, age, and chain breadth.
- Scores every farm plan in dollars: modelled drop, estimated gas, T-bill carry, net per hands-on hour, break-even drop share, and a sensitivity table.
- Ships a no-network dashboard (index.html, app.css, app.js) with a sortable and filterable board, a detail view per protocol, a top 10 to farm this week, a scatter of TVL against implied value, and category benchmark bars.

## Quick start

```sh
node --version   # needs Node 22 or later
node main.ts --input /path/to/snapshot.json --output ./out
```

`main.ts` reads a snapshot in the format of `input/snapshot.json` from the bounty kit, writes `board.json`, `data.js`, and `dossier.json` to the output directory, and copies `dashboard/` and `screenshots/` there. Open `out/dashboard/index.html` in a browser. The output is deterministic: two runs on the same snapshot are byte-identical.

## The model

The value function is `impliedValue` in `lib/model.ts`:

```
implied = 10^(3.02 + 0.52 x log10(TVL))
        x 10^(category residual)
        x growth factor x maturity factor x breadth factor
        x off-list factor
```

- **Size curve.** Fitted at runtime on the snapshot's own live-token comparables (log10(mcap) = 3.02 + 0.52 x log10(TVL), residual SD 0.91 in log10). A slope below 1 means implied value grows slower than TVL, so small protocols carry more value per TVL dollar.
- **Category residual.** Per-category median log-residual against the curve, shrunk toward zero with prior weight 8 and clamped to plus or minus 0.5 in log10. Categories with one or two comparables barely move the value.
- **Growth.** Asymmetric and clamped: the 7-day change is clamped to -60% / +120%. Falls multiply by 0.45, rises by 0.18. Two rows have no growth on record and are flagged; one row reports +4,448% and is flagged with the cap stated.
- **Maturity.** 0.85 + 0.30 x min(age, 1095) / 1095. Rows with no listing date take 0.95 and are flagged.
- **Chain breadth.** 1 + 0.04 x ln(chains).
- **Off-list factor.** Rows that fail the watchlist product test take a further x0.10 policy discount, stated on the row, with the undiscounted figure in the detail view. This is a policy choice, not a market claim: without it the top of the board would be exchanges and bridges, which the watchlist excludes by design.

No protocol name is special-cased anywhere. Ages are counted from the snapshot date, never from today.

## Validation (held out, 2-fold, n = 128)

| Model | log10 RMSE | Median miss |
| --- | --- | --- |
| Flat 0.25x multiple | 0.990 | x4.91 |
| Size curve alone | 0.914 | x3.51 |
| Full model | 0.914 | x3.42 |

The 80% prediction interval covers 82.8% of held-out comparables, against 80% nominal. Rank ranges come from 200 bootstrap resamples with a fixed seed. Read honestly: the full model beats the flat multiple clearly and beats the curve alone on median miss, but ties it on RMSE. Growth, age, and breadth are in the model because the brief asks for them, not because they move held-out RMSE. The dashboard says so too.

Top of the board: Steakhouse Financial $120,682,260, Sentora Curator $113,564,897, Gauntlet $92,851,929. Farm verdicts: 171 farm now, 36 marginal, 135 skip, of 342. The best farm net per hour is small protocols, which follows from the size curve slope being below 1.

## Farm economics

Plan deposit $10,000, drop share 7.5%. Modelled drop = (deposit / TVL) x implied value x drop share, minus estimated gas (15 transactions on the cheapest chain, labelled as estimates) and T-bill carry at 4.25% over the hold. Verdict: farm now at $25 or more net per hands-on hour, marginal above zero, skip below zero. Each row carries 8 steps in a first, weekly, before-exit shape, with explicit cost and time.

## Layout

```
main.ts                 Entry point: read snapshot, write board, data, dossier.
lib/types.ts            Shared types and model constants (one source of truth).
lib/model.ts            Snapshot parsing, impliedValue, bootstrap, validation, board.
lib/farm.ts             Farm economics and farm steps.
vendor/makefun-board.ts Dossier builder, vendored from the bounty kit.
dashboard/              index.html, app.css, app.js (no network, no framework).
screenshots/            1-board.png, 2-detail.png, 3-filtered.png (1440x900).
LICENSE                 MIT.
```

## License

MIT. See LICENSE.
