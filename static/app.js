const $ = id => document.getElementById(id);
const service = $('service'), from = $('from'), to = $('to');
let data, selected = '', metric = 'error_rate', requestId = 0, timer, liveSession = 0;
let upload = null;
const preset = $('preset');
const multiDay = () => data.calendar.length > 1;
const interval = (a,b) => a === b ? stamp(a,true) : `${stamp(a,true)} – ${stamp(b,true)}`;

const fmt = n => n == null ? '—' : n.toLocaleString('en-US', {maximumFractionDigits: 2});
const count = (n, label) => `${fmt(n)} ${label}${n === 1 ? '' : 's'}`;
const pct = (value, places = 2) => value == null ? '—' : (value * 100).toFixed(places) + '%';
const ms = value => value == null ? '—' : fmt(value) + ' ms';
const signed = (n, digits) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(digits);
const day = iso => new Date(iso + 'T00:00:00Z');
function stamp(iso, year = false) {
  return day(iso).toLocaleDateString('en-US',
    {month:'short', day:'numeric', year:year ? 'numeric' : undefined, timeZone:'UTC'});
}
function shift(iso, days) {
  const date = day(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const nameOf = slug => slug.split('-').map(s => s === 'api' ? 'API' :
  s.charAt(0).toUpperCase() + s.slice(1)).join(' ');
const titles = {requests:'Requests', errors:'Errors', error_rate:'Error rate', p95_ms:'P95 latency'};
const format = {requests:fmt, errors:fmt, error_rate:n => pct(n, 3), p95_ms:ms};
const labels = {watch:'Watch', investigate:'Investigate', no_signal:'No signal',
  insufficient_data:'Limited data', missing:'Missing'};
const infoIcon = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"/><path d="M10 9v5m0-8v.25"/></svg>';
function badgeFor(row) {
  const state = row?.status ?? 'missing';
  return `<span class="state ${state}">${labels[state]}</span>`;
}

// Never compare partial periods against a full window.
function comparable(point) {
  return point && point.observed === point.expected;
}
function difference(key, cur, prev) {
  if (cur == null || prev == null) return '';
  const delta = cur - prev;
  if (key === 'error_rate') {
    if (delta && Math.abs(delta) < .000005) return '≈0.000 pp';
    return signed(100 * delta, 3) + ' pp';
  }
  if (key === 'p95_ms') return signed(delta, Number.isInteger(delta) ? 0 : 1) + ' ms';
  if (!prev) return delta ? '+' + fmt(delta) : '0';
  return signed(100 * delta / prev, 1) + '%';
}
function metricCard(key, today, yesterday) {
  const cur = today[key], prev = yesterday?.[key];
  const ok = comparable(today) && comparable(yesterday);
  const change = ok ? difference(key, cur, prev) : '';
  const tone = key === 'requests' || cur === prev ? '' : cur > prev ? 'worse' : 'better';
  const hint = change ? `<b class="${tone}">${change}</b><span>from ${format[key](prev)}</span>` : '';
  return `<button class="metric" data-guide="${key}" aria-label="${titles[key]} ${format[key](cur)}. Show calculation">
    <span class="metric-label">${titles[key]} ${infoIcon}</span>
    <strong>${format[key](cur)}</strong>
    ${hint ? `<span class="delta">${hint}</span>` : ''}</button>`;
}
function share(label, value, kind) {
  return `<div class="share ${kind}"><div>${label}<b>${pct(value, 2)}</b></div>
    <div class="track"><i style="width:${100 * (value || 0)}%"></i></div></div>`;
}
// A service with a persistent signal takes priority over a large raw count.
function focusRow() {
  if (multiDay()) {
    const rows = data.period_services.filter(r => r.observed);
    return rows.find(r => r.investigate) || rows.find(r => r.watch) || rows[0];
  }
  return data.daily.find(r => r.status === 'investigate') ||
    data.daily.find(r => r.status === 'watch') || data.daily[0];
}

function signalButton(row, status, text) {
  const label = `View ${nameOf(row.service)}: ${count(row[status] ?? 1, labels[status] + ' day')}`;
  return `<button class="signal-link ${status}" data-signal="${status}" data-slug="${row.service}"
    aria-label="${label}">${text} <span aria-hidden="true">→</span></button>`;
}

// Keep the loaded file and filters in this tab, not in the URL or browser history.
let signalOrigin;
const overviewTitle = document.title;
if (history.state?.signal) history.replaceState(null, '', location.pathname);
$('backToReport').onclick = () => history.back();
window.addEventListener('popstate', ({state}) => {
  if (state?.signal && data && state.reportId === requestId) {
    showSignalDays(state.slug, state.signal);
    return;
  }
  if (state?.signal) history.replaceState(null, '', location.pathname);
  if ($('signalPage').hidden) return;
  $('signalPage').hidden = true;
  $('report').hidden = $('resources').hidden = false;
  document.title = overviewTitle;
  signalOrigin?.focus({preventScroll:true});
});

function dayComparison(row, historyByDate) {
  const dates = Array.from({length:8}, (_,i) => shift(row.date, i - 7));
  const previous = historyByDate.get(dates[6]);
  const charts = ['requests','errors','error_rate','p95_ms'].map(key => {
    const values = dates.map(date => historyByDate.get(date)?.[key]);
    const peak = Math.max(0,...values.filter(v => v != null));
    const yesterday = previous?.[key];
    const change = difference(key,row[key],yesterday);
    const comparison = change ? `${change} vs ${format[key](yesterday)}` : 'Comparison unavailable';
    const baseline = row['baseline_' + key];
    const reference = key === 'error_rate' ? 'Prior 7-day weighted rate' : 'Prior 7-day mean P95';
    const bars = values.map((value,i) => {
      const height = peak && value != null ? 100 * value / peak : 0;
      const label = value == null ? '—' : key === 'error_rate' ? pct(value,2) :
        value < 10000 ? fmt(value) : value.toLocaleString('en-US',{notation:'compact',maximumFractionDigits:1});
      const exact = `${stamp(dates[i],true)}: ${format[key](value)}`;
      return `<li title="${exact}" aria-label="${exact}">
        <span>${label}</span><div><i style="--size:${height}%"></i></div>
        <time datetime="${dates[i]}">${stamp(dates[i])}</time>
      </li>`;
    }).join('');
    return `<article class="day-chart">
      <h4>${titles[key]}</h4>
      <div><strong>${format[key](row[key])}</strong> ${comparison}</div>
      <ol aria-label="${titles[key]} by day">${bars}</ol>
      ${['p95_ms','error_rate'].includes(key) ? `<p>${reference}: ${format[key](baseline)}</p>` : ''}
    </article>`;
  }).join('');
  return `<section class="day-comparison" aria-label="Daily comparison">
    <h3>${stamp(row.date,true)} compared with ${stamp(dates[6],true)}</h3>
    <p>Previous 7 calendar days and the selected day. Each chart starts at zero.</p>
    <div class="day-charts">${charts}</div>
  </section>`;
}

function showSignalDays(slug, status) {
  const serviceRow = data.period_services.find(r => r.service === slug);
  const totals = serviceRow.signals[status];
  const rows = data.rows.filter(r => r.service === slug && r.status === status);
  const historyByDate = new Map([...data.preceding_rows, ...data.rows]
    .filter(r => r.service === slug).map(r => [r.date,r]));
  const name = nameOf(slug);
  $('report').hidden = $('resources').hidden = true;
  $('signalPage').hidden = false;
  $('signalTitle').textContent = `${name} · ${status === 'investigate' ? 'Investigation' : 'Watch'} days`;
  document.title = `${$('signalTitle').textContent} · ServicePulse`;
  const metrics = ['error_rate','errors','requests','p95_ms'];
  const cards = ['requests','errors','error_rate'].map(key =>
    `<div>${key === 'error_rate' ? 'Weighted error rate' : titles[key]}<strong>${format[key](totals[key])}</strong></div>`).join('');
  const context = totals.error_share != null && totals.traffic_share != null ?
    `These days accounted for <b>${pct(totals.error_share)} of ${name} errors</b> and ${pct(totals.traffic_share)} of its traffic in the selected range.` :
    'Shares are unavailable when the service has no recorded errors or requests.';
  $('signalContent').innerHTML = `
    <p class="signal-scope">${totals.observed} of ${count(serviceRow.observed,'reported day')} · ${interval(from.value,to.value)}</p>
    <div class="signal-totals card">${cards}</div>
    <p class="signal-impact">${context}</p>
    <section class="card signal-breakdown">
    <div class="signal-controls"><h2>Daily breakdown</h2>
      <select id="barMetric" aria-label="Daily bar metric">${metrics.map(k =>
        `<option value="${k}">${titles[k]}</option>`).join('')}</select>
    </div>
    <p id="barLegend"></p>
    <table class="signal-table"><thead><tr>
      <th>Date</th><th id="barHeading"></th><th>Requests</th><th>Errors</th>
      <th>Error rate</th><th>P95 latency</th><th>Triggered by</th>
    </tr></thead><tbody id="signalRows">${rows.map((r,index) => {
      const triggers = [r.error_signal && 'Error rate', r.latency_signal && 'P95'].filter(Boolean);
      return `<tr data-day="${index}">
        <th scope="row"><button class="day-toggle" aria-expanded="false">${stamp(r.date,true)}</button></th>
        <td class="day-bar"><span class="bar-track" aria-hidden="true"></span></td>
        <td data-label="Requests">${fmt(r.requests)}</td>
        <td data-label="Errors">${fmt(r.errors)}</td>
        <td data-label="Error rate">${pct(r.error_rate,3)}<small>Prior ${pct(r.baseline_error_rate,3)}</small></td>
        <td data-label="P95 latency">${ms(r.p95_ms)}<small>Prior ${ms(r.baseline_p95_ms)}</small></td>
        <td class="trigger" data-label="Triggered by">${triggers.join(' + ')}</td>
      </tr>`;
    }).join('')}</tbody></table></section>`;

  function drawBars() {
    const key = $('barMetric').value;
    const base = 'baseline_' + key;
    const hasBaseline = rows.some(r => r[base] != null);
    const max = Math.max(0, ...rows.flatMap(r => [r[key] ?? 0, r[base] ?? 0]));
    const width = n => max ? 100 * n / max : 0;
    $('barHeading').textContent = `${titles[key]} comparison`;
    $('barLegend').textContent = 'Select a day to compare metrics and charts. Prior values use the preceding 7 calendar days.' +
      (hasBaseline ? ' The vertical mark shows that baseline.' : '');
    $('signalRows').querySelectorAll('.day-bar').forEach((bar,i) => {
      const row = rows[i], value = row[key], prior = row[base];
      bar.setAttribute('aria-label', `${titles[key]}: ${format[key](value)}`);
      const track = bar.querySelector('.bar-track');
      track.innerHTML = value == null ? '' : `<i style="width:${width(value)}%"></i>`;
      if (prior != null) track.innerHTML += `<em style="left:${width(prior)}%"></em>`;
      track.style.visibility = value == null && prior == null ? 'hidden' : 'visible';
    });
  }
  $('barMetric').onchange = drawBars;
  $('signalRows').onclick = event => {
    const tr = event.target.closest('tr[data-day]');
    if (!tr) return;
    const toggle = tr.querySelector('.day-toggle');
    const open = toggle.getAttribute('aria-expanded') === 'true';
    const old = $('signalRows').querySelector('[aria-expanded="true"]');
    if (old) {
      old.setAttribute('aria-expanded','false');
      $('dayDetail').remove();
    }
    if (open) return;
    toggle.setAttribute('aria-expanded','true');
    const row = rows[Number(tr.dataset.day)];
    tr.insertAdjacentHTML('afterend', `<tr id="dayDetail"><td colspan="7">${dayComparison(row,historyByDate)}</td></tr>`);
    tr.scrollIntoView({block:'start'});
  };
  drawBars();
  $('signalTitle').focus({preventScroll:true});
  window.scrollTo(0,0);
}

function renderInsight() {
  const lead = focusRow();
  const box = $('insight');
  box.className = 'card';
  if (!lead) {
    box.innerHTML = '<h2>No observations</h2><p>No records for this selection. Check the reporting gap before drawing conclusions.</p>';
    return;
  }
  const status = multiDay() ? (lead.investigate ? 'investigate' : lead.watch ? 'watch' : null) : lead.status;
  const alert = status === 'investigate' || status === 'watch';
  const name = nameOf(lead.service);
  const headline = alert ? (multiDay() ? `${name} · ${signalButton(lead,status,count(lead[status],status === 'investigate' ? 'investigation day' : 'watch day'))}` : signalButton(lead,status,labels[status] + ' ' + name)) :
    selected ? name : lead.errors ? name + ' had the most errors' : 'No recorded errors';
  if (alert) box.classList.add('attention');
  const fleet = data.period_fleet;
  const impact = fleet.errors ? `${fmt(lead.errors)} of ${fmt(fleet.errors)} errors across reporting services.` :
    'No errors were recorded across reporting services.';
  const reasons = [];
  if (lead.error_signal) reasons.push(`Error rate ${pct(lead.error_rate)} vs ${pct(lead.baseline_error_rate)}`);
  if (lead.latency_signal) reasons.push(`P95 ${ms(lead.p95_ms)} vs ${ms(lead.baseline_p95_ms)}`);
  const detail = multiDay() ? (lead.error_rate == null ? 'No requests recorded.' :
    `${name} recorded a ${pct(lead.error_rate)} error rate over ${count(lead.observed,'reported day')}.`) :
    reasons.length ? reasons.join('. ') + ' over the prior 7 days.' :
    lead.status === 'insufficient_data' ? 'Some comparisons lack complete history.' :
    selected ? 'Neither seven-day threshold was crossed.' : '';
  const actions = selected ? '<button data-service="">All services</button>' :
    lead.errors || alert ? `<button data-service="${lead.service}">Inspect ${name} <span aria-hidden="true">↗</span></button>` : '';
  box.innerHTML = `<div class="focus-title"><h2>${headline}</h2>
    <button data-guide="signals" aria-label="Explain this finding">${infoIcon}</button></div>
    <p>${impact} ${detail}</p>
    ${lead.errors || alert || selected ? share('Share of errors',lead.error_share,'error') +
      share('Share of requests',lead.traffic_share,'traffic') : ''}
    <div class="actions">${actions}<button data-guide="shares">Calculations</button></div>`;
}

function renderTable() {
  const range = multiDay();
  const rows = range ? data.period_services : [...data.daily];
  const max = Math.max(1, ...rows.map(r => r.requests));
  for (const slug of data.services) {
    if ((!selected || selected === slug) && !rows.some(r => r.service === slug)) {
      rows.push({service:slug, status:'missing'});
    }
  }
  const prev = data.previous;
  const against = prev ? 'Rate vs ' + stamp(prev.date) : 'Rate change';
  const heading = key => `<button data-guide="${key}">${titles[key]} ${infoIcon}</button>`;
  $('listTitle').textContent = range ? 'Period performance' : 'Service performance';
  const signal = r => {
    if (!r.observed) return badgeFor(null);
    if (r.investigate || r.watch) {
      const key = r.investigate ? 'investigate' : 'watch';
      return signalButton(r,key,`${labels[key]} · ${count(r[key],'day')}`);
    }
    return badgeFor({status:r.insufficient_data || !comparable(r) ? 'insufficient_data' : 'no_signal'});
  };
  $('content').innerHTML = `<table class="fleet ${selected ? 'single' : ''}">
    <thead><tr><th>Service</th><th>${heading('requests')}</th><th>Errors ↓</th>
    <th>${heading('error_rate')}</th>${range ? '<th>Reporting days</th><th>Watch days</th>' :
      `<th><button data-guide="change" title="Error rate change">${against} ${infoIcon}</button></th><th>${heading('p95_ms')}</th>`}
    <th><button data-guide="signals">${range ? 'Highest signal' : 'Signal'} ${infoIcon}</button></th></tr></thead>
    <tbody>${rows.map(r => {
      const oldRate = data.previous_rates[r.service];
      const delta = difference('error_rate', r.error_rate, oldRate);
      const trend = delta && Math.abs(r.error_rate - oldRate) >= .002 ?
        (r.error_rate > oldRate ? 'worse' : 'better') : '';
      const label = selected ? nameOf(r.service) :
        `<button class="service-link" data-service="${r.service}">${nameOf(r.service)}<span aria-hidden="true">›</span></button>`;
      return `<tr class="${r.status === 'investigate' || r.investigate ? 'notable' : ''}">
        <td>${label}</td>
        <td data-label="Requests">${r.requests == null ? '—' :
          `<span class="volume"><i style="width:${r.requests/max*100}%"></i></span>${fmt(r.requests)}`}</td>
        <td data-label="Errors">${fmt(r.errors)}</td>
        <td data-label="Error rate">${pct(r.error_rate)}</td>
        ${range ? `<td data-label="Reporting days">${r.observed}/${r.expected}</td>
          <td data-label="Watch days">${r.watch ? signalButton(r,'watch',r.watch) : r.observed ? '0' : '—'}</td><td>${signal(r)}</td>` :
          `<td data-label="${against}" class="diff ${trend}">${delta || '—'}</td>
          <td data-label="P95">${ms(r.p95_ms)}</td><td>${['investigate','watch'].includes(r.status) ? signalButton(r,r.status,labels[r.status]) : badgeFor(r)}</td>`}</tr>`;
    }).join('')}</tbody></table>`;
}
function render() {
  const range = multiDay(), prev = data.prior_period, today = data.period;
  const partial = !comparable(today);
  $('dashboard').hidden = false;
  $('spanLabel').textContent = interval(from.value,to.value);
  $('guide').disabled = false;
  $('title').textContent = selected ? nameOf(selected) : 'Usage overview';
  const canCompare = !partial && comparable(prev);
  $('scope').textContent = count(data.calendar.length,'day') +
    (canCompare ? ' · vs ' + interval(prev.start,prev.end) : ' · Selected range');
  $('warning').hidden = !partial && (!prev || canCompare);
  const coverage = partial ?
    `Partial report · ${today.observed} of ${today.expected} service-days recorded. Totals include recorded data only.` :
    'The previous period has incomplete coverage. Changes are unavailable.';
  $('warning').textContent = coverage;
  $('metrics').innerHTML = ['requests','errors','error_rate']
    .map(key => metricCard(key,today,prev)).join('');
  $('coverage').textContent = `${today.observed}/${today.expected} ${range ? 'service-days' : 'services'} reporting`;
  renderInsight();
  renderTable();
  renderChart();
  $('values').open = false;
  $('history').innerHTML = historyTable(data.series);
  $('quality').textContent = `Data quality · ${data.dataset_count} of ${data.expected_count} service days recorded across the file`;
  $('issues').replaceChildren(...data.dataset_issues.map(issue => {
    const item = document.createElement('li');
    item.textContent = issue;
    return item;
  }));
}

// A guide uses the numbers on screen. Rates in the API are fractions.
function showGuide(section) {
  const cur = data.period, prev = data.prior_period;
  const r = focusRow();
  const math = str => str ? `<div class="math">${str}</div>` : '';
  const part = (key,title,content) => `<details ${section === key ? 'open' : ''}>
    <summary>${title}</summary><div class="explain">${content}</div></details>`;
  const scope = selected ? nameOf(selected) : 'All services';
  function countExample(key) {
    if (cur[key] == null) return '';
    if (!comparable(cur) || !comparable(prev) || !prev[key]) return math(fmt(cur[key]) + ' recorded');
    return math(`(${fmt(cur[key])} − ${fmt(prev[key])}) ÷ ${fmt(prev[key])} × 100 = ${difference(key,cur[key],prev[key])}`);
  }
  const currentRate = cur.error_rate == null ? 'Rate unavailable without reported traffic.' :
    math(`${fmt(cur.errors)} ÷ ${fmt(cur.requests)} × 100 = ${pct(cur.error_rate,3)}`);
  const base = multiDay() || data.series[0].baseline_error_rate == null ? '' :
    'Prior seven days, excluding this day' + math(`${fmt(data.series[0].prior_errors)} ÷ ${fmt(data.series[0].prior_requests)} × 100 = ${pct(data.series[0].baseline_error_rate,3)}`);
  const change = comparable(cur) && comparable(prev) && cur.error_rate != null && prev.error_rate != null ?
    math(`${pct(cur.error_rate,4)} − ${pct(prev.error_rate,4)} ≈ ${difference('error_rate',cur.error_rate,prev.error_rate)}`) : '';
  const fleet = data.period_fleet;
  const shares = r && fleet.errors ? math(`${nameOf(r.service)} · ${fmt(r.errors)} ÷ ${fmt(fleet.errors)} errors = ${pct(r.error_share)}<br>${fmt(r.requests)} ÷ ${fmt(fleet.requests)} requests = ${pct(r.traffic_share)}`) : '';
  const focus = !r ? '' : multiDay() ?
    math(`${nameOf(r.service)} · ${r.investigate} investigate days · ${r.watch} watch days · ${r.insufficient_data} limited-data days`) :
    math(`${nameOf(r.service)} · ${labels[r.status]}<br>Error rate ${pct(r.error_rate,3)} · Prior ${pct(r.baseline_error_rate,3)}<br>P95 ${ms(r.p95_ms)} · Prior ${ms(r.baseline_p95_ms)}`);
  $('dialogTitle').textContent = 'Metric guide';
  $('detail').innerHTML = `<p>${scope} · ${interval(from.value,to.value)}</p>` +
    part('requests','Requests','Recorded service calls, including any retries and internal calls. Changes compare with the preceding period of equal length.' + countExample('requests')) +
    part('errors','Errors','The number of recorded errors. More calls alone can increase this count. Read it together with the error rate.' + countExample('errors')) +
    part('error_rate','Error rate','Total errors divided by total requests, expressed as a percentage. Larger services contribute proportionally more.' + currentRate + (change ? 'Change from the previous period in percentage points (pp)' + change : '') + base) +
    part('change','Change in percentage points','The difference between two rates, shown in percentage points (pp). For example, a change from 1% to 2% is +1 pp.' + change + 'Comparisons require both periods to have complete coverage for the selected scope.') +
    part('p95_ms','P95 latency','About 95% of requests finished within this time. The remaining 5% took longer. Compare a service with its own average of the prior seven daily P95s. A combined P95 requires request-level data.' +
      (r && !multiDay() ? math(`${nameOf(r.service)} · ${ms(r.p95_ms)}<br>Prior 7-day mean · ${ms(r.baseline_p95_ms)}`) : '')) +
    part('shares','Share of errors and requests','The service’s contribution to errors and traffic across all reporting services, even when filtered. A large difference suggests where to investigate first.' + shares) +
    part('signals','Investigation signals','Each service is compared with the seven preceding calendar days. The rate must be ≥1.5× its weighted baseline and rise by ≥0.2 pp. P95 must be ≥1.5× its prior daily mean.' +
      focus + '<p><b>Watch</b> means either rule triggered. <b>Investigate</b> means a rule triggered on two consecutive days. Either metric can trigger the signal.</p><p><b>Limited data</b> means a check lacked evidence. <b>No signal</b> means both checks ran and neither triggered. These thresholds can miss persistent problems as the baseline rises.</p>');
  $('dialog').showModal();
}

function historyTable(points) {
  return `<table class="history-table"><thead><tr><th>Date</th><th>Requests</th><th>Errors</th><th>Rate</th>
    <th>Prior rate</th>${selected ? '<th>P95</th><th>Prior mean</th><th>Signal</th>' : '<th>Reporting</th>'}</tr></thead>
    <tbody>${[...points].reverse().map(r => `<tr>
      <td>${stamp(r.date,true)}</td><td>${fmt(r.requests)}</td><td>${fmt(r.errors)}</td>
      <td>${pct(r.error_rate,4)}</td><td>${pct(r.baseline_error_rate,4)}</td>
      ${selected ? `<td>${ms(r.p95_ms)}</td><td>${ms(r.baseline_p95_ms)}</td><td>${badgeFor(r)}</td>` : `<td>${r.observed}/${r.expected}</td>`}
    </tr>`).join('')}</tbody></table>`;
}

function renderChart() {
  const modes = selected ? ['error_rate','p95_ms','requests'] : ['error_rate','requests','errors'];
  if (!modes.includes(metric)) metric = modes[0];
  $('modes').innerHTML = modes.map(key =>
    `<button data-mode="${key}" aria-pressed="${metric === key}">${titles[key]}</button>`).join('');
  const points = data.series;
  const width = Math.max(240,Math.floor($('plot').clientWidth));
  const small = width < 480;
  const W = width, H = small ? 172 : 190;
  const left = metric === 'p95_ms' ? 64 : 45, right = W - 23, bottom = H - 29;
  const baseKey = 'baseline_' + metric;
  const hasBase = points.some(r => r[baseKey] != null);
  const series = hasBase ? [baseKey,metric] : [metric];
  const gaps = points.filter(r => !comparable(r) || r[metric] == null);
  const gapLabel = gaps.length === 1 ? `Gap: ${stamp(gaps[0].date)}` : `${gaps.length} gaps`;
  $('legend').innerHTML = '<span>Daily</span>' +
    (hasBase ? '<span class="dashed">Prior 7 days</span>' : '') +
    (gaps.length ? `<span class="gap">${gapLabel}</span>` : '');
  const values = points.flatMap(r => comparable(r) ? series.map(k => r[k]) : []).filter(n => n != null);
  if (!values.length) {
    $('plot').innerHTML = '<p class="empty">No comparable observations in this range.</p>';
    return;
  }
  const peak = Math.max(...values) || (metric === 'error_rate' ? .01 : 1);
  const scale = 10 ** Math.floor(Math.log10(peak));
  const max = Math.ceil(peak/scale*2) * scale / 2;
  const x = i => left + (right-left)*(points.length === 1 ? .5 : i/(points.length-1));
  const y = n => bottom - n/max*(bottom-12);
  const axis = n => metric === 'error_rate' ? pct(n, max < .01 ? 2 : 1) :
    metric === 'p95_ms' ? ms(n) : n.toLocaleString('en-US',{notation:'compact', maximumFractionDigits:2});
  const grid = [0, .25, .5, .75, 1].map(f => `<path class="grid" d="M${left} ${y(f*max)}H${right}"/>
    <text x="${left-9}" y="${y(f*max)+4}" text-anchor="end">${axis(f*max)}</text>`).join('');
  const ticks = Math.max(1, Math.min(points.length,Math.floor((right-left)/78)+1));
  const dates = Array.from({length:ticks},(_,j) => {
    const i = Math.round(j*(points.length-1)/Math.max(1,ticks-1));
    const label = points.length > 365 ? points[i].date.slice(0,7) : stamp(points[i].date);
    return `<text x="${x(i)}" y="${H-5}" text-anchor="middle">${label}</text>`;
  }).join('');
  // Start a new segment at each gap. Never interpolate an unreported day.
  const lines = series.map(key => {
    const segments = [];
    let segment = null;
    points.forEach((p,i) => {
      if (!comparable(p) || p[key] == null) { segment = null; return; }
      if (!segment) { segment = []; segments.push(segment); }
      segment.push({x:x(i),y:y(p[key])});
    });
    const actual = key === metric;
    return segments.map(seg => {
      const a = seg[0], b = seg.at(-1);
      const line = 'M' + seg.map(p => p.x + ' ' + p.y).join('L');
      const area = actual ? `<path fill="url(#wash)" d="${line}V${bottom}H${a.x}Z"/>` : '';
      const dot = actual || seg.length === 1 ? `<circle cx="${b.x}" cy="${b.y}" r="${actual ? 4.5 : 2.5}" fill="currentColor" stroke="white" stroke-width="1.7"/>` : '';
      return `<g class="${actual ? 'actual' : 'baseline'}">${area}<path class="series" d="${line}"/>${dot}</g>`;
    }).join('');
  }).join('');
  const plot = $('plot');
  plot.innerHTML = `<svg aria-hidden="true" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="wash" x2="0" y2="1"><stop stop-color="#26776d" stop-opacity=".17"/><stop offset="1" stop-color="#26776d" stop-opacity=".01"/></linearGradient></defs>
    ${grid}${dates}${lines}<g id="cursor"></g></svg>
    <output id="tip" hidden></output>
    <input id="scrub" aria-label="Inspect daily ${titles[metric]}. Use arrow keys." type="range" min="0" max="${points.length-1}" value="${points.length-1}" style="left:${left-8}px;width:${right-left+16}px">`;
  const slider = $('scrub'), tip = $('tip');
  function showPoint(index) {
    const p = points[index];
    const value = format[metric](p[metric]);
    const extra = comparable(p) ? '' : ' · Incomplete';
    const baseline = p[baseKey] != null ? ` · Prior 7 days ${format[metric](p[baseKey])}` : '';
    const text = stamp(p.date,true) + extra + ' · ' + value + baseline;
    slider.value = index;
    slider.setAttribute('aria-valuetext',text);
    tip.textContent = text;
    tip.hidden = false;
    // Keep the reading inside the axes and away from the selected point.
    tip.style.maxWidth = `${W-left}px`;
    tip.style.left = Math.max(left,Math.min(W-tip.offsetWidth,x(index)-tip.offsetWidth/2)) + 'px';
    const nearTop = p[metric] != null && y(p[metric]) < bottom / 2;
    tip.style.top = nearTop ? `${bottom-tip.offsetHeight-4}px` : '4px';
    const dot = comparable(p) && p[metric] != null ?
      `<circle fill="var(--sea)" stroke="white" stroke-width="2" cx="${x(index)}" cy="${y(p[metric])}" r="5"/>` : '';
    $('cursor').innerHTML = `<path d="M${x(index)} 10V${bottom}" stroke="#758582" stroke-dasharray="3 3"/>${dot}`;
  }
  function clearPoint() {
    tip.hidden = true;
    $('cursor').replaceChildren();
  }
  slider.oninput = slider.onfocus = () => showPoint(Number(slider.value));
  // Touch ranges don't always receive focus. Keep the reading until the next tap.
  slider.onpointerdown = e => {
    if (e.pointerType === 'touch') slider.focus({preventScroll:true});
  };
  slider.onkeydown = e => { if (e.key === 'Escape') clearPoint(); };
  slider.onpointermove = e => {
    if (e.pointerType !== 'mouse') return;
    const local = e.clientX - plot.getBoundingClientRect().left;
    showPoint(Math.max(0,Math.min(points.length-1,Math.round((local-left)/(right-left)*(points.length-1)))));
  };
  slider.onblur = clearPoint;
  slider.onpointerleave = () => { if (document.activeElement !== slider) clearPoint(); };
}

// The live panel only reads a separate, recent UTC snapshot. It has no daily deltas.
async function loadLive(session) {
  const dest = $('liveBody');
  try {
    const response = await fetch('/api/live');
    if (!response.ok) throw Error();
    const feed = await response.json();
    if (session !== liveSession || !dest) return;
    if (feed.state === 'current') {
      const s = feed.summary;
      dest.innerHTML = `<p>Today through ${feed.updated_at.slice(11,16)} UTC · ${s.observed}/${feed.expected} reporting</p>
        <div class="math">${fmt(s.requests)} requests · ${fmt(s.errors)} errors · ${pct(s.error_rate,3)} error rate</div>
        <div class="overflow"><table class="history-table"><thead><tr><th>Service</th><th>Requests</th><th>Errors</th><th>Rate</th><th>P95</th></tr></thead>
        <tbody>${feed.rows.map(r => `<tr><td>${nameOf(r.service)}</td><td>${fmt(r.requests)}</td><td>${fmt(r.errors)}</td><td>${pct(r.error_rate)}</td><td>${ms(r.p95_ms)}</td></tr>`).join('')}</tbody></table></div>
        <p>Partial day. Daily signals use completed days only. Refreshes every minute while open.</p>`;
    } else {
      const msg = {disconnected:'No live source connected.',invalid:'The live feed has invalid readings.',
        stale:'The last readings are out of date.',overlap:'The live date overlaps the daily archive.'};
      dest.innerHTML = `<h3>${msg[feed.state] || 'Feed unavailable.'}</h3>
        <p>${data ? 'Daily records end on ' + stamp(data.last,true) + '. ' : ''}Live readings require a separate timestamped source. Completed days remain available in the daily report.</p>`;
    }
  } catch {
    if (session === liveSession && dest) dest.textContent = 'Live feed unavailable. Check your connection and retry.';
  }
}
$('live').onclick = () => {
  $('dialogTitle').textContent = 'Live performance';
  $('detail').innerHTML = '<div id="liveBody" aria-live="polite">Checking the feed…</div><button class="primary" id="refresh">Refresh</button>';
  $('dialog').showModal();
  const refresh = () => loadLive(++liveSession);
  $('refresh').onclick = refresh;
  refresh();
  timer = setInterval(refresh, 60000);
};
$('close').onclick = () => $('dialog').close();
$('dialog').onclose = () => {
  clearInterval(timer);
  liveSession++;
};
$('guide').onclick = () => showGuide('error_rate');

function importStatus(message, error = false) {
  $('importStatus').textContent = message;
  $('importStatus').classList.toggle('invalid', error);
}
function choose(file) {
  requestId++;
  if (file && !/\.json$/i.test(file.name)) return importStatus('Choose a .json file.', true);
  if (file && file.size > 2 * 1024 * 1024) return importStatus('Choose a file up to 2 MiB.', true);
  upload = file;
  importStatus('Validating and analyzing observations…');
  load(true);
}
$('browse').onclick = () => $('file').click();
$('file').onchange = e => {
  const file = e.target.files[0];
  if (file) choose(file);
  e.target.value = '';
};
$('sample').onclick = () => choose(null);
$('drop').ondragover = e => {
  e.preventDefault();
  $('drop').classList.add('dragging');
};
$('drop').ondragleave = () => $('drop').classList.remove('dragging');
$('drop').ondrop = e => {
  e.preventDefault();
  $('drop').classList.remove('dragging');
  const files = e.dataTransfer.files;
  if (files.length === 1) choose(files[0]);
  else importStatus('Drop one JSON file at a time.', true);
};
$('change').onclick = () => {
  requestId++;
  upload = data = null;
  $('report').hidden = $('resources').hidden = true;
  $('welcome').hidden = false;
  importStatus('');
  $('browse').focus();
};

async function load(opening = false) {
  const req = ++requestId;
  const params = new URLSearchParams();
  if (!opening) {
    for (const input of [service, from, to]) if (input.value) params.set(input.id, input.value);
  }
  $('dashboard').setAttribute('aria-busy','true');
  try {
    const options = upload ? {method:'POST', headers:{'Content-Type':'application/json'}, body:upload} : {};
    const response = await fetch('/api/usage?' + params, options);
    const body = await response.json();
    if (req !== requestId) return;
    if (!response.ok) throw Error(body.error);
    data = body;
    if (opening) {
      metric = 'error_rate';
      preset.value = 'all';
      service.replaceChildren(new Option('All services',''));
      data.services.forEach(slug => service.add(new Option(nameOf(slug),slug)));
      $('filters').disabled = false;
      $('filename').textContent = upload ? upload.name : 'Sample · service-usage.json';
      $('metadata').textContent = [
        `${stamp(data.first,true)} – ${stamp(data.last,true)}`,
        count(data.services.length,'service'), count(data.regions.length,'region'),
        count(data.dataset_count,'valid record')
      ].join(' · ');
      $('metadata').title = data.regions.join(', ');
      $('live').hidden = Boolean(upload);
      $('welcome').hidden = true;
      $('resources').hidden = $('report').hidden = false;
      $('data-notes').open = false;
      window.scrollTo(0,0);
    }
    selected = service.value;
    from.min = data.first;
    to.max = data.last;
    setBounds(data.calendar[0],data.as_of);
    $('reset').disabled = !selected && to.value === to.max && from.value === from.min &&
      preset.value === 'all' && metric === 'error_rate';
    $('message').textContent = '';
    $('retry').hidden = true;
    $('dashboard').setAttribute('aria-busy','false');
    render();
  } catch (error) {
    if (req !== requestId) return;
    if (opening && !$('welcome').hidden) {
      upload = null;
      importStatus(error.message, true);
      return;
    }
    $('dashboard').hidden = true;
    $('guide').disabled = true;
    $('reset').disabled = false;
    $('message').textContent = 'Could not display the report. ' + error.message;
    $('retry').hidden = false;
  }
}
function setBounds(start,end) {
  from.value = to.min = start;
  to.value = from.max = end;
}
function reset() {
  service.value = '';
  preset.value = 'all';
  metric = 'error_rate';
  setBounds(data.first,data.last);
  load();
}
$('reset').onclick = reset;
$('retry').onclick = () => load();
service.onchange = () => load();
preset.onchange = () => {
  if (preset.value === 'custom') {
    $('reset').disabled = false;
    from.focus();
    return;
  }
  const end = preset.value === 'all' ? data.last : to.value;
  const offset = Number(preset.value) - 1;
  const start = preset.value === 'all' || day(end) - day(data.first) < offset * 86400000 ?
    data.first : shift(end,-offset);
  setBounds(start,end);
  load();
};
from.onchange = to.onchange = event => {
  const field = event.target;
  if (!field.validity.valid || from.value > to.value) {
    field.value = field === from ? to.min : from.max;
    $('message').textContent = 'Choose dates within the dataset. From must be on or before To.';
    return;
  }
  preset.value = 'custom';
  setBounds(from.value,to.value);
  load();
};
$('dashboard').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.signal) {
    signalOrigin = button;
    const {slug,signal} = button.dataset;
    history.pushState({slug, signal, reportId: requestId}, '', `#${signal}/${slug}`);
    showSignalDays(slug,signal);
  } else if ('service' in button.dataset) {
    service.value = button.dataset.service;
    metric = 'error_rate';
    window.scrollTo(0,0);
    service.focus();
    load();
  } else if (button.dataset.guide) {
    showGuide(button.dataset.guide);
  } else if (button.dataset.mode) {
    metric = button.dataset.mode;
    $('reset').disabled = false;
    renderChart();
    $('modes').querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  }
};
let lastWidth;
new ResizeObserver(() => {
  const width = $('plot').clientWidth;
  if (data && width && width !== lastWidth) {
    lastWidth = width;
    renderChart();
  }
}).observe($('plot'));
