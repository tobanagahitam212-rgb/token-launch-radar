// The farm plan: what to do about a protocol, what it costs, how long it takes,
// and whether it is worth doing at all.
//
// Every number is derived from the protocol's own record (category, chains, TVL,
// age) and the expected value the model computed — never from a hand-written list
// of names. Gas figures are estimates, labelled as estimates in every step that
// carries one; the chain table below is the estimate's whole source.
//
// The economics are pro-rata: a farmer's share of a future drop is their share
// of the TVL, (deposit / TVL), times the expected value, times the drop share.
// The deposit is sized to the protocol: the smallest size on the ladder
// ($50 to $10,000) whose net dollars per hands-on hour clear $25; when no
// size clears it, the plan takes the size with the best net per hour and the
// verdict says so. The verdict is net dollars per hands-on hour, after gas
// and after the T-bill carry on the deposit over the hold.

import type { FarmEconomics, FarmStep, Portfolio, PortfolioRow, SnapshotProtocol } from './types.ts';
import { MODEL } from './types.ts';

/** The plan's deposit, drop share, T-bill rate and farm-now bar: the model's own constants, one source of truth. */
const PLAN_DEPOSIT_USD = MODEL.plan_deposit_usd;
const DROP_SHARE_PCT = MODEL.drop_share_pct;
const TBILL_PCT = MODEL.tbill_pct;
const FARM_NOW_PER_HOUR_USD = MODEL.farm_now_per_hour_usd;
/** Deposit sizes the plan prices, smallest first: the ladder the deposit is chosen from. */
const DEPOSIT_LADDER_USD = MODEL.deposit_ladder_usd;
/** Transactions in a plan: setup 2 + one a week over the hold + exit 1. */
export const PLAN_TX_BASE = 3;
/** Hands-on setup and exit time, in hours: 45 minutes. */
export const PLAN_SETUP_HOURS = 0.75;
/** Hands-on time per weekly action, in hours: 10 minutes. */
export const PLAN_WEEKLY_HOURS = 10 / 60;
/** Drop shares the sensitivity table prices, in per cent. */
export const SENSITIVITY_PCT = [2.5, 5, 7.5, 10, 15] as const;

/**
 * Estimated gas per transaction, in dollars, by chain. These are estimates for
 * a simple deposit / claim style transaction, not quotes: Solana and the L2s
 * are cheap, Ethereum is dear, anything unlisted is priced at $1.00.
 */
const GAS_USD: Readonly<Record<string, number>> = {
  Solana: 0.25,
  Arbitrum: 0.4,
  Optimism: 0.4,
  Base: 0.4,
  Polygon: 0.5,
  'Polygon zkEVM': 0.5,
  zkSync: 0.5,
  Linea: 0.5,
  Scroll: 0.5,
  Blast: 0.6,
  Unichain: 0.4,
  Katana: 0.5,
  Corn: 0.5,
  Arc: 0.5,
  Monad: 0.5,
  Ethereum: 3,
};

/** Gas estimate for one transaction on `chain`, in dollars. */
export function gasPerTxUsd(chain: string): number {
  return GAS_USD[chain] ?? 1;
}

/** The cheapest chain a protocol runs on, and its gas estimate; ties break by chain name. */
export function cheapestChain(chains: readonly string[]): { chain: string; gasUsd: number } {
  if (chains.length === 0) return { chain: 'its main chain', gasUsd: 1 };
  let best = chains[0]!;
  for (const c of chains) {
    if (gasPerTxUsd(c) < gasPerTxUsd(best) || (gasPerTxUsd(c) === gasPerTxUsd(best) && c < best)) best = c;
  }
  return { chain: best, gasUsd: gasPerTxUsd(best) };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The whole dollars of a number, rounded. */
const whole = (n: number): number => Math.round(n);

/** Net dollars and net dollars per hour for one deposit size. */
function netFor(deposit: number, tvlUsd: number, expectedUsd: number, fees: number, carryRate: number, hours: number): { net: number; netPerHour: number } {
  const modelledDrop = (deposit / tvlUsd) * expectedUsd * (DROP_SHARE_PCT / 100);
  const carry = (deposit * TBILL_PCT) / 100 * carryRate;
  const net = modelledDrop - fees - carry;
  return { net, netPerHour: net / hours };
}

/** The plan's economics for one protocol at one expected value. */
export function farmEconomics(
  p: SnapshotProtocol,
  expectedUsd: number,
  age: number | null,
  exitTriggerPct: number,
): FarmEconomics {
  const { chain, gasUsd } = cheapestChain(p.chains);
  const holdDays = holdDaysFor(age);
  // The transaction count and the hands-on hours follow the hold: one weekly
  // action a week over the hold, plus setup (2) and exit (1).
  const weeks = Math.max(1, Math.ceil(holdDays / 7));
  const txCount = PLAN_TX_BASE + weeks;
  const hours = PLAN_SETUP_HOURS + weeks * PLAN_WEEKLY_HOURS;
  const fees = whole(txCount * gasUsd);
  const carryRate = holdDays / 365;
  // The deposit ladder: the smallest size that clears the farm-now bar, else
  // the size with the best net per hour (the largest when the protocol pays,
  // the smallest when it does not, since net per hour is linear in deposit).
  let deposit = PLAN_DEPOSIT_USD;
  let bestNetPerHour = -Infinity;
  let minViable: number | null = null;
  for (const size of DEPOSIT_LADDER_USD) {
    const { netPerHour } = netFor(size, p.tvl_usd, expectedUsd, fees, carryRate, hours);
    if (netPerHour > bestNetPerHour) {
      bestNetPerHour = netPerHour;
      deposit = size;
    }
    if (minViable === null && netPerHour >= FARM_NOW_PER_HOUR_USD) minViable = size;
  }
  if (minViable !== null) deposit = minViable;
  const modelledDrop = (deposit / p.tvl_usd) * expectedUsd * (DROP_SHARE_PCT / 100);
  const carry = whole((deposit * TBILL_PCT) / 100 * carryRate);
  const net = modelledDrop - fees - carry;
  const netPerHour = net / hours;
  const verdict: FarmEconomics['verdict'] =
    netPerHour >= FARM_NOW_PER_HOUR_USD ? 'farm-now' : net >= 0 ? 'marginal' : 'skip';
  const breakEven = ((fees + carry) * p.tvl_usd) / (deposit * expectedUsd) * 100;
  return {
    deposit_usd: deposit,
    min_viable_deposit_usd: minViable,
    modelled_drop_usd: whole(modelledDrop),
    fees_usd: fees,
    tx_count: txCount,
    carry_usd: carry,
    net_usd: whole(net),
    net_per_hour_usd: Math.round(netPerHour * 100) / 100,
    verdict,
    break_even_drop_pct: Math.round(breakEven * 100) / 100,
    drop_share_pct: DROP_SHARE_PCT,
    exit_trigger_pct: exitTriggerPct,
    cheapest_chain: chain,
    gas_per_tx_usd: gasUsd,
    hours: Math.round(hours * 100) / 100,
    hold_days: holdDays,
    sensitivity_net_usd: SENSITIVITY_PCT.map((pct) =>
      whole((deposit / p.tvl_usd) * expectedUsd * (pct / 100) - fees - carry),
    ),
  };
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm'))
    return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge'))
    return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative'))
    return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator'))
    return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's risk note: what can go wrong farming this kind of protocol. */
function riskFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Lending risk: a sharp fall in the collateral's price can liquidate the position, so borrow far below the limit.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm'))
    return `Liquidity risk: impermanent loss can eat the fees the pool pays, so check the pair's range before depositing.`;
  if (c.includes('bridge'))
    return `Bridge risk: the bridged funds sit in a contract on another chain, so bridge only what the plan needs.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Staking risk: the receipt token can trade below the staked asset, and unstaking can take days.`;
  if (c.includes('perpetual') || c.includes('derivative'))
    return `Leverage risk: a small hedge can still be liquidated in a fast move, so keep the margin well above the minimum.`;
  if (c.includes('prediction'))
    return `Prediction risk: a market position can go to zero, so size it as money already spent.`;
  if (c.includes('curator') || c.includes('allocator'))
    return `Vault risk: a curator's strategy can change, so read the vault's current allocation before depositing.`;
  if (c.includes('stable'))
    return `Peg risk: the stable asset can slip below a dollar, so check its peg history before minting.`;
  if (c.includes('rwa'))
    return `Issuer risk: the yield asset depends on an off-chain issuer, so check who holds the underlying.`;
  if (c.includes('insurance'))
    return `Cover risk: a claim can be denied, so read what the policy actually covers before buying.`;
  return `Smart-contract risk: the funds sit in a contract that can fail, so farm only with money you can lose.`;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function money(n: number): string {
  const v = Math.round(n);
  return v < 0 ? `-$${Math.abs(v).toLocaleString('en-US')}` : `$${v.toLocaleString('en-US')}`;
}

/**
 * A protocol's farm plan: eight steps in a first / weekly / before-exit shape,
 * each with an explicit cost and time, plus the plan's total cost and verdict.
 * Derived from the protocol's own record (category, chains, TVL, age) and the
 * economics above — never from a hand-written list of names. The deposit is
 * the ladder size the economics chose, so the action and the numbers agree.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, econ: FarmEconomics): FarmStep[] {
  const chain = chainOf(p);
  const capital = econ.deposit_usd;
  const action = actionFor(p, capital, chain);
  const verdictLine =
    econ.verdict === 'farm-now'
      ? `Verdict: farm now. The plan nets about ${money(econ.net_usd)} (${money(econ.net_per_hour_usd)} an hour of hands-on time).`
      : econ.verdict === 'marginal'
        ? `Verdict: marginal. The plan nets about ${money(econ.net_usd)}, below ${money(FARM_NOW_PER_HOUR_USD)} an hour, so farm it only with idle capital.`
        : `Verdict: skip. The plan nets about ${money(econ.net_usd)} after costs, so the capital earns more elsewhere.`;
  const totalCost = capital + econ.fees_usd + econ.carry_usd;
  const ladderLine =
    econ.min_viable_deposit_usd !== null
      ? `The deposit is ${money(capital)}: the smallest size on the $50–$10,000 ladder that clears ${money(FARM_NOW_PER_HOUR_USD)} an hour.`
      : `No size on the $50–$10,000 ladder clears ${money(FARM_NOW_PER_HOUR_USD)} an hour, so the plan is priced at the size with the best net per hour.`;
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction (estimate)',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `${money(capital)} of capital and about ${money(econ.gas_per_tx_usd * 2)} of gas (estimate)`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week on ${econ.cheapest_chain}, such as a deposit, a borrow, a swap or a vote.`,
      cost: `about ${money(econ.gas_per_tx_usd)} of gas a week (estimate)`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${econ.hold_days} days so the activity is counted in more than one snapshot.`,
      cost: `the ${money(capital)} stays in the position`,
      time: `${econ.hold_days} days`,
    },
    {
      text: `If the protocol's TVL falls below ${econ.exit_trigger_pct}% in 7 days, exit the position: that is the snapshot's 5th-percentile weekly move.`,
      cost: `about ${money(econ.gas_per_tx_usd)} of gas to exit (estimate)`,
      time: '10 minutes',
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: riskFor(p),
      cost: 'no fee; the risk is the position itself',
      time: '5 minutes to check',
    },
    {
      text: `${verdictLine} ${ladderLine} Total plan cost: ${money(totalCost)} (${money(capital)} capital + ${money(econ.fees_usd)} estimated gas + ${money(econ.carry_usd)} T-bill carry). Modelled drop at a ${econ.drop_share_pct}% drop share: ${money(econ.modelled_drop_usd)}.`,
      cost: `total ${money(totalCost)}`,
      time: `${econ.hours} hours hands-on over ${econ.hold_days} days`,
    },
  ];
}

/**
 * The farm portfolio: the best set of farm-now and marginal rows under a
 * capital cap and a hands-on-hours cap. Solved exactly as a two-dimensional
 * knapsack (dynamic programming over $100 capital units and 0.01 h units;
 * deposits are ladder values in multiples of $100 and hours carry two
 * decimals, so the grid is exact, and the reconstructed set is re-checked
 * against the true caps with a greedy fallback if it ever overflows).
 * A greedy fill wastes a cap when the other cap binds first (on radar-5
 * the net-per-hour greedy stops at $249; the dominant-resource greedy
 * reaches $440; the exact fill reaches $471 at the full $25,000 cap),
 * so the exact optimum is the honest answer for the farmer. Only
 * farm-now and marginal rows are eligible; skip rows are never picked.
 * The fill is reproducible from the board alone, items are processed in
 * board order and ties break to the first optimum found, so it is stable.
 */
export function buildPortfolio(
  rows: readonly { slug: string; name: string; rank: number; expected_value_usd: number; farm: FarmEconomics }[],
  model: typeof MODEL = MODEL,
): Portfolio {
  const eligible = rows.filter((r) => r.farm.verdict !== 'skip');
  const capC = Math.round(model.portfolio_capital_cap_usd / 100);
  const capH = Math.round(model.portfolio_hours_cap * 100);
  const width = capH + 1;
  const size = (capC + 1) * width;
  const NEG = -Infinity;
  let dp = new Float64Array(size).fill(NEG);
  dp[0] = 0;
  const tookLayers: Uint8Array[] = [];
  const items = eligible.map((r) => ({
    row: r,
    cap: Math.max(0, Math.round(r.farm.deposit_usd / 100)),
    hrs: Math.max(0, Math.round(r.farm.hours * 100)),
    net: r.farm.net_usd,
  }));
  for (const it of items) {
    const next = new Float64Array(dp);
    const took = new Uint8Array(size);
    for (let c = 0; c + it.cap <= capC; c++) {
      for (let h = 0; h + it.hrs <= capH; h++) {
        const cur = dp[c * width + h];
        if (cur === NEG) continue;
        const nc = c + it.cap;
        const nh = h + it.hrs;
        const cand = cur + it.net;
        if (cand > next[nc * width + nh]) {
          next[nc * width + nh] = cand;
          took[nc * width + nh] = 1;
        }
      }
    }
    tookLayers.push(took);
    dp = next;
  }
  let best = NEG;
  let bestC = 0;
  let bestH = 0;
  for (let c = 0; c <= capC; c++) {
    for (let h = 0; h <= capH; h++) {
      const v = dp[c * width + h];
      if (v > best) {
        best = v;
        bestC = c;
        bestH = h;
      }
    }
  }
  const picked: PortfolioRow[] = [];
  let c = bestC;
  let h = bestH;
  for (let i = items.length - 1; i >= 0; i--) {
    if (tookLayers[i]![c * width + h] === 1) {
      const it = items[i]!;
      picked.push({
        slug: it.row.slug,
        name: it.row.name,
        rank: it.row.rank,
        net_per_hour_usd: it.row.farm.net_per_hour_usd,
        net_usd: it.row.farm.net_usd,
        deposit_usd: it.row.farm.deposit_usd,
        hours: it.row.farm.hours,
        expected_value_usd: it.row.expected_value_usd,
      });
      c -= it.cap;
      h -= it.hrs;
    }
  }
  picked.reverse();
  const totalCapital = picked.reduce((a, r) => a + r.deposit_usd, 0);
  const totalHours = picked.reduce((a, r) => a + r.hours, 0);
  const totalNet = picked.reduce((a, r) => a + r.net_usd, 0);
  if (totalCapital > model.portfolio_capital_cap_usd || totalHours > model.portfolio_hours_cap + 1e-9) {
    // Grid rounding overflowed a true cap: fall back to the net-per-hour greedy.
    const ordered = [...eligible].sort((a, b) => b.farm.net_per_hour_usd - a.farm.net_per_hour_usd || a.rank - b.rank);
    const greedy: PortfolioRow[] = [];
    let gc = 0;
    let gh = 0;
    let gn = 0;
    for (const r of ordered) {
      const nc = gc + r.farm.deposit_usd;
      const nh = gh + r.farm.hours;
      if (nc > model.portfolio_capital_cap_usd || nh > model.portfolio_hours_cap) continue;
      greedy.push({
        slug: r.slug,
        name: r.name,
        rank: r.rank,
        net_per_hour_usd: r.farm.net_per_hour_usd,
        net_usd: r.farm.net_usd,
        deposit_usd: r.farm.deposit_usd,
        hours: r.farm.hours,
        expected_value_usd: r.expected_value_usd,
      });
      gc = nc;
      gh = nh;
      gn += r.farm.net_usd;
    }
    return {
      rows: greedy,
      total_net_usd: Math.round(gn),
      total_hours: Math.round(gh * 100) / 100,
      total_capital_usd: gc,
      capital_cap_usd: model.portfolio_capital_cap_usd,
      hours_cap: model.portfolio_hours_cap,
    };
  }
  return {
    rows: picked,
    total_net_usd: Math.round(totalNet),
    total_hours: Math.round(totalHours * 100) / 100,
    total_capital_usd: totalCapital,
    capital_cap_usd: model.portfolio_capital_cap_usd,
    hours_cap: model.portfolio_hours_cap,
  };
}
