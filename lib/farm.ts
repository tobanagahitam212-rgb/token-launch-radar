// The farm plan: what to do about a protocol, what it costs, how long it takes,
// and whether it is worth doing at all.
//
// Every number is derived from the protocol's own record (category, chains, TVL,
// age) and the implied value the model computed — never from a hand-written list
// of names. Gas figures are estimates, labelled as estimates in every step that
// carries one; the chain table below is the estimate's whole source.
//
// The economics are pro-rata: a farmer's share of a future drop is their share
// of the TVL, (deposit / TVL), times the implied value, times the drop share.
// The verdict is net dollars per hands-on hour, after gas and after the T-bill
// carry on the deposit over the hold.

import type { FarmEconomics, FarmStep, SnapshotProtocol } from './types.ts';
import { MODEL } from './types.ts';

/** The plan's deposit, drop share, T-bill rate and farm-now bar: the model's own constants, one source of truth. */
const PLAN_DEPOSIT_USD = MODEL.plan_deposit_usd;
const DROP_SHARE_PCT = MODEL.drop_share_pct;
const TBILL_PCT = MODEL.tbill_pct;
const FARM_NOW_PER_HOUR_USD = MODEL.farm_now_per_hour_usd;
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

/** How much capital one farm position needs, from the protocol's own TVL. */
export function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 100_000_000) return 150;
  if (p.tvl_usd >= 10_000_000) return 100;
  return 50;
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

/** The plan's economics for one protocol at one implied value. */
export function farmEconomics(
  p: SnapshotProtocol,
  impliedUsd: number,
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
  const carry = whole((PLAN_DEPOSIT_USD * TBILL_PCT) / 100 * (holdDays / 365));
  const modelledDrop = (PLAN_DEPOSIT_USD / p.tvl_usd) * impliedUsd * (DROP_SHARE_PCT / 100);
  const net = modelledDrop - fees - carry;
  const netPerHour = net / hours;
  const verdict: FarmEconomics['verdict'] =
    netPerHour >= FARM_NOW_PER_HOUR_USD ? 'farm-now' : net >= 0 ? 'marginal' : 'skip';
  const breakEven = ((fees + carry) * p.tvl_usd) / (PLAN_DEPOSIT_USD * impliedUsd) * 100;
  return {
    deposit_usd: PLAN_DEPOSIT_USD,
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
      whole((PLAN_DEPOSIT_USD / p.tvl_usd) * impliedUsd * (pct / 100) - fees - carry),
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
 * economics above — never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, econ: FarmEconomics): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const action = actionFor(p, capital, chain);
  const verdictLine =
    econ.verdict === 'farm-now'
      ? `Verdict: farm now. The plan nets about ${money(econ.net_usd)} (${money(econ.net_per_hour_usd)} an hour of hands-on time).`
      : econ.verdict === 'marginal'
        ? `Verdict: marginal. The plan nets about ${money(econ.net_usd)}, below ${money(FARM_NOW_PER_HOUR_USD)} an hour, so farm it only with idle capital.`
        : `Verdict: skip. The plan nets about ${money(econ.net_usd)} after costs, so the capital earns more elsewhere.`;
  const totalCost = capital + econ.fees_usd + econ.carry_usd;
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
      text: `${verdictLine} Total plan cost: ${money(totalCost)} (${money(capital)} capital + ${money(econ.fees_usd)} estimated gas + ${money(econ.carry_usd)} T-bill carry). Modelled drop at a ${econ.drop_share_pct}% drop share: ${money(econ.modelled_drop_usd)}.`,
      cost: `total ${money(totalCost)}`,
      time: `${econ.hours} hours hands-on over ${econ.hold_days} days`,
    },
  ];
}
