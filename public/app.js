// ZION Time: the screens.
import { qr } from '/qr.js';
const $ = s => document.querySelector(s);
const H = 3600e3, D = 24 * H, SNAP = 15 * 60e3;
let cfg = { users: [], categories: [], profiles: {}, settings: {} }, entries = [], weeks = [], running = null, editing = null;
let user = localStorage.zUser || '';
let viewStart = startOfWeek(Date.now()), mode = 'week', teamWeek = startOfWeek(Date.now());
if (matchMedia('(max-width: 760px)').matches) { mode = 'day'; viewStart = startOfDay(Date.now()); } // phones start on the day view
const sheetRows = {}; // weekStart -> [{cat, desc}] rows added by hand that have no time yet

// ---------- helpers ----------
function startOfDay(t) { const d = new Date(t); d.setHours(0,0,0,0); return d.getTime(); }
function startOfWeek(t) { const d = new Date(startOfDay(t)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); }
function addDays(t, n) { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); }
function pad(n) { return String(n).padStart(2, '0'); }
function dateStr(t) { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function timeStr(t) { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function hm(ms) { const m = Math.round(ms / 60e3); return `${Math.floor(m/60)}h ${pad(m%60)}m`; }
function hmm(ms) { const m = Math.round(ms / 60e3); return ms > 0 ? `${Math.floor(m/60)}:${pad(m%60)}` : ''; }
function hrs(ms) { return (ms / H).toFixed(2); }
function hms(ms) { const s = Math.floor(ms/1000); return `${Math.floor(s/3600)}:${pad(Math.floor(s/60)%60)}:${pad(s%60)}`; }
function money(n) { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cfg.settings.currency || 'AUD' }).format(n); } catch { return n.toFixed(2); } }
const hue = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c : '#94a3b8'; // colours go into styles, so nothing else gets through
function color(cat) { return hue(([...(cfg.allCategories || cfg.categories), ...(cfg.archivedCategories || [])].find(c => c.name === cat) || {}).color); }
// Each person sees the shared activities they haven't hidden, plus their own.
const hiddenFor = (u, n) => (cfg.hidden || []).some(([p, c]) => p === u && c === n);
const catsFor = u => (cfg.allCategories || []).filter(c => c.owner ? c.owner === u : !hiddenFor(u, c.name));
function applyCats() {
  cfg.categories = catsFor(user);
  const opts = cfg.categories.map(c => `<option>${esc(c.name)}</option>`).join('');
  $('#cat').innerHTML = opts; $('#mCat').innerHTML = opts; $('#newCat').innerHTML = opts;
  $('#cat').value = cfg.categories.some(c => c.name === localStorage.zCat) ? localStorage.zCat : cfg.categories[0]?.name;
  $('#chips').innerHTML = cfg.categories.map(c => `<button class="chip" data-cat="${esc(c.name)}"><span class="dot" style="background:${hue(c.color)}"></span>${esc(c.name)}</button>`).join('')
    + `<button class="chip" id="editCats" title="Add, rename, recolour or hide activities">✎ ${cfg.role === 'team' ? 'My activities' : 'Activities'}</button>`;
}
function end(e) { return e.end ?? Date.now(); }
function overlap(e, a, b) { return Math.max(0, Math.min(end(e), b) - Math.max(e.start, a)); }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function profile(u) { return cfg.profiles[u] || {}; }
// The same week starts at a slightly different moment for people in other time zones, so allow up to 1.5 days' difference.
const sameWeek = (a, b) => Math.abs(a - b) < 36 * H;
function weekOf(u, ws) { return weeks.find(w => w.user === u && sameWeek(w.start, ws)) || { status: 'open' }; }
function isLocked(u, t) { return weekOf(u, startOfWeek(t)).status !== 'open'; }
// "1:30", "1:30:00", "1.5", "1.5h", "90m", "1h 30m". `bare` = unit for a plain number ('h' or 'm').
function parseDur(s, bare = 'h') {
  s = String(s).trim().toLowerCase();
  if (!s) return 0;
  let m;
  if ((m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/))) return (+m[1] * 3600 + +m[2] * 60 + +(m[3] || 0)) * 1000;
  if ((m = s.match(/^(\d+)\s*h\s*(\d+)\s*m?$/))) return (+m[1] * 60 + +m[2]) * 60e3;
  if ((m = s.match(/^(\d*\.?\d+)\s*h$/))) return +m[1] * H;
  if ((m = s.match(/^(\d*\.?\d+)\s*m(in)?$/))) return +m[1] * 60e3;
  if ((m = s.match(/^(\d*\.?\d+)$/))) return bare === 'm' && !m[1].includes('.') ? +m[1] * 60e3 : +m[1] * H;
  return NaN;
}
async function api(p, o = {}) {
  const r = await fetch(p, { ...o, headers: { 'Content-Type': 'application/json' }, body: o.body && JSON.stringify(o.body) });
  const data = await r.json().catch(() => ({ error: 'Server unavailable' }));
  if (r.status === 401) { showLogin(); throw new Error('signed out'); }
  if (!r.ok) { alert(data.error || 'Something went wrong'); throw new Error(data.error); }
  return data;
}
const post = async (p, body = {}) => {
  const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (!r) throw new Error('Could not connect. Check your internet and try again.');
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Please try again.'), { status: r.status });
  return d;
};
function showLogin(msg = '') {
  if (!$('#gate').hidden) return; // part way through signing in or saving backup codes
  $('#login').hidden = false; $('#loginForm').hidden = false; $('#loginErr').textContent = msg;
  setTimeout(() => $('#code').focus(), 0);
}
async function signIn(e) {
  e.preventDefault();
  const code = $('#code').value, b = $('#loginForm .pri');
  if (b.disabled) return;
  b.disabled = true;
  try {
    const r = await post('/api/login', { code });
    if (r.setup) pair(await post('/api/2fa/start')); else if (r.need) step2(code); else enter();
  } catch (x) { showLogin(x.message); if (x.status === 429 && code) $('#spareLink').hidden = false; }
  b.disabled = false;
}
function enter() { $('#code').value = ''; $('#gate').hidden = true; $('#gate').innerHTML = ''; $('#spareLink').hidden = true; $('#login').hidden = true; boot(); }
// ---------- the manager's two-step sign-in ----------
const OTP = 'type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="24" autocapitalize="characters" spellcheck="false" required';
// One screen with a form in place of the passcode box. `go` gets the form; what it throws is shown.
function gate(html, go) {
  const f = $('#gate');
  $('#login').hidden = false; $('#loginForm').hidden = true; f.hidden = false;
  f.innerHTML = `${html}<p class="err" role="alert"></p><button class="pri">Continue</button>`;
  const er = $('#gate .err'), b = $('#gate .pri'), otp = $('#gate [name=otp]');
  let on = false;
  f.onsubmit = async e => {
    e.preventDefault(); if (on) return; on = b.disabled = true; er.textContent = '';
    try { await go(f); } catch (x) { er.textContent = x.message; otp?.select(); } finally { on = b.disabled = false; }
  };
  otp?.addEventListener('input', () => { if (/^\d{6}$/.test(otp.value.trim())) f.requestSubmit(); });
  setTimeout(() => otp?.focus(), 0);
  return f;
}
const gateLink = (label, go) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'link'; b.textContent = label; b.onclick = go; $('#gate').append(b); };
const backToLogin = () => { $('#gate').hidden = true; $('#gate').innerHTML = ''; showLogin(); };
function step2(code, spare) {
  gate(`<h2>${spare ? 'Backup code' : 'Check your phone'}</h2><label>${spare ? 'Type one of your backup codes' : 'Type the 6 digit code'}<input name="otp" ${spare ? OTP.replace('numeric', 'text').replace('one-time-code', 'off') : OTP}></label><p class="hint">${spare ? 'Each backup code works once.' : 'Open your authenticator app and look for ZION Time.'}</p>`,
    async f => { await post('/api/login', { code, otp: f.otp.value }); enter(); });
  gateLink(spare ? 'Use the code from my phone' : 'Use a backup code instead', () => step2(code, !spare));
  gateLink('Back', backToLogin);
}
// Adds ZION Time to an authenticator app, then shows the backup codes.
function pair({ secret, uri }, moving) {
  gate(`<h2>${moving ? 'Set up your new phone' : 'Set up two-step sign-in'}</h2><p>From now on you need your passcode and a code from your phone.</p>
    <ol><li>Open an authenticator app, like Google Authenticator, 1Password or Apple's Passwords app.</li><li>Scan this with it.</li></ol>${qr(uri)}
    <p><a href="${esc(uri)}">On this phone? Tap to add</a></p><details><summary>Can't scan? Type this in</summary><p class="secret">${esc(secret.replace(/(.{4})(?=.)/g, '$1 '))}</p></details>
    <label>Then type the 6 digit code it shows<input name="otp" ${OTP}></label>`,
    async f => {
      try { spares((await post('/api/2fa/on', { otp: f.otp.value })).codes); }
      catch (e) { if (e.status !== 409 && e.status !== 401) throw e; alert(e.message); location.reload(); }
    });
  if (moving) gateLink('Cancel', async () => { await post('/api/2fa/cancel').catch(() => {}); location.reload(); });
}
function spares(codes) {
  gate(`<h2>Save your backup codes</h2><p>If you lose your phone, these are the way back in. Each works once. They won't be shown again.</p><p class="codes">${codes.map(esc).join('<br>')}</p>
    <p><button type="button" id="copyCodes">Copy</button></p><p class="hint">Keep them in your password manager, not in Google Drive or your email.</p>
    <label class="chk"><input type="checkbox" name="saved" required> I've saved them somewhere safe</label>`,
    async () => { await post('/api/2fa/saved'); enter(); });
  $('#copyCodes').onclick = async () => { try { await navigator.clipboard.writeText(`ZION Time backup codes. Each one works once, if you lose your phone.\n\n${codes.join('\n')}\n`); $('#copyCodes').textContent = 'Copied'; } catch { alert('Could not copy. Select the codes and copy them yourself.'); } };
}
// Asks for a code before something sensitive. `go` gets what was typed; false comes back if it was cancelled.
function askCode(title, why, go) {
  return new Promise(done => {
    const back = $('#askBack'), f = $('#askForm'), er = $('#askErr'), b = $('#askForm .pri'), close = v => { back.classList.remove('on'); f.onsubmit = null; done(v); };
    $('#askTitle').textContent = title; $('#askWhy').textContent = why; er.textContent = ''; f.otp.value = '';
    back.classList.add('on'); setTimeout(() => f.otp.focus(), 0);
    f.onsubmit = async e => { e.preventDefault(); if (b.disabled) return; b.disabled = true; er.textContent = ''; try { close(await go(f.otp.value)); } catch (x) { if (x.status === 401) { close(false); showLogin(); } else { er.textContent = x.message; f.otp.select(); } } finally { b.disabled = false; } };
    $('#askCancel').onclick = () => close(false);
    back.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); close(false); } if (e.key === 'Enter') e.stopPropagation(); };
  });
}
const saveEntry = e => api('/api/entries', { method: 'POST', body: { ...e, tz: -new Date().getTimezoneOffset() } });

// ---------- data ----------
async function loadConfig() {
  cfg = await api('/api/config');
  if (cfg.role === 'team') user = cfg.me; // staff are always themselves
  else if (!cfg.users.includes(user)) user = cfg.users[0];
  const staff = cfg.role === 'team';
  $('#who').hidden = $('#addWho').hidden = $('#whoLabel').hidden = staff;
  $('#meName').hidden = !staff; $('#meName').textContent = staff ? cfg.me : '';
  $('#who').innerHTML = cfg.users.map(u => `<option ${u===user?'selected':''}>${esc(u)}</option>`).join('');
  cfg.allCategories = cfg.categories;
  applyCats();
}
function range() {
  const days = mode === 'day' ? 1 : 7;
  return { from: viewStart, to: addDays(viewStart, days), days };
}
async function load() {
  const today = startOfDay(Date.now()), { from, to } = range();
  const a = Math.min(from, startOfWeek(today)), b = Math.max(to, addDays(startOfWeek(today), 7));
  const q = `user=${encodeURIComponent(user)}`;
  const [list, live, wk] = await Promise.all([api(`/api/entries?${q}&from=${a}&to=${b}`), api(`/api/entries?${q}&from=${Date.now()-1000}`), api('/api/weeks')]);
  entries = list; weeks = wk; running = live.find(e => e.end === null) || null;
  render();
}

// ---------- timer ----------
async function start(desc, cat) {
  await saveEntry({ user, desc, cat, start: Date.now(), end: null });
  localStorage.zCat = cat; await load();
}
async function stop() {
  if (!running) return;
  await saveEntry({ ...running, end: Date.now() });
  $('#desc').value = ''; await load();
}
async function logTyped() { // typed duration while no timer is running: log it as ending now
  const ms = parseDur($('#clock').value, 'm');
  if (!(ms > 0)) { if ($('#clock').value.trim()) alert('Type a duration like 1:30, 45m or 1.5h'); return false; }
  const now = Date.now();
  await saveEntry({ user, desc: $('#desc').value.trim(), cat: $('#cat').value, start: now - ms, end: now });
  $('#clock').value = ''; $('#desc').value = ''; $('#clock').blur(); await load();
  return true;
}
function tick() {
  const c = $('#clock');
  c.readOnly = !!running;
  if (running) c.value = hms(Date.now() - running.start);
  else if (document.activeElement !== c && /^\d+:\d\d:\d\d$/.test(c.value)) c.value = '';
  document.title = running ? `${hms(Date.now() - running.start)} · ${running.desc || running.cat}` : 'ZION Time';
}

// ---------- render ----------
function render() {
  const go = $('#go');
  go.textContent = running ? '■' : '▶'; go.classList.toggle('stop', !!running);
  if (running && document.activeElement !== $('#desc')) { $('#desc').value = running.desc; $('#cat').value = running.cat; }
  $('#curDot').style.background = color($('#cat').value);
  tick();

  const { from, to, days } = range(), today = startOfDay(Date.now());
  const rf = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  $('#rangeTitle').textContent = days === 1 ? rf.format(from) : `${rf.format(from)} – ${rf.format(addDays(from, 6))}`;

  // week status (submit / approvals)
  const ws = startOfWeek(from), st = weekOf(user, ws).status, locked = st !== 'open';
  const badge = $('#weekBadge');
  badge.className = 'badge ' + st;
  badge.textContent = { open: 'Not submitted', submitted: 'Submitted', approved: 'Approved ✓' }[st];
  const sb = $('#submitWeek');
  sb.textContent = st === 'open' ? 'Submit week' : st === 'submitted' ? 'Withdraw' : 'Locked';
  sb.className = st === 'open' ? 'pri' : ''; sb.disabled = st === 'approved'; sb.hidden = st === 'approved';
  $('#invoiceBtn').hidden = st !== 'approved';
  const lb = $('#lockbar');
  lb.hidden = !locked; lb.className = 'lockbar ' + st;
  lb.textContent = st === 'submitted' ? 'This week is submitted and waiting for approval. It is locked — click Withdraw to make changes.'
    : (() => {
        const fs = fortnightOf(ws), other = fs === ws ? addDays(fs, 7) : fs, sf = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
        const span = `${sf.format(fs)} – ${sf.format(addDays(fs, 13))}`;
        return weekOf(user, other).status === 'approved'
          ? `This fortnight (${span}) is approved. Next step: click the red Invoice button (top right) to send your invoice.`
          : `This week is approved and locked. Your invoice covers the pay fortnight ${span}, so it's ready once the other week is approved too (or straight away if you didn't work that week).`;
      })();
  $('#calWrap').classList.toggle('locked', locked);
  const weekHas = entries.some(e => overlap(e, ws, addDays(ws, 7)) > 0), nb = $('#nextbar');
  nb.hidden = locked;
  nb.textContent = !weekHas
    ? 'No time this week yet. Press ▶ to start a timer, click + Add past time for work you have already done, or drag on the calendar. Stuck? Open the How to use tab.'
    : addDays(ws, 7) <= Date.now() || new Date().getDay() % 6 === 5 || new Date().getDay() === 0
      ? 'Finished this week? Check your hours, then click Submit week (top right). Once approved, an Invoice button appears here.'
      : 'When the week is done, click Submit week (top right) so it can be approved and invoiced.';

  const goal = profile(user).goal || 0;
  $('#calView').hidden = mode === 'sheet'; $('#sheetView').hidden = mode !== 'sheet';
  $('#calHint').hidden = mode === 'sheet' || locked;
  if (mode === 'sheet') renderSheet(ws, locked); else renderCalendar(from, days, today, goal);

  // sidebar
  const todayMs = entries.reduce((s, e) => s + overlap(e, today, addDays(today, 1)), 0);
  $('#todayTotal').innerHTML = hm(todayMs) + (goal ? ` <small>of ${esc(goal)}h</small>` : '');
  $('#setGoal').textContent = goal ? 'Edit goal' : 'Set daily goal';
  $('#goalBar').hidden = !goal;
  if (goal) { $('#goalBar').classList.toggle('met', todayMs >= goal * H); $('#goalBar i').style.width = Math.min(100, 100 * todayMs / (goal * H)) + '%'; }
  const wk = startOfWeek(today), wkEnd = addDays(wk, 7);
  const weekMs = entries.reduce((s, e) => s + overlap(e, wk, wkEnd), 0);
  $('#weekTotal').innerHTML = hm(weekMs) + (goal ? ` <small>of ${goal * 5}h</small>` : '');
  const by = {}; entries.forEach(e => { const o = overlap(e, wk, wkEnd); if (o) by[e.cat] = (by[e.cat] || 0) + o; });
  const max = Math.max(1, ...Object.values(by));
  $('#byCat').innerHTML = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([c, ms]) =>
    `<div class="bar"><span class="dot" style="background:${color(c)}"></span><span style="width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c)}</span><span class="track"><i style="width:${100*ms/max}%;background:${color(c)}"></i></span><span>${hm(ms)}</span></div>`
  ).join('') || '<div class="hint">Nothing tracked yet this week.</div>';
  $('#payCard').innerHTML = payCard(user); $('#payCard').hidden = !$('#payCard').innerHTML;
  const seen = new Set(), rec = [];
  [...entries].sort((a, b) => b.start - a.start).forEach(e => { const k = e.desc + '|' + e.cat; if (!seen.has(k) && rec.length < 8) { seen.add(k); rec.push(e); } });
  $('#recent').innerHTML = rec.map(e => `<div class="recent"><span class="dot" style="background:${color(e.cat)}"></span><span class="t" title="${esc(e.cat)}">${esc(e.desc || e.cat)}</span><button data-resume="${esc(e.id)}">▶</button></div>`).join('') || '<div class="hint">Your recent tasks appear here.</div>';
}

function renderCalendar(from, days, today, goal) {
  const cols = `52px repeat(${days}, 1fr)`;
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric' });
  $('#calhead').style.gridTemplateColumns = cols;
  $('#calhead').innerHTML = '<div></div>' + Array.from({ length: days }, (_, i) => {
    const d = addDays(from, i), tot = entries.reduce((s, e) => s + overlap(e, d, addDays(d, 1)), 0);
    const met = goal && tot >= goal * H;
    return `<div class="${d===today?'today':''}">${fmt.format(d)}<br><b class="${met?'met':''}">${tot ? hm(tot) + (met ? ' ✓' : '') : '—'}</b></div>`;
  }).join('');
  const g = $('#grid'); g.style.gridTemplateColumns = cols;
  let html = '<div class="hours">' + Array.from({ length: 24 }, (_, h) => `<div>${h ? (h % 12 || 12) + (h < 12 ? 'a' : 'p') : ''}</div>`).join('') + '</div>';
  for (let i = 0; i < days; i++) {
    const d0 = addDays(from, i), d1 = addDays(d0, 1);
    html += `<div class="col ${d0===today?'today':''}" data-day="${d0}" style="height:calc(var(--hp)*24)">`;
    const list = entries.filter(e => overlap(e, d0, d1) > 0 || (e.start >= d0 && e.start < d1)).sort((a, b) => a.start - b.start);
    let cluster = [], cEnd = 0;
    const flush = () => { const lanes = []; cluster.forEach(e => { let l = lanes.findIndex(x => x <= e.start); if (l < 0) l = lanes.length; lanes[l] = end(e); e._l = l; }); cluster.forEach(e => e._n = lanes.length); cluster = []; };
    list.forEach(e => { if (e.start >= cEnd) flush(); cluster.push(e); cEnd = Math.max(cEnd, end(e)); });
    flush();
    list.forEach(e => {
      const s = Math.max(e.start, d0), f = Math.min(end(e), d1);
      const top = (s - d0) / H * 48, h = Math.max(16, (f - s) / H * 48 - 2);
      html += `<div class="ev ${e.end===null?'run':''}" data-id="${esc(e.id)}" style="top:${top}px;height:${h}px;left:calc(${100*e._l/e._n}% + 2px);width:calc(${100/e._n}% - 4px);background:${color(e.cat)}">
        <b>${esc(e.desc || e.cat || '(no description)')}</b><span>${timeStr(e.start)}–${e.end===null?'now':timeStr(e.end)} · ${hm(end(e)-e.start)}</span></div>`;
    });
    if (d0 === today) html += `<div class="now" style="top:${(Date.now()-d0)/H*48}px"></div>`;
    html += '</div>';
  }
  g.innerHTML = html;
}

// ---------- timesheet ----------
// Each entry counts toward the day it starts on; a row is one activity + description.
function sheetData(list, ws) {
  const rows = new Map();
  const key = (cat, desc) => cat + '\u0000' + desc;
  list.forEach(e => {
    const i = Math.floor((startOfDay(e.start) - ws) / D + 0.5); // +0.5 tolerates daylight-saving hours
    if (i < 0 || i > 6) return;
    const k = key(e.cat, e.desc);
    if (!rows.has(k)) rows.set(k, { cat: e.cat, desc: e.desc, ms: Array(7).fill(0), run: Array(7).fill(false) });
    const r = rows.get(k); r.ms[i] += end(e) - e.start; if (e.end === null) r.run[i] = true;
  });
  return { rows, key };
}
function renderSheet(ws, locked) {
  const { rows, key } = sheetData(entries, ws);
  (sheetRows[ws] || []).forEach(r => { if (!rows.has(key(r.cat, r.desc))) rows.set(key(r.cat, r.desc), { ...r, ms: Array(7).fill(0), run: Array(7).fill(false) }); });
  const today = startOfDay(Date.now());
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric' });
  const dayList = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  let t = `<tr><th>Activity</th><th style="text-align:left">Description</th>${dayList.map(d => `<th class="${d===today?'today':''}">${fmt.format(d)}</th>`).join('')}<th>Total</th></tr>`;
  const list = [...rows.values()];
  list.forEach((r, ri) => {
    t += `<tr><td><span class="dot" style="background:${color(r.cat)}"></span> ${esc(r.cat)}</td><td class="desc" title="${esc(r.desc)}">${esc(r.desc) || '<span class="hint">—</span>'}</td>`;
    r.ms.forEach((ms, i) => {
      const dis = locked || r.run[i];
      t += `<td><input data-r="${ri}" data-d="${i}" value="${hmm(ms)}" ${dis ? 'disabled' : ''} title="${r.run[i] ? 'Timer running — stop it to edit' : ''}"></td>`;
    });
    t += `<td><b>${hmm(r.ms.reduce((a, b) => a + b, 0)) || '0:00'}</b></td></tr>`;
  });
  if (!list.length) t += `<tr><td colspan="10" class="hint">No time this week yet. Add a row below, or copy last week.</td></tr>`;
  const dayTot = dayList.map((_, i) => list.reduce((s, r) => s + r.ms[i], 0));
  t += `<tr class="tot"><td>Total</td><td></td>${dayTot.map(v => `<td>${hmm(v) || '–'}</td>`).join('')}<td>${hmm(dayTot.reduce((a, b) => a + b, 0)) || '0:00'}</td></tr>`;
  const sheet = $('#sheet'); sheet.innerHTML = t; sheet._rows = list; sheet._ws = ws;
  $('#addRow').disabled = locked; $('#copyWeek').disabled = locked;
}
// Make one cell equal `target` ms: add a block for extra time, or trim the latest blocks for less.
async function setCell(row, day, target) {
  const d0 = day, d1 = addDays(d0, 1);
  const mine = entries.filter(e => e.user === user && e.end !== null && startOfDay(e.start) === d0 && e.cat === row.cat && e.desc === row.desc).sort((a, b) => a.start - b.start);
  const cur = mine.reduce((s, e) => s + e.end - e.start, 0), diff = Math.round((target - cur) / 60e3) * 60e3;
  if (!diff) return;
  if (diff > 0) {
    const dayEnds = entries.filter(e => e.user === user && e.start >= d0 && e.start < d1).map(e => end(e));
    let s = Math.max(d0 + 9 * H, ...dayEnds);         // next free slot, from 9am
    if (s + diff > d1) s = Math.max(d0, d1 - diff);
    await saveEntry({ user, cat: row.cat, desc: row.desc, start: s, end: s + diff });
  } else {
    let cut = -diff;
    for (const e of mine.reverse()) {
      const len = e.end - e.start;
      if (len <= cut) { await api('/api/entries?id=' + encodeURIComponent(e.id), { method: 'DELETE' }); cut -= len; }
      else { await saveEntry({ ...e, end: e.end - cut }); cut = 0; }
      if (!cut) break;
    }
  }
}
$('#sheet').addEventListener('change', async e => {
  const inp = e.target.closest('input[data-r]'); if (!inp) return;
  const ms = parseDur(inp.value, 'h');
  if (!(ms >= 0) || ms > 24 * H) { alert('Type hours like 1:30, 1.5 or 90m'); return render(); }
  const sheet = $('#sheet');
  try { await setCell(sheet._rows[+inp.dataset.r], addDays(sheet._ws, +inp.dataset.d), ms); } finally {
    await load();
    // keep the cursor where the user tabbed to after the grid redraws
    if (sheetFocus && (sheetFocus.r !== inp.dataset.r || sheetFocus.d !== inp.dataset.d)) {
      const el = sheet.querySelector(`input[data-r="${sheetFocus.r}"][data-d="${sheetFocus.d}"]`); el?.focus(); el?.select();
    }
  }
});
let sheetFocus = null;
$('#sheet').addEventListener('focusin', e => { if (e.target.dataset.r) sheetFocus = { r: e.target.dataset.r, d: e.target.dataset.d }; });
$('#sheet').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input[data-r]')) e.target.blur(); });
$('#addRow').onclick = () => {
  const ws = startOfWeek(viewStart);
  (sheetRows[ws] ||= []).push({ cat: $('#newCat').value, desc: $('#newDesc').value.trim() });
  $('#newDesc').value = ''; render();
};
$('#copyWeek').onchange = async () => {
  const how = $('#copyWeek').value; $('#copyWeek').value = ''; if (!how) return;
  const ws = startOfWeek(viewStart), prev = addDays(ws, -7);
  const last = await api(`/api/entries?user=${encodeURIComponent(user)}&from=${prev}&to=${ws}`);
  const { rows } = sheetData(last.filter(e => e.end !== null), prev);
  if (!rows.size) return alert('Nothing was tracked last week.');
  const cur = sheetData(entries, ws), list = [...rows.values()];
  if (how === 'rows') { (sheetRows[ws] ||= []).push(...list.map(r => ({ cat: r.cat, desc: r.desc }))); return render(); }
  for (const r of list) for (let i = 0; i < 7; i++) {
    const have = cur.rows.get(cur.key(r.cat, r.desc))?.ms[i] || 0;
    if (r.ms[i] && !have) await setCell(r, addDays(ws, i), r.ms[i]), entries = await api(`/api/entries?user=${encodeURIComponent(user)}&from=${ws}&to=${addDays(ws, 7)}`);
  }
  await load();
};

// ---------- modal ----------
function openModal(e) {
  if (isLocked(user, e.start)) return alert('This week is locked. Withdraw it first to make changes.');
  editing = e;
  $('#mTitle').textContent = e.id ? 'Edit time entry' : 'Add time entry';
  const mc = $('#mCat');
  mc.querySelectorAll('option[data-old]').forEach(o => o.remove());
  if (e.cat && ![...mc.options].some(o => o.value === e.cat)) { const o = new Option(e.cat + ' (removed)', e.cat); o.dataset.old = 1; mc.add(o); }
  $('#mDesc').value = e.desc || ''; mc.value = e.cat || $('#cat').value;
  $('#mDate').value = dateStr(e.start); $('#mStart').value = timeStr(e.start);
  $('#mEnd').value = e.end === null ? '' : timeStr(e.end);
  $('#mRunHint').hidden = e.end !== null; $('#mDel').hidden = !e.id;
  $('#back').classList.add('on'); setTimeout(() => $('#mDesc').focus(), 0);
}
function closeModal() { $('#back').classList.remove('on'); editing = null; }
async function saveModal() {
  const [y, mo, d] = $('#mDate').value.split('-').map(Number);
  const at = v => { const [h, m] = v.split(':').map(Number); return new Date(y, mo - 1, d, h, m).getTime(); };
  if (!$('#mStart').value) return alert('Start time is required');
  const s = at($('#mStart').value);
  let f = $('#mEnd').value ? at($('#mEnd').value) : null;
  if (f !== null && f <= s) f += D; // ends after midnight
  if (f === null && editing.end !== null) return alert('End time is required');
  await saveEntry({ ...editing, user: editing.user || user, desc: $('#mDesc').value, cat: $('#mCat').value, start: s, end: f });
  closeModal(); load();
}

// ---------- team report ----------
// Some activities pay a fixed amount for each week they're worked (e.g. a coaching client) instead of the hourly rate.
const feeOf = e => { const c = [...(cfg.allCategories || []), ...(cfg.archivedCategories || [])].find(x => x.name === e.cat); return c && c.fee && dateStr(startOfWeek(e.start)) >= c.fee.from ? c.fee : null; };
// One person's pay for a week: hourly work, plus each weekly fee earned (any time logged under that activity that week).
function weekPay(u, list, from, to) {
  const p = profile(u), rate = p.rate || 0, pct = (p.super || 0) / 100, mine = list.filter(e => e.user === u && overlap(e, from, to) > 0);
  const hourlyMs = mine.filter(e => !feeOf(e)).reduce((s, e) => s + overlap(e, from, to), 0), fees = new Map();
  mine.forEach(e => { const f = feeOf(e); if (f) fees.set(e.cat, f); });
  const hourly = hourlyMs / H * rate, feeSum = [...fees.values()].reduce((s, f) => s + f.week, 0), superBase = hourly + [...fees.values()].filter(f => f.super).reduce((s, f) => s + f.week, 0);
  return { pay: hourly + feeSum, sup: superBase * pct, fees, hasRate: !!rate || fees.size > 0 };
}
// One row per task, biggest first. Anything naming a single module ("Module 4: iron studies") is grouped under that
// module; other tasks are grouped by what was typed, or by activity when nothing was typed.
const TASK_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2']; // no red: it reads as a warning
function taskRows(es, from, to) {
  const rows = new Map();
  es.forEach(e => {
    const ms = overlap(e, from, to); if (ms <= 0) return;
    const desc = e.desc.trim().replace(/\s+/g, ' '), mods = [...new Set([...desc.matchAll(/\bmodules?\s*#?(\d+)(?:\s*(?:,|&|\+|and|-|–|to)\s*(\d+)\b)?/gi)].flatMap(m => [m[1], m[2]]).filter(Boolean).map(Number))];
    const name = mods.length === 1 ? `Module ${mods[0]}` : desc || e.cat || 'No description', key = name.toLowerCase();
    const r = rows.get(key) || { name, es: [], ms: 0, cats: new Set(), typed: new Set() };
    r.es.push(e); r.ms += ms; if (e.cat && e.cat.toLowerCase() !== key) r.cats.add(e.cat);
    if (desc && desc.toLowerCase() !== key) r.typed.add(desc);
    rows.set(key, r);
  });
  const used = new Set();
  return [...rows.entries()].sort((a, b) => b[1].ms - a[1].ms).map(([key, r]) => {
    // the same task keeps the same colour from week to week, unless two tasks in one week would clash
    const mod = key.match(/^module (\d+)$/);
    let i = (mod ? +mod[1] + 3 : [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)) % TASK_COLORS.length;
    if (used.size < TASK_COLORS.length) while (used.has(i)) i = (i + 1) % TASK_COLORS.length;
    used.add(i);
    return { ...r, color: TASK_COLORS[i], sub: [[...r.cats].join(', '), ...r.typed].filter(Boolean).join(' · ') };
  });
}
// "Bank details changed since the last invoice" next to someone's name, until an invoice after the change has been and gone.
function bankBadge(u) {
  const b = (cfg.bank || {})[u]; if (!b) return '';
  const day = new Date(b.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `<div class="bankwarn"><span class="warn">${b.invoiced ? 'The latest invoice has new bank details' : 'Bank details changed since the last invoice'}</span><br><span class="hint">${esc(day)}: ${esc(b.what)}. Call them to check before you pay.</span></div>`;
}
// Where the manager is signed in, and the codes for it.
async function loadSignin() {
  const s = await api('/api/signin').catch(() => null); if (!s) return;
  const when = t => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  $('#sigCodes').innerHTML = s.unseen ? '<b class="warn">You haven\'t saved your backup codes. Make new ones and save them.</b>' : `You have ${s.left} backup code${s.left === 1 ? '' : 's'} left.${s.left < 3 ? ' <b class="warn">Make new ones soon.</b>' : ''}`;
  $('#sigOn').innerHTML = s.on.map(x => `<tr><td>${esc(x.agent)}${x.me ? ' <span class="badge approved">This one</span>' : ''}</td><td>${esc(x.place)}</td><td>Last used ${esc(when(x.seen))}</td></tr>`).join('');
  $('#sigOthers').disabled = s.on.length < 2;
}
$('#sigOthers').onclick = async () => { if (!confirm('Sign out everywhere else?\n\nOnly your own manager sign-ins end. Staff stay signed in.')) return; await api('/api/2fa/others', { method: 'POST', body: {} }); loadSignin(); };
$('#sigPhone').onclick = async () => { const r = await askCode('Set up a new phone', 'Type a code from your old phone, or a backup code.', otp => post('/api/2fa/start', { otp })); if (r) pair(r, true); };
$('#sigNew').onclick = async () => { const r = await askCode('Make new backup codes', 'Your old backup codes will stop working. Type the 6 digit code from your phone.', otp => post('/api/2fa/codes', { otp })); if (r) spares(r.codes); };
async function loadTeam() {
  const from = teamWeek, to = addDays(teamWeek, 7);
  const [list, wk, c, invoices] = await Promise.all([api(`/api/entries?from=${from}&to=${to}`), api('/api/weeks'), api('/api/config'), api('/api/invoices')]);
  weeks = wk; Object.assign(cfg, c);
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric' });
  const rf = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  $('#tTitle').textContent = `${rf.format(from)} – ${rf.format(addDays(from, 6))}`;
  const dayList = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const people = [...new Set([...cfg.users, ...list.map(e => e.user)])];
  const cell = (u, a, b) => list.filter(e => e.user === u).reduce((s, e) => s + overlap(e, a, b), 0);

  // hours per person per day, with pay
  // tallest block in the week sets the scale for everyone, so blocks can be compared between people
  const longest = Math.max(1, ...people.flatMap(u => taskRows(list.filter(e => e.user === u), from, to).flatMap(r => dayList.map(d => r.es.reduce((s, e) => s + overlap(e, d, addDays(d, 1)), 0) / H))));
  const px = Math.min(18, 80 / longest);
  let t = `<tr><th>Person</th>${dayList.map(d => `<th class="day">${fmt.format(d)}</th>`).join('')}<th>Hours</th><th>Wages</th><th>Super</th><th>Total cost</th></tr>`;
  let payTot = 0, supTot = 0;
  const detail = localStorage.zTeamView || 'grid'; $('#tDetail').value = detail;
  people.forEach(u => {
    const tot = cell(u, from, to), wp = weekPay(u, list, from, to), pay = wp.pay, sup = wp.sup; payTot += pay; supTot += sup;
    const sum = (es, a, b) => es.reduce((s, e) => s + overlap(e, a, b), 0);
    t += `<tr class="who"><td>${esc(u)}</td>${dayList.map(d => { const v = cell(u, d, addDays(d, 1)); return `<td class="day">${v ? hrs(v) : '–'}</td>`; }).join('')}<td>${hrs(tot)}</td>${wp.hasRate ? `<td title="${wp.fees.size ? 'Includes weekly fees: ' + esc([...wp.fees].map(([c, f]) => `${c} ${money(f.week)}`).join(', ')) : ''}">${money(pay)}</td><td>${money(sup)}</td><td>${money(pay + sup)}</td>` : '<td><span class="hint">no rate</span></td><td></td><td></td>'}</tr>`;
    const rate = profile(u).rate || 0, pct = (profile(u).super || 0) / 100;
    // An activity with a weekly fee that hasn't started yet (its time is still paid hourly).
    const feeLater = e => { const c = [...(cfg.allCategories || []), ...(cfg.archivedCategories || [])].find(x => x.name === e.cat); return c && c.fee && !feeOf(e) ? c.fee : null; };
    const short = d => new Date(d + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    if (detail !== 'totals') taskRows(list.filter(e => e.user === u), from, to).forEach(r => {
      const share = Math.round(100 * r.ms / tot), num = ms => String(Math.round(ms / H * 100) / 100);
      t += `<tr class="task"><td><div class="name"><span class="dot" style="background:${r.color};margin-right:8px"></span>${esc(r.name)}</div><div class="sub">${esc(r.sub)}</div></td>${dayList.map(d => {
        const b = addDays(d, 1), on = r.es.filter(e => overlap(e, d, b) > 0).sort((x, y) => x.start - y.start), v = sum(on, d, b);
        const times = on.map(e => `${timeStr(Math.max(e.start, d))}–${e.end === null ? 'now' : timeStr(Math.min(e.end, b))}`);
        return v ? `<td class="day" title="${esc(`${r.name}, ${times.join(', ')}`)}">${num(v)}${detail === 'times' ? times.map(x => `<small style="color:var(--mut)">${x}</small>`).join('') : ''}<div class="blk" style="height:${Math.max(4, Math.round(v / H * px))}px;background:${r.color}"></div></td>` : '<td class="day"><div class="none"></div></td>';
      }).join('')}<td class="sum">${num(r.ms)}</td><td class="share" colspan="3"><div class="meter"><div><i style="width:${share}%;background:${r.color}"></i></div>${share < 1 ? 'under 1' : share}%</div><div class="paylbl">${payLabel(r.es)}</div></td></tr>`;
    });
    // How this row is paid: at the hourly rate, or inside a weekly fee.
    function payLabel(es) {
      const hourly = es.filter(e => !feeOf(e)), hourlyMs = sum(hourly, from, to), later = hourly.map(feeLater).find(Boolean), parts = [];
      if (hourlyMs) parts.push(rate ? `${money(rate)}/h · <b>${money(hourlyMs / H * rate)}</b>${later ? ` <span title="This activity's weekly fee starts later, so this time is paid hourly">(weekly fee starts ${short(later.from)})</span>` : ''}` : 'Hourly · <b>no rate set</b>');
      if (es.some(feeOf)) parts.push('<span class="infee">In weekly fee</span>');
      return parts.join(' + ');
    }
    // One line for each weekly fee earned this week, so the person's wages add up.
    [...wp.fees].forEach(([cat, f]) => {
      t += `<tr class="feeline"><td><div class="name">Weekly fee · ${esc(cat)}</div><div class="sub">Any time logged on it this week earns the fee instead of hourly pay${f.super ? ', plus super' : ''}</div></td>${dayList.map(() => '<td class="day"></td>').join('')}<td></td><td>${money(f.week)}</td><td>${f.super ? money(f.week * pct) : '<span class="hint">no super</span>'}</td><td>${money(f.week * (1 + (f.super ? pct : 0)))}</td></tr>`;
    });
  });
  const all = list.reduce((s, e) => s + overlap(e, from, to), 0);
  t += `<tr class="tot"><td>Team total</td>${dayList.map(d => `<td class="day">${hrs(list.reduce((s, e) => s + overlap(e, d, addDays(d, 1)), 0))}</td>`).join('')}<td>${hrs(all)}</td><td>${money(payTot)}</td><td>${money(supTot)}</td><td>${money(payTot + supTot)}</td></tr>`;
  $('#tTable').innerHTML = t;

  // approvals + rates + goals
  // e.g. "7–13 Dec", or "30 Nov – 6 Dec" when the week crosses a month
  const dm = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }), last = addDays(from, 6);
  const weekLabel = new Date(from).getMonth() === new Date(last).getMonth() ? `${new Date(from).getDate()}–${dm.format(last)}` : `${dm.format(from)} – ${dm.format(last)}`;
  let p = `<tr><th>Person</th><th>Hourly rate (${esc(cfg.settings.currency || 'AUD')})</th><th>Super %</th><th>Daily goal (h)</th><th style="text-align:left">Email</th><th>Login code</th><th>This week</th><th></th></tr>`;
  people.forEach(u => {
    const st = weekOf(u, from).status, pr = profile(u), gone = (cfg.archivedUsers || []).includes(u);
    const btns = st === 'submitted' ? `<button class="pri" data-wk="approved" data-u="${esc(u)}" title="Approve ${esc(u)}'s hours for ${weekLabel}">Approve ${weekLabel}</button><button data-wk="open" data-u="${esc(u)}">Send back</button>`
      : st === 'approved' ? `<button data-wk="open" data-u="${esc(u)}">Reopen</button>` : '<span class="hint">Waiting for submission</span>';
    p += `<tr><td>${esc(u)}</td><td><input type="number" min="0" step="0.5" data-rate="${esc(u)}" value="${esc(pr.rate ?? '')}" placeholder="0"></td>
      <td><input type="number" min="0" max="100" step="0.5" data-super="${esc(u)}" value="${esc(pr.super ?? '')}" placeholder="0" style="width:70px"></td>
      <td><input type="number" min="0" max="24" step="0.5" data-goal="${esc(u)}" value="${esc(pr.goal ?? '')}" placeholder="—"></td>
      <td style="text-align:left"><input type="email" data-email="${esc(u)}" value="${esc(pr.email || '')}" placeholder="For approval emails" style="width:100%;min-width:170px"></td>
      <td>${gone ? '' : pr.hasCode ? `<button data-act="code" data-has="1" data-u="${esc(u)}" title="Make a new code (the old one stops working)">New code</button>` : `<button class="red" data-act="code" data-u="${esc(u)}">Make code</button>`}</td>
      <td><span class="badge ${esc(st)}">${{ open: 'Not submitted', submitted: 'Submitted', approved: 'Approved ✓' }[st]}</span>${(i => i ? `<br><span class="hint" title="${esc(i.number)}">Invoice received ${new Date(i.sentAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>` : '')(invoices.find(i => i.user === u && sameWeek(i.start, fortnightOf(from))))}${bankBadge(u)}</td><td><div class="acts-cell">${btns}
      ${gone ? `<span class="badge">Removed</span><button data-act="restore" data-u="${esc(u)}">Restore</button>`
        : `<button data-act="rename" data-u="${esc(u)}" title="Rename">✎</button><button data-act="remove" data-u="${esc(u)}" title="Remove" class="del">✕</button>`}</div></td></tr>`;
  });
  $('#pTable').innerHTML = p;
  const plans = cfg.users.map(u => payCard(u, true)).filter(Boolean);
  $('#tPay').innerHTML = plans.join(''); $('#tPayHead').hidden = $('#tPay').hidden = !plans.length;
  loadSignin();
  // submitted weeks waiting for approval, whichever week is on screen
  const waiting = weeks.filter(w => w.status === 'submitted').sort((a, b) => a.start - b.start), df = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  $('#tPending').hidden = !waiting.length;
  $('#tPending').innerHTML = '<b>Waiting for your approval:</b> ' + waiting.map(w => { const ws = startOfWeek(w.start + 36 * H); return `${esc(w.user)}, ${df.format(ws)} – ${df.format(addDays(ws, 6))} <button class="link" data-goweek="${ws}" data-u="${esc(w.user)}">${sameWeek(w.start, from) ? 'Approve ↓' : 'Open'}</button>`; }).join(' · ') + ' · <button class="link" data-mailpending>Email me these</button>';
  $('#tNotifyLogged').value = cfg.settings.notifyLogged || 'each'; $('#tNotifySubmit').value = cfg.settings.notifySubmit || 'on'; $('#tNotifyStaff').value = cfg.settings.notifyStaff || 'on';
  $('#tNotifyNote').textContent = `Emails go to ${cfg.settings.invoiceToEmail || 'the address above'}. Time is grouped, so you get one email about 10 minutes after someone stops logging. Submitted invoices are always emailed to you. Staff are emailed at the address in their row above.`;
  $('#tInvName').value = cfg.settings.invoiceToName || ''; $('#tInvEmail').value = cfg.settings.invoiceToEmail || ''; $('#tInvAbn').value = showAbn(cfg.settings.invoiceToAbn || ''); $('#tPayDays').value = cfg.settings.payDays || 7;
  $('#tPayStart').value = cfg.settings.payStart || '';
  const hidden = (cfg.archivedUsers || []).filter(u => !people.includes(u));
  $('#tArchived').innerHTML = hidden.length ? 'Removed: ' + hidden.map(u => `${esc(u)} <button class="link" data-act="restore" data-u="${esc(u)}">Restore</button>`).join(' · ') : '';

  // activities
  const forOpts = sel => `<option value="" ${!sel ? 'selected' : ''}>Everyone</option>` + cfg.users.map(u => `<option ${u === sel ? 'selected' : ''}>${esc(u)}</option>`).join('');
  $('#tCatOwner').innerHTML = forOpts($('#tCatOwner').value || '');
  const sortedCats = [...cfg.allCategories].sort((a, b) => (a.owner || '').localeCompare(b.owner || ''));
  $('#aTable').innerHTML = `<tr><th>Colour</th><th style="text-align:left">Activity</th><th style="text-align:left">For</th><th style="text-align:left">Pay</th><th>Hours this week</th><th></th></tr>` +
    sortedCats.map(k => `<tr><td style="width:70px"><input type="color" data-cat-color="${esc(k.name)}" value="${hue(k.color)}" style="width:36px;height:28px;padding:1px;border:1px solid var(--line);border-radius:6px"></td>
      <td style="text-align:left"><input type="text" data-cat-name="${esc(k.name)}" value="${esc(k.name)}" style="width:100%;max-width:340px"></td>
      <td style="text-align:left"><select data-cat-owner="${esc(k.name)}">${forOpts(k.owner)}</select>${!k.owner && (cfg.hidden || []).some(([, c]) => c === k.name) ? ` <span class="hint">hidden by ${(cfg.hidden || []).filter(([, c]) => c === k.name).map(([p]) => esc(p)).join(', ')}</span>` : ''}</td>
      <td style="text-align:left;white-space:nowrap"><span class="hint">$</span><input type="number" min="0" step="0.01" data-fee-week="${esc(k.name)}" value="${k.fee ? esc(k.fee.week) : ''}" placeholder="Hourly" title="Leave empty to pay this activity at the person's hourly rate. Or enter a fixed amount paid for each week it's worked." style="width:84px"><span class="hint"> /week from </span><input type="date" data-fee-from="${esc(k.name)}" value="${k.fee ? esc(k.fee.from) : ''}" title="The Monday the weekly fee starts"><label class="hint" style="margin-left:6px" title="Pay super on this weekly fee"><input type="checkbox" data-fee-super="${esc(k.name)}" ${!k.fee || k.fee.super ? 'checked' : ''}> + super</label></td>
      <td>${hrs(list.filter(e => e.cat === k.name).reduce((s, e) => s + overlap(e, from, to), 0))}</td>
      <td><div class="acts-cell"><button class="del" data-cat-remove="${esc(k.name)}" title="Remove">✕</button></div></td></tr>`).join('');
  const oldCats = cfg.archivedCategories || [];
  $('#tArchivedCats').innerHTML = oldCats.length ? 'Removed: ' + oldCats.map(k => `${esc(k.name)} <button class="link" data-cat-restore="${esc(k.name)}">Restore</button>`).join(' · ') : '';

  const cats = [...new Set(list.map(e => e.cat))];
  let c2 = `<tr><th>Activity</th>${people.map(u => `<th>${esc(u)}</th>`).join('')}<th>Total</th><th>%</th></tr>`;
  cats.forEach(k => {
    const per = people.map(u => list.filter(e => e.user === u && e.cat === k).reduce((s, e) => s + overlap(e, from, to), 0));
    const tot = per.reduce((a, b) => a + b, 0);
    c2 += `<tr><td><span class="dot" style="background:${color(k)}"></span> ${esc(k)}</td>${per.map(v => `<td>${v ? hrs(v) : '–'}</td>`).join('')}<td><b>${hrs(tot)}</b></td><td>${all ? Math.round(100 * tot / all) : 0}%</td></tr>`;
  });
  $('#cTable').innerHTML = cats.length ? c2 : '<tr><td class="hint">No time tracked this week.</td></tr>';

  $('#csv').onclick = () => {
    // Text that a spreadsheet would run as a formula gets an apostrophe. Numbers stay numbers.
    const safe = v => /^[=+\-@\t\r\n]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? "'" + v : v, q = v => `"${safe(String(v)).replace(/"/g, '""')}"`;
    const rows = [['Person', 'Date', 'Start', 'End', 'Hours', 'Activity', 'Description', 'Rate', 'Wages', 'Super %', 'Super', 'Total cost', 'Week status']].concat(
      list.sort((a, b) => a.start - b.start).map(e => {
        const fee = feeOf(e), h = (end(e) - e.start) / H, rate = fee ? 0 : profile(e.user).rate || 0, sp = profile(e.user).super || 0, wage = h * rate;
        if (fee) return [e.user, dateStr(e.start), timeStr(e.start), e.end === null ? 'running' : timeStr(e.end), h.toFixed(2), e.cat, e.desc, 'weekly fee', '0.00', sp, '0.00', '0.00', weekOf(e.user, from).status];
        return [e.user, dateStr(e.start), timeStr(e.start), e.end === null ? 'running' : timeStr(e.end), h.toFixed(2), e.cat, e.desc, rate, wage.toFixed(2), sp, (wage * sp / 100).toFixed(2), (wage * (1 + sp / 100)).toFixed(2), weekOf(e.user, from).status];
      }), ...people.flatMap(u => [...weekPay(u, list, from, to).fees].map(([cat, f]) => {
        const sp = profile(u).super || 0, su = f.super ? f.week * sp / 100 : 0;
        return [u, dateStr(from), '', '', '', cat, 'Weekly fee', '', f.week.toFixed(2), f.super ? sp : 0, su.toFixed(2), (f.week + su).toFixed(2), weekOf(u, from).status];
      })));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' }));
    a.download = `zion-time-${dateStr(from)}.csv`; a.click();
  };
}
$('#pTable').addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset.rate !== undefined) await api('/api/profile', { method: 'POST', body: { name: t.dataset.rate, rate: t.value } });
  if (t.dataset.super !== undefined) await api('/api/profile', { method: 'POST', body: { name: t.dataset.super, super: t.value } });
  if (t.dataset.goal !== undefined) await api('/api/profile', { method: 'POST', body: { name: t.dataset.goal, goal: t.value } });
  if (t.dataset.email !== undefined) { try { await api('/api/profile', { method: 'POST', body: { name: t.dataset.email, email: t.value } }); } catch {} }
  loadTeam();
});
$('#pTable').addEventListener('click', async e => {
  const b = e.target.closest('[data-wk]'); if (!b) return;
  let note = '';
  if (b.textContent === 'Send back') { // a submitted week going back for changes
    note = prompt(`What should ${b.dataset.u} change? This goes in the email to them (optional).`, '');
    if (note === null) return;
  }
  await api('/api/weeks', { method: 'POST', body: { user: b.dataset.u, start: teamWeek, end: addDays(teamWeek, 7), status: b.dataset.wk, note } });
  loadTeam();
});
// people: rename / remove / restore / add
$('#teamView').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const u = b.dataset.u;
  try {
    if (b.dataset.act === 'rename') {
      const to = prompt(`Rename "${u}" to:`, u); if (!to || to.trim() === u) return;
      await api('/api/people/rename', { method: 'POST', body: { from: u, to } });
      if (user === u) user = localStorage.zUser = to.trim().replace(/\s+/g, ' ');
    }
    if (b.dataset.act === 'remove') {
      if (!confirm(`Remove "${u}" from the team list?\n\nIf they have tracked time, it stays in reports and you can restore them later.`)) return;
      const r = await api('/api/people/remove', { method: 'POST', body: { name: u } });
      if (r.result === 'deleted') alert(`"${u}" had no tracked time and has been deleted.`);
    }
    if (b.dataset.act === 'restore') await api('/api/people/restore', { method: 'POST', body: { name: u } });
    if (b.dataset.act === 'code') {
      if (b.dataset.has && !confirm(`Make a new login code for "${u}"?\n\nTheir current code stops working and they are signed out everywhere.`)) return;
      let r;
      try { r = await post('/api/people/code', { name: u }); }
      catch (x) {
        if (x.status !== 403) { alert(x.message); return; }
        r = await askCode(`New login code for ${u}`, 'Type the 6 digit code from your phone, or a backup code.', otp => post('/api/people/code', { name: u, otp }));
        if (!r) return;
      }
      prompt(`Login code for ${u}. Copy it and send it to them. For security it won't be shown again (you can always make a new one).`, r.code);
    }
  } catch { return; }
  await loadConfig(); loadTeam();
});
$('#tAddPerson').onclick = async () => {
  const n = $('#tNewPerson').value.trim(); if (!n) return $('#tNewPerson').focus();
  await api('/api/users', { method: 'POST', body: { name: n } }); $('#tNewPerson').value = '';
  await loadConfig(); loadTeam();
};
// activities: add / rename / recolour / remove / restore
$('#tAddCat').onclick = async () => {
  const n = $('#tNewCat').value.trim(); if (!n) return $('#tNewCat').focus();
  await api('/api/categories', { method: 'POST', body: { name: n, color: $('#tCatColor').value, owner: $('#tCatOwner').value } }); $('#tNewCat').value = '';
  await loadConfig(); loadTeam();
};
$('#tNewPerson').onkeydown = e => { if (e.key === 'Enter') $('#tAddPerson').click(); };
$('#tNewCat').onkeydown = e => { if (e.key === 'Enter') $('#tAddCat').click(); };
$('#aTable').addEventListener('change', async e => {
  const t = e.target;
  try {
    if (t.dataset.catColor !== undefined) await api('/api/categories/update', { method: 'POST', body: { from: t.dataset.catColor, color: t.value } });
    if (t.dataset.catOwner !== undefined) await api('/api/categories/update', { method: 'POST', body: { from: t.dataset.catOwner, owner: t.value } });
    const feeName = t.dataset.feeWeek ?? t.dataset.feeFrom ?? t.dataset.feeSuper;
    if (feeName !== undefined) {
      const row = t.closest('tr'), week = row.querySelector('[data-fee-week]').value.trim(), fromEl = row.querySelector('[data-fee-from]');
      if (fromEl.value) { const mon = dateStr(startOfWeek(new Date(fromEl.value + 'T00:00').getTime())); if (mon !== fromEl.value) { fromEl.value = mon; alert('Weekly fees start on a Monday, so this was moved to ' + mon + '.'); } }
      if (!week || (week && fromEl.value)) await api('/api/categories/update', { method: 'POST', body: { from: feeName, fee: { week, from: fromEl.value, super: row.querySelector('[data-fee-super]').checked } } });
      else return; // wait for the start date
    }
    if (t.dataset.catName !== undefined && t.value.trim() && t.value.trim() !== t.dataset.catName)
      await api('/api/categories/update', { method: 'POST', body: { from: t.dataset.catName, name: t.value } });
  } catch {}
  await loadConfig(); loadTeam();
});
$('#aTable').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.catName !== undefined) e.target.blur(); });
$('#teamView').addEventListener('click', async e => {
  const rm = e.target.closest('[data-cat-remove]'), rs = e.target.closest('[data-cat-restore]');
  if (!rm && !rs) return;
  try {
    if (rm) {
      const n = rm.dataset.catRemove;
      if (!confirm(`Remove the activity "${n}"?\n\nPast time stays in reports; staff just won't see it as an option.`)) return;
      await api('/api/categories/remove', { method: 'POST', body: { name: n } });
    } else await api('/api/categories/restore', { method: 'POST', body: { name: rs.dataset.catRestore } });
  } catch { return; }
  await loadConfig(); loadTeam();
});

// ---------- events ----------
$('#go').onclick = async () => {
  if (running) return stop();
  if ($('#clock').value.trim() && await logTyped()) return;
  start($('#desc').value.trim(), $('#cat').value);
};
$('#clock').onkeydown = e => { if (e.key === 'Enter' && !running) logTyped(); };
$('#desc').onkeydown = e => {
  if (e.key !== 'Enter') return;
  if (running) saveEntry({ ...running, desc: $('#desc').value.trim() }).then(load); // rename running
  else if ($('#clock').value.trim()) logTyped();
  else start($('#desc').value.trim(), $('#cat').value);
  $('#desc').blur();
};
$('#cat').onchange = () => {
  $('#curDot').style.background = color($('#cat').value); localStorage.zCat = $('#cat').value;
  if (running) saveEntry({ ...running, cat: $('#cat').value }).then(load);
};
$('#chips').onclick = e => { const b = e.target.closest('[data-cat]'); if (b) start($('#desc').value.trim(), b.dataset.cat); };
$('#recent').onclick = e => { const b = e.target.closest('[data-resume]'); if (!b) return; const x = entries.find(y => y.id === b.dataset.resume); $('#desc').value = x.desc; start(x.desc, x.cat); };
$('#who').onchange = () => { user = localStorage.zUser = $('#who').value; $('#desc').value = ''; applyCats(); load(); };
$('#addWho').onclick = async () => { const n = prompt('Team member name'); if (!n) return; await api('/api/users', { method: 'POST', body: { name: n } }); user = localStorage.zUser = n.trim(); await loadConfig(); load(); };
$('#setGoal').onclick = async () => {
  const v = prompt('Daily hours goal (0 to turn off)', profile(user).goal || 5); if (v === null) return;
  await api('/api/profile', { method: 'POST', body: { name: user, goal: v } }); await loadConfig(); load();
};
$('#submitWeek').onclick = async () => {
  const ws = startOfWeek(viewStart), st = weekOf(user, ws).status;
  if (st === 'open' && !confirm('Submit this week for approval? It will be locked until approved or withdrawn.')) return;
  await api('/api/weeks', { method: 'POST', body: { user, start: ws, end: addDays(ws, 7), status: st === 'open' ? 'submitted' : 'open' } });
  load();
};
$('#mode').onchange = () => { mode = $('#mode').value; viewStart = mode === 'day' ? startOfDay(Date.now()) : startOfWeek(viewStart); load(); };
$('#prev').onclick = () => { viewStart = addDays(viewStart, -range().days); load(); };
$('#next').onclick = () => { viewStart = addDays(viewStart, range().days); load(); };
$('#today').onclick = () => { viewStart = mode === 'day' ? startOfDay(Date.now()) : startOfWeek(Date.now()); load(); };
$('#tDetail').onchange = () => { localStorage.zTeamView = $('#tDetail').value; loadTeam(); };
$('#tPrev').onclick = () => { teamWeek = addDays(teamWeek, -7); loadTeam(); };
$('#tNext').onclick = () => { teamWeek = addDays(teamWeek, 7); loadTeam(); };
$('#tToday').onclick = () => { teamWeek = startOfWeek(Date.now()); loadTeam(); };
function showTab(t) {
  for (const k of ['Me', 'Team', 'Help']) { $('#tab' + k).classList.toggle('on', k === t); $('#' + k.toLowerCase() + 'View').hidden = k !== t; }
}
$('#tabMe').onclick = () => { showTab('Me'); loadConfig().then(load); };
$('#tabTeam').onclick = () => { showTab('Team'); loadTeam(); };
$('#tabHelp').onclick = () => { $('#helpMgr').hidden = cfg.role !== 'manager'; showTab('Help'); localStorage.zHelpSeen = '1'; };
$('#mCancel').onclick = closeModal;
$('#mSave').onclick = saveModal;
// ---------- My activities (each person's own list) ----------
function renderCats() {
  const mine = (cfg.allCategories || []).filter(c => c.owner === user), shared = (cfg.allCategories || []).filter(c => !c.owner);
  $('#catsTitle').textContent = cfg.role === 'team' ? 'My activities' : `Activities for ${user}`;
  $('#catsOwn').innerHTML = mine.map(c => `<div class="catrow"><input type="color" data-own-color="${esc(c.name)}" value="${hue(c.color)}"><input type="text" data-own-name="${esc(c.name)}" value="${esc(c.name)}"><button class="del" data-own-remove="${esc(c.name)}" title="Remove">✕</button></div>${c.fee ? `<p class="hint" style="margin:-2px 0 8px 44px">Paid ${money(c.fee.week)} for each week you log time on it, from ${new Date(c.fee.from + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}${c.fee.super ? ', plus super' : ''}.</p>` : ''}`).join('')
    || '<p class="hint" style="margin:4px 0">None yet. Add the kinds of work you do below.</p>';
  const old = (cfg.archivedCategories || []).filter(c => c.owner === user);
  $('#catsOwnOld').innerHTML = old.length ? 'Removed: ' + old.map(c => `${esc(c.name)} <button class="link" data-own-restore="${esc(c.name)}">Restore</button>`).join(' · ') : '';
  $('#catsShared').innerHTML = shared.map(c => `<div class="catrow"><label class="chk"><input type="checkbox" data-shared="${esc(c.name)}" ${hiddenFor(user, c.name) ? '' : 'checked'}><span class="dot" style="background:${hue(c.color)}"></span>${esc(c.name)}</label></div>`).join('')
    || '<p class="hint" style="margin:4px 0">No shared activities.</p>';
}
async function catsChanged() { await loadConfig(); renderCats(); render(); }
$('#chips').addEventListener('click', e => { if (e.target.closest('#editCats')) { renderCats(); $('#catsBack').classList.add('on'); } });
$('#catsDone').onclick = () => $('#catsBack').classList.remove('on');
$('#catsBack').onclick = e => { if (e.target.id === 'catsBack') $('#catsBack').classList.remove('on'); };
$('#ownAdd').onclick = async () => {
  const n = $('#ownName').value.trim(); if (!n) return $('#ownName').focus();
  try { await api('/api/categories', { method: 'POST', body: { name: n, color: $('#ownColor').value, owner: user } }); } catch { return; }
  $('#ownName').value = ''; await catsChanged();
};
$('#ownName').onkeydown = e => { if (e.key === 'Enter') { e.stopPropagation(); $('#ownAdd').click(); } };
$('#catsBack').addEventListener('change', async e => {
  const t = e.target;
  try {
    if (t.dataset.ownColor !== undefined) await api('/api/categories/update', { method: 'POST', body: { from: t.dataset.ownColor, color: t.value } });
    else if (t.dataset.ownName !== undefined) { if (!t.value.trim() || t.value.trim() === t.dataset.ownName) return; await api('/api/categories/update', { method: 'POST', body: { from: t.dataset.ownName, name: t.value } }); }
    else if (t.dataset.shared !== undefined) await api('/api/categories/hide', { method: 'POST', body: { name: t.dataset.shared, person: user, hidden: !t.checked } });
    else return;
  } catch {}
  await catsChanged();
});
$('#catsBack').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.ownName !== undefined) { e.stopPropagation(); e.target.blur(); } });
$('#catsBack').addEventListener('click', async e => {
  const rm = e.target.closest('[data-own-remove]'), rs = e.target.closest('[data-own-restore]');
  if (!rm && !rs) return;
  try {
    if (rm) { if (!confirm(`Remove "${rm.dataset.ownRemove}"?\n\nTime you've already logged keeps its label.`)) return; await api('/api/categories/remove', { method: 'POST', body: { name: rm.dataset.ownRemove } }); }
    else await api('/api/categories/restore', { method: 'POST', body: { name: rs.dataset.ownRestore } });
  } catch { return; }
  await catsChanged();
});
// Record time after the fact: today (last hour) if this week is on screen, otherwise 9–10am on the first day shown.
$('#addPast').onclick = () => {
  const { from, to } = range(), now = Date.now();
  let s, f;
  if (now >= from && now < to) { f = Math.floor(now / SNAP) * SNAP; s = f - H; }
  else { s = from + 9 * H; f = s + H; }
  openModal({ user, desc: $('#desc').value.trim(), cat: $('#cat').value, start: s, end: f });
  $('#mTitle').textContent = 'Add past time';
};
$('#mDel').onclick = async () => { if (!confirm('Delete this entry?')) return; await api('/api/entries?id=' + encodeURIComponent(editing.id), { method: 'DELETE' }); closeModal(); load(); };
$('#back').onclick = e => { if (e.target === $('#back')) closeModal(); };
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeModal(); $('#invoiceBack').classList.remove('on'); $('#catsBack').classList.remove('on'); }
  if (e.key === 'Enter' && $('#back').classList.contains('on') && e.target.tagName !== 'SELECT') saveModal();
  if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && !document.querySelector('.back.on:not([hidden])')) { e.preventDefault(); $('#desc').focus(); }
});

// drag on calendar to add time; click an entry to edit
let drag = null;
$('#grid').addEventListener('pointerdown', e => {
  if (e.button !== 0 || drag) return;
  const ev = e.target.closest('.ev');
  if (ev) { const x = entries.find(y => y.id === ev.dataset.id); if (x) openModal({ ...x }); return; }
  const col = e.target.closest('.col'); if (!col) return;
  const day = +col.dataset.day;
  if (isLocked(user, day)) return;
  e.preventDefault();
  const rect = col.getBoundingClientRect();
  const at = y => day + Math.floor(Math.min(Math.max(y - rect.top, 0), rect.height - 1) / rect.height * D / SNAP) * SNAP;
  const ghost = document.createElement('div'); ghost.className = 'ghost'; col.appendChild(ghost);
  drag = { a: at(e.clientY), b: at(e.clientY) + SNAP };
  const paint = () => { const s = Math.min(drag.a, drag.b), f = Math.max(drag.a, drag.b); ghost.style.top = (s - day) / D * rect.height + 'px'; ghost.style.height = (f - s) / D * rect.height + 'px'; };
  paint();
  try { col.setPointerCapture(e.pointerId); } catch {}
  const move = m => { const t = at(m.clientY); drag.b = t >= drag.a ? t + SNAP : t; paint(); };
  const up = u => {
    col.removeEventListener('pointermove', move); col.removeEventListener('pointerup', up); col.removeEventListener('pointercancel', up);
    let s = Math.min(drag.a, drag.b), f = Math.max(drag.a, drag.b);
    if (f - s <= SNAP) f = s + 2 * SNAP; // a simple click makes a 30-minute entry
    ghost.remove(); drag = null;
    if (u.type === 'pointerup') openModal({ user, desc: '', cat: $('#cat').value, start: s, end: f });
  };
  col.addEventListener('pointermove', move); col.addEventListener('pointerup', up); col.addEventListener('pointercancel', up);
});

setInterval(tick, 1000);
setInterval(() => {
  const busy = drag || editing || (document.activeElement && document.activeElement.matches('#sheet input, #clock, #newDesc'));
  if (!$('#meView').hidden && !busy) load();
}, 30000);
// ---------- pay rises ----------
// A person's pay plan (from their contract) lists each step, its rate and the earliest date it can start.
// The step they're on is worked out from their hourly rate, so raising the rate moves the card on by itself.
function payCard(u, wide) {
  const pr = profile(u), plan = pr.payPlan; if (!plan?.steps?.length) return '';
  const day = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Date(+m[1], m[2] - 1, +m[3]).getTime() : null; };
  const df = (t, y) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(y ? { year: 'numeric' } : {}) });
  const steps = plan.steps, rate = Number(pr.rate) || 0, today = startOfDay(Date.now());
  let at = 0; steps.forEach((s, i) => { if (s.rate != null && s.rate <= rate + 0.005) at = i; });
  const cur = steps[at], next = steps[at + 1];
  let head;
  if (!next) head = `<div class="pc-k">Pay plan</div><div class="pc-t">${esc(cur.title)}</div><div class="pc-r">${money(cur.rate)}/h · top of the plan</div>`;
  else {
    const from = day(next.from), was = day(cur.from) ?? from, left = from == null ? null : Math.round((from - today) / D);
    const pct = next.rate != null && cur.rate ? ` <span class="pc-m">+${(Math.round((next.rate / cur.rate - 1) * 1000) / 10)}%</span>` : '';
    const pay = from == null ? '' : `New pay starts the pay fortnight after, from ${df(addDays(fortnightOf(Math.max(from, today)), 14), true)}.`;
    const span = from != null && was != null && from > was ? Math.min(1, Math.max(0, (today - was) / (from - was))) : 0;
    head = `<div class="pc-k">Next pay rise</div><div class="pc-t">${esc(next.title)}</div>
      <div class="pc-r">${money(cur.rate)} → <b>${next.rate != null ? money(next.rate) + '/h' : esc(next.note || 'By agreement')}</b>${pct}</div>
      <div class="pc-m">${esc(next.note || 'Review')}${from != null ? `, earliest <b>${df(from, true)}</b>` : ''}${left == null ? '' : left > 0 ? ` · in ${left} day${left === 1 ? '' : 's'}` : ' · <b class="pc-due">review due now</b>'}</div>
      ${from != null ? `<div class="pc-bar"><i style="width:${Math.round(span * 100)}%"></i></div><div class="pc-m">${pay}</div>` : ''}`;
  }
  const jul = new Date(new Date(today).getFullYear() + (new Date(today).getMonth() >= 6 ? 1 : 0), 6, 1).getTime();
  const list = steps.map((s, i) => `<div class="pc-s ${i < at ? 'pc-done' : i === at ? 'pc-now' : i === at + 1 ? 'pc-next' : ''}"><span class="pc-d"></span><span class="pc-n">${esc(s.title)}${i === at ? ' <small>now</small>' : ''}</span><span class="pc-w">${day(s.from) != null ? df(day(s.from), true).replace(/^\d+ /, '') : esc(s.note || '')}</span><span class="pc-$">${s.rate != null ? money(s.rate) : '—'}</span></div>`).join('');
  return `<div class="paycard${wide ? ' wide' : ''}">${wide ? `<div class="pc-who">${esc(u)}</div>` : ''}<div class="pc-main">${head}</div><div class="pc-list">${list}
    <div class="pc-foot">Dates are the earliest each step can start. Each one depends on the review: ${esc(plan.measures || 'speed, initiative, accuracy and student feedback')}. Market review every July (next ${df(jul, true).replace(/^\d+ /, '')}), and a rate never goes down.</div></div></div>`;
}

// ---------- invoices ----------
let inv = null;
// Pay fortnights run in fixed two-week blocks counted from the payStart setting (a Monday).
function fortnightOf(t) {
  const m = String(cfg.settings.payStart || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const anchor = startOfWeek(m ? new Date(+m[1], m[2] - 1, +m[3]).getTime() : Date.UTC(2026, 10, 23));
  const weeksSince = Math.floor(Math.round((startOfWeek(t) - anchor) / D) / 7);
  return addDays(anchor, 14 * Math.floor(weeksSince / 2));
}
async function openInvoice() {
  const fs = fortnightOf(viewStart);
  inv = await api(`/api/invoice?user=${encodeURIComponent(user)}&start=${fs}&start2=${addDays(fs, 7)}`);
  const d = inv.details || {};
  if (!d.legalName) d.legalName = inv.user;
  document.querySelectorAll('#invForm [data-d]').forEach(i => { if (i.type === 'checkbox') i.checked = !!d[i.dataset.d]; else i.value = d[i.dataset.d] || ''; });
  $('#invCode').value = ''; $('#invBankErr').textContent = '';
  $('#invBankWhy').textContent = cfg.role === 'manager' ? `To save changes to ${inv.user}'s details, type the 6 digit code from your phone, or a backup code.` : 'To save new bank or super details, type your sign-in code.';
  $('#invCode').autocomplete = cfg.role === 'manager' ? 'one-time-code' : 'current-password'; $('#invCode').type = cfg.role === 'manager' ? 'text' : 'password';
  const note = inv.bank || [];
  $('#invBankNote').hidden = !note.length; $('#invBankNote').innerHTML = `<b>Bank details changed since the last invoice</b><br>${note.map(esc).join('<br>')}<br>Call ${esc(inv.user)} and check before you pay.`;
  renderInvoice(); showSent();
  $('#invoiceBack').classList.add('on');
}
// The details typed into the form (the server checks them again when the invoice is submitted).
function formDetails() {
  const d = {};
  document.querySelectorAll('#invForm [data-d]').forEach(i => { d[i.dataset.d] = i.type === 'checkbox' ? i.checked : i.value.trim(); });
  return d;
}
function validAbn(abn) {
  const d = String(abn).replace(/\D/g, ''), w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  return d.length === 11 && [...d].reduce((s, c, i) => s + (+c - (i ? 0 : 1)) * w[i], 0) % 89 === 0;
}
const showAbn = a => String(a || '').replace(/\D/g, '').replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4');
function missing(d) {
  const digits = v => String(v || '').replace(/\D/g, ''), out = [];
  if (!d.legalName) out.push('your full legal name');
  if (!validAbn(d.abn)) out.push(digits(d.abn) ? 'a valid ABN (11 digits)' : 'your ABN');
  if (!d.accountName) out.push('the bank account name');
  if (digits(d.bsb).length !== 6) out.push('a 6-digit BSB');
  if (digits(d.account).length < 5 || digits(d.account).length > 10) out.push('the bank account number');
  return out;
}
const longDate = t => new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(t);
// Bank and super details only save with a code. Everything else saves as you go.
const BANK = ['accountName', 'bsb', 'account', 'superFund'], tidyBank = (k, v) => k === 'bsb' || k === 'account' ? String(v || '').replace(/\D/g, '') : String(v || '').trim().slice(0, 300);
const bankEdited = () => { const d = formDetails(), was = inv.details || {}; return BANK.some(k => tidyBank(k, d[k]) !== tidyBank(k, was[k])); };
const anyEdited = () => { const d = formDetails(), was = inv.details || {}; return bankEdited() || !!d.gst !== !!was.gst || (d.abn || '').replace(/\D/g, '') !== (was.abn || '') || d.legalName !== (was.legalName || '') || d.address !== (was.address || ''); };
function renderInvoice() {
  $('#invBank').hidden = !(cfg.role === 'manager' ? anyEdited() : bankEdited());
  const c = inv.calc, d = formDetails(), to = inv.settings, cur = to.currency, gst = d.gst, nm = d.legalName || inv.user;
  const bsb = String(d.bsb || '').replace(/\D/g, '').replace(/^(\d{3})(\d{3})$/, '$1-$2'), miss = missing(d);
  $('#invMissing').textContent = cfg.role === 'manager' || !miss.length ? '' : `Still needed: ${miss.join(', ')}.`;
  let last = '';
  $('#invoice').innerHTML = `
    <div class="inv-head"><div><h1>${gst ? 'TAX INVOICE' : 'INVOICE'}</h1><div class="muted">${esc(c.number)}${inv.sentAt ? '' : ' (draft)'}</div></div>
      <div style="text-align:right"><div><b>Invoice date:</b> ${longDate(c.issued)}</div><div><b>Due date:</b> ${longDate(c.due)}</div><div><b>Period:</b> ${longDate(c.from)} – ${longDate(c.to)}</div></div></div>
    <div class="inv-parties">
      <div><b>From</b>${esc(nm)}\nABN ${validAbn(d.abn) ? showAbn(d.abn) : '<span style="color:var(--ac)">not added yet</span>'}${d.address ? '\n' + esc(d.address) : ''}${inv.staffEmail ? '\n' + esc(inv.staffEmail) : ''}</div>
      <div><b>Bill to</b>${esc(to.invoiceToName || '')}${to.invoiceToAbn ? '\nABN ' + showAbn(to.invoiceToAbn) : ''}${to.invoiceToEmail ? '\n' + esc(to.invoiceToEmail) : ''}</div>
    </div>
    <table class="lines"><tr><th>Date</th><th style="text-align:left">Work done</th><th>Hours</th><th>Amount</th></tr>
      ${c.lines.map(l => { const day = l.day !== last ? l.day : ''; last = l.day; return `<tr><td>${esc(day)}</td><td><b>${esc(l.desc || l.cat)}</b><small>${l.desc ? esc(l.cat) + ' · ' : ''}${esc(l.time)}</small></td><td>${l.hours.toFixed(2)}</td><td>${money(l.amount)}</td></tr>`; }).join('') || (c.weekly.length ? '' : '<tr><td colspan="4" class="hint">No time in this fortnight.</td></tr>')}
      ${c.weekly.map(g => `<tr><td colspan="3" style="background:var(--bg);font-weight:700">${esc(g.cat)}, week of ${esc(g.week)} <span class="hint" style="font-weight:400">(weekly fee)</span></td><td style="background:var(--bg);font-weight:700">${money(g.amount)}</td></tr>` + g.lines.map(l => `<tr><td>${esc(l.day)}</td><td><b>${esc(l.desc || l.cat)}</b><small>${esc(l.time)}</small></td><td>${l.hours.toFixed(2)}</td><td class="hint">included</td></tr>`).join('')).join('')}
    </table>
    <div class="inv-sum">
      <div><span>Total hours</span><span>${c.hours.toFixed(2)}</span></div>
      ${c.weekly.length ? `<div><span>Hourly work (${c.hourlyHours.toFixed(2)} h × ${money(c.rate)})</span><span>${money(c.services)}</span></div><div><span>Weekly fees</span><span>${money(c.feeTotal)}</span></div>` : `<div><span>Rate per hour</span><span>${money(c.rate)}</span></div>`}
      <div class="grand"><span>Total payable</span><span>${money(c.fees)}</span></div>
    </div>
    <p class="inv-note">${gst ? `Total includes GST of ${money(Math.round(c.fees / 11 * 100) / 100)}.` : `No GST has been charged. ${esc(nm)} is not registered for GST.`}</p>
    <div class="inv-box"><b>Superannuation (${esc(c.superPct)}%): ${money(c.sup)}</b><br>Paid separately by ${esc(to.invoiceToName || 'the business')} directly to ${esc(nm)}'s super fund. It is not part of the total payable on this invoice.${d.superFund ? `<br>Fund: ${esc(d.superFund)}` : ''}</div>
    <div class="inv-pay"><b>Payment</b>Please pay by ${longDate(c.due)} (${c.payDays} days) to:<br>Account name: ${esc(d.accountName || '—')}<br>BSB: ${esc(bsb || '—')} · Account: ${esc(d.account || '—')}<br>Reference: ${esc(c.number)}</div>
    ${inv.rate ? '' : '<p style="color:var(--ac)">No hourly rate is set for you yet. Ask your manager to add it, then reopen this invoice.</p>'}`;
}
function showSent() {
  const mgr = cfg.role === 'manager';
  $('#invSend').hidden = $('#invSteps').hidden = mgr;
  $('#invSend').textContent = inv.sentAt ? '✉ Submit again' : '✉ Submit invoice'; $('#invSend').className = inv.sentAt ? '' : 'red';
  $('#invStatus').hidden = !inv.sentAt;
  if (inv.sentAt) $('#invStatus').textContent = `Invoice submitted ${new Date(inv.sentAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} ✓`;
}
// As you go: whatever is typed in the bank boxes waits, and the saved details stay as they are.
const saveDetails = () => { const d = formDetails(), was = inv.details || {}; BANK.forEach(k => { d[k] = was[k] || ''; }); return api('/api/profile', { method: 'POST', body: { name: inv.user, details: d } }); };
async function saveBank() {
  const at = inv, d = formDetails(), typed = $('#invCode').value.trim(), er = $('#invBankErr'), b = $('#invBankSave');
  er.textContent = '';
  if (!typed) { er.textContent = 'Type your code first.'; $('#invCode').focus(); return false; }
  b.disabled = true;
  try {
    await post('/api/profile', { name: at.user, details: d, ...(cfg.role === 'manager' ? { otp: typed } : { code: typed }) });
    at.details = { ...at.details, ...d, bsb: tidyBank('bsb', d.bsb), account: tidyBank('account', d.account), abn: d.abn.replace(/\D/g, '') };
    $('#invCode').value = '';
    if (inv) { renderInvoice(); $('#invStatus').hidden = false; $('#invStatus').textContent = 'Details saved ✓'; }
    return true;
  } catch (x) { if (x.status === 401) showLogin(); er.textContent = x.message; $('#invCode').select(); return false; }
  finally { b.disabled = false; }
}
async function submitInvoice() {
  const d = formDetails(), btn = $('#invSend'), miss = missing(d);
  if (miss.length) { renderInvoice(); alert(`Before you submit, add ${miss.join(', ')}.`); return $('#invForm input').focus(); }
  if (bankEdited()) {
    if (!$('#invCode').value.trim()) { $('#invBankErr').textContent = 'Type your sign-in code to save these details, then submit.'; $('#invCode').focus(); return; }
    if (!await saveBank()) return;
  }
  if (inv.sentAt && !confirm('You have already submitted this invoice. Send it again?')) return;
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    await saveDetails();
    const r = await api('/api/invoice', { method: 'POST', body: { user: inv.user, start: inv.start, start2: inv.weeks[1] } });
    if (inv) { inv.sentAt = r.sentAt; inv.calc.number = r.number; renderInvoice(); }
  } catch {} finally { btn.disabled = false; if (inv) showSent(); }
}
$('#invoiceBtn').onclick = openInvoice;
$('#invClose').onclick = () => { $('#invoiceBack').classList.remove('on'); inv = null; };
$('#invPdf').onclick = () => { const t = document.title; document.title = inv.calc.number; window.print(); document.title = t; };
$('#invSend').onclick = submitInvoice;
$('#invBankSave').onclick = saveBank;
$('#invCode').onkeydown = e => { if (e.key === 'Enter') saveBank(); };
$('#invForm').addEventListener('input', () => inv && renderInvoice());
$('#invForm').addEventListener('change', e => { if (inv && cfg.role !== 'manager' && e.target.dataset.d && !BANK.includes(e.target.dataset.d)) saveDetails().catch(() => {}); });
const saveInvTo = () => api('/api/settings', { method: 'POST', body: { invoiceToName: $('#tInvName').value, invoiceToAbn: $('#tInvAbn').value, invoiceToEmail: $('#tInvEmail').value, payDays: $('#tPayDays').value } }).then(loadConfig).catch(() => loadTeam());
for (const id of ['#tInvName', '#tInvAbn', '#tInvEmail', '#tPayDays']) $(id).onchange = saveInvTo;
$('#tPayStart').onchange = () => { const v = $('#tPayStart').value; if (!v) return; const d = new Date(v + 'T00:00'); const mon = dateStr(startOfWeek(d.getTime()));
  if (mon !== v) { $('#tPayStart').value = mon; alert('Pay fortnights start on a Monday, so this was moved to ' + mon + '.'); }
  api('/api/settings', { method: 'POST', body: { payStart: mon } }).then(loadConfig); };

for (const [id, key] of [['#tNotifyLogged', 'notifyLogged'], ['#tNotifySubmit', 'notifySubmit'], ['#tNotifyStaff', 'notifyStaff']])
  $(id).onchange = () => api('/api/settings', { method: 'POST', body: { [key]: $(id).value } }).then(loadConfig);
$('#tNotifyTest').onclick = async () => {
  const b = $('#tNotifyTest'); b.disabled = true;
  try { const r = await api('/api/notify-test', { method: 'POST', body: {} }); alert(`Test email sent to ${r.to}.`); } catch {} finally { b.disabled = false; }
};
$('#tPending').onclick = async e => {
  const mail = e.target.closest('[data-mailpending]');
  if (mail) { mail.disabled = true; try { const r = await api('/api/notify-pending', { method: 'POST', body: {} }); alert(r.waiting ? 'Queued. They will be emailed shortly.' : `Sent ${r.weeks} email${r.weeks === 1 ? '' : 's'} to ${cfg.settings.invoiceToEmail}.`); } catch {} mail.disabled = false; return; }
  const b = e.target.closest('[data-goweek]'); if (b) { teamWeek = +b.dataset.goweek; await loadTeam(); showApprove(b.dataset.u); } };
// Scroll to someone's Approve button and make it stand out for a moment.
function showApprove(u) {
  const btn = [...document.querySelectorAll('#pTable [data-wk="approved"]')].find(x => !u || x.dataset.u === u) || document.querySelector('#pTable');
  const row = btn.closest('tr') || btn; row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.add('flash'); setTimeout(() => row.classList.remove('flash'), 2400);
}

$('#helpStart').onclick = () => $('#tabMe').click();

async function boot() {
  await loadConfig();
  $('#mode').value = mode;
  const mgr = cfg.role === 'manager';
  $('#tabTeam').hidden = !mgr;
  $('#roleBadge').textContent = mgr ? 'Manager' : 'Staff';
  if (!mgr && !$('#teamView').hidden) $('#tabMe').click();
  $('#helpMgr').hidden = !mgr;
  await load();
  $('#scroll').scrollTop = 7 * 48;
  const linked = await followLink();
  if (mgr && (await api('/api/signin')).unseen) { showTab('Team'); await loadTeam(); $('#sigCodes').scrollIntoView({ block: 'center' }); } // backup codes were never saved
  else if (!linked && !localStorage.zHelpSeen) $('#tabHelp').click();
}
// Buttons in emails link to #approve=, #week= or #invoice= followed by a Monday's date.
async function followLink() {
  const go = location.hash.match(/^#(approve|week|invoice)=(\d{4})-(\d{2})-(\d{2})$/);
  if (!go || !cfg.role) return false;
  history.replaceState(null, '', location.pathname);
  const monday = startOfWeek(new Date(+go[2], go[3] - 1, +go[4]).getTime());
  if (go[1] === 'approve') { if (cfg.role !== 'manager') return false; teamWeek = monday; showTab('Team'); await loadTeam(); showApprove(); return true; }
  mode = 'week'; $('#mode').value = 'week'; viewStart = monday; showTab('Me'); await load();
  if (go[1] === 'invoice') openInvoice().catch(() => {});
  return true;
}
window.addEventListener('hashchange', followLink); // the app was already open when the link was clicked
$('#loginForm').onsubmit = signIn;
$('#spareLink').onclick = () => step2($('#code').value, true);
$('#signOut').onclick = async () => { await fetch('/api/logout', { method: 'POST' }); location.reload(); };
boot();
