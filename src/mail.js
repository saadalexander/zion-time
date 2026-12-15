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
export const queued = (env, m, to = null) => env.DB.prepare('INSERT INTO outbox (id, subject, html, body, created, to_addr) VALUES (?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), m.subject, m.html, m.text, Date.now(), to);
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
// The same numbers as the invoice on screen: hours rounded per day, then wages, then super.
export function invoiceSums(inv) {
  const days = [];
  inv.weeks.forEach(start => {
    const mon = weekMonday(start);
    for (let i = 0; i < 7; i++) {
      const a = start + i * D, list = inv.entries.filter(e => e.start >= a && e.start < a + D);
      if (list.length) days.push({ date: mon + i * D, hours: r2(list.reduce((s, e) => s + e.end - e.start, 0) / H), acts: [...new Set(list.map(e => e.cat))].join(', ') });
    }
  });
  const hours = r2(days.reduce((s, d) => s + d.hours, 0)), wages = r2(hours * inv.rate), sup = r2(wages * inv.super / 100), mon = weekMonday(inv.start);
  const initials = inv.user.split(/\s+/).map(w => w[0] || '').join('').toUpperCase();
  return { days, hours, wages, sup, total: r2(wages + sup), from: mon, to: mon + 13 * D, number: `INV-${new Date(mon).toISOString().slice(0, 10).replace(/-/g, '')}-${initials}` };
}
function invoicePdf(inv, s, today) {
  const p = new Pdf(), L = 48, R = 547, cur = inv.settings.currency, grey = [0.408, 0.408, 0.447], dark = [0.082, 0.106, 0.122], white = [1, 1, 1], line = [0.894, 0.894, 0.878];
  p.text('INVOICE', L, 70, { size: 24, bold: true }); p.text(s.number, L, 88, { color: grey });
  p.text(`Date: ${longDate(today)}`, R, 62, { right: true }); p.text(`Period: ${longDate(s.from)} - ${longDate(s.to)}`, R, 77, { right: true });
  p.text('FROM', L, 124, { size: 8, bold: true, color: grey }); p.text('BILL TO', 320, 124, { size: 8, bold: true, color: grey });
  let y = 139; p.text(inv.user, L, y, { bold: true });
  wrap(inv.details, 10, 250).forEach(l => { y += 14; p.text(l, L, y); });
  p.text(inv.settings.invoiceToName || '', 320, 139, { bold: true }); p.text(inv.settings.invoiceToEmail || '', 320, 153);
  y = Math.max(y, 153) + 26;
  const head = () => { p.box(L, y, R - L, 22, dark); [['Date', L + 8], ['Work', 130]].forEach(([t, x]) => p.text(t, x, y + 14.5, { size: 9, bold: true, color: white })); [['Hours', 405], ['Rate', 470], ['Amount', R - 8]].forEach(([t, x]) => p.text(t, x, y + 14.5, { size: 9, bold: true, color: white, right: true })); y += 22; };
  head();
  for (const d of s.days) {
    const lines = wrap(d.acts, 9, 225), h = 10 + lines.length * 12;
    if (y + h > 790) { p.page(); y = 48; head(); }
    p.text(dayName(d.date), L + 8, y + 14.5, { size: 9 }); lines.forEach((l, i) => p.text(l, 130, y + 14.5 + i * 12, { size: 9, color: grey }));
    p.text(d.hours.toFixed(2), 405, y + 14.5, { size: 9, right: true }); p.text(money(inv.rate, cur), 470, y + 14.5, { size: 9, right: true }); p.text(money(r2(d.hours * inv.rate), cur), R - 8, y + 14.5, { size: 9, right: true });
    y += h; p.box(L, y, R - L, 0.7, line);
  }
  if (y + 100 > 800) { p.page(); y = 40; }
  y += 24;
  for (const [a, b, big] of [['Total hours', s.hours.toFixed(2)], [`Wages (${s.hours.toFixed(2)} h x ${money(inv.rate, cur)})`, money(s.wages, cur)], [`Superannuation (${inv.super}%)`, money(s.sup, cur)], [`Total (${cur || 'AUD'})`, money(s.total, cur), true]]) {
    if (big) { p.box(320, y - 9, R - 320, 1.2, dark); y += 8; }
    p.text(a, 320, y, { size: big ? 12 : 10, bold: !!big }); p.text(b, R - 8, y, { size: big ? 12 : 10, bold: !!big, right: true }); y += 18;
  }
  return p.bytes();
}
export async function sendInvoice(env, inv) {
  const s = invoiceSums(inv), cur = inv.settings.currency, today = Date.now() + weekMonday(inv.start) - inv.start, period = `${longDate(s.from)} – ${longDate(s.to)}`;
  const sums = [['Total hours', s.hours.toFixed(2)], ['Wages', money(s.wages, cur)], [`Superannuation (${inv.super}%)`, money(s.sup, cur)], ['<b>Total</b>', `<b>${money(s.total, cur)}</b>`]];
  await send(env, inv.settings.invoiceToEmail, {
    subject: `Invoice ${s.number} from ${inv.user}: ${money(s.total, cur)}`,
    html: layout(`${esc(inv.user)} submitted an invoice`, `<p><b>${s.number}</b><br>${period}<br>The PDF is attached.</p>${table([['Date'], ['Work'], ['Hours', 1]], s.days.map(d => [td(dayName(d.date)), td(esc(d.acts)), td(d.hours.toFixed(2), 1)]))}${table([['Summary'], ['', 1]], sums.map(([a, b]) => [td(a), td(b, 1)]))}<p style="white-space:pre-line"><b>Payment details</b>\n${esc(inv.details)}</p>`, env),
    text: `Invoice ${s.number} from ${inv.user}\n${period}\n\n${s.days.map(d => `${dayName(d.date)}: ${d.hours.toFixed(2)} h, ${d.acts}`).join('\n')}\n\nTotal hours: ${s.hours.toFixed(2)}\nWages: ${money(s.wages, cur)}\nSuperannuation (${inv.super}%): ${money(s.sup, cur)}\nTotal: ${money(s.total, cur)}\n\nPayment details\n${inv.details}\n\nThe PDF is attached.`,
    attachments: [{ filename: `${s.number}.pdf`, type: 'application/pdf', disposition: 'attachment', content: invoicePdf(inv, s, today) }],
  });
  return s;
}
