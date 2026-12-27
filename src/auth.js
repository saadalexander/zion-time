// Signing in. Staff use their personal code. The manager uses a passcode, then a 6 digit code from their phone (or a backup code).
import { settingsOf, queued, flush, alertMail } from './mail.js';

const COOKIE = 'zt_session', MIN = 6e4, DAY = 864e5, IDLE = 7 * DAY, LIFE = { full: 14 * DAY, staff: 30 * DAY, setup: 15 * MIN }, enc = new TextEncoder();
// An error whose message is meant for the person on the other end.
export class Refuse extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const q = (env, sql, ...b) => env.DB.prepare(sql).bind(...b);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''), rand = n => crypto.getRandomValues(new Uint8Array(n));
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32 = b => { let bits = '', out = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) out += ABC[parseInt(bits.slice(i, i + 5), 2)]; return out; };
function same(a, b) { const x = enc.encode(String(a)), y = enc.encode(String(b)); return x.length === y.length && crypto.subtle.timingSafeEqual(x, y); }
// The key includes the passcodes, so changing one signs everyone out.
async function sign(env, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET + '|' + env.TEAM_CODE + '|' + env.MANAGER_CODE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
// Personal staff codes: stored only as a salted SHA-256 hash.
export async function codeHash(env, code) {
  const norm = String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(env.SESSION_SECRET + '|staff-code|' + norm)));
}
export function newCode() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789', b = rand(12);
  const c = [...b].map(x => abc[x % abc.length]).join('');
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}

// ---------- the 6 digit codes ----------
// The secret behind them is kept locked with SESSION_SECRET, so a copy of the database alone can't make codes.
const vault = async env => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('two-step|' + env.SESSION_SECRET)), 'AES-GCM', false, ['encrypt', 'decrypt']);
const lock = async (env, bytes) => { const iv = rand(12); return `${b64(iv)}.${b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await vault(env), bytes))}`; };
const unlock = async (env, s) => { const [iv, x] = s.split('.').map(unb64); return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await vault(env), x)); };
async function codeAt(secret, step) {
  const msg = new DataView(new ArrayBuffer(8)); msg.setUint32(0, Math.floor(step / 2 ** 32)); msg.setUint32(4, step >>> 0);
  const h = new DataView(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']), msg)), at = h.getUint8(19) & 15;
  return String((h.getUint32(at) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const stepOf = async (secret, code) => { const now = Math.floor(Date.now() / 3e4); let hit = 0; for (const s of [now - 1, now, now + 1]) if (same(code, await codeAt(secret, s))) hit = s; return hit; };
const get = async (env, key) => (await q(env, 'SELECT value FROM auth WHERE key = ?', key).first())?.value;
const tidy = v => String(v ?? '').toUpperCase().replace(/[\s-]/g, ''), isSpare = c => /^[A-Z2-7]{16}$/.test(c), mark = async code => 'rc:' + hex(await crypto.subtle.digest('SHA-256', enc.encode('backup|' + tidy(code))));
// `when` and `binds`: only save if that is still true. 'unseen' stays until you say they're saved.
async function backupCodes(env, when = '1', binds = []) {
  const codes = Array.from({ length: 8 }, () => b32(rand(10)).replace(/(.{4})(?=.)/g, '$1-')), keys = [...await Promise.all(codes.map(mark)), 'unseen'];
  return { codes, save: [q(env, `DELETE FROM auth WHERE (key LIKE 'rc:%' OR key = 'unseen') AND ${when}`, ...binds), ...keys.map(k => q(env, `INSERT INTO auth (key, value) SELECT ?, '1' WHERE ${when}`, k, ...binds))] };
}

// ---------- limits ----------
// Counted before checking, so many guesses at once can't slip through. A window starts at the first try.
async function tries(env, key, mins) {
  const now = Date.now(), r = await q(env, 'INSERT INTO guesses (key, n, until) VALUES (?1, 1, ?2) ON CONFLICT (key) DO UPDATE SET n = CASE WHEN until < ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN until < ?3 THEN ?2 ELSE until END RETURNING n, until', key, now + mins * MIN, now).first();
  return { n: r.n, wait: Math.max(1, Math.ceil((r.until - now) / MIN)) };
}
const forget = (env, key) => q(env, 'DELETE FROM guesses WHERE key = ?', key);
// A right code takes back only its own count. Clearing the lot would let someone with a staff code guess the manager's forever.
const untry = (env, key) => q(env, 'UPDATE guesses SET n = n - 1 WHERE key = ? AND n > 0', key);
export const net = req => { const ip = req.headers.get('CF-Connecting-IP') || 'local'; if (!ip.includes(':')) return ip; const [a, z] = ip.split('::'), h = a ? a.split(':') : [], t = z ? z.split(':') : []; return (z === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]).slice(0, 4).map(x => x.replace(/^0+(?=.)/, '').toLowerCase()).join(':'); }; // one home or office shares the first half of a long address
const waitFor = m => new Refuse(`Too many wrong tries. Wait ${m} minute${m === 1 ? '' : 's'}, then try again.`, 429);

const deviceOf = req => { const a = req.headers.get('User-Agent') || '', on = /iPhone/.test(a) ? 'iPhone' : /iPad/.test(a) ? 'iPad' : /Android/.test(a) ? 'Android' : /Mac OS X/.test(a) ? 'Mac' : /Windows/.test(a) ? 'Windows' : 'another device', by = /Edg\//.test(a) ? 'Edge' : /Chrome\/|CriOS/.test(a) ? 'Chrome' : /Firefox\/|FxiOS/.test(a) ? 'Firefox' : /Safari\//.test(a) ? 'Safari' : 'A browser'; return `${by} on ${on}`; };
const placeOf = req => [req.cf?.city, req.cf?.country].filter(Boolean).join(', ').slice(0, 80);
// Goes to ALERT_EMAIL if that is set on the server, otherwise to the manager's address in the settings.
async function tell(env, subject, text) {
  try {
    const to = env.ALERT_EMAIL || (await settingsOf(env)).invoiceToEmail; if (!to) return;
    await queued(env, alertMail(env, subject, text), to).run(); await flush(env);
  } catch (e) { console.error('alert email', e.message); }
}
// The same warning at most once an hour, so nobody can flood the manager's inbox.
async function warn(env, kind, subject, text) { if ((await tries(env, 'told:' + kind, 60)).n === 1) await tell(env, subject, text); }
const NOTYOU = "If this wasn't you, change the manager passcode straight away. That signs everyone out.";

// ---------- sessions ----------
// The browser holds a random token. Only a hash of it is stored here, and signing out deletes it.
const cookie = (v, age) => ({ 'Set-Cookie': `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}` });
const idOf = (env, token) => sign(env, 'session|' + token);
async function begin(env, req, kind, { who = '', when = '1', binds = [] } = {}) {
  const token = hex(rand(32)), now = Date.now();
  return { cookie: cookie(token, LIFE[kind] / 1000), save: q(env, `INSERT INTO sessions (id, kind, who, created, seen, until, agent, place) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when}`, await idOf(env, token), kind, who, now, now, now + LIFE[kind], deviceOf(req), placeOf(req), ...binds) };
}
// A staff session belongs to a code, not a name (`who` is the start of the code's hash), so a new code ends it and a rename doesn't.
async function find(req, env) {
  const token = (req.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})(?:;|$)`))?.[1]; if (!token) return null;
  const now = Date.now(), s = await q(env, "SELECT s.id, s.kind, s.seen, p.name FROM sessions s LEFT JOIN people p ON s.kind = 'staff' AND p.archived = 0 AND substr(p.passcode_hash, 1, 16) = s.who WHERE s.id = ? AND s.until > ? AND (s.kind = 'staff' OR s.seen > ?)", await idOf(env, token), now, now - IDLE).first();
  if (!s || (s.kind === 'staff' && !s.name)) return null;
  if (now - s.seen > 36e5) await q(env, 'UPDATE sessions SET seen = ? WHERE id = ?', now, s.id).run();
  return s;
}
// Who is asking: { id, role, me } or null. Someone still setting up two-step sign-in counts as nobody.
export async function sessionOf(req, env) {
  const s = await find(req, env);
  return s?.kind === 'full' ? { id: s.id, role: 'manager', me: null } : s?.kind === 'staff' ? { id: s.id, role: 'team', me: s.name } : null;
}
export const endFor = (env, name) => q(env, "DELETE FROM sessions WHERE kind = 'staff' AND who = (SELECT substr(passcode_hash, 1, 16) FROM people WHERE name = ?)", name);
export const sweep = env => env.DB.batch([q(env, "DELETE FROM sessions WHERE until < ?1 OR (kind != 'staff' AND seen < ?2)", Date.now(), Date.now() - IDLE), q(env, 'DELETE FROM guesses WHERE until < ?', Date.now())]);
export async function signinInfo(env, me) {
  const [on, left] = await env.DB.batch([q(env, "SELECT id, created, seen, agent, place FROM sessions WHERE kind = 'full' AND until > ? AND seen > ? ORDER BY seen DESC LIMIT 30", Date.now(), Date.now() - IDLE), env.DB.prepare("SELECT SUM(key LIKE 'rc:%') AS n, SUM(key = 'unseen') AS unseen FROM auth")]);
  return { left: left.results[0].n || 0, unseen: !!left.results[0].unseen, on: on.results.map(({ id, ...s }) => ({ ...s, me: id === me })) };
}

// Checks a second step and uses it up. Throws if it's wrong.
// `me`: already signed in. Those tries are counted apart, so a stolen sign-in can't lock the manager out.
async function second(env, ctx, given, me) {
  const code = tidy(given), bad = new Refuse('That code is not right. Use the newest one from your phone.', 403);
  if (!/^\d{6}$/.test(code)) { // a backup code: far too long to guess, so it still works while the short ones are locked
    if (!isSpare(code) || !(await q(env, 'DELETE FROM auth WHERE key = ?', await mark(code)).run()).meta.changes) throw bad;
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth WHERE key LIKE 'rc:%'").first();
    ctx.waitUntil(tell(env, 'A backup code was used', `One of your ZION Time backup codes was just used. You have ${n} left.\n\n${NOTYOU}`)); return;
  }
  const key = me ? 'code:' + me.id : 'code', t = await tries(env, key, 60);
  if (t.n === 6) ctx.waitUntil(me ? tell(env, 'Wrong codes typed in ZION Time', `Someone already signed in as the manager typed the wrong 6 digit code several times in the last hour.\n\n${NOTYOU}`) : tell(env, 'Someone may have your passcode', `The manager passcode was typed correctly, but the 6 digit code was wrong several times in the last hour. Nobody has been let in that way.\n\n${NOTYOU}`));
  if (t.n > 10) throw waitFor(t.wait);
  const kept = await get(env, 'totp'), step = kept ? await stepOf(await unlock(env, kept), code) : 0; if (!step) throw bad;
  // Each code works once, even if two people type it at the same moment.
  const once = await q(env, "INSERT INTO auth (key, value) VALUES ('step', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(value AS INTEGER) < CAST(excluded.value AS INTEGER)", String(step)).run();
  if (!once.meta.changes) throw new Refuse('That code has already been used. Wait for the next one.', 403);
  await forget(env, key).run();
}
// The manager proves it's them again before something sensitive.
export async function stepUp(env, ctx, code, me) { if (!code) throw new Refuse('Type the 6 digit code from your phone first.', 403); await second(env, ctx, code, me); }
// A staff member types their sign-in code again. Counted for this sign-in only, so it can't lock anyone else out.
export async function sameStaff(env, ctx, code, me) {
  if (!code) throw new Refuse("Type your sign-in code to save new bank or super details. Can't see where? Reload this page.", 403);
  const key = 'again:' + me.id, t = await tries(env, key, 15);
  if (t.n === 6) ctx.waitUntil(warn(env, 'again', `Wrong codes typed by ${me.me}`, `Someone signed in as ${me.me} typed the wrong sign-in code several times while changing bank or super details. Nothing was changed.\n\nCheck with ${me.me}. If it wasn't them, make them a new login code in the Team report. That signs them out everywhere.`));
  if (t.n > 10) throw waitFor(t.wait);
  if (!(await q(env, 'SELECT 1 FROM people WHERE name = ? AND passcode_hash = ?', me.me, await codeHash(env, code)).first())) { await new Promise(r => setTimeout(r, 800)); throw new Refuse('That sign-in code is not right.', 403); }
  await forget(env, key).run();
}

async function login(req, env, ctx, b, json) {
  const ip = 'ip:' + net(req), t = await tries(env, ip, 15), manager = same(b.code, env.MANAGER_CODE), over = t.n > 10;
  if (t.n === 11) ctx.waitUntil(warn(env, 'ip', 'Wrong sign-in codes on ZION Time', `Someone got the sign-in code wrong 10 times in 15 minutes${placeOf(req) ? `, near ${placeOf(req)}` : ''}. That connection now has to wait before trying again.\n\nIf it was you or your staff, there's nothing to do.`));
  // While locked, only the manager's passcode together with a backup code gets in. Any miss gets the same answer, so it says nothing about the passcode.
  if (over) { const c = tidy(b.otp), spare = isSpare(c) && !!(await get(env, await mark(c))); if (!manager || !spare) throw waitFor(t.wait); }
  if (manager) {
    if (!await get(env, 'totp')) { const s = await begin(env, req, 'setup'); await env.DB.batch([s.save, untry(env, ip)]); return json({ setup: true }, 200, s.cookie); }
    if (!over) await untry(env, ip).run(); // wrong phone codes have their own limit
    if (!b.otp) return json({ need: 'code' });
    await second(env, ctx, b.otp);
    const s = await begin(env, req, 'full'); await s.save.run(); ctx.waitUntil(sweep(env));
    const where = placeOf(req); ctx.waitUntil(tell(env, 'New manager sign-in to ZION Time', `${deviceOf(req)}${where ? `, near ${where}` : ''}.\n\n${NOTYOU}`));
    return json({ role: 'manager' }, 200, s.cookie);
  }
  const h = await codeHash(env, b.code), person = b.code && await q(env, 'SELECT name FROM people WHERE passcode_hash = ? AND archived = 0', h).first();
  if (!person) {
    if ((await tries(env, 'all', 60)).n === 50) ctx.waitUntil(warn(env, 'all', 'A lot of wrong sign-in codes on ZION Time', 'There have been 50 wrong sign-in codes in the last hour, from more than one connection. Nobody has been let in that way.\n\nIf you use a short manager passcode, change it to a long one.'));
    await new Promise(r => setTimeout(r, 1000)); throw new Refuse('That passcode is not right.', 401);
  }
  const s = await begin(env, req, 'staff', { who: h.slice(0, 16) }); await env.DB.batch([s.save, untry(env, ip)]); ctx.waitUntil(sweep(env));
  return json({ role: 'team' }, 200, s.cookie);
}

// Everything under /api/login, /api/logout and /api/2fa. Returns null for anything else.
export async function authApi(req, env, ctx, p, json) {
  if (req.method !== 'POST' || !/^\/api\/(login|logout|2fa\/\w+)$/.test(p)) return null;
  const b = await req.json().catch(() => null) || {};
  if (p === '/api/login') return login(req, env, ctx, b, json);
  const me = await find(req, env);
  if (p === '/api/logout') { if (me) await q(env, 'DELETE FROM sessions WHERE id = ?', me.id).run(); return json({ ok: true }, 200, cookie('', 0)); }
  if (!me) throw new Refuse('Please sign in.', 401);
  if (me.kind === 'staff') throw new Refuse('Only a manager can do that.', 403);
  const full = me.kind === 'full', has = await get(env, 'totp');
  if (!full && has) throw new Refuse('Please sign in.', 401);
  if (p === '/api/2fa/start') { // a new phone needs a code from the old one, or a backup code
    if (has) await stepUp(env, ctx, b.otp, me);
    const secret = rand(20), text = b32(secret);
    await q(env, 'INSERT INTO auth (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', 'new:' + me.id, `${Date.now()}|${await lock(env, secret)}`).run();
    return json({ secret: text, uri: `otpauth://totp/ZION%20Time?secret=${text}&issuer=ZION` });
  }
  if (p === '/api/2fa/on') {
    const mine = 'new:' + me.id, kept = await get(env, mine) || '', [at, box] = kept.split('|'); if (!box || Date.now() - Number(at) > 15 * MIN) throw new Refuse('That took too long. Please start again.', 409);
    const t = await tries(env, 'on:' + me.id, 15); if (t.n > 10) { await q(env, 'DELETE FROM auth WHERE key = ?', mine).run(); throw new Refuse('Too many wrong tries. Please start again.', 409); }
    const step = await stepOf(await unlock(env, box), tidy(b.otp)); if (!step) throw new Refuse('That code is not right. If you scanned more than once, delete the older ZION Time entries on your phone, reload this page and scan again.', 403);
    // All or nothing, and only for one: the first time nobody else may have set it up, and after that the old phone must still be the one we checked.
    const ok = "EXISTS (SELECT 1 FROM auth WHERE key = ? AND value = ?) AND EXISTS (SELECT 1 FROM auth WHERE key = 'totp' AND value = ?)", b3 = [mine, kept, box], r = await backupCodes(env, ok, b3), s = await begin(env, req, 'full', { when: ok, binds: b3 });
    const [won] = await env.DB.batch([
      full ? q(env, "UPDATE auth SET value = ? WHERE key = 'totp' AND value = ? AND EXISTS (SELECT 1 FROM auth WHERE key = ? AND value = ?)", box, has ?? '', mine, kept) : q(env, "INSERT INTO auth (key, value) SELECT 'totp', ? WHERE EXISTS (SELECT 1 FROM auth WHERE key = ? AND value = ?) ON CONFLICT (key) DO NOTHING", box, mine, kept),
      q(env, `DELETE FROM auth WHERE key = 'step' AND ${ok}`, ...b3), q(env, `INSERT INTO auth (key, value) SELECT 'step', ? WHERE ${ok}`, String(step), ...b3), ...r.save,
      q(env, `DELETE FROM sessions WHERE kind != 'staff' AND ${ok}`, ...b3), s.save, forget(env, 'code'), forget(env, 'on:' + me.id), q(env, `DELETE FROM auth WHERE key LIKE 'new:%' AND ${ok}`, ...b3),
    ]);
    if (!won.meta.changes) throw new Refuse('Two-step sign-in was already set up. Please sign in again.', 409);
    ctx.waitUntil(tell(env, full ? 'Sign-in codes moved to a new phone' : 'Two-step sign-in is on', `${deviceOf(req)} just ${full ? 'moved the ZION Time manager codes to a new phone' : 'turned on two-step sign-in for the ZION Time manager'}. Any other manager sign-ins were ended.\n\n${NOTYOU}`));
    return json({ codes: r.codes }, 200, s.cookie);
  }
  if (!full) throw new Refuse('Please finish setting up two-step sign-in first.', 403);
  if (p === '/api/2fa/codes') { await stepUp(env, ctx, b.otp, me); const r = await backupCodes(env); await env.DB.batch(r.save); ctx.waitUntil(tell(env, 'New backup codes were made', `The old ZION Time backup codes no longer work.\n\n${NOTYOU}`)); return json({ codes: r.codes }); }
  if (p === '/api/2fa/others') { await q(env, "DELETE FROM sessions WHERE kind != 'staff' AND id != ?", me.id).run(); return json({ ok: true }); }
  if (p === '/api/2fa/saved') { await env.DB.prepare("DELETE FROM auth WHERE key = 'unseen'").run(); return json({ ok: true }); }
  if (p === '/api/2fa/cancel') { await q(env, 'DELETE FROM auth WHERE key = ?', 'new:' + me.id).run(); return json({ ok: true }); }
  throw new Refuse('Not found.', 404);
}
