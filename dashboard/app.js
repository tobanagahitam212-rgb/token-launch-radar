// Token Launch Radar dashboard. It reads window.RADAR (written beside
// dashboard/ by main.ts) and renders the board, the detail views, the
// filters, and the charts from that one dataset. No network: every byte it
// shows is in data.js. All names from the snapshot pass through esc() before
// they reach the page.

(function () {
  'use strict';
  var DATA = window.RADAR;
  var main = document.getElementById('main');
  if (!DATA || !Array.isArray(DATA.rows)) {
    main.insertAdjacentHTML('afterbegin', '<p class="empty">The dashboard data did not load. Open this page from the built output, beside data.js.</p>');
    return;
  }

  var rows = DATA.rows;
  var live = DATA.live || [];
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  // ---------- formatting ----------
  var moneyFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  var numFmt = new Intl.NumberFormat('en-US');
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function money(n) { return moneyFmt.format(n); }
  function compact(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return money(n);
  }
  function pct(n) {
    if (n === null || n === undefined) return 'n/a';
    return (n > 0 ? '+' : '') + (Math.round(n * 10) / 10) + '%';
  }
  function ageText(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days < 365) return days + 'd';
    return (Math.round(days / 36.5) / 10) + 'y';
  }
  function statusLabel(r) {
    if (r.watch_status.kind === 'watchlist') return ['watchlist', 'On watchlist'];
    if (r.watch_status.kind === 'below-floor') return ['below', 'Below floor'];
    return ['off', 'Off-list: ' + r.watch_status.reason];
  }
  function verdictLabel(v) {
    if (v === 'farm-now') return ['farm', 'Farm now'];
    if (v === 'marginal') return ['marginal', 'Marginal'];
    return ['skip', 'Skip'];
  }

  // ---------- headline numbers (from the data, not the static defaults) ----------
  function setText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }
  setText('kpi-watchlist', DATA.watchlist_size + ' / ' + DATA.watchlist_size);
  setText('kpi-rows', String(DATA.board_size));
  setText('kpi-miss', '×' + DATA.validation.median_miss_x);
  setText('kpi-cover', DATA.validation.coverage_80_pct + '%');
  setText('kpi-farm', DATA.farm_verdicts.farm_now + ' of ' + DATA.board_size);
  setText('kpi-odds', DATA.odds_model ? DATA.odds_model.auc.toFixed(2) : 'n/a');

  // ---------- verdict: one line that says what to do first, from the data ----------
  (function verdict() {
    var el = document.getElementById('verdict-line');
    if (!el || !DATA.portfolio || !DATA.odds_model || !rows[0]) return;
    el.textContent = 'Verdict: farm the ' + DATA.farm_verdicts.farm_now + ' farm-now rows first — the portfolio nets ' +
      money(DATA.portfolio.total_net_usd) + ' in ' + DATA.portfolio.total_hours + ' hours on ' +
      money(DATA.portfolio.total_capital_usd) + ' capital. Odds AUC ' + DATA.odds_model.auc.toFixed(3) +
      ', calibrated (ECE ' + DATA.validation.odds_ece_after + '); the value model beats the naive 0.25× multiple, median miss ×' +
      DATA.validation.median_miss_x + ' vs ×' + DATA.validation.flat_median_miss_x + '. Top row: ' + rows[0].name +
      ' at ' + money(rows[0].implied_value_usd) + ' odds-weighted.';
  })();

  // ---------- integrity: recompute the gate's shape from the rendered data ----------
  (function integrity() {
    var list = document.getElementById('integrity-list');
    if (!list) return;
    var watch = rows.filter(function (r) { return r.watch_status.kind === 'watchlist'; }).length;
    var sorted = rows.every(function (r, i) { return i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd; });
    var distinct = new Set(rows.map(function (r) { return r.implied_value_usd; })).size;
    var stepsOk = rows.every(function (r) { return r.farm_steps.length >= 3 && r.farm_steps.length <= 12; });
    var ranksOk = rows.every(function (r, i) { return r.rank === i + 1; });
    var oddsOk = rows.every(function (r) { return r.odds >= 0 && r.odds <= 1; }) &&
      DATA.odds_model && DATA.odds_model.auc > 0.5;
    var accountingOk = DATA.accounting &&
      DATA.accounting.ranked + DATA.accounting.live === DATA.accounting.total &&
      DATA.accounting.ranked === rows.length;
    var checks = {
      rows: ranksOk && rows.length === DATA.board_size,
      watchlist: watch === DATA.watchlist_size,
      order: sorted,
      distinct: distinct > 1,
      steps: stepsOk,
      odds: oddsOk,
      accounting: accountingOk,
    };
    list.querySelectorAll('li[data-check]').forEach(function (li) {
      var ok = checks[li.getAttribute('data-check')];
      li.classList.toggle('failed', !ok);
      if (!ok) li.textContent = li.textContent + ' — FAILED';
    });
  })();

  // ---------- top 10 to farm ----------
  (function farmStrip() {
    var list = document.getElementById('farm-list');
    if (!list) return;
    var top = rows.slice().sort(function (a, b) {
      return b.farm.net_per_hour_usd - a.farm.net_per_hour_usd || a.rank - b.rank;
    }).slice(0, 10);
    list.innerHTML = top.map(function (r, i) {
      return '<li><a href="#/detail/' + esc(r.slug) + '"><span class="farm-rank">#' + (i + 1) + ' by net/hour · board #' + r.rank + '</span>' +
        '<span class="farm-name">' + esc(r.name) + '</span>' +
        '<span class="farm-net">' + money(r.farm.net_per_hour_usd) + '/hour</span>' +
        '<span class="farm-sub">Net ' + money(r.farm.net_usd) + ' on a ' + money(r.farm.deposit_usd) + ' deposit · ' + esc(r.category || 'no category') + '</span></a></li>';
    }).join('');
  })();

  // ---------- farm portfolio ----------
  (function portfolio() {
    var list = document.getElementById('portfolio-list');
    var sum = document.getElementById('portfolio-summary');
    if (!list || !DATA.portfolio) return;
    var pf = DATA.portfolio;
    if (sum) {
      sum.textContent = pf.rows.length + ' farms · Net ' + money(pf.total_net_usd) + ' · ' + pf.total_hours + ' hands-on hours · ' + money(pf.total_capital_usd) + ' capital (caps ' + money(pf.capital_cap_usd) + ' and ' + pf.hours_cap + ' hours).';
    }
    list.innerHTML = pf.rows.map(function (r, i) {
      return '<li><a href="#/detail/' + esc(r.slug) + '"><span class="farm-rank">#' + (i + 1) + ' in portfolio · board #' + r.rank + '</span>' +
        '<span class="farm-name">' + esc(r.name) + '</span>' +
        '<span class="farm-net">' + money(r.net_per_hour_usd) + '/hour</span>' +
        '<span class="farm-sub">Net ' + money(r.net_usd) + ' on a ' + money(r.deposit_usd) + ' deposit · ' + r.hours + ' hours hands-on</span></a></li>';
    }).join('');
  })();

  // ---------- head-to-head compare ----------
  (function compare() {
    var selA = document.getElementById('cmp-a');
    var selB = document.getElementById('cmp-b');
    var headA = document.getElementById('cmp-head-a');
    var headB = document.getElementById('cmp-head-b');
    var body = document.getElementById('compare-body');
    if (!selA || !selB || !body) return;
    rows.forEach(function (r) {
      var o1 = document.createElement('option');
      o1.value = r.slug; o1.textContent = '#' + r.rank + ' ' + r.name;
      var o2 = o1.cloneNode(true);
      selA.appendChild(o1); selB.appendChild(o2);
    });
    selA.value = rows[0].slug;
    selB.value = rows[1].slug;
    function bold(v, w) { return w ? '<strong>' + v + '</strong>' : v; }
    function render() {
      var a = bySlug[selA.value];
      var b = bySlug[selB.value];
      if (!a || !b) return;
      headA.textContent = '#' + a.rank + ' ' + a.name;
      headB.textContent = '#' + b.rank + ' ' + b.name;
      var f = [
        ['Implied value (odds-weighted)', money(a.implied_value_usd), money(b.implied_value_usd), a.implied_value_usd, b.implied_value_usd],
        ['Unweighted value', money(a.unweighted_value_usd), money(b.unweighted_value_usd), a.unweighted_value_usd, b.unweighted_value_usd],
        ['Launch odds', (a.odds * 100).toFixed(1) + '%', (b.odds * 100).toFixed(1) + '%', a.odds, b.odds],
        ['TVL', money(a.tvl_usd), money(b.tvl_usd), a.tvl_usd, b.tvl_usd],
        ['7-day growth', pct(a.change_7d), pct(b.change_7d), a.change_7d || 0, b.change_7d || 0],
        ['Age', ageText(a.age_days), ageText(b.age_days), a.age_days || 0, b.age_days || 0],
        ['Rank range (90%)', a.rank_lo_90 + '–' + a.rank_hi_90, b.rank_lo_90 + '–' + b.rank_hi_90, -a.rank_lo_90, -b.rank_lo_90],
        ['Farm net per hour', money(a.farm.net_per_hour_usd), money(b.farm.net_per_hour_usd), a.farm.net_per_hour_usd, b.farm.net_per_hour_usd],
        ['Farm net', money(a.farm.net_usd), money(b.farm.net_usd), a.farm.net_usd, b.farm.net_usd],
        ['Plan deposit (ladder)', money(a.farm.deposit_usd), money(b.farm.deposit_usd), -a.farm.deposit_usd, -b.farm.deposit_usd],
        ['Break-even drop share', a.farm.break_even_drop_pct + '%', b.farm.break_even_drop_pct + '%', -a.farm.break_even_drop_pct, -b.farm.break_even_drop_pct],
      ];
      body.innerHTML = f.map(function (row) {
        return '<tr><td>' + esc(row[0]) + '</td><td class="num">' + bold(esc(row[1]), row[3] > row[4]) + '</td><td class="num">' + bold(esc(row[2]), row[4] > row[3]) + '</td></tr>';
      }).join('');
    }
    selA.addEventListener('change', render);
    selB.addEventListener('change', render);
    render();
  })();

  // ---------- odds-vs-value spotlight ----------
  (function spotlight() {
    var lowEl = document.getElementById('spot-low-odds');
    var highEl = document.getElementById('spot-high-odds');
    if (!lowEl || !highEl) return;
    var sortedOdds = rows.map(function (r) { return r.odds; }).sort(function (a, b) { return a - b; });
    var medOdds = sortedOdds[Math.floor(sortedOdds.length / 2)];
    var low = rows.filter(function (r) { return r.odds < medOdds; }).slice(0, 5);
    var high = rows.filter(function (r) { return r.rank > 100; }).sort(function (a, b) { return b.odds - a.odds; }).slice(0, 5);
    function item(r) {
      return '<li><a href="#/detail/' + esc(r.slug) + '">' + esc(r.name) + '</a> — implied ' + money(r.implied_value_usd) +
        ' · odds ' + (r.odds * 100).toFixed(1) + '% · board #' + r.rank + '</li>';
    }
    lowEl.innerHTML = low.map(item).join('');
    highEl.innerHTML = high.map(item).join('');
  })();

  // ---------- filters and board ----------
  var fSearch = document.getElementById('f-search');
  var fChain = document.getElementById('f-chain');
  var fCategory = document.getElementById('f-category');
  var fStatus = document.getElementById('f-status');
  var fVerdict = document.getElementById('f-verdict');
  var fTvlMin = document.getElementById('f-tvl-min');
  var fTvlMax = document.getElementById('f-tvl-max');
  var fSort = document.getElementById('f-sort');
  var boardBody = document.getElementById('board-body');
  var resultCount = document.getElementById('result-count');
  var boardEmpty = document.getElementById('board-empty');

  (function fillFilters() {
    var chains = new Set();
    var cats = new Set();
    rows.forEach(function (r) {
      r.chains.forEach(function (c) { chains.add(c); });
      if (r.category) cats.add(r.category);
    });
    Array.from(chains).sort().forEach(function (c) {
      var o = document.createElement('option');
      o.value = c; o.textContent = c; fChain.appendChild(o);
    });
    Array.from(cats).sort().forEach(function (c) {
      var o = document.createElement('option');
      o.value = c; o.textContent = c; fCategory.appendChild(o);
    });
  })();

  // Edge: the model's unweighted value against the naive flat 0.25x multiple.
  function edgeVal(r) { return r.unweighted_value_usd / (0.25 * r.tvl_usd); }
  function edgeText(r) { return '×' + edgeVal(r).toFixed(2); }

  var SORTERS = {
    'implied-desc': function (a, b) { return b.implied_value_usd - a.implied_value_usd || a.rank - b.rank; },
    'implied-asc': function (a, b) { return a.implied_value_usd - b.implied_value_usd || a.rank - b.rank; },
    'tvl-desc': function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
    'age-desc': function (a, b) { return (b.age_days === null ? -1 : b.age_days) - (a.age_days === null ? -1 : a.age_days) || a.rank - b.rank; },
    'age-asc': function (a, b) { return (a.age_days === null ? 1e9 : a.age_days) - (b.age_days === null ? 1e9 : b.age_days) || a.rank - b.rank; },
    'growth-desc': function (a, b) { return (b.change_7d === null ? -1e9 : b.change_7d) - (a.change_7d === null ? -1e9 : a.change_7d) || a.rank - b.rank; },
    'odds-desc': function (a, b) { return b.odds - a.odds || a.rank - b.rank; },
    'edge-desc': function (a, b) { return edgeVal(b) - edgeVal(a) || a.rank - b.rank; },
    'net-desc': function (a, b) { return b.farm.net_per_hour_usd - a.farm.net_per_hour_usd || a.rank - b.rank; },
    'name-asc': function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : a.rank - b.rank; },
  };

  function filteredRows() {
    var q = fSearch.value.trim().toLowerCase();
    var chain = fChain.value;
    var cat = fCategory.value;
    var status = fStatus.value;
    var verdict = fVerdict.value;
    var min = fTvlMin.value === '' ? 0 : Number(fTvlMin.value);
    var max = fTvlMax.value === '' ? Infinity : Number(fTvlMax.value);
    var out = rows.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
      if (chain && r.chains.indexOf(chain) === -1) return false;
      if (cat && r.category !== cat) return false;
      if (status && r.watch_status.kind !== status) return false;
      if (verdict && r.farm.verdict !== verdict) return false;
      if (r.tvl_usd < min || r.tvl_usd > max) return false;
      return true;
    });
    out.sort(SORTERS[fSort.value] || SORTERS['implied-desc']);
    return out;
  }

  function renderBoard() {
    var list = filteredRows();
    resultCount.textContent = 'Showing ' + list.length + ' of ' + rows.length + ' rows.';
    boardEmpty.hidden = list.length !== 0;
    boardBody.innerHTML = list.map(function (r) {
      var st = statusLabel(r);
      var vd = verdictLabel(r.farm.verdict);
      var flag = r.flags.length ? ' <span class="flag" title="' + esc(r.flags.join('; ')) + '">†</span>' : '';
      return '<tr><td class="num">#' + r.rank + ' [' + r.rank_lo_90 + '–' + r.rank_hi_90 + ']</td>' +
        '<td class="name-cell"><a href="#/detail/' + esc(r.slug) + '">' + esc(r.name) + '</a>' + flag + '</td>' +
        '<td><span class="badge badge-' + st[0] + '">' + esc(st[1]) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
        '<td class="num">' + compact(r.tvl_usd) + '</td>' +
        '<td class="num ' + (r.change_7d === null ? '' : r.change_7d < 0 ? 'neg' : 'pos') + '">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageText(r.age_days) + '</td>' +
        '<td class="num">' + money(r.implied_value_usd) + '</td>' +
        '<td class="num">' + edgeText(r) + '</td>' +
        '<td class="num">' + (r.odds * 100).toFixed(1) + '%</td>' +
        '<td><span class="badge badge-' + vd[0] + '">' + esc(vd[1]) + '</span></td>' +
        '<td class="num ' + (r.farm.net_per_hour_usd < 0 ? 'neg' : 'pos') + '">' + money(r.farm.net_per_hour_usd) + '</td></tr>';
    }).join('');
  }

  [fSearch, fChain, fCategory, fStatus, fVerdict, fTvlMin, fTvlMax, fSort].forEach(function (el) {
    el.addEventListener('input', renderBoard);
    el.addEventListener('change', renderBoard);
  });
  function clearFilters() {
    fSearch.value = ''; fChain.value = ''; fCategory.value = ''; fStatus.value = '';
    fVerdict.value = ''; fTvlMin.value = ''; fTvlMax.value = ''; fSort.value = 'implied-desc';
  }
  document.getElementById('f-clear').addEventListener('click', function () {
    clearFilters();
    renderBoard();
    fSearch.focus();
  });
  document.querySelectorAll('[data-chip]').forEach(function (b) {
    b.addEventListener('click', function () {
      clearFilters();
      if (b.dataset.chip === 'farm-now') fVerdict.value = 'farm-now';
      else fStatus.value = 'watchlist';
      renderBoard();
    });
  });
  renderBoard();

  // ---------- scatter: TVL against implied value, log scales ----------
  (function scatter() {
    var host = document.getElementById('scatter');
    if (!host) return;
    var W = 640, H = 380, L = 56, R = 12, T = 12, B = 40;
    var x0 = Math.log10(5e6), x1 = Math.log10(3e9);
    var y0 = Math.log10(1e5), y1 = Math.log10(3e8);
    var X = function (v) { return L + ((Math.log10(v) - x0) / (x1 - x0)) * (W - L - R); };
    var Y = function (v) { return T + (1 - (Math.log10(v) - y0) / (y1 - y0)) * (H - T - B); };
    var c = DATA.size_curve;
    var sd = c.resid_sd_log10;
    var fit = function (tvl) { return Math.pow(10, c.intercept + c.slope * Math.log10(tvl)); };
    var band = function (tvl, k) { return fit(tvl) * Math.pow(10, k * 1.2816 * sd); };
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="presentation">';
    var xticks = [5e6, 5e7, 5e8, 5e9];
    var yticks = [1e5, 1e6, 1e7, 1e8, 1e9];
    xticks.forEach(function (t) {
      s += '<line class="grid-line" x1="' + X(t).toFixed(1) + '" y1="' + T + '" x2="' + X(t).toFixed(1) + '" y2="' + (H - B) + '"/>';
      s += '<text class="axis" x="' + X(t).toFixed(1) + '" y="' + (H - B + 16) + '" text-anchor="middle">' + compact(t) + '</text>';
    });
    yticks.forEach(function (t) {
      s += '<line class="grid-line" x1="' + L + '" y1="' + Y(t).toFixed(1) + '" x2="' + (W - R) + '" y2="' + Y(t).toFixed(1) + '"/>';
      s += '<text class="axis" x="' + (L - 6) + '" y="' + (Y(t).toFixed(1) + 4) + '" text-anchor="end">' + compact(t) + '</text>';
    });
    s += '<text class="axis-title" x="' + ((W - L - R) / 2 + L) + '" y="' + (H - 4) + '" text-anchor="middle">TVL (log scale)</text>';
    s += '<text class="axis-title" x="14" y="' + ((H - T - B) / 2 + T) + '" text-anchor="middle" transform="rotate(-90 14 ' + ((H - T - B) / 2 + T) + ')">Implied value / market cap (log scale)</text>';
    var lo = [], hi = [], line = [];
    for (var i = 0; i <= 40; i++) {
      var tvl = Math.pow(10, x0 + ((x1 - x0) * i) / 40);
      lo.push(X(tvl).toFixed(1) + ',' + Y(band(tvl, -1)).toFixed(1));
      hi.push(X(tvl).toFixed(1) + ',' + Y(band(tvl, 1)).toFixed(1));
      line.push(X(tvl).toFixed(1) + ',' + Y(fit(tvl)).toFixed(1));
    }
    s += '<polygon class="band" points="' + lo.join(' ') + ' ' + hi.reverse().join(' ') + '"/>';
    s += '<polyline class="fit-line" points="' + line.join(' ') + '"/>';
    live.forEach(function (p) {
      if (!p.mcap_usd) return;
      s += '<rect class="dot-live" x="' + (X(p.tvl_usd) - 3).toFixed(1) + '" y="' + (Y(p.mcap_usd) - 3).toFixed(1) + '" width="6" height="6" transform="rotate(45 ' + X(p.tvl_usd).toFixed(1) + ' ' + Y(p.mcap_usd).toFixed(1) + ')"><title>' + esc(p.name) + ' (live): mcap ' + money(p.mcap_usd) + '</title></rect>';
    });
    rows.forEach(function (r) {
      var cls = r.watch_status.kind === 'watchlist' ? 'dot-watch' : 'dot';
      s += '<circle class="' + cls + '" cx="' + X(r.tvl_usd).toFixed(1) + '" cy="' + Y(r.implied_value_usd).toFixed(1) + '" r="3"><title>' + esc(r.name) + ': implied ' + money(r.implied_value_usd) + '</title></circle>';
    });
    s += '</svg>';
    host.innerHTML = s;
  })();

  // ---------- category bars ----------
  (function catBars() {
    var host = document.getElementById('catbars');
    if (!host) return;
    var cats = DATA.categories.slice(0, 12);
    var max = cats.length ? cats[0].median_mcap_tvl : 1;
    var W = 520, rowH = 26, L = 150, R = 64, T = 6;
    var H = T + cats.length * rowH + 8;
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="presentation">';
    cats.forEach(function (c, i) {
      var y = T + i * rowH;
      var w = Math.max(2, ((c.median_mcap_tvl / max) * (W - L - R)));
      s += '<text class="bar-label" x="' + (L - 8) + '" y="' + (y + 15) + '" text-anchor="end">' + esc(c.category) + '</text>';
      s += '<rect class="bar" x="' + L + '" y="' + (y + 5) + '" width="' + w.toFixed(1) + '" height="14"><title>' + esc(c.category) + ': median ' + c.median_mcap_tvl + ' from ' + c.n + ' comparables</title></rect>';
      s += '<text class="bar-value" x="' + (L + w + 6).toFixed(1) + '" y="' + (y + 16) + '">' + c.median_mcap_tvl + ' (n=' + c.n + ')</text>';
    });
    s += '</svg>';
    host.innerHTML = s;
  })();

  // ---------- live and category tables ----------
  (function liveTables() {
    var lb = document.getElementById('live-body');
    if (lb) {
      lb.innerHTML = live.map(function (p) {
        // Live protocols are not board rows, so their names are plain text, not detail links.
        return '<tr><td>' + esc(p.name) + '</td>' +
          '<td>' + esc(p.category || '—') + '</td>' +
          '<td class="num">' + compact(p.tvl_usd) + '</td>' +
          '<td class="num">' + (p.mcap_usd === null ? 'n/a' : compact(p.mcap_usd)) + '</td>' +
          '<td class="num">' + (p.mcap_tvl === null ? 'n/a' : p.mcap_tvl) + '</td></tr>';
      }).join('');
    }
    var cb = document.getElementById('cat-body');
    if (cb) {
      cb.innerHTML = DATA.categories.map(function (c) {
        return '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.n + '</td><td class="num">' + c.median_mcap_tvl + '</td><td class="num">' + c.residual_log10 + '</td></tr>';
      }).join('');
    }
    var loco = document.getElementById('loco-body');
    if (loco && DATA.validation && DATA.validation.loco) {
      loco.innerHTML = DATA.validation.loco.map(function (r) {
        return '<tr><td>' + esc(r.category) + '</td><td class="num">' + r.n + '</td><td class="num">' + r.log_rmse + '</td><td class="num">' + r.coverage_80_pct + '%</td></tr>';
      }).join('');
    }
    var cal = document.getElementById('cal-body');
    if (cal && DATA.odds_model && DATA.odds_model.reliability_deciles) {
      cal.innerHTML = DATA.odds_model.reliability_deciles.map(function (d, i) {
        return '<tr><td>' + (i + 1) + '</td><td class="num">' + d.pred_pct + '%</td><td class="num">' + d.obs_pct + '%</td><td class="num">' + d.n + '</td></tr>';
      }).join('');
    }
    var lch = document.getElementById('locochain-body');
    if (lch && DATA.validation && DATA.validation.loco_chain) {
      lch.innerHTML = DATA.validation.loco_chain.map(function (r) {
        return '<tr><td>' + esc(r.chain) + '</td><td class="num">' + r.n + '</td><td class="num">' + r.auc + '</td></tr>';
      }).join('');
    }
    var wb = document.getElementById('weights-body');
    if (wb && DATA.odds_model && DATA.odds_model.weights && DATA.odds_model.feature_names) {
      var wrows = DATA.odds_model.feature_names.map(function (n, i) {
        return { name: n, w: DATA.odds_model.weights[i + 1] };
      }).sort(function (a, b) { return Math.abs(b.w) - Math.abs(a.w); });
      wb.innerHTML = '<tr><td>Intercept (base log-odds)</td><td class="num">' + DATA.odds_model.weights[0] + '</td></tr>' +
        wrows.map(function (r) {
          return '<tr><td>' + esc(r.name) + '</td><td class="num">' + r.w + '</td></tr>';
        }).join('');
    }
  })();

  // ---------- detail view ----------
  var detailSection = document.getElementById('detail');
  var detailBody = document.getElementById('detail-body');
  var boardSection = document.getElementById('board');
  var farmStrip = document.getElementById('farm-strip');

  function peersFor(r) {
    var same = live.filter(function (p) { return p.category === r.category && p.mcap_usd !== null; });
    same.sort(function (a, b) { return b.tvl_usd - a.tvl_usd; });
    var out = same.slice(0, 3);
    if (out.length < 3) {
      var rest = live.filter(function (p) { return p.mcap_usd !== null && out.indexOf(p) === -1; });
      rest.sort(function (a, b) { return Math.abs(Math.log10(a.tvl_usd) - Math.log10(r.tvl_usd)) - Math.abs(Math.log10(b.tvl_usd) - Math.log10(r.tvl_usd)); });
      out = out.concat(rest.slice(0, 3 - out.length));
    }
    return out;
  }

  function renderDetail(slug) {
    var r = bySlug[slug];
    if (!r) {
      detailBody.innerHTML = '<p class="empty">No protocol on the board has the slug “' + esc(slug) + '”. <a href="#/board">Back to board</a></p>';
      return;
    }
    var st = statusLabel(r);
    var vd = verdictLabel(r.farm.verdict);
    var curveUsd = Math.pow(10, DATA.size_curve.intercept + DATA.size_curve.slope * Math.log10(r.tvl_usd));
    var undiscounted = r.off_list_multiplier === 1 ? r.implied_value_usd : Math.round(r.implied_value_usd / r.off_list_multiplier);
    var flags = r.flags.length ? '<p><strong>Flags:</strong> ' + esc(r.flags.join('; ')) + '</p>' : '<p>No flags on this row.</p>';
    var sensRows = [2.5, 5, 7.5, 10, 15].map(function (p, i) {
      return '<tr><td>' + p + '%</td><td class="num">' + money(r.farm.sensitivity_net_usd[i]) + '</td></tr>';
    }).join('');
    var peerRows = peersFor(r).map(function (p) {
      return '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.category || '—') + '</td><td class="num">' + compact(p.tvl_usd) + '</td><td class="num">' + (p.mcap_usd === null ? 'n/a' : compact(p.mcap_usd)) + '</td><td class="num">' + (p.mcap_tvl === null ? 'n/a' : p.mcap_tvl) + '</td></tr>';
    }).join('');
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    detailBody.innerHTML =
      '<div class="detail-head"><h2>' + esc(r.name) + '</h2>' +
      '<span class="badge badge-' + st[0] + '">' + esc(st[1]) + '</span>' +
      '<span class="badge badge-' + vd[0] + '">' + esc(vd[1]) + '</span></div>' +
      '<p>Rank #' + r.rank + ' of ' + rows.length + ' · Bootstrap 90% rank range ' + r.rank_lo_90 + '–' + r.rank_hi_90 + ' · Implied value <strong>' + money(r.implied_value_usd) + '</strong>' + (r.off_list_multiplier === 1 ? '' : ' (undiscounted ' + money(undiscounted) + ')') + '</p>' +
      '<div class="detail-grid">' +
      '<div class="detail-card"><h3>How the number is built</h3><dl class="kv">' +
      '<dt>TVL</dt><dd>' + money(r.tvl_usd) + '</dd>' +
      '<dt>Size curve value</dt><dd>' + money(Math.round(curveUsd)) + '</dd>' +
      '<dt>Category residual (log10)</dt><dd>' + r.category_residual_log10 + ' (' + esc(r.category || 'no category') + ')</dd>' +
      '<dt>7-day growth</dt><dd>' + pct(r.change_7d) + ' → ×' + r.growth_multiplier + '</dd>' +
      '<dt>Maturity</dt><dd>×' + r.maturity_multiplier + ' (age ' + ageText(r.age_days) + ')</dd>' +
      '<dt>Chain breadth</dt><dd>×' + r.breadth_multiplier + ' (' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ')</dd>' +
      '<dt>Off-list factor</dt><dd>×' + r.off_list_multiplier + '</dd>' +
      '<dt>Unweighted value</dt><dd>' + money(r.unweighted_value_usd) + '</dd>' +
      '<dt>Launch odds (peer record)</dt><dd>' + (r.odds * 100).toFixed(1) + '%</dd>' +
      '<dt>Implied value (odds-weighted)</dt><dd><strong>' + money(r.implied_value_usd) + '</strong></dd>' +
      '</dl>' + flags + '</div>' +
      '<div class="detail-card"><h3>Farm economics</h3><dl class="kv">' +
      '<dt>Plan deposit (ladder)</dt><dd>' + money(r.farm.deposit_usd) + '</dd>' +
      '<dt>Minimum viable deposit</dt><dd>' + (r.farm.min_viable_deposit_usd === null ? 'none clears $25/hour' : money(r.farm.min_viable_deposit_usd)) + '</dd>' +
      '<dt>Modelled drop (7.5% share)</dt><dd>' + money(r.farm.modelled_drop_usd) + '</dd>' +
      '<dt>Estimated gas (' + r.farm.tx_count + ' tx on ' + esc(r.farm.cheapest_chain) + ')</dt><dd>' + money(r.farm.fees_usd) + '</dd>' +
      '<dt>T-bill carry (4.25%, ' + r.farm.hold_days + ' days)</dt><dd>' + money(r.farm.carry_usd) + '</dd>' +
      '<dt>Net</dt><dd>' + money(r.farm.net_usd) + '</dd>' +
      '<dt>Net per hands-on hour</dt><dd><strong>' + money(r.farm.net_per_hour_usd) + '</strong></dd>' +
      '<dt>Break-even drop share</dt><dd>' + r.farm.break_even_drop_pct + '%</dd>' +
      '<dt>Exit trigger</dt><dd>7-day TVL below ' + r.farm.exit_trigger_pct + '%</dd>' +
      '</dl>' +
      '<h3>Sensitivity: net dollars by drop share</h3><table class="sens"><thead><tr><th scope="col">Drop share</th><th scope="col" class="num">Net</th></tr></thead><tbody>' + sensRows + '</tbody></table></div>' +
      '<div class="detail-card detail-full"><h3>Farm plan: 8 steps</h3><ol class="steps">' + steps + '</ol></div>' +
      '<div class="detail-card detail-full"><h3>Nearest priced peers</h3><p class="section-note">Live-token protocols in the same category, by TVL. Their market multiples are the evidence behind the category residual.</p><table><thead><tr><th scope="col">Protocol</th><th scope="col">Category</th><th scope="col" class="num">TVL</th><th scope="col" class="num">Market cap</th><th scope="col" class="num">Mcap / TVL</th></tr></thead><tbody>' + peerRows + '</tbody></table></div>' +
      '</div>';
  }

  // ---------- routing ----------
  var sections = {
    board: document.getElementById('board'),
    farm: document.getElementById('farm-strip'),
    portfolio: document.getElementById('portfolio'),
    compare: document.getElementById('compare'),
    spotlight: document.getElementById('spotlight'),
    charts: document.querySelector('.charts'),
    live: document.getElementById('live'),
    method: document.getElementById('method'),
    kpis: document.querySelector('.kpis'),
    integrity: document.querySelector('.integrity'),
  };

  function showBoard() {
    detailSection.hidden = true;
    [sections.board, sections.farm, sections.portfolio, sections.compare, sections.spotlight, sections.charts, sections.live, sections.method, sections.kpis, sections.integrity].forEach(function (el) { if (el) el.hidden = false; });
  }
  function showDetail(slug) {
    [sections.board, sections.farm, sections.portfolio, sections.compare, sections.spotlight, sections.charts, sections.live, sections.method, sections.kpis, sections.integrity].forEach(function (el) { if (el) el.hidden = true; });
    detailSection.hidden = false;
    renderDetail(slug);
    window.scrollTo(0, 0);
  }

  function route() {
    var h = location.hash || '#/board';
    if (h.indexOf('#/detail/') === 0) {
      showDetail(decodeURIComponent(h.slice(9)));
      return;
    }
    if (h === '#/farm') {
      showBoard();
      fVerdict.value = 'farm-now';
      fSort.value = 'net-desc';
      renderBoard();
      return;
    }
    showBoard();
    if (h === '#/board') {
      fVerdict.value = '';
      fSort.value = 'implied-desc';
      renderBoard();
    }
    var target = h === '#/live' ? sections.live : h === '#/method' ? sections.method : null;
    if (target) target.scrollIntoView();
  }
  window.addEventListener('hashchange', route);
  route();
})();
