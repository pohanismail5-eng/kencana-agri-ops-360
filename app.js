/* =====================================================================
   Kencana Agri-Ops 360 â€” Application logic
   State, real-time listeners, rendering, KPIs, charts, forms, simulator.
   ===================================================================== */
(function () {
  'use strict';

  /* ------------------------------ constants ------------------------------ */
  const DAILY_TARGET_TON = 180;
  const RESTAN_ALERT_JJG = 50;
  const OIL_LOSS_STD = 1.8;
  const TANK_MIN = 50, TANK_MAX = 60;
  const HM_PER_DAY = 8;
  const DAY_MS = 86400000;
  const AFDS = ['Afd. I', 'Afd. II', 'Afd. III', 'Afd. IV'];
  const AFD_COLORS = ['#1B4332', '#D97706', '#2563EB', '#9333EA'];
  const TITLES = {
    overview: 'Ringkasan Operasional',
    estate: 'MT Estate â€” Panen & Gudang Afdeling',
    engineering: 'MT Teknik â€” Traksi & Stasiun PKS',
    portal: 'Portal Input Lapangan â€” Mandor / Operator'
  };

  /* ------------------------------ helpers ------------------------------ */
  const $ = id => document.getElementById(id);
  const nf = new Intl.NumberFormat('id-ID');
  const fmt = (n, d = 0) => new Intl.NumberFormat('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }).format(Number.isFinite(n) ? n : 0);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rndInt = (a, b) => Math.floor(rnd(a, b + 1));
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];
  const list = obj => Object.entries(obj || {}).map(([id, v]) => Object.assign({ id }, v));
  const timeOf = ts => new Date(ts).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }).replace('.', ':');
  const dateTimeOf = ts => new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(/\./g, ':').replace(',', '');
  const num = v => (v === '' || v == null ? NaN : Number(v));

  function toast(msg, type) {
    const el = document.createElement('div');
    el.className = 'toast ' + (type === 'err' ? 'err' : 'ok');
    el.textContent = msg;
    $('toast-root').appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  /* ------------------------------ state ------------------------------ */
  const state = { harvest: {}, stock: {}, stockLog: {}, fleet: {}, press: {}, tanks: {} };
  const charts = {};
  let renderQueued = false;
  let simTimer = null;
  let DB = null;

  /* ------------------------------ clock ------------------------------ */
  function tickClock() {
    const d = new Date();
    $('clock').textContent = d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false }).replace(/\./g, ':') + ' WIB';
    $('clock-date').textContent = d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  /* ------------------------------ navigation ------------------------------ */
  function showView(name) {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === name));
    $('page-title').textContent = TITLES[name];
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => Object.values(charts).forEach(c => c.resize()), 60);
  }

  /* ------------------------------ derived data ------------------------------ */
  function derive() {
    const now = Date.now();
    const today = DB.wibDate(now);
    const harvest = list(state.harvest).sort((a, b) => b.ts - a.ts);
    const press = list(state.press).sort((a, b) => a.ts - b.ts);
    const fleet = list(state.fleet);
    const tons = harvest.filter(h => h.date === today).reduce((s, h) => s + (+h.kg || 0), 0) / 1000;
    const restanRecs = harvest.filter(h => h.status === 'Restan di TPH');
    const restan = restanRecs.reduce((s, h) => s + (+h.restanJjg || 0), 0);
    const aged = restanRecs.filter(h => now - h.ts > DAY_MS);
    const ready = fleet.filter(u => u.status === 'Siap Operasi').length;
    const bd = fleet.filter(u => u.status === 'Rusak / Perbaikan').length;
    const pm = fleet.filter(u => u.status === 'Perawatan Berkala').length;
    const last10 = press.slice(-10);
    const oilAvg = last10.length ? last10.reduce((s, p) => s + (+p.oil || 0), 0) / last10.length : 0;
    return { now, today, harvest, press, fleet, tons, restan, aged, ready, bd, pm, oilAvg };
  }

  const tankPct = t => clamp((+t.level / +t.maxCm) * 100, 0, 100);
  const tankTon = t => (tankPct(t) / 100) * (+t.capacityTon);
  function tankState(t) {
    const x = +t.temp;
    if (x < TANK_MIN) return { cls: 'red', label: 'ANOMALI: Suhu < 50Â°C (viskositas tinggi)' };
    if (x > TANK_MAX) return { cls: 'red', label: 'ANOMALI: Suhu > 60Â°C (overheat)' };
    return { cls: 'green', label: 'Normal' };
  }
  const stockState = s => {
    if (+s.qty <= +s.min) return { cls: 'red', label: 'STOK KRITIS', color: 'bg-red-500' };
    if (+s.qty <= +s.min * 1.25) return { cls: 'amber', label: 'Menipis', color: 'bg-amber-500' };
    return { cls: 'green', label: 'Aman', color: 'bg-emerald-600' };
  };

  /* ------------------------------ renderers ------------------------------ */
  function renderKPIs(d) {
    const pct = clamp((d.tons / DAILY_TARGET_TON) * 100, 0, 100);
    $('kpi-harvest').textContent = fmt(d.tons, 1);
    $('kpi-target').textContent = DAILY_TARGET_TON;
    $('kpi-harvest-pct').textContent = fmt((d.tons / DAILY_TARGET_TON) * 100, 1) + '%';
    $('kpi-harvest-bar').style.width = pct + '%';

    const red = d.restan > RESTAN_ALERT_JJG;
    $('kpi-restan').textContent = nf.format(d.restan);
    $('kpi-restan-wrap').className = 'mt-2 text-3xl font-extrabold ' + (red ? 'text-red-600' : 'text-emerald-700');
    $('kpi-restan-card').style.borderColor = red ? '#fca5a5' : '';
    $('kpi-restan-badge').className = 'badge ' + (red ? 'badge-red blink' : 'badge-green');
    $('kpi-restan-badge').textContent = red ? 'PERLU TINDAKAN' : 'AMAN';
    $('kpi-restan-sub').textContent = d.aged.length ? d.aged.length + ' blok restan > 24 jam' : 'Batas aman â‰¤ ' + RESTAN_ALERT_JJG + ' janjang';

    const total = d.fleet.length || 1;
    const rp = (d.ready / total) * 100;
    $('kpi-ready').textContent = fmt(rp, 0);
    $('kpi-ready-sub').textContent = d.ready + ' Siap Operasi â€¢ ' + d.pm + ' Perawatan â€¢ ' + d.bd + ' Rusak (dari ' + d.fleet.length + ' unit)';
    $('kpi-ready-bar').style.width = rp + '%';
    $('kpi-ready-bar').className = 'fill ' + (rp >= 80 ? 'bg-palm' : rp >= 60 ? 'bg-amber-500' : 'bg-red-500');

    const ok = d.oilAvg <= OIL_LOSS_STD;
    $('kpi-oil').textContent = fmt(d.oilAvg, 2);
    $('kpi-oil-wrap').className = 'mt-2 text-3xl font-extrabold ' + (ok ? 'text-emerald-700' : d.oilAvg > 2.2 ? 'text-red-600' : 'text-amber-600');
    $('kpi-oil-badge').className = 'badge ' + (ok ? 'badge-green' : d.oilAvg > 2.2 ? 'badge-red blink' : 'badge-amber');
    $('kpi-oil-badge').textContent = ok ? 'DI BAWAH STANDAR' : 'MELEBIHI STANDAR 1,80%';
  }

  function buildAlerts(d) {
    const a = [];
    d.aged.forEach(h => a.push('ðŸ”´ Restan > 24 jam: ' + h.afd + ' Blok ' + h.blok + ' (' + h.restanJjg + ' jjg) â€” segera angkut ke PKS'));
    if (d.restan > RESTAN_ALERT_JJG) a.push('ðŸŸ  Total restan lapangan ' + d.restan + ' janjang melebihi batas ' + RESTAN_ALERT_JJG);
    list(state.stock).forEach(s => { const st = stockState(s); if (st.cls !== 'green') a.push((st.cls === 'red' ? 'ðŸ”´ ' : 'ðŸŸ  ') + s.name + ' ' + st.label.toLowerCase() + ': ' + nf.format(s.qty) + ' ' + s.unit + ' (min ' + nf.format(s.min) + ')'); });
    d.fleet.filter(u => u.status === 'Rusak / Perbaikan').forEach(u => a.push('ðŸ”´ Rusak / Perbaikan: ' + u.id + ' â€” ' + u.name));
    d.fleet.forEach(u => { if (u.status === 'Siap Operasi' && +u.nextServiceHM - +u.hm <= 0) a.push('ðŸŸ  Servis terlewat: ' + u.id + ' (HM ' + nf.format(u.hm) + ')'); });
    if (d.oilAvg > OIL_LOSS_STD) a.push('ðŸŸ  Rata-rata oil losses ' + fmt(d.oilAvg, 2) + '% > standar ' + fmt(OIL_LOSS_STD, 2) + '%');
    list(state.tanks).forEach(t => { const s = tankState(t); if (s.cls === 'red') a.push('ðŸ”´ ' + t.name + ': ' + s.label + ' (' + fmt(+t.temp, 1) + 'Â°C)'); });
    return a;
  }

  function renderTicker(d) {
    const alerts = buildAlerts(d);
    const html = alerts.length ? alerts.map(esc).join('&nbsp;&nbsp;&nbsp;â€¢&nbsp;&nbsp;&nbsp;') : 'âœ… Semua parameter operasional dalam batas normal';
    if ($('ticker').dataset.h !== html) { $('ticker').dataset.h = html; $('ticker').innerHTML = html; }
  }

  function renderHarvest(d) {
    const f = $('filter-afd').value;
    const rows = d.harvest.filter(h => !f || h.afd === f).slice(0, 40);
    $('harvest-body').innerHTML = rows.length ? rows.map(h => {
      const restan = h.status === 'Restan di TPH';
      const aged = restan && d.now - h.ts > DAY_MS;
      const hrs = Math.floor((d.now - h.ts) / 3600000);
      return '<tr class="' + (aged ? 'row-alert' : '') + '">' +
        '<td>' + esc(dateTimeOf(h.ts)) + '</td><td><b>' + esc(h.afd) + '</b></td><td>' + esc(h.blok) + '</td><td>' + esc(h.mandor) + '</td>' +
        '<td>' + nf.format(h.pemanen) + '</td><td class="font-semibold">' + nf.format(h.kg) + '</td><td>' + nf.format(h.brondol || 0) + '</td>' +
        '<td>' + nf.format(h.restanJjg || 0) + '</td>' +
        '<td>' + (restan ? '<span class="badge badge-amber">Restan di TPH</span>' : '<span class="badge badge-green">Terkirim ke PKS</span>') +
        (aged ? ' <span class="badge badge-red blink" title="Restan ' + hrs + ' jam">âš  PRIORITAS &gt;24 JAM</span>' : '') + '</td>' +
        '<td class="no-print">' + (restan ? '<button class="btn btn-ghost btn-sm" data-deliver="' + esc(h.id) + '"><i class="fa-solid fa-truck"></i> Tandai Terkirim</button>' : '') + '</td></tr>';
    }).join('') : '<tr><td colspan="10" class="text-center text-slate-400 py-6">Belum ada data panen.</td></tr>';

    $('afd-summary').innerHTML = AFDS.map((afd, i) => {
      const t = d.harvest.filter(h => h.afd === afd && h.date === d.today).reduce((s, h) => s + (+h.kg || 0), 0) / 1000;
      const r = d.harvest.filter(h => h.afd === afd && h.status === 'Restan di TPH').reduce((s, h) => s + (+h.restanJjg || 0), 0);
      return '<div class="rounded-lg border border-slate-200 p-3"><div class="text-xs font-bold" style="color:' + AFD_COLORS[i] + '">' + afd + '</div>' +
        '<div class="text-lg font-extrabold text-slate-800">' + fmt(t, 1) + ' <span class="text-xs font-semibold text-slate-500">Ton hari ini</span></div>' +
        '<div class="text-xs ' + (r > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500') + '">Restan: ' + nf.format(r) + ' jjg</div></div>';
    }).join('');
  }

  function renderStock() {
    const items = list(state.stock);
    $('stock-cards').innerHTML = items.map(s => {
      const st = stockState(s);
      const pct = clamp((+s.qty / +s.max) * 100, 0, 100), mk = clamp((+s.min / +s.max) * 100, 0, 100);
      return '<div class="rounded-xl border ' + (st.cls === 'red' ? 'border-red-300 bg-red-50' : 'border-slate-200') + ' p-4">' +
        '<div class="flex justify-between items-start gap-2"><div class="font-bold text-sm text-slate-700">' + esc(s.name) + '</div><span class="badge badge-' + st.cls + (st.cls === 'red' ? ' blink' : '') + '">' + st.label + '</span></div>' +
        '<div class="text-2xl font-extrabold text-palm mt-2">' + nf.format(+(+s.qty).toFixed(1)) + ' <span class="text-xs text-slate-500 font-semibold">' + esc(s.unit) + '</span></div>' +
        '<div class="bar mt-3"><span class="fill ' + st.color + '" style="width:' + pct + '%"></span><span class="mark" style="left:' + mk + '%" title="Minimum"></span></div>' +
        '<div class="flex justify-between text-[11px] text-slate-500 mt-2"><span>Min: ' + nf.format(s.min) + '</span><span>Kapasitas: ' + nf.format(s.max) + '</span></div></div>';
    }).join('');
    const logs = list(state.stockLog).sort((a, b) => b.ts - a.ts).slice(0, 8);
    $('stocklog-body').innerHTML = logs.length ? logs.map(l => {
      const it = state.stock[l.item] || { name: l.item, unit: '' };
      const inn = l.type === 'Barang Masuk';
      return '<tr><td>' + esc(dateTimeOf(l.ts)) + '</td><td>' + esc(it.name) + '</td><td><span class="badge ' + (inn ? 'badge-green' : 'badge-blue') + '">' + esc(l.type) + '</span></td><td class="font-semibold">' + (inn ? '+' : 'âˆ’') + nf.format(l.qty) + ' ' + esc(it.unit) + '</td><td>' + esc(l.by) + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="text-center text-slate-400 py-4">Belum ada mutasi.</td></tr>';
  }

  function renderFleet(d) {
    const order = { 'Rusak / Perbaikan': 0, 'Perawatan Berkala': 1, 'Siap Operasi': 2 };
    const rows = d.fleet.slice().sort((a, b) => (order[a.status] - order[b.status]) || a.id.localeCompare(b.id));
    $('fleet-body').innerHTML = rows.map(u => {
      const cls = u.status === 'Siap Operasi' ? 'badge-green' : u.status === 'Rusak / Perbaikan' ? 'badge-red blink' : 'badge-amber';
      const rem = +u.nextServiceHM - +u.hm;
      const est = rem <= 0 ? '<span class="badge badge-red">TERLAMBAT ' + nf.format(Math.abs(Math.round(rem))) + ' HM</span>' : nf.format(Math.round(rem)) + ' HM (Â± ' + Math.ceil(rem / HM_PER_DAY) + ' hari)';
      return '<tr><td><b>' + esc(u.id) + '</b></td><td>' + esc(u.name) + '</td><td>' + nf.format(+(+u.hm).toFixed(1)) + '</td><td><span class="badge ' + cls + '">' + esc(u.status) + '</span></td><td>' + nf.format(u.nextServiceHM) + ' HM</td><td>' + est + '</td></tr>';
    }).join('');
  }

  function pressStatus(p) {
    if (+p.oil > OIL_LOSS_STD) return '<span class="badge badge-red">Oil Losses Tinggi</span>';
    if (+p.temp < 88) return '<span class="badge badge-amber">Suhu Rendah</span>';
    return '<span class="badge badge-green">Normal</span>';
  }
  function renderPress(d) {
    const rows = d.press.slice(-12).reverse();
    $('press-body').innerHTML = rows.length ? rows.map(p => '<tr><td>' + esc(timeOf(p.ts)) + '</td><td>' + fmt(+p.temp, 1) + '</td><td>' + fmt(+p.pressure, 1) + '</td><td class="font-semibold">' + fmt(+p.oil, 2) + '</td><td>' + pressStatus(p) + '</td></tr>').join('') : '<tr><td colspan="5" class="text-center text-slate-400 py-4">Belum ada data.</td></tr>';
  }

  function renderTanks() {
    const tanks = list(state.tanks);
    $('tank-cards').innerHTML = tanks.map(t => {
      const pct = tankPct(t), ton = tankTon(t), st = tankState(t);
      const C = 2 * Math.PI * 42, off = C * (1 - pct / 100);
      const pin = clamp(((+t.temp - 40) / 30) * 100, 0, 100); // scale 40..70 Â°C
      return '<div class="rounded-xl border ' + (st.cls === 'red' ? 'border-red-300 bg-red-50' : 'border-slate-200') + ' p-4">' +
        '<div class="flex justify-between items-center mb-3"><div class="font-bold text-slate-700">' + esc(t.name) + ' <span class="text-xs text-slate-400">(' + esc(t.id) + ')</span></div><span class="badge badge-' + st.cls + (st.cls === 'red' ? ' blink' : '') + '">' + (st.cls === 'red' ? 'âš  ANOMALI' : 'â— NORMAL') + '</span></div>' +
        '<div class="flex items-center gap-4"><svg width="110" height="110" viewBox="0 0 100 100" class="gauge-ring shrink-0"><circle cx="50" cy="50" r="42" fill="none" stroke="#e2e8f0" stroke-width="11"/><circle cx="50" cy="50" r="42" fill="none" stroke="#D97706" stroke-width="11" stroke-linecap="round" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + off.toFixed(1) + '" style="transition:stroke-dashoffset .6s"/>' +
        '<text x="50" y="50" text-anchor="middle" dominant-baseline="middle" transform="rotate(90 50 50)" font-size="18" font-weight="800" fill="#1B4332">' + Math.round(pct) + '%</text></svg>' +
        '<div class="text-sm space-y-1"><div>Level: <b>' + nf.format(Math.round(t.level)) + ' cm</b></div><div>Volume: <b>' + fmt(ton, 1) + ' Ton</b> <span class="text-slate-400">/ ' + nf.format(t.capacityTon) + '</span></div><div>Suhu: <b class="' + (st.cls === 'red' ? 'text-red-600' : 'text-emerald-700') + '">' + fmt(+t.temp, 1) + ' Â°C</b></div></div></div>' +
        '<div class="mt-4"><div class="temp-track"><span class="temp-pin" style="left:calc(' + pin + '% - 2px)"></span></div><div class="flex justify-between text-[10px] text-slate-400 mt-1"><span>40Â°C</span><span>50Â°C</span><span>60Â°C</span><span>70Â°C</span></div></div>' +
        '<p class="text-xs mt-2 font-semibold ' + (st.cls === 'red' ? 'text-red-700' : 'text-slate-500') + '">' + esc(st.label) + ' â€¢ diperbarui ' + esc(timeOf(t.ts || Date.now())) + '</p></div>';
    }).join('');
  }

  function renderRotation(d) {
    $('rotation-chips').innerHTML = AFDS.map((afd, i) => {
      const days = new Set(d.harvest.filter(h => h.afd === afd && d.now - h.ts < 7 * DAY_MS).map(h => h.date)).size;
      const rot = days ? 7 / days : 0;
      return '<div class="rounded-lg border border-slate-200 px-2 py-1.5"><b style="color:' + AFD_COLORS[i] + '">' + afd + '</b><div class="text-slate-500">Hari panen ' + days + '/7 â€¢ Rotasi â‰ˆ ' + (days ? fmt(rot, 1) : 'â€“') + ' hari</div></div>';
    }).join('');
  }

  function renderRecent(d) {
    const ev = [];
    d.harvest.slice(0, 5).forEach(h => ev.push({ ts: h.ts, icon: 'fa-wheat-awn', txt: 'Panen ' + h.afd + ' Blok ' + h.blok + ': ' + nf.format(h.kg) + ' Kg (' + h.status + ')' }));
    list(state.stockLog).forEach(l => ev.push({ ts: l.ts, icon: 'fa-boxes-stacked', txt: (l.type) + ': ' + ((state.stock[l.item] || {}).name || l.item) + ' ' + nf.format(l.qty) + ' oleh ' + l.by }));
    d.press.slice(-5).forEach(p => ev.push({ ts: p.ts, icon: 'fa-industry', txt: 'Log pressing: ' + fmt(+p.pressure, 1) + ' Bar, ' + fmt(+p.temp, 1) + 'Â°C, oil losses ' + fmt(+p.oil, 2) + '%' }));
    ev.sort((a, b) => b.ts - a.ts);
    $('recent-activity').innerHTML = ev.slice(0, 8).map(e => '<li class="py-2 flex items-center gap-3"><i class="fa-solid ' + e.icon + ' text-harvest w-5 text-center"></i><span class="flex-1">' + esc(e.txt) + '</span><span class="text-xs text-slate-400 whitespace-nowrap">' + esc(dateTimeOf(e.ts)) + '</span></li>').join('');
  }

  /* ------------------------------ charts ------------------------------ */
  function pressChartConfig(withTemp) {
    const ds = [
      { type: 'bar', label: 'Tekanan Screw Press (Bar)', data: [], backgroundColor: 'rgba(27,67,50,.75)', yAxisID: 'y', order: 2 },
      { type: 'line', label: 'Oil Losses (%)', data: [], borderColor: '#D97706', backgroundColor: '#D97706', tension: .35, yAxisID: 'y1', order: 1, pointRadius: 3 },
      { type: 'line', label: 'Batas Standar 1,80%', data: [], borderColor: '#dc2626', borderDash: [6, 4], pointRadius: 0, yAxisID: 'y1', order: 0 }
    ];
    if (withTemp) ds.splice(1, 0, { type: 'line', label: 'Suhu Digester (Â°C)', data: [], borderColor: '#2563EB', backgroundColor: '#2563EB', tension: .35, yAxisID: 'y', pointRadius: 2, borderWidth: 2 });
    return {
      data: { labels: [], datasets: ds },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: {
          y: { beginAtZero: true, title: { display: true, text: withTemp ? 'Bar / Â°C' : 'Bar' } },
          y1: { position: 'right', min: 0, max: 3, grid: { drawOnChartArea: false }, title: { display: true, text: 'Oil Losses (%)' } }
        }
      }
    };
  }

  function initCharts() {
    if (typeof Chart === 'undefined') { console.warn('Chart.js belum termuat'); return; }
    Chart.defaults.font.family = "'Plus Jakarta Sans', 'Inter', sans-serif";
    charts.trend = new Chart($('chart-trend'), {
      type: 'line',
      data: { labels: [], datasets: AFDS.map((a, i) => ({ label: a, data: [], borderColor: AFD_COLORS[i], backgroundColor: AFD_COLORS[i] + '22', tension: .35, fill: false, pointRadius: 3, borderWidth: 2 })) },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: { y: { beginAtZero: true, title: { display: true, text: 'Ton TBS' } } }
      }
    });
    charts.pressOv = new Chart($('chart-press-overview'), pressChartConfig(false));
    charts.pressEng = new Chart($('chart-press-eng'), pressChartConfig(true));
  }

  function updateCharts(d) {
    if (!charts.trend) return;
    const days = [];
    for (let i = 6; i >= 0; i--) days.push(DB.wibDate(d.now - i * DAY_MS));
    charts.trend.data.labels = days.map(x => x.slice(8) + '/' + x.slice(5, 7));
    charts.trend.data.datasets.forEach((ds, i) => {
      ds.data = days.map(day => +(d.harvest.filter(h => h.afd === AFDS[i] && h.date === day).reduce((s, h) => s + (+h.kg || 0), 0) / 1000).toFixed(1));
    });
    charts.trend.update();

    const fill = (chart, n) => {
      const rows = d.press.slice(-n);
      const ds = chart.data.datasets;
      chart.data.labels = rows.map(p => timeOf(p.ts));
      ds.forEach(s => {
        if (s.label.startsWith('Tekanan')) s.data = rows.map(p => +p.pressure);
        else if (s.label.startsWith('Suhu Digester')) s.data = rows.map(p => +p.temp);
        else if (s.label.startsWith('Oil')) s.data = rows.map(p => +p.oil);
        else s.data = rows.map(() => OIL_LOSS_STD);
      });
      chart.update();
    };
    fill(charts.pressOv, 12);
    fill(charts.pressEng, 20);
  }

  /* ------------------------------ render loop ------------------------------ */
  function renderAll() {
    renderQueued = false;
    const d = derive();
    renderKPIs(d); renderTicker(d); renderHarvest(d); renderStock(); renderFleet(d);
    renderPress(d); renderTanks(); renderRotation(d); renderRecent(d); updateCharts(d);
    refreshFormOptions();
  }
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    setTimeout(renderAll, 30);
  }

  /* ------------------------------ forms ------------------------------ */
  function setOptions(sel, opts, keepValue) {
    const prev = sel.value;
    const html = opts.map(o => '<option value="' + esc(o.v) + '">' + esc(o.t) + '</option>').join('');
    if (sel.dataset.sig === html) return;
    sel.dataset.sig = html;
    sel.innerHTML = html;
    if (keepValue && opts.some(o => o.v === prev)) sel.value = prev;
  }
  function refreshFormOptions() {
    setOptions($('s-item'), list(state.stock).map(s => ({ v: s.id, t: s.name + ' (' + s.unit + ')' })), true);
    setOptions($('u-id'), list(state.fleet).map(u => ({ v: u.id, t: u.id + ' â€” ' + u.name })), true);
    setOptions($('k-id'), list(state.tanks).map(t => ({ v: t.id, t: t.id + ' â€” ' + t.name })), true);
    updateStockHint();
  }
  function updateStockHint() {
    const s = state.stock[$('s-item').value];
    $('s-hint').textContent = s ? 'Stok saat ini: ' + nf.format(+(+s.qty).toFixed(1)) + ' ' + s.unit + ' â€¢ Minimum: ' + nf.format(s.min) + ' â€¢ Kapasitas: ' + nf.format(s.max) : '';
  }
  function fillBlocks() {
    const afd = $('h-afd').value;
    $('h-blok').innerHTML = DB.AFD_BLOCKS[afd].map(b => '<option>' + b + '</option>').join('');
    $('h-mandor').value = DB.AFD_MANDOR[afd] || '';
  }
  function fail(form, id, msg, field) {
    $('err-' + form).textContent = msg;
    document.querySelectorAll('#' + id + ' .field').forEach(f => f.classList.remove('invalid'));
    if (field) { field.classList.add('invalid'); field.focus(); }
    toast(msg, 'err');
    return false;
  }
  function clearErr(form, id) {
    $('err-' + form).textContent = '';
    document.querySelectorAll('#' + id + ' .field').forEach(f => f.classList.remove('invalid'));
  }
  const cleanText = v => String(v || '').replace(/[<>]/g, '').trim();

  async function submitHarvest(e) {
    e.preventDefault();
    const F = 'form-harvest';
    clearErr('harvest', F);
    const kg = num($('h-kg').value), br = num($('h-brondol').value || 0), rj = num($('h-restan').value), pm = num($('h-pemanen').value);
    const mandor = cleanText($('h-mandor').value);
    const status = $('h-status').value;
    if (mandor.length < 2) return fail('harvest', F, 'Nama mandor wajib diisi (min. 2 karakter).', $('h-mandor'));
    if (!Number.isInteger(pm) || pm < 1 || pm > 60) return fail('harvest', F, 'Jumlah pemanen harus 1â€“60 orang.', $('h-pemanen'));
    if (!(kg >= 1 && kg <= 60000)) return fail('harvest', F, 'Tonase harus antara 1 â€“ 60.000 Kg.', $('h-kg'));
    if (!(br >= 0 && br <= 5000)) return fail('harvest', F, 'Brondolan harus 0 â€“ 5.000 Kg.', $('h-brondol'));
    if (!Number.isInteger(rj) || rj < 0 || rj > 5000) return fail('harvest', F, 'Restan harus bilangan bulat 0 â€“ 5.000 janjang.', $('h-restan'));
    if (status === 'Restan di TPH' && rj === 0) return fail('harvest', F, 'Status "Restan di TPH" membutuhkan jumlah restan > 0 janjang.', $('h-restan'));
    const ts = Date.now();
    try {
      await DB.push('harvest', { ts, date: DB.wibDate(ts), afd: $('h-afd').value, blok: $('h-blok').value, mandor, pemanen: pm, kg: Math.round(kg), brondol: Math.round(br), restanJjg: rj, status });
      toast('Laporan panen tersimpan & tersinkron âœ”');
      $('h-kg').value = ''; $('h-brondol').value = 0; $('h-restan').value = 0; $('h-status').value = 'Terkirim ke PKS';
    } catch (err) { fail('harvest', F, 'Gagal menyimpan: ' + err.message); }
  }

  async function submitStock(e) {
    e.preventDefault();
    const F = 'form-stock';
    clearErr('stock', F);
    const id = $('s-item').value, item = state.stock[id], type = $('s-type').value, qty = num($('s-qty').value), by = cleanText($('s-by').value);
    if (!item) return fail('stock', F, 'Pilih item gudang.', $('s-item'));
    if (!(qty > 0) || qty > 100000) return fail('stock', F, 'Jumlah harus > 0 dan â‰¤ 100.000.', $('s-qty'));
    if (by.length < 2) return fail('stock', F, 'Nama petugas wajib diisi.', $('s-by'));
    const cur = +item.qty;
    if (type === 'Barang Keluar' && qty > cur) return fail('stock', F, 'Stok tidak mencukupi. Tersedia ' + nf.format(cur) + ' ' + item.unit + '.', $('s-qty'));
    const next = type === 'Barang Masuk' ? cur + qty : cur - qty;
    if (type === 'Barang Masuk' && next > +item.max * 1.5) return fail('stock', F, 'Jumlah melebihi kapasitas gudang yang wajar.', $('s-qty'));
    try {
      await DB.update('stock/' + id, { qty: +next.toFixed(2) });
      await DB.push('stockLog', { ts: Date.now(), item: id, type, qty, by });
      toast('Mutasi tersimpan. Stok baru: ' + nf.format(+next.toFixed(1)) + ' ' + item.unit);
      $('s-qty').value = '';
    } catch (err) { fail('stock', F, 'Gagal menyimpan: ' + err.message); }
  }

  async function submitPress(e) {
    e.preventDefault();
    const F = 'form-press';
    clearErr('press', F);
    const pr = num($('p-pressure').value), tp = num($('p-temp').value), oil = num($('p-oil').value);
    if (!(pr >= 0 && pr <= 100)) return fail('press', F, 'Tekanan harus 0 â€“ 100 Bar.', $('p-pressure'));
    if (!(tp >= 50 && tp <= 120)) return fail('press', F, 'Suhu digester harus 50 â€“ 120 Â°C.', $('p-temp'));
    if (!(oil >= 0 && oil <= 10)) return fail('press', F, 'Oil losses harus 0 â€“ 10 %.', $('p-oil'));
    try {
      await DB.push('press', { ts: Date.now(), temp: +tp.toFixed(1), pressure: +pr.toFixed(1), oil: +oil.toFixed(2) });
      toast('Log pressing tersimpan âœ”');
      ['p-pressure', 'p-temp', 'p-oil'].forEach(i => $(i).value = '');
      trimPress();
    } catch (err) { fail('press', F, 'Gagal menyimpan: ' + err.message); }
  }

  async function submitUnit(e) {
    e.preventDefault();
    const F = 'form-unit';
    clearErr('unit', F);
    const id = $('u-id').value, u = state.fleet[id], hm = num($('u-hm').value), status = $('u-status').value;
    if (!u) return fail('unit', F, 'Pilih unit.', $('u-id'));
    if (!(hm >= 0 && hm <= 200000)) return fail('unit', F, 'HM tidak valid.', $('u-hm'));
    if (hm < +u.hm) return fail('unit', F, 'HM baru tidak boleh lebih kecil dari HM tercatat (' + nf.format(u.hm) + ').', $('u-hm'));
    if (hm - +u.hm > 500) return fail('unit', F, 'Lonjakan HM > 500 tidak wajar. Periksa kembali input.', $('u-hm'));
    const patch = { hm: +hm.toFixed(1), status, ts: Date.now() };
    if (u.status === 'Perawatan Berkala' && status === 'Siap Operasi') patch.nextServiceHM = Math.round(hm + 250);
    try {
      await DB.update('fleet/' + id, patch);
      toast('Unit ' + id + ' diperbarui âœ”');
      $('u-hm').value = '';
    } catch (err) { fail('unit', F, 'Gagal menyimpan: ' + err.message); }
  }

  async function submitTank(e) {
    e.preventDefault();
    const F = 'form-tank';
    clearErr('tank', F);
    const id = $('k-id').value, t = state.tanks[id], lv = num($('k-level').value), tp = num($('k-temp').value);
    if (!t) return fail('tank', F, 'Pilih tangki.', $('k-id'));
    if (!(lv >= 0 && lv <= +t.maxCm)) return fail('tank', F, 'Level harus 0 â€“ ' + nf.format(t.maxCm) + ' cm.', $('k-level'));
    if (!(tp >= 20 && tp <= 90)) return fail('tank', F, 'Suhu harus 20 â€“ 90 Â°C.', $('k-temp'));
    try {
      await DB.update('tanks/' + id, { level: Math.round(lv), temp: +tp.toFixed(1), ts: Date.now() });
      toast('Telemetri tangki tersimpan âœ”');
      $('k-level').value = ''; $('k-temp').value = '';
    } catch (err) { fail('tank', F, 'Gagal menyimpan: ' + err.message); }
  }

  async function trimPress() {
    const keys = Object.entries(state.press).sort((a, b) => a[1].ts - b[1].ts).map(x => x[0]);
    if (keys.length > 150) {
      for (const k of keys.slice(0, keys.length - 120)) { try { await DB.remove('press/' + k); } catch (e) { break; } }
    }
  }

  /* ------------------------------ simulator ------------------------------ */
  async function simulateTick() {
    try {
      const press = list(state.press).sort((a, b) => a.ts - b.ts);
      const last = press[press.length - 1] || { temp: 93, pressure: 45 };
      const temp = clamp(+last.temp + rnd(-2.5, 2.5), 84, 100);
      const pr = clamp(+last.pressure + rnd(-3.5, 3.5), 32, 58);
      const oil = clamp(1.55 - (pr - 45) * 0.025 + rnd(-0.15, 0.15) + (temp < 88 ? 0.2 : 0), 0.9, 2.6);
      await DB.push('press', { ts: Date.now(), temp: +temp.toFixed(1), pressure: +pr.toFixed(1), oil: +oil.toFixed(2) });

      for (const t of list(state.tanks)) {
        const lvl = clamp(+t.level + (Math.random() < 0.15 ? -rndInt(30, 90) : rndInt(0, 8)), 60, +t.maxCm);
        const tp = clamp(+t.temp + rnd(-1.6, 1.6), 44, 64);
        await DB.update('tanks/' + t.id, { level: Math.round(lvl), temp: +tp.toFixed(1), ts: Date.now() });
      }
      if (Math.random() < 0.45) {
        const afd = pick(AFDS), kg = rndInt(4000, 14000), ts = Date.now(), restan = Math.random() < 0.2;
        await DB.push('harvest', {
          ts, date: DB.wibDate(ts), afd, blok: pick(DB.AFD_BLOCKS[afd]), mandor: DB.AFD_MANDOR[afd], pemanen: rndInt(14, 22), kg,
          brondol: Math.round(kg * rnd(0.025, 0.04)), restanJjg: restan ? rndInt(8, 30) : 0, status: restan ? 'Restan di TPH' : 'Terkirim ke PKS'
        });
      }
      if (Math.random() < 0.35) {
        const u = pick(list(state.fleet).filter(x => x.status === 'Siap Operasi'));
        if (u) await DB.update('fleet/' + u.id, { hm: +(+u.hm + rnd(1, 4)).toFixed(1), ts: Date.now() });
      }
      if (Math.random() < 0.12) {
        const s = state.stock.solar;
        if (s && +s.qty > 300) {
          const q = rndInt(80, 250);
          await DB.update('stock/solar', { qty: +s.qty - q });
          await DB.push('stockLog', { ts: Date.now(), item: 'solar', type: 'Barang Keluar', qty: q, by: 'Dispenser BBM IoT (Simulasi)' });
        }
      }
      trimPress();
    } catch (err) { console.warn('Simulator:', err.message); }
  }

  function setSim(on) {
    const btn = $('sim-toggle');
    btn.setAttribute('aria-pressed', on);
    btn.className = 'btn btn-sm ' + (on ? 'btn-gold' : 'btn-ghost');
    btn.querySelector('span').textContent = 'Simulasi Data Lapangan: ' + (on ? 'AKTIF' : 'NONAKTIF');
    clearInterval(simTimer); simTimer = null;
    if (on) { simulateTick(); simTimer = setInterval(simulateTick, 5000); toast('Simulator aktif â€” data baru tiap 5 detik'); }
  }

  /* ------------------------------ init ------------------------------ */
  function bindUI() {
    document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));
    document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(x => x.classList.toggle('active', x === b));
      $('form-harvest').classList.toggle('hidden', b.dataset.tab !== 'harvest');
      $('form-stock').classList.toggle('hidden', b.dataset.tab !== 'stock');
      $('form-tech-wrap').classList.toggle('hidden', b.dataset.tab !== 'tech');
    }));
    $('t-mode').addEventListener('change', e => {
      $('form-press').classList.toggle('hidden', e.target.value !== 'press');
      $('form-unit').classList.toggle('hidden', e.target.value !== 'unit');
      $('form-tank').classList.toggle('hidden', e.target.value !== 'tank');
    });
    $('h-afd').addEventListener('change', fillBlocks);
    $('s-item').addEventListener('change', updateStockHint);
    $('u-id').addEventListener('change', () => { const u = state.fleet[$('u-id').value]; if (u) { $('u-hm').value = u.hm; $('u-status').value = u.status; } });
    $('filter-afd').addEventListener('change', scheduleRender);
    $('form-harvest').addEventListener('submit', submitHarvest);
    $('form-stock').addEventListener('submit', submitStock);
    $('form-press').addEventListener('submit', submitPress);
    $('form-unit').addEventListener('submit', submitUnit);
    $('form-tank').addEventListener('submit', submitTank);
    $('sim-toggle').addEventListener('click', () => setSim(!simTimer));
    $('reset-btn').addEventListener('click', async () => {
      if (!confirm('Reset semua data ke data awal simulasi? (Berlaku untuk semua pengguna jika Firebase aktif)')) return;
      try { await DB.reset(); toast('Data direset ke data awal simulasi.'); } catch (e) { toast('Gagal reset: ' + e.message, 'err'); }
    });
    $('harvest-body').addEventListener('click', async e => {
      const btn = e.target.closest('[data-deliver]');
      if (!btn) return;
      try { await DB.update('harvest/' + btn.dataset.deliver, { status: 'Terkirim ke PKS', restanJjg: 0 }); toast('Restan ditandai terkirim ke PKS âœ”'); }
      catch (err) { toast('Gagal: ' + err.message, 'err'); }
    });
  }

  async function init() {
    tickClock(); setInterval(tickClock, 1000);
    bindUI();
    initCharts();
    DB = window.AgriDB;
    await DB.ready;

    const badge = $('conn-badge');
    if (DB.mode === 'firebase') {
      badge.className = 'badge badge-green';
      badge.innerHTML = '<span class="pulse-dot"></span> SINKRONISASI REAL-TIME: AKTIF';
      $('portal-mode').textContent = 'Firebase Realtime Database (sinkronisasi global 24 jam)';
    } else {
      badge.className = 'badge badge-amber';
      badge.innerHTML = '<span class="pulse-dot"></span> MODE SIMULASI DEMO';
      badge.title = DB.isConfigured ? 'Firebase tidak dapat dijangkau â€” memakai localStorage' : 'Firebase belum dikonfigurasi â€” memakai localStorage + BroadcastChannel';
      $('portal-mode').textContent = 'Demo lokal (localStorage + BroadcastChannel antar-tab)';
    }

    fillBlocks();
    Object.keys(state).forEach(k => DB.subscribe(k, v => { state[k] = v || {}; scheduleRender(); }));
    setInterval(scheduleRender, 30000); // refresh aging flags & date rollover
  }

  function start() { init().catch(err => { console.error('Gagal memulai aplikasi:', err); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
