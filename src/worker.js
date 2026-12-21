// ZION Time — Cloudflare Worker API backed by D1.
// Static files (public/) are served by Workers Assets; this handles /api/*.

import { settingsOf, queued, flush, testEmail, notifyLogged, weekEmail, sendInvoice, staffWeekEmail, fortnightFor, invoiceCalc, parseDetails, missingDetails, validAbn } from './mail.js';

const SETTINGS = { currency: 'AUD' };
const TIME_ZONE = 'Australia/Sydney'; // the manager's time zone, for the 6pm daily summary
const COOKIE = 'zt_session', SESSION_DAYS = 30;

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const fail = (status, error) => json({ error }, status);
const enc = new TextEncoder();

// ---------- sessions: role.expiry.signature in an HttpOnly cookie ----------
// The signing key includes both passcodes, so changing a passcode signs everyone out.
async function hmac(env, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET + '|' + env.TEAM_CODE + '|' + env.MANAGER_CODE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
}
function same(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
// Session subject is 'manager', or 's~<tag>' for a staff member, where tag is the start of their passcode hash.
// Giving someone a new code changes the tag, which signs out their old sessions.
async function roleOf(req, env) {
  const m = (req.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const [who, exp, sig] = m[1].split('.');
  if (!who || !exp || !sig || Number(exp) < Date.now()) return null;
  if (!same(sig, await hmac(env, `${who}.${exp}`))) return null;
  if (who === 'manager') return { role: 'manager', me: null };
  const tag = who.startsWith('s~') ? who.slice(2) : '';
  if (tag.length !== 16) return null;
  const r = await env.DB.prepare('SELECT name FROM people WHERE substr(passcode_hash, 1, 16) = ? AND archived = 0').bind(tag).first();
  return r ? { role: 'team', me: r.name } : null;
}
// Personal passcodes: stored only as a salted SHA-256 hash.
async function codeHash(env, code) {
  const norm = String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const d = await crypto.subtle.digest('SHA-256', enc.encode(env.SESSION_SECRET + '|staff-code|' + norm));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function newCode() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(12));
  const c = [...b].map(x => abc[x % abc.length]).join('');
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}
async function sessionCookie(env, role) {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  return `${COOKIE}=${role}.${exp}.${await hmac(env, `${role}.${exp}`)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

// ---------- data helpers ----------
const toEntry = r => ({ id: r.id, user: r.person, desc: r.description, cat: r.category, start: r.start_ms, end: r.end_ms });
function clean(e) {
  const start = Number(e.start), end = e.end == null ? null : Number(e.end);
  if (!e.user || !Number.isFinite(start) || (end !== null && (!Number.isFinite(end) || end < start))) return null;
  return { id: e.id ? String(e.id).slice(0, 64) : crypto.randomUUID(), user: String(e.user).slice(0, 80), desc: String(e.desc || '').slice(0, 300), cat: String(e.cat || '').slice(0, 80), start, end };
}
// A submitted or approved week can't be changed until it is withdrawn or reopened.
const lockedWeek = (env, user, t) =>
  env.DB.prepare(`SELECT status FROM weeks WHERE person = ? AND status != 'open' AND ? >= start_ms AND ? < end_ms`).bind(user, t, t).first();
const LOCKED = w => fail(423, `This week is ${w.status} and locked. ${w.status === 'submitted' ? 'Withdraw it' : 'Ask a manager to reopen it'} to make changes.`);
const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 80);
const knownPerson = async (env, name) => !!(await env.DB.prepare('SELECT 1 FROM people WHERE name = ?').bind(name).first());

// Weeks are stored by their owner's local Monday midnight. Someone in another time zone asks for the same week with a
// slightly different start, so match the closest one (weeks are 7 days apart; time zones differ by about a day at most).
const weekNear = (env, person, start) => env.DB.prepare('SELECT * FROM weeks WHERE person = ? AND ABS(start_ms - ?) < 129600000 ORDER BY ABS(start_ms - ?) LIMIT 1').bind(person, start, start).first();

async function loadInvoice(env, user, starts) {
  // Invoices cover a pay fortnight (two weeks). Each week must be approved, or be finished with no time in it,
  // and at least one week must be approved.
  const gap = starts[1] - starts[0];
  if (!starts.every(Number.isFinite) || gap < 6.9 * 864e5 || gap > 7.1 * 864e5) return { error: fail(400, 'Invalid fortnight.') };
  const now = Date.now(), weeks = [];
  for (let i = 0; i < 2; i++) {
    const w = await weekNear(env, user, starts[i]);
    if (w) starts[i] = w.start_ms;
    const end = w?.end_ms || (i === 0 ? starts[1] : starts[1] + 7 * 864e5);
    const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM entries WHERE person = ? AND start_ms >= ? AND start_ms < ?').bind(user, starts[i], end).first()).n;
    weeks.push({ start: starts[i], end, status: w?.status || 'open', at: w?.at || 0, n });
  }
  const ready = weeks.every(w => w.status === 'approved' || (w.n === 0 && now >= w.end)) && weeks.some(w => w.status === 'approved');
  if (!ready) {
    const which = weeks.find(w => w.status !== 'approved' && !(w.n === 0 && now >= w.end));
    return { error: fail(403, which && which.n === 0
      ? 'Your invoice covers the whole fortnight, so it will be ready once the fortnight ends (or once both weeks are approved).'
      : 'Your invoice covers the whole fortnight, so it will be ready once both weeks are approved.') };
  }
  const from = weeks[0].start, to = weeks[1].end;
  const [person, rows, sets, fees] = await env.DB.batch([
    env.DB.prepare('SELECT name, rate, super, invoice_details FROM people WHERE name = ?').bind(user),
    env.DB.prepare('SELECT * FROM entries WHERE person = ? AND start_ms >= ? AND start_ms < ? AND end_ms IS NOT NULL ORDER BY start_ms').bind(user, from, to),
    env.DB.prepare('SELECT key, value FROM settings'),
    env.DB.prepare('SELECT name, fee_week, fee_from, fee_super FROM categories WHERE fee_week > 0'),
  ]);
  const p0 = person.results[0] || {}, settings = { ...SETTINGS };
  sets.results.forEach(r => { settings[r.key] = r.value; });
  return {
    user, weeks: starts, start: from, end: to, approvedAt: Math.max(...weeks.map(w => w.at)),
    rate: p0.rate || 0, super: p0.super || 0, details: p0.invoice_details || '',
    entries: rows.results.map(toEntry), settings,
    fees: Object.fromEntries(fees.results.map(f => [f.name, { week: f.fee_week, from: f.fee_from || '', super: !!f.fee_super }])),
  };
}

async function api(req, env, url, ctx) {
  const p = url.pathname, method = req.method;

  if (p === '/api/login' && method === 'POST') {
    const { code } = await req.json().catch(() => ({}));
    if (same(code, env.MANAGER_CODE)) return json({ role: 'manager' }, 200, { 'Set-Cookie': await sessionCookie(env, 'manager') });
    const h = await codeHash(env, code);
    const person = code && await env.DB.prepare('SELECT name FROM people WHERE passcode_hash = ? AND archived = 0').bind(h).first();
    if (!person) { await new Promise(r => setTimeout(r, 800)); return fail(401, 'That passcode is not right.'); }
    return json({ role: 'team' }, 200, { 'Set-Cookie': await sessionCookie(env, 's~' + h.slice(0, 16)) });
  }
  if (p === '/api/logout' && method === 'POST')
    return json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });

  const session = await roleOf(req, env);
  if (!session) return fail(401, 'Please sign in.');
  const { role, me } = session, manager = role === 'manager';
  const own = u => manager || u === me; // staff can only see and change their own time
  const body = method === 'POST' ? await req.json().catch(() => null) : null;
  if (method === 'POST' && !body) return fail(400, 'Invalid request.');

  if (p === '/api/config' && method === 'GET') {
    const [ppl, cats, sets, hid] = await env.DB.batch([
      env.DB.prepare('SELECT name, rate, super, goal, archived, email, passcode_hash IS NOT NULL AS has_code FROM people ORDER BY rowid'),
      manager ? env.DB.prepare('SELECT name, color, archived, owner, fee_week, fee_from, fee_super FROM categories ORDER BY sort, rowid')
        : env.DB.prepare('SELECT name, color, archived, owner, fee_week, fee_from, fee_super FROM categories WHERE owner IS NULL OR owner = ? ORDER BY sort, rowid').bind(me),
      env.DB.prepare('SELECT key, value FROM settings'),
      manager ? env.DB.prepare('SELECT person, name FROM hidden_categories') : env.DB.prepare('SELECT person, name FROM hidden_categories WHERE person = ?').bind(me),
    ]);
    const settings = { ...SETTINGS };
    sets.results.forEach(r => { settings[r.key] = r.value; });
    const profiles = {};
    const people = manager ? ppl.results : ppl.results.filter(r => r.name === me);
    people.forEach(r => { profiles[r.name] = { goal: r.goal ?? undefined, ...(manager ? { rate: r.rate ?? undefined, super: r.super ?? undefined, hasCode: !!r.has_code, email: r.email || '' } : {}) }; });
    const pick = (rows, archived) => rows.filter(r => !!r.archived === archived);
    return json({
      role, me, profiles, settings,
      users: pick(people, false).map(r => r.name),
      archivedUsers: manager ? pick(ppl.results, true).map(r => r.name) : [],
      // owner null = everyone's activity; otherwise it belongs to that person. hidden = shared ones a person has hidden.
      categories: pick(cats.results, false).map(({ name, color, owner, fee_week, fee_from, fee_super }) => ({ name, color, owner, ...(fee_week ? { fee: { week: fee_week, from: fee_from || '', super: !!fee_super } } : {}) })),
      archivedCategories: pick(cats.results, true).map(({ name, color, owner, fee_week, fee_from, fee_super }) => ({ name, color, owner, ...(fee_week ? { fee: { week: fee_week, from: fee_from || '', super: !!fee_super } } : {}) })), // still colour old entries
      hidden: hid.results.map(r => [r.person, r.name]),
    });
  }

  if (p === '/api/users' && method === 'POST') {
    if (!manager) return fail(403, 'Only a manager can add people.');
    const n = cleanName(body.name);
    if (!n) return fail(400, 'Name required.');
    await env.DB.prepare('INSERT INTO people (name) VALUES (?) ON CONFLICT (name) DO UPDATE SET archived = 0').bind(n).run();
    return json({ ok: true });
  }

  // ----- managing people (manager only) -----
  if (p.startsWith('/api/people/') && !manager) return fail(403, 'Only a manager can change the team list.');
  if (p === '/api/people/rename' && method === 'POST') {
    const from = String(body.from || ''), to = cleanName(body.to);
    if (!to) return fail(400, 'Name required.');
    if (!(await knownPerson(env, from))) return fail(404, 'Unknown person.');
    if (from === to) return json({ ok: true });
    if (await knownPerson(env, to)) return fail(409, `There is already someone called "${to}".`);
    // Their time, submitted weeks and settings all move to the new name.
    await env.DB.batch([
      env.DB.prepare('UPDATE people SET name = ? WHERE name = ?').bind(to, from),
      env.DB.prepare('UPDATE entries SET person = ? WHERE person = ?').bind(to, from),
      env.DB.prepare('UPDATE weeks SET person = ? WHERE person = ?').bind(to, from),
      env.DB.prepare('UPDATE categories SET owner = ? WHERE owner = ?').bind(to, from),
      env.DB.prepare('UPDATE invoices SET person = ? WHERE person = ?').bind(to, from),
      env.DB.prepare('UPDATE hidden_categories SET person = ? WHERE person = ?').bind(to, from),
    ]);
    return json({ ok: true });
  }
  if (p === '/api/people/remove' && method === 'POST') {
    if (!(await knownPerson(env, body.name))) return fail(404, 'Unknown person.');
    const used = await env.DB.prepare('SELECT 1 FROM entries WHERE person = ? LIMIT 1').bind(body.name).first();
    if (used) { // keep their history in reports; just hide them from the list
      await env.DB.batch([
        env.DB.prepare('UPDATE people SET archived = 1 WHERE name = ?').bind(body.name),
        env.DB.prepare('UPDATE entries SET end_ms = ? WHERE person = ? AND end_ms IS NULL').bind(Date.now(), body.name),
      ]);
      return json({ result: 'archived' });
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM people WHERE name = ?').bind(body.name),
      env.DB.prepare('DELETE FROM weeks WHERE person = ?').bind(body.name),
      env.DB.prepare('DELETE FROM categories WHERE owner = ?').bind(body.name),
      env.DB.prepare('DELETE FROM hidden_categories WHERE person = ?').bind(body.name),
    ]);
    return json({ result: 'deleted' });
  }
  if (p === '/api/people/code' && method === 'POST') {
    // Make (or replace) someone's personal passcode. It's shown once; only the hash is kept.
    if (!(await knownPerson(env, body.name))) return fail(404, 'Unknown person.');
    const code = newCode();
    await env.DB.prepare('UPDATE people SET passcode_hash = ? WHERE name = ?').bind(await codeHash(env, code), body.name).run();
    return json({ code });
  }
  if (p === '/api/people/restore' && method === 'POST') {
    await env.DB.prepare('UPDATE people SET archived = 0 WHERE name = ?').bind(String(body.name || '')).run();
    return json({ ok: true });
  }

  // ----- activities -----
  // Shared activities (owner NULL) are for everyone and only a manager changes them. Each person can also have their
  // own activities, which they (or a manager) add, rename, recolour and remove, and they can hide shared ones.
  const color = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c : '#64748b';
  const catRow = n => env.DB.prepare('SELECT name, owner, archived FROM categories WHERE name = ?').bind(n).first();
  const canEdit = c => manager || (c.owner && c.owner === me);
  const TAKEN = n => fail(409, `There is already an activity called "${n}". Pick a slightly different name.`);
  if (p === '/api/categories' && method === 'POST') {
    const n = cleanName(body.name);
    if (!n) return fail(400, 'Activity name required.');
    let owner = manager ? (body.owner ? String(body.owner) : null) : me;
    if (owner && !(await knownPerson(env, owner))) return fail(400, 'Unknown person.');
    const cur = await catRow(n);
    if (cur && !(cur.archived && canEdit(cur) && cur.owner === owner)) return TAKEN(n);
    await env.DB.prepare(`INSERT INTO categories (name, color, sort, owner) VALUES (?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM categories), ?)
      ON CONFLICT (name) DO UPDATE SET archived = 0, color = excluded.color`).bind(n, color(body.color), owner).run();
    return json({ ok: true });
  }
  if (p === '/api/categories/update' && method === 'POST') {
    const from = String(body.from || ''), to = cleanName(body.name ?? from);
    if (!to) return fail(400, 'Activity name required.');
    const cur = await catRow(from);
    if (!cur) return fail(404, 'Unknown activity.');
    if (!canEdit(cur)) return fail(403, cur.owner ? "You can only change your own activities." : 'Only a manager can change shared activities.');
    if (to !== from && (await catRow(to))) return TAKEN(to);
    let owner = cur.owner;
    if (body.owner !== undefined) {
      if (!manager) return fail(403, 'Only a manager can change who an activity is for.');
      owner = body.owner ? String(body.owner) : null;
      if (owner && !(await knownPerson(env, owner))) return fail(400, 'Unknown person.');
    }
    // A weekly fee instead of the hourly rate (manager only). An empty amount goes back to hourly.
    let fee = [];
    if (body.fee !== undefined) {
      if (!manager) return fail(403, 'Only a manager can set pay for an activity.');
      const amt = Number(body.fee?.week), from = String(body.fee?.from || '');
      if (body.fee?.week === '' || body.fee?.week == null || amt === 0) fee = [env.DB.prepare('UPDATE categories SET fee_week = NULL, fee_from = NULL WHERE name = ?').bind(cur.name)];
      else {
        if (!(amt > 0 && amt < 100000)) return fail(400, 'Enter the weekly amount in dollars, for example 92.99.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || new Date(from + 'T00:00:00Z').getUTCDay() !== 1) return fail(400, 'Pick the Monday the weekly fee starts from.');
        fee = [env.DB.prepare('UPDATE categories SET fee_week = ?, fee_from = ?, fee_super = ? WHERE name = ?').bind(Math.round(amt * 100) / 100, from, body.fee?.super === false ? 0 : 1, cur.name)];
      }
    }
    // Renaming relabels past time too (including locked weeks — only the label changes).
    await env.DB.batch([
      ...fee,
      env.DB.prepare('UPDATE categories SET name = ?, color = COALESCE(?, color), owner = ? WHERE name = ?').bind(to, body.color ? color(body.color) : null, owner, from),
      env.DB.prepare('UPDATE entries SET category = ? WHERE category = ?').bind(to, from),
      env.DB.prepare('UPDATE hidden_categories SET name = ? WHERE name = ?').bind(to, from),
      ...(owner ? [env.DB.prepare('DELETE FROM hidden_categories WHERE name = ?').bind(to)] : []),
    ]);
    return json({ ok: true });
  }
  if (p === '/api/categories/remove' && method === 'POST') {
    const n = String(body.name || ''), cur = await catRow(n);
    if (!cur) return fail(404, 'Unknown activity.');
    if (!canEdit(cur)) return fail(403, 'Only a manager can remove shared activities. You can hide it from your list instead.');
    const used = await env.DB.prepare('SELECT 1 FROM entries WHERE category = ? LIMIT 1').bind(n).first();
    await env.DB.batch([
      env.DB.prepare(used ? 'UPDATE categories SET archived = 1 WHERE name = ?' : 'DELETE FROM categories WHERE name = ?').bind(n),
      ...(used ? [] : [env.DB.prepare('DELETE FROM hidden_categories WHERE name = ?').bind(n)]),
    ]);
    return json({ result: used ? 'archived' : 'deleted' });
  }
  if (p === '/api/categories/restore' && method === 'POST') {
    const cur = await catRow(String(body.name || ''));
    if (!cur || !canEdit(cur)) return fail(403, 'You can only restore your own activities.');
    await env.DB.prepare('UPDATE categories SET archived = 0 WHERE name = ?').bind(cur.name).run();
    return json({ ok: true });
  }
  if (p === '/api/categories/hide' && method === 'POST') {
    // Hide or show a shared activity in one person's list.
    const person = manager ? String(body.person || '') : me, cur = await catRow(String(body.name || ''));
    if (!(await knownPerson(env, person))) return fail(400, 'Unknown person.');
    if (!cur || cur.owner) return fail(400, 'Only shared activities can be hidden.');
    await env.DB.prepare(body.hidden ? 'INSERT OR IGNORE INTO hidden_categories (person, name) VALUES (?, ?)' : 'DELETE FROM hidden_categories WHERE person = ? AND name = ?').bind(person, cur.name).run();
    return json({ ok: true });
  }

  if (p === '/api/profile' && method === 'POST') {
    if (!(await knownPerson(env, body.name))) return fail(400, 'Unknown person.');
    if (!own(body.name)) return fail(403, 'You can only change your own details.');
    if (body.rate !== undefined) {
      if (!manager) return fail(403, 'Only a manager can set pay rates.');
      await env.DB.prepare('UPDATE people SET rate = ? WHERE name = ?').bind(Math.max(0, Number(body.rate) || 0), body.name).run();
    }
    if (body.super !== undefined) {
      if (!manager) return fail(403, 'Only a manager can set super.');
      await env.DB.prepare('UPDATE people SET super = ? WHERE name = ?').bind(Math.min(100, Math.max(0, Number(body.super) || 0)), body.name).run();
    }
    if (body.email !== undefined) {
      if (!manager) return fail(403, 'Only a manager can change email addresses.');
      const email = String(body.email).trim().toLowerCase();
      if (email && !/^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/.test(email)) return fail(400, 'That email address does not look right.');
      await env.DB.prepare('UPDATE people SET email = ? WHERE name = ?').bind(email || null, body.name).run();
    }
    if (body.details !== undefined)
      await env.DB.prepare('UPDATE people SET invoice_details = ? WHERE name = ?').bind(JSON.stringify(parseDetails(typeof body.details === 'string' ? body.details : JSON.stringify(body.details))), body.name).run();
    if (body.goal !== undefined)
      await env.DB.prepare('UPDATE people SET goal = ? WHERE name = ?').bind(Math.min(24, Math.max(0, Number(body.goal) || 0)), body.name).run();
    return json({ ok: true });
  }

  // ----- invoices -----
  if (p === '/api/settings' && method === 'POST') {
    if (!manager) return fail(403, 'Only a manager can change settings.');
    const allowed = { invoiceToName: 120, invoiceToEmail: 200, invoiceToAbn: 20, payDays: 3, payStart: 10, notifyLogged: 5, notifySubmit: 3, notifyStaff: 3 };
    if (body.invoiceToAbn && !validAbn(body.invoiceToAbn)) return fail(400, "That ABN doesn't look right. It should be 11 digits.");
    if ('payDays' in body && !(Number(body.payDays) >= 1 && Number(body.payDays) <= 60)) return fail(400, 'Payment terms should be between 1 and 60 days.');
    if ('notifyLogged' in body && !['each', 'daily', 'off'].includes(body.notifyLogged)) return fail(400, 'Unknown notification choice.');
    if ('payStart' in body && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.payStart))) return fail(400, 'Pick a valid date for the pay fortnight.');
    const stmts = Object.entries(body).filter(([k]) => allowed[k]).map(([k, v]) =>
      env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(k, String(v).trim().slice(0, allowed[k])));
    if (stmts.length) await env.DB.batch(stmts);
    return json({ ok: true });
  }
  if (p === '/api/invoice' && (method === 'GET' || method === 'POST')) {
    const arg = k => method === 'GET' ? url.searchParams.get(k) : body[k], user = String(arg('user') || '');
    if (!own(user)) return fail(403, 'You can only see your own invoices.');
    const inv = await loadInvoice(env, user, [Number(arg('start')), Number(arg('start2'))]);
    if (inv.error) return inv.error;
    const sent = await env.DB.prepare('SELECT number, total, sent_at FROM invoices WHERE person = ? AND ABS(start_ms - ?) < 129600000').bind(user, inv.start).first();
    // Invoice numbers run in order for each person (INV-SB-001, INV-SB-002…). A resubmitted invoice keeps its number.
    const initials = user.split(/\s+/).map(w => w[0] || '').join('').toUpperCase();
    const count = (await env.DB.prepare('SELECT COUNT(*) AS n FROM invoices WHERE person = ?').bind(user).first()).n;
    inv.nextNumber = sent?.number || `INV-${initials}-${String(count + 1).padStart(3, '0')}`;
    inv.details = parseDetails(inv.details);
    if (method === 'GET') return json({ ...inv, sentAt: sent?.sent_at || null, calc: invoiceCalc(inv), staffEmail: (await env.DB.prepare('SELECT email FROM people WHERE name = ?').bind(user).first())?.email || '' });
    // POST submits the invoice: it is emailed to the manager with a PDF.
    if (!inv.rate) return fail(400, 'No hourly rate is set for you yet. Ask your manager to add it, then try again.');
    const missing = missingDetails(inv.details);
    if (missing.length) return fail(400, `Add ${missing.join(', ')} first.`);
    if (sent && Date.now() - sent.sent_at < 60e3) return fail(429, 'This invoice was sent a moment ago.');
    inv.details.email ||= (await env.DB.prepare('SELECT email FROM people WHERE name = ?').bind(user).first())?.email || '';
    inv.details = JSON.stringify(inv.details);
    let sums;
    try { sums = await sendInvoice(env, inv, inv.nextNumber); }
    catch (err) { console.error('invoice email failed', err.code || '', err.message); return fail(502, 'The invoice could not be emailed. Please try again, or use Download PDF and send it yourself.'); }
    const at = Date.now();
    await env.DB.prepare(`INSERT INTO invoices (person, start_ms, number, total, sent_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (person, start_ms) DO UPDATE SET number = excluded.number, total = excluded.total, sent_at = excluded.sent_at`).bind(user, inv.start, sums.number, sums.fees, at).run();
    return json({ ok: true, sentAt: at, number: sums.number, to: inv.settings.invoiceToEmail });
  }
  if (p === '/api/invoices' && method === 'GET') {
    const { results } = await (manager ? env.DB.prepare('SELECT * FROM invoices') : env.DB.prepare('SELECT * FROM invoices WHERE person = ?').bind(me)).all();
    return json(results.map(r => ({ user: r.person, start: r.start_ms, number: r.number, total: r.total, sentAt: r.sent_at })));
  }
  if (p === '/api/notify-pending' && method === 'POST') {
    // Email the manager every week that is waiting for approval.
    if (!manager) return fail(403, 'Only a manager can do that.');
    const { results } = await env.DB.prepare("SELECT * FROM weeks WHERE status = 'submitted' ORDER BY start_ms").all();
    for (const w of results) await queued(env, await weekEmail(env, w.person, w.start_ms, w.end_ms)).run();
    await flush(env);
    const left = (await env.DB.prepare('SELECT COUNT(*) AS n FROM outbox').first()).n;
    return json({ ok: true, weeks: results.length, waiting: left });
  }
  if (p === '/api/notify-test' && method === 'POST') {
    if (!manager) return fail(403, 'Only a manager can do that.');
    const to = (await settingsOf(env)).invoiceToEmail;
    try { await testEmail(env, to); } catch (err) { return fail(502, `The test email could not be sent to ${to || 'anyone'}: ${err.message}`); }
    return json({ ok: true, to });
  }
  if (p === '/api/my-details' && method === 'GET') {
    if (!own(url.searchParams.get('user') || '')) return fail(403, 'You can only see your own details.');
    const r = await env.DB.prepare('SELECT invoice_details FROM people WHERE name = ?').bind(url.searchParams.get('user') || '').first();
    return json({ details: r?.invoice_details || '' });
  }

  if (p === '/api/weeks' && method === 'GET') {
    const { results } = await (manager ? env.DB.prepare('SELECT person, start_ms, end_ms, status, at FROM weeks')
      : env.DB.prepare('SELECT person, start_ms, end_ms, status, at FROM weeks WHERE person = ?').bind(me)).all();
    return json(results.map(w => ({ user: w.person, start: w.start_ms, end: w.end_ms, status: w.status, at: w.at })));
  }

  if (p === '/api/weeks' && method === 'POST') {
    let start = Number(body.start), end = Number(body.end);
    const status = body.status;
    if (!(await knownPerson(env, body.user)) || !Number.isFinite(start) || !(end > start) || !['open', 'submitted', 'approved'].includes(status))
      return fail(400, 'Invalid week.');
    if (!own(body.user)) return fail(403, 'You can only submit your own weeks.');
    const cur = await weekNear(env, body.user, start);
    if (cur) { start = cur.start_ms; end = cur.end_ms; } // the same week, even from another time zone
    if (!manager && (status === 'approved' || cur?.status === 'approved')) return fail(403, 'Only a manager can approve or reopen a week.');
    const now = Date.now(), stmts = [
      env.DB.prepare(`INSERT INTO weeks (person, start_ms, end_ms, status, at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (person, start_ms) DO UPDATE SET end_ms = excluded.end_ms, status = excluded.status, at = excluded.at`).bind(body.user, start, end, status, now),
    ];
    if (status === 'submitted') // a running timer in a submitted week is stopped
      stmts.push(env.DB.prepare('UPDATE entries SET end_ms = MIN(?, ?) WHERE person = ? AND end_ms IS NULL AND start_ms >= ? AND start_ms < ?').bind(now, end, body.user, start, end));
    await env.DB.batch(stmts);
    if (status === 'submitted' && cur?.status !== 'submitted' && !manager && (await settingsOf(env)).notifySubmit !== 'off') {
      // This email covers the whole week, so its entries don't need a separate one.
      await env.DB.batch([queued(env, await weekEmail(env, body.user, start, end)), env.DB.prepare('UPDATE entries SET notified = 1 WHERE person = ? AND start_ms >= ? AND start_ms < ?').bind(body.user, start, end)]);
      ctx.waitUntil(flush(env));
    }
    // Tell staff when their submitted week is approved or sent back.
    const decided = manager && cur?.status === 'submitted' && (status === 'approved' || status === 'open');
    if (decided && (await settingsOf(env)).notifyStaff !== 'off') {
      const to = (await env.DB.prepare('SELECT email FROM people WHERE name = ?').bind(body.user).first())?.email;
      if (to) {
        let ready = false;
        if (status === 'approved') { const f = await fortnightFor(env, start); ready = !(await loadInvoice(env, body.user, [f.fortStart, f.fortStart + 7 * 864e5])).error; }
        await queued(env, await staffWeekEmail(env, body.user, start, end, status === 'approved', String(body.note || '').trim().slice(0, 500), ready), to).run();
        ctx.waitUntil(flush(env));
      }
    }
    return json({ user: body.user, start, end, status, at: now });
  }

  if (p === '/api/entries' && method === 'GET') {
    const from = Number(url.searchParams.get('from') || 0), to = Number(url.searchParams.get('to') || 9e15), user = url.searchParams.get('user');
    if (!user && !manager) return fail(403, 'Only a manager can see the whole team.');
    if (user && !own(user)) return fail(403, 'You can only see your own time.');
    const now = Date.now();
    const q = user
      ? env.DB.prepare('SELECT * FROM entries WHERE person = ? AND start_ms < ? AND COALESCE(end_ms, ?) > ?').bind(user, to, now, from)
      : env.DB.prepare('SELECT * FROM entries WHERE start_ms < ? AND COALESCE(end_ms, ?) > ?').bind(to, now, from);
    return json((await q.all()).results.map(toEntry));
  }

  if (p === '/api/entries' && method === 'POST') {
    const e = clean(body);
    if (!e) return fail(400, 'Invalid entry.');
    const old = await env.DB.prepare('SELECT person, start_ms FROM entries WHERE id = ?').bind(e.id).first();
    if (!own(e.user) || (old && !own(old.person))) return fail(403, 'You can only change your own time.');
    if (!(await knownPerson(env, e.user))) return fail(400, 'Unknown person.');
    const lock = (await lockedWeek(env, e.user, e.start)) || (old && (await lockedWeek(env, old.person, old.start_ms)));
    if (lock) return LOCKED(lock);
    const stmts = [], now = Date.now(), tz = Number(body.tz);
    if (!manager && body.tz != null && Math.abs(tz) <= 840) stmts.push(env.DB.prepare('UPDATE people SET tz_min = ? WHERE name = ?').bind(Math.round(tz), me));
    if (e.end === null) // only one running timer per person
      stmts.push(env.DB.prepare('UPDATE entries SET end_ms = MAX(start_ms, ?), logged_at = ? WHERE person = ? AND end_ms IS NULL AND id != ?').bind(e.start, now, e.user, e.id));
    stmts.push(env.DB.prepare(`INSERT INTO entries (id, person, description, category, start_ms, end_ms, notified, logged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET person = excluded.person, description = excluded.description, category = excluded.category, start_ms = excluded.start_ms, end_ms = excluded.end_ms, logged_at = excluded.logged_at`)
      .bind(e.id, e.user, e.desc, e.cat, e.start, e.end, manager ? 1 : 0, now)); // staff time is emailed to the manager
    await env.DB.batch(stmts);
    return json(e);
  }

  const m = p.match(/^\/api\/entries\/([\w-]+)$/);
  if (m && method === 'DELETE') {
    const old = await env.DB.prepare('SELECT person, start_ms FROM entries WHERE id = ?').bind(m[1]).first();
    if (old && !own(old.person)) return fail(403, 'You can only change your own time.');
    const lock = old && (await lockedWeek(env, old.person, old.start_ms));
    if (lock) return LOCKED(lock);
    await env.DB.prepare('DELETE FROM entries WHERE id = ?').bind(m[1]).run();
    return json({ ok: true });
  }

  return fail(404, 'Not found.');
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (!env.TEAM_CODE || !env.MANAGER_CODE || !env.SESSION_SECRET) return fail(500, 'Server passcodes are not configured.');
    // Reject cross-site writes (cookies are SameSite=Lax, this is a second guard).
    const origin = req.headers.get('Origin');
    if (req.method !== 'GET' && origin && origin !== url.origin) return fail(403, 'Cross-site request blocked.');
    try { return await api(req, env, url, ctx); }
    catch (err) { return fail(500, 'Server error: ' + (err.message || err)); }
  },
  // Every 10 minutes: email new time, and retry any email that failed.
  async scheduled(event, env) {
    await notifyLogged(env, TIME_ZONE);
    await flush(env);
  },
};
