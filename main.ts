// Token Launch Radar — the entrypoint.
//
// Reads the sealed snapshot at /input/snapshot.json (or --input <file|dir>),
// scores every pre-token protocol with the model in lib/model.ts, writes the
// ranked board to /output/board.json, writes the dashboard's data beside it,
// copies this repository's dashboard/ and screenshots/ to /output, and writes
// /output/dossier.json last, with the vendored make.fun library.
//
// The dashboard is a static page, no framework and no network:
// dashboard/index.html, dashboard/app.css and dashboard/app.js read
// /output/data.js, which this program writes from the same board, so the page
// the judge screenshots and the board the gate checks can never disagree.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps (reference/gate.json): the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.beyond_watchlist} beyond the watchlist, ${radar.off_list_size} off-list)\n` +
    `token radar: ${radar.accounting.ranked} ranked + ${radar.accounting.live} live-token = ${radar.accounting.total} accounted for\n` +
    `token radar: size curve ${radar.curve_kind} (OLS ${radar.validation.curve_ols_log_rmse}, Huber ${radar.validation.curve_huber_log_rmse}); terms kept: ${radar.term_selection.filter((t) => t.kept).map((t) => t.term).join(', ') || 'none'}; dropped: ${radar.term_selection.filter((t) => !t.kept).map((t) => t.term).join(', ') || 'none'}\n` +
    `token radar: held-out log RMSE ${radar.validation.log_rmse} (flat 0.25x: ${radar.validation.flat_log_rmse}), median miss x${radar.validation.median_miss_x}, 80% coverage ${radar.validation.coverage_80_pct}%\n` +
    `token radar: launch odds held-out AUC ${radar.validation.odds_auc} (folds ${radar.validation.odds_auc_folds.join(', ')}), 5-fold ${radar.validation.odds_auc_5fold}, n = ${radar.validation.odds_n}\n` +
    `token radar: odds calibration ECE ${radar.validation.odds_ece_before} -> ${radar.validation.odds_ece_after} (Platt a=${radar.odds_model.platt.a} b=${radar.odds_model.platt.b}); temporal AUC old->new ${radar.validation.odds_temporal_old_new} new->old ${radar.validation.odds_temporal_new_old}; value RMSE temporal ${radar.validation.value_rmse_temporal_old_new}/${radar.validation.value_rmse_temporal_new_old}\n` +
    `token radar: excluded-category TVL cap $${radar.excluded_tvl_cap_usd.toLocaleString('en-US')} (live p90) bound ${radar.excluded_capped_rows} rows\n` +
    `token radar: farm verdicts — farm now ${radar.farm_verdicts.farm_now}, marginal ${radar.farm_verdicts.marginal}, skip ${radar.farm_verdicts.skip}\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
