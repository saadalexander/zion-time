// Notification and invoice emails, sent with Cloudflare Email Sending (the EMAIL binding).
import { Pdf, wrap } from './pdf.js';

const H = 3600e3, D = 24 * H, QUIET = 10 * 60e3, MAX_WAIT = H;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hm = ms => { const m = Math.round(ms / 60e3); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const r2 = n => Math.round(n * 100) / 100;
// Local times are handled as UTC times shifted by the person's offset.
const fmt = (local, opt) => new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', ...opt }).format(local);
const dayName = l => fmt(l, { weekday: 'short', day: 'numeric', month: 'short' });
const longDate = l => fmt(l, { day: 'numeric', month: 'long', year: 'numeric' });
const clock = l => fmt(l, { hour: 'numeric', minute: '2-digit', hour12: true });
// The Monday (as a UTC midnight) of the local week a moment falls in. 5 Jan 1970 was a Monday.
const mondayOf = local => Math.floor((local - 4 * D) / (7 * D)) * 7 * D + 4 * D;
// A week is stored by its owner's local Monday midnight, so the gap to the nearest UTC Monday is their offset.
export const weekMonday = start => Math.round((start - 4 * D) / (7 * D)) * 7 * D + 4 * D;

export async function settingsOf(env, defaults = {}) {
  const s = { ...defaults };
  (await env.DB.prepare('SELECT key, value FROM settings').all()).results.forEach(r => { s[r.key] = r.value; });
  return s;
}
const money = (n, cur) => new Intl.NumberFormat('en-AU', { style: 'currency', currency: cur || 'AUD' }).format(n);

// ---------- look ----------
const layout = (title, inner, env, button = 'Open ZION Time', hash = '') => `<div style="background:#f4f4f2;padding:24px 12px;font-family:'DM Sans',Arial,sans-serif;color:#27272c;font-size:15px;line-height:1.5">
<div style="max-width:620px;margin:0 auto;background:#fff;border:1px solid #e4e4e0;border-radius:12px;padding:26px 24px">
<div style="font-weight:700;font-size:13px;letter-spacing:.04em"><span style="color:#d2402f">ZION</span> TIME</div>
<h1 style="font-family:Poppins,Arial,sans-serif;font-size:21px;line-height:1.3;margin:10px 0 14px">${title}</h1>
${inner}
${button ? `<p style="margin:22px 0 0"><a href="${esc(env.APP_URL + hash)}" style="background:#151b1f;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;display:inline-block;font-weight:700">${button}</a></p>` : ''}
</div></div>`;
const th = (s, right) => `<th style="background:#151b1f;color:#fff;font-size:12px;padding:8px 10px;text-align:${right ? 'right' : 'left'}">${s}</th>`;
const td = (s, right) => `<td style="padding:8px 10px;border-bottom:1px solid #e4e4e0;vertical-align:top;text-align:${right ? 'right;white-space:nowrap' : 'left'}">${s}</td>`;
const table = (heads, rows) => `<table style="width:100%;border-collapse:collapse;font-size:14px;margin:8px 0"><tr>${heads.map(h => th(...h)).join('')}</tr>${rows.map(r => `<tr>${r.join('')}</tr>`).join('')}</table>`;

// ---------- sending ----------
async function send(env, to, { subject, html, text, attachments, replyTo }) {
  if (!env.EMAIL) throw new Error('Email sending is not set up.');
  if (!to) throw new Error('No email address is set.');
  return env.EMAIL.send({ from: { email: env.MAIL_FROM, name: 'ZION Time' }, to, subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 200), html, text, ...(attachments ? { attachments } : {}), ...(replyTo ? { replyTo } : {}) });
}
// to: a staff member's address, or nothing for the manager
// `when` and `binds`: only queue it if that is true
export const queued = (env, m, to = null, when = '1', binds = []) => env.DB.prepare(`INSERT INTO outbox (id, subject, html, body, created, to_addr) SELECT ?, ?, ?, ?, ?, ? WHERE ${when}`).bind(crypto.randomUUID(), m.subject, m.html, m.text, Date.now(), to, ...binds);
// Send everything waiting (failed emails are retried for 7 days). Each email is claimed first, so two runs at once don't send it twice.
export async function flush(env) {
  const now = Date.now(), free = now - 2 * 60e3;
  const { results } = await env.DB.prepare('SELECT * FROM outbox WHERE created > ? AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY created LIMIT 20').bind(now - 7 * D, free).all();
  if (!results.length) return;
  const manager = (await settingsOf(env)).invoiceToEmail;
  for (const m of results) {
    const c = await env.DB.prepare('UPDATE outbox SET claimed_at = ?, tries = tries + 1 WHERE id = ? AND (claimed_at IS NULL OR claimed_at < ?)').bind(now, m.id, free).run();
    if (!c.meta.changes) continue;
    try {
      // replies to staff emails go to the manager
      await send(env, m.to_addr || manager, { subject: m.subject, html: m.html, text: m.body, ...(m.to_addr && manager ? { replyTo: manager } : {}) });
      await env.DB.prepare('DELETE FROM outbox WHERE id = ?').bind(m.id).run();
    } catch (err) { console.error('email failed', err.code || '', err.message); }
  }
}
export const testEmail = async (env, to) => send(env, to, {
  subject: 'ZION Time notifications are working',
  html: layout('Notifications are working', '<p>You\'ll get an email here when your staff log time, submit a week or submit an invoice.</p><p style="color:#686872">Choose which emails you get in the Team report.</p>', env),
  text: `Notifications are working. You'll get an email here when your staff log time, submit a week or submit an invoice.\n\n${env.APP_URL}`,
});

// A plain warning email. Blank lines in the text start a new paragraph.
export const alertMail = (env, subject, text) => ({ subject, html: layout(esc(subject), text.split('\n\n').map(p => `<p>${esc(p)}</p>`).join(''), env), text: `${text}\n\n${env.APP_URL}` });

// ---------- bank and super details ----------
const BANK = [['accountName', 'account name'], ['bsb', 'BSB'], ['account', 'account number'], ['superFund', 'super fund details']];
// What changed, in words. Only ever the last 3 digits.
export function bankChange(old, next) {
  const list = BANK.filter(([k]) => old[k] !== next[k]);
  return list.length ? { what: list.map(([k, name]) => name + (!next[k] ? ' (removed)' : /^\d{6,}$/.test(next[k]) && k !== 'superFund' && k !== 'accountName' ? ` (now ends in ${next[k].slice(-3)})` : '')).join(', '), first: list.every(([k]) => !old[k]) } : null;
}
export const bankMails = (env, person, by, { what }, hasEmail) => ({
  staff: alertMail(env, 'Your bank or super details were changed', `Hi ${person.split(/\s+/)[0]}, your details in ZION Time were just changed by ${by === person ? 'someone signed in as you' : 'your manager'}.\n\nChanged: ${what}.\n\nIf this was you, there's nothing to do. If it wasn't, call your manager straight away.`),
  manager: alertMail(env, `Bank or super details changed: ${person}`, `${by === person ? `Someone signed in as ${person}` : 'Someone signed in as the manager'} just changed ${person}'s details in ZION Time.\n\nChanged: ${what}.\n\nBefore you next pay ${person}, call them and check. ${hasEmail ? 'They were emailed too.' : 'They have no email address in the Team report, so only you were told.'}`),
});
const onDay = (t, timeZone) => new Intl.DateTimeFormat('en-AU', { timeZone, day: 'numeric', month: 'long', year: 'numeric' }).format(t);
// Changes the manager hasn't seen on an invoice from an earlier fortnight. Filling details in for the first time, before any invoice, isn't a change.
export async function bankNote(env, person, start, timeZone) {
  const last = (await env.DB.prepare('SELECT MAX(COALESCE(first_sent, sent_at)) AS at FROM invoices WHERE person = ? AND start_ms < ?').bind(person, start - 1.5 * D).first()).at;
  const { results } = await env.DB.prepare('SELECT at, changed_by, what FROM bank_log WHERE person = ? AND at > ? AND (first = 0 OR ?) ORDER BY at DESC LIMIT 5').bind(person, last || 0, last ? 1 : 0).all();
  return results.map(r => `${onDay(r.at, timeZone)}: ${r.what}, by ${r.changed_by}`);
}
// For the Team report: people whose details changed after their last invoice, or in time for the newest one.
export async function bankNotes(env) {
  const [log, sent] = await env.DB.batch([env.DB.prepare('SELECT person, at, what, first FROM bank_log ORDER BY at'), env.DB.prepare('SELECT person, COALESCE(first_sent, sent_at) AS at FROM invoices ORDER BY at')]), out = {};
  for (const r of log.results) {
    const [last = 0, prev = 0] = sent.results.filter(i => i.person === r.person).map(i => i.at).reverse();
    if (r.at > last ? last || !r.first : r.at > prev && (prev || !r.first) && last > Date.now() - 45 * D) out[r.person] = { at: r.at, what: r.what, invoiced: r.at <= last };
  }
  return out;
}

// ---------- time logged ----------
// Runs every 10 minutes. Waits until someone has stopped logging for 10 minutes (an hour at most),
// so a burst of entries or a quick correction makes one email.
export async function notifyLogged(env, timeZone) {
  const set = await settingsOf(env), mode = set.notifyLogged || 'each', now = Date.now();
  const { results } = await env.DB.prepare(`SELECT e.*, p.tz_min FROM entries e LEFT JOIN people p ON p.name = e.person WHERE e.notified = 0 AND e.end_ms IS NOT NULL ORDER BY e.person, e.start_ms`).all();
  if (!results.length) return;
  const mark = list => list.map(e => env.DB.prepare('UPDATE entries SET notified = 1 WHERE id = ?').bind(e.id));
  if (mode === 'off') { await env.DB.batch(mark(results)); return; }
  let people = Object.values(Object.groupBy(results, e => e.person));
  if (mode === 'daily') {
    const at = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(now).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});
    const today = `${at.year}-${at.month}-${at.day}`;
    if (Number(at.hour) < 18 || set.lastDaily === today) return;
    await env.DB.batch([queued(env, await loggedEmail(env, people)), ...mark(results),
      env.DB.prepare("INSERT INTO settings (key, value) VALUES ('lastDaily', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(today)]);
    return;
  }
  people = people.filter(list => { const at = list.map(e => e.logged_at || 0); return Math.max(...at) <= now - QUIET || Math.min(...at) <= now - MAX_WAIT; });
  for (const list of people) await env.DB.batch([queued(env, await loggedEmail(env, [list])), ...mark(list)]);
}
async function loggedEmail(env, people) {
  let html = '', text = ''; const heads = [];
  for (const list of people) {
    const name = list[0].person, off = (list[0].tz_min ?? 0) * 60e3, total = list.reduce((s, e) => s + e.end_ms - e.start_ms, 0);
    const ws = mondayOf(Date.now() + off) - off;
    const week = (await env.DB.prepare('SELECT COALESCE(SUM(end_ms - start_ms), 0) AS ms FROM entries WHERE person = ? AND end_ms IS NOT NULL AND start_ms >= ? AND start_ms < ?').bind(name, ws, ws + 7 * D).first()).ms;
    heads.push(`${name} logged ${hm(total)}`);
    const when = e => `${dayName(e.start_ms + off)}, ${clock(e.start_ms + off)} – ${clock(e.end_ms + off)}`;
    html += (people.length > 1 ? `<h2 style="font-size:16px;margin:20px 0 4px">${esc(name)} logged ${hm(total)}</h2>` : '')
      + table([['When'], ['Work'], ['Time', 1]], list.map(e => [td(esc(when(e))), td(`<b>${esc(e.description || e.category)}</b>${e.description ? `<br><span style="color:#686872">${esc(e.category)}</span>` : ''}`), td(hm(e.end_ms - e.start_ms), 1)]))
      + `<p style="margin:8px 0 0">This week so far: <b>${hm(week)}</b></p>`;
    text += `${name} logged ${hm(total)}\n${list.map(e => `- ${when(e)}: ${e.description || e.category} (${hm(e.end_ms - e.start_ms)})`).join('\n')}\nThis week so far: ${hm(week)}\n\n`;
  }
  const title = people.length > 1 ? 'Time logged today' : heads[0];
  return { subject: people.length > 1 ? `Time logged today: ${people.length} people` : title, html: layout(esc(title), html + '<p style="color:#686872;font-size:13px">Times are in each person\'s local time.</p>', env), text: text + env.APP_URL };
}

// ---------- weeks ----------
// The pay fortnight a week belongs to. Mondays are UTC midnights; *Start values are in the week owner's own time.
export async function fortnightFor(env, start) {
  const mon = weekMonday(start), anchor = mondayOf(Date.parse((await settingsOf(env)).payStart || '') || mon);
  const fort = anchor + Math.floor((mon - anchor) / (14 * D)) * 14 * D, otherMon = fort === mon ? mon + 7 * D : fort;
  return { mon, fort, otherMon, fortStart: start + fort - mon, oStart: start + otherMon - mon };
}
const shortRange = (a, b) => fmt(a, { month: 'short' }) === fmt(b, { month: 'short' }) ? `${fmt(a, { day: 'numeric' })}–${fmt(b, { day: 'numeric', month: 'short' })}` : `${fmt(a, { day: 'numeric', month: 'short' })} – ${fmt(b, { day: 'numeric', month: 'short' })}`;
const isoDay = l => new Date(l).toISOString().slice(0, 10);
// To a staff member when the manager approves their week or sends it back.
export async function staffWeekEmail(env, person, start, end, approved, note, invoiceReady) {
  const ms = (await env.DB.prepare('SELECT COALESCE(SUM(end_ms - start_ms), 0) AS ms FROM entries WHERE person = ? AND end_ms IS NOT NULL AND start_ms >= ? AND start_ms < ?').bind(person, start, end).first()).ms;
  const { mon, fort, otherMon } = await fortnightFor(env, start), week = shortRange(mon, mon + 6 * D), fortnight = shortRange(fort, fort + 13 * D), first = person.split(/\s+/)[0];
  if (!approved) {
    const why = note ? `<p style="background:#f4f4f2;border-radius:8px;padding:10px 12px;white-space:pre-line">${esc(note)}</p>` : '';
    return {
      subject: `Please check your week ${week}`,
      html: layout(`Your week ${week} was sent back`, `<p>Hi ${esc(first)}, your hours for ${week} (${hm(ms)}) were sent back for a change.</p>${why}<p>Fix them, then click <b>Submit week</b> again.</p>`, env, 'Open this week', `#week=${isoDay(mon)}`),
      text: `Hi ${first}, your hours for ${week} (${hm(ms)}) were sent back for a change.\n${note ? `\n${note}\n` : ''}\nFix them, then click Submit week again: ${env.APP_URL}/#week=${isoDay(mon)}`,
    };
  }
  const next = invoiceReady
    ? { p: `Your invoice for the pay fortnight ${fortnight} is ready. Check it and click <b>Submit invoice</b>.`, t: `Your invoice for the pay fortnight ${fortnight} is ready. Check it and click Submit invoice.`, b: 'Submit your invoice', h: `#invoice=${isoDay(fort)}` }
    : { p: `You can invoice for the pay fortnight ${fortnight} once ${shortRange(otherMon, otherMon + 6 * D)} is submitted and approved too.`, t: `You can invoice for the pay fortnight ${fortnight} once ${shortRange(otherMon, otherMon + 6 * D)} is submitted and approved too.`, b: 'Open ZION Time', h: `#week=${isoDay(mon)}` };
  return {
    subject: `Your week ${week} is approved`,
    html: layout(`Your week ${week} is approved`, `<p>Hi ${esc(first)}, your hours for ${week} (${hm(ms)}) are approved.</p><p>${next.p}</p>`, env, next.b, next.h),
    text: `Hi ${first}, your hours for ${week} (${hm(ms)}) are approved.\n\n${next.t}\n\n${env.APP_URL}/${next.h}`,
  };
}

// ---------- week submitted ----------
export async function weekEmail(env, person, start, end) {
  const { results } = await env.DB.prepare('SELECT * FROM entries WHERE person = ? AND start_ms >= ? AND start_ms < ? AND end_ms IS NOT NULL').bind(person, start, end).all();
  const mon = weekMonday(start), total = results.reduce((s, e) => s + e.end_ms - e.start_ms, 0), by = {};
  results.forEach(e => { by[e.category || 'No activity'] = (by[e.category || 'No activity'] || 0) + e.end_ms - e.start_ms; });
  const rows = Object.entries(by).sort((a, b) => b[1] - a[1]), period = `${longDate(mon)} – ${longDate(mon + 6 * D)}`;
  // The pay fortnight this week is in, and where its other week is up to.
  const { fort, otherMon, oStart } = await fortnightFor(env, start);
  const other = await env.DB.prepare('SELECT status FROM weeks WHERE person = ? AND ABS(start_ms - ?) < 129600000').bind(person, oStart).first();
  const oMs = (await env.DB.prepare('SELECT COALESCE(SUM(end_ms - start_ms), 0) AS ms FROM entries WHERE person = ? AND end_ms IS NOT NULL AND start_ms >= ? AND start_ms < ?').bind(person, oStart, oStart + 7 * D).first()).ms;
  const oState = other?.status === 'approved' ? `${hm(oMs)}, approved` : other?.status === 'submitted' ? `${hm(oMs)}, also waiting for your approval` : Date.now() < oStart + 7 * D ? `${hm(oMs)} so far, not submitted yet` : oMs ? `${hm(oMs)}, not submitted` : 'no time logged, nothing to approve';
  const short = l => fmt(l, { day: 'numeric', month: 'short' }), fortnight = `${short(fort)} – ${short(fort + 13 * D)}`, otherWeek = `${short(otherMon)} – ${short(otherMon + 6 * D)}`;
  const hash = `#approve=${new Date(mon).toISOString().slice(0, 10)}`;
  return {
    subject: `${person} submitted a week to approve: ${hm(total)}`,
    html: layout(`${esc(person)} submitted a week`, `<p>${period}<br><b>${hm(total)}</b> in total, waiting for your approval.</p>${table([['Activity'], ['Time', 1]], rows.map(([k, v]) => [td(esc(k)), td(hm(v), 1)]))}<p><b>Pay fortnight:</b> ${fortnight}<br><b>Other week</b> (${otherWeek}): ${oState}</p><p style="color:#686872">The button opens this week in the Team report. Click Approve next to ${esc(person)}.</p>`, env, 'Review and approve', hash),
    text: `${person} submitted a week: ${period}\nTotal: ${hm(total)}\n${rows.map(([k, v]) => `- ${k}: ${hm(v)}`).join('\n')}\n\nPay fortnight: ${fortnight}\nOther week (${otherWeek}): ${oState}\n\nReview and approve: ${env.APP_URL}/${hash}`,
  };
}

// ---------- invoices ----------
// What an invoice must show (the ATO's tax invoice rules):
// both parties' legal names and ABNs, date, a sequential number, the period, each date with its hours and what was done,
// the rate and total, super shown as paid separately to the fund, and bank details.

// Staff invoice details are saved as JSON. Older plain-text details are kept as a note.
export function parseDetails(raw) {
  let d = {};
  try { d = JSON.parse(raw || '{}') || {}; } catch { d = { notes: String(raw) }; }
  if (typeof d !== 'object' || Array.isArray(d)) d = {};
  const f = k => String(d[k] ?? '').trim().slice(0, 300);
  return { legalName: f('legalName'), abn: f('abn').replace(/\D/g, ''), gst: !!d.gst, address: f('address'), email: f('email'),
    accountName: f('accountName'), bsb: f('bsb').replace(/\D/g, ''), account: f('account').replace(/\D/g, ''), superFund: f('superFund'), notes: f('notes') };
}
// The ATO's ABN check: take 1 from the first digit, weight the digits, and the sum divides by 89.
export function validAbn(abn) {
  const d = String(abn).replace(/\D/g, '');
  if (d.length !== 11) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  return [...d].reduce((s, c, i) => s + (Number(c) - (i === 0 ? 1 : 0)) * w[i], 0) % 89 === 0;
}
export const showAbn = a => String(a).replace(/\D/g, '').replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4');
// What's missing before an invoice can be sent, in plain words.
export function missingDetails(d) {
  const out = [];
  if (!d.legalName) out.push('your full legal name');
  if (!validAbn(d.abn)) out.push(d.abn ? 'a valid ABN (11 digits)' : 'your ABN');
  if (!d.accountName) out.push('the bank account name');
  if (d.bsb.length !== 6) out.push('a 6-digit BSB');
  if (d.account.length < 5 || d.account.length > 10) out.push('the bank account number');
  return out;
}
// Everything shown on the invoice, worked out once so the screen, the PDF and the email always agree.
// Dates and times are in the staff member's own time zone.
export function invoiceCalc(inv, { number, issued = Date.now() } = {}) {
  const off = weekMonday(inv.start) - inv.start, rate = inv.rate || 0, payDays = Math.max(1, Number(inv.settings.payDays) || 7);
  const all = inv.entries.filter(e => e.end - e.start >= 60e3).sort((a, b) => a.start - b.start).map(e => {
    const hours = r2((e.end - e.start) / H), week = mondayOf(e.start + off), fee = (inv.fees || {})[e.cat];
    return { day: dayName(e.start + off), date: isoDay(e.start + off), time: `${clock(e.start + off)} – ${clock(e.end + off)}`, desc: e.desc.trim(), cat: e.cat || '', hours,
      week, fee: fee && isoDay(week) >= fee.from ? fee : null };
  });
  // Hourly work at the person's rate.
  const lines = all.filter(l => !l.fee).map(l => ({ ...l, amount: r2(l.hours * rate) }));
  // Activities paid a fixed amount for each week they were worked (for example a coaching client).
  const groups = new Map();
  all.filter(l => l.fee).forEach(l => {
    const k = `${l.cat}|${l.week}`, g = groups.get(k) || { cat: l.cat, week: shortRange(l.week, l.week + 6 * D), amount: l.fee.week, super: l.fee.super, hours: 0, lines: [] };
    g.lines.push(l); g.hours = r2(g.hours + l.hours); groups.set(k, g);
  });
  const weekly = [...groups.values()], pct = inv.super || 0;
  const services = r2(lines.reduce((s, l) => s + l.amount, 0)), feeTotal = r2(weekly.reduce((s, g) => s + g.amount, 0));
  const hours = r2(all.reduce((s, l) => s + l.hours, 0)), mon = weekMonday(inv.start);
  return { lines, weekly, hours, hourlyHours: r2(lines.reduce((s, l) => s + l.hours, 0)), services, feeTotal, rate, fees: r2(services + feeTotal),
    sup: r2((services + weekly.filter(g => g.super).reduce((s, g) => s + g.amount, 0)) * pct / 100), superPct: pct, from: mon, to: mon + 13 * D,
    number: number || inv.nextNumber, issued: issued + off, due: issued + off + payDays * D, payDays };
}
function invoicePdf(inv, c, d) {
  const p = new Pdf(), L = 48, R = 547, cur = inv.settings.currency, grey = [0.408, 0.408, 0.447], dark = [0.082, 0.106, 0.122], white = [1, 1, 1], line = [0.894, 0.894, 0.878], soft = [0.957, 0.957, 0.949];
  const to = inv.settings;
  p.text(d.gst ? 'TAX INVOICE' : 'INVOICE', L, 70, { size: 24, bold: true }); p.text(c.number, L, 88, { color: grey });
  [['Invoice date', longDate(c.issued)], ['Due date', longDate(c.due)], ['Period', `${longDate(c.from)} - ${longDate(c.to)}`]].forEach(([k, v], i) => { p.text(`${k}: `, 300, 62 + i * 15, { size: 9, color: grey }); p.text(v, R, 62 + i * 15, { size: 9, right: true }); });
  p.text('FROM', L, 128, { size: 8, bold: true, color: grey }); p.text('BILL TO', 320, 128, { size: 8, bold: true, color: grey });
  const block = (x, rows) => { let y = 143; rows.filter(Boolean).forEach(([t, bold], i) => wrap(t, 10, 220).forEach(l => { p.text(l, x, y, { bold: bold && i === 0 }); y += 14; })); return y; };
  let y = Math.max(block(L, [[d.legalName || inv.user, 1], [`ABN ${showAbn(d.abn)}`], d.address && [d.address], d.email && [d.email]]),
    block(320, [[to.invoiceToName || '', 1], to.invoiceToAbn && [`ABN ${showAbn(to.invoiceToAbn)}`], to.invoiceToEmail && [to.invoiceToEmail]])) + 14;
  const head = () => { p.box(L, y, R - L, 22, dark); p.text('Date', L + 8, y + 14.5, { size: 9, bold: true, color: white }); p.text('Work done', 128, y + 14.5, { size: 9, bold: true, color: white }); p.text('Hours', 470, y + 14.5, { size: 9, bold: true, color: white, right: true }); p.text('Amount', R - 8, y + 14.5, { size: 9, bold: true, color: white, right: true }); y += 22; };
  head(); let lastDay = '';
  for (const l of c.lines) {
    const what = wrap(l.desc || l.cat, 9.5, 300), sub = wrap(`${l.desc ? l.cat + '  ·  ' : ''}${l.time}`, 8, 300), h = 12 + what.length * 12 + sub.length * 10;
    if (y + h > 790) { p.page(); y = 48; head(); lastDay = ''; }
    if (l.day !== lastDay) p.text(l.day, L + 8, y + 15, { size: 9 });
    lastDay = l.day;
    what.forEach((t, i) => p.text(t, 128, y + 15 + i * 12, { size: 9.5 }));
    sub.forEach((t, i) => p.text(t, 128, y + 15 + what.length * 12 + i * 10, { size: 8, color: grey }));
    p.text(l.hours.toFixed(2), 470, y + 15, { size: 9, right: true }); p.text(money(l.amount, cur), R - 8, y + 15, { size: 9, right: true });
    y += h; p.box(L, y, R - L, 0.7, line);
  }
  for (const g of c.weekly) {
    if (y + 60 > 790) { p.page(); y = 48; }
    y += 8; p.box(L, y, R - L, 24, soft);
    p.text(`${g.cat}, week of ${g.week}`, L + 8, y + 16, { size: 9.5, bold: true }); p.text('Weekly fee', 470, y + 16, { size: 9, right: true, color: grey }); p.text(money(g.amount, cur), R - 8, y + 16, { size: 9.5, bold: true, right: true });
    y += 24;
    for (const l of g.lines) {
      const what = wrap(l.desc || l.cat, 9, 300), h = 10 + what.length * 11 + 10;
      if (y + h > 790) { p.page(); y = 48; }
      p.text(l.day, L + 8, y + 13, { size: 8.5, color: grey }); what.forEach((t, i) => p.text(t, 128, y + 13 + i * 11, { size: 9 })); p.text(l.time, 128, y + 13 + what.length * 11, { size: 8, color: grey });
      p.text(l.hours.toFixed(2), 470, y + 13, { size: 9, right: true }); p.text('included', R - 8, y + 13, { size: 8.5, right: true, color: grey });
      y += h; p.box(L, y, R - L, 0.7, line);
    }
  }
  if (y + 240 > 800) { p.page(); y = 40; }
  y += 24;
  const sums = c.weekly.length ? [['Total hours', c.hours.toFixed(2)], [`Hourly work (${c.hourlyHours.toFixed(2)} h x ${money(c.rate, cur)})`, money(c.services, cur)], ['Weekly fees', money(c.feeTotal, cur)]] : [['Total hours', c.hours.toFixed(2)], ['Rate per hour', money(c.rate, cur)]];
  for (const [a, b, big] of [...sums, [`Total payable (${cur || 'AUD'})`, money(c.fees, cur), true]]) {
    if (big) { p.box(300, y - 9, R - 300, 1.2, dark); y += 8; }
    p.text(a, 300, y, { size: big ? 12 : 10, bold: !!big }); p.text(b, R - 8, y, { size: big ? 12 : 10, bold: !!big, right: true }); y += 18;
  }
  p.text(d.gst ? `Total includes GST of ${money(r2(c.fees / 11), cur)}.` : `No GST has been charged. ${d.legalName || inv.user} is not registered for GST.`, 300, y, { size: 8.5, color: grey }); y += 26;
  p.box(L, y, R - L, 58, soft);
  p.text(`Superannuation (${c.superPct}%): ${money(c.sup, cur)}`, L + 12, y + 18, { size: 10, bold: true });
  wrap(`Paid separately by ${to.invoiceToName || 'the business'} directly to ${d.legalName || inv.user}'s super fund. It is not part of the total payable on this invoice.${d.superFund ? ` Fund: ${d.superFund}.` : ''}`, 9, R - L - 24).forEach((t, i) => p.text(t, L + 12, y + 33 + i * 11, { size: 9, color: grey }));
  y += 78;
  p.text('PAYMENT', L, y, { size: 8, bold: true, color: grey }); y += 15;
  [`Please pay by ${longDate(c.due)} (${c.payDays} days) to:`, `Account name: ${d.accountName}`, `BSB: ${d.bsb.replace(/^(\d{3})(\d{3})$/, '$1-$2')}    Account: ${d.account}`, `Reference: ${c.number}`].forEach(t => { p.text(t, L, y); y += 14; });
  return p.bytes();
}
export async function sendInvoice(env, inv, number, bank = []) {
  const d = parseDetails(inv.details), c = invoiceCalc(inv, { number }), cur = inv.settings.currency, to = inv.settings, period = `${longDate(c.from)} – ${longDate(c.to)}`;
  let lastDay = '';
  const rows = c.lines.map(l => { const day = l.day !== lastDay ? l.day : ''; lastDay = l.day; return [td(day), td(`<b>${esc(l.desc || l.cat)}</b><br><span style="color:#686872;font-size:13px">${l.desc ? esc(l.cat) + ' · ' : ''}${l.time}</span>`), td(l.hours.toFixed(2), 1), td(money(l.amount, cur), 1)]; });
  c.weekly.forEach(g => {
    rows.push([`<td colspan="3" style="padding:9px 10px;background:#f4f4f2;font-weight:700">${esc(g.cat)}, week of ${g.week} <span style="font-weight:400;color:#686872">(weekly fee)</span></td>`, `<td style="padding:9px 10px;background:#f4f4f2;font-weight:700;text-align:right">${money(g.amount, cur)}</td>`]);
    g.lines.forEach(l => rows.push([td(l.day), td(`${esc(l.desc || l.cat)}<br><span style="color:#686872;font-size:13px">${l.time}</span>`), td(l.hours.toFixed(2), 1), td('<span style="color:#686872">included</span>', 1)]));
  });
  const sumRows = c.weekly.length ? [[td('Total hours'), td(c.hours.toFixed(2), 1)], [td(`Hourly work (${c.hourlyHours.toFixed(2)} h × ${money(c.rate, cur)})`), td(money(c.services, cur), 1)], [td('Weekly fees'), td(money(c.feeTotal, cur), 1)]] : [[td('Total hours'), td(c.hours.toFixed(2), 1)], [td('Rate per hour'), td(money(c.rate, cur), 1)]];
  const gstLine = d.gst ? `Total includes GST of ${money(r2(c.fees / 11), cur)}.` : `No GST charged. ${d.legalName} is not registered for GST.`;
  await send(env, to.invoiceToEmail, {
    subject: `${d.gst ? 'Tax invoice' : 'Invoice'} ${c.number} from ${d.legalName}: ${money(c.fees, cur)}`,
    replyTo: d.email || undefined,
    html: layout(`${esc(inv.user)} submitted an invoice`, `${bank.length ? `<p style="background:#fbe9e6;border:1px solid #f1c3bb;color:#9b2f22;border-radius:8px;padding:10px 12px"><b>Bank details changed since the last invoice</b><br>${bank.map(esc).join('<br>')}<br>Call ${esc(inv.user)} and check before you pay.</p>` : ''}<p><b>${esc(c.number)}</b> · ${period}<br>Due ${longDate(c.due)}. The PDF is attached.</p>
${table([['Date'], ['Work done'], ['Hours', 1], ['Amount', 1]], rows)}
${table([['Summary'], ['', 1]], [...sumRows, [td('<b>Total payable</b>'), td(`<b>${money(c.fees, cur)}</b>`, 1)]])}
<p style="color:#686872;font-size:13px;margin:4px 0 14px">${esc(gstLine)}</p>
<p style="background:#f4f4f2;border-radius:8px;padding:10px 12px"><b>Superannuation (${c.superPct}%): ${money(c.sup, cur)}</b><br>Pay this to ${esc(d.legalName)}'s super fund within 7 business days of paying the invoice (Payday Super). It is not part of the amount above.${d.superFund ? `<br>Fund: ${esc(d.superFund)}` : '<br>No super fund details on file yet.'}</p>
<p><b>Pay to</b><br>${esc(d.legalName)}, ABN ${showAbn(d.abn)}<br>Account name: ${esc(d.accountName)}<br>BSB ${d.bsb.replace(/^(\d{3})(\d{3})$/, '$1-$2')} · Account ${esc(d.account)}<br>Reference: ${esc(c.number)}</p>`, env),
    text: `${bank.length ? `BANK DETAILS CHANGED SINCE THE LAST INVOICE\n${bank.join('\n')}\nCall ${inv.user} and check before you pay.\n\n` : ''}${d.gst ? 'Tax invoice' : 'Invoice'} ${c.number} from ${d.legalName} (ABN ${showAbn(d.abn)})\n${period}, due ${longDate(c.due)}\n\n${c.lines.map(l => `${l.day} ${l.time}: ${l.desc || l.cat}${l.desc ? ` (${l.cat})` : ''}, ${l.hours.toFixed(2)} h, ${money(l.amount, cur)}`).join('\n')}${c.weekly.map(g => `\n\n${g.cat}, week of ${g.week}: ${money(g.amount, cur)} (weekly fee)\n${g.lines.map(l => `  ${l.day} ${l.time}: ${l.desc || l.cat}, ${l.hours.toFixed(2)} h`).join('\n')}`).join('')}\n\nTotal hours: ${c.hours.toFixed(2)}\nTotal payable: ${money(c.fees, cur)}\n${gstLine}\n\nSuperannuation (${c.superPct}%): ${money(c.sup, cur)}, paid separately to ${d.legalName}'s super fund${d.superFund ? ` (${d.superFund})` : ''}.\n\nPay to: ${d.accountName}, BSB ${d.bsb.replace(/^(\d{3})(\d{3})$/, '$1-$2')}, account ${d.account}, reference ${c.number}\n\nThe PDF is attached.`,
    attachments: [{ filename: `${c.number}.pdf`, type: 'application/pdf', disposition: 'attachment', content: invoicePdf(inv, c, d) }],
  });
  return c;
}
