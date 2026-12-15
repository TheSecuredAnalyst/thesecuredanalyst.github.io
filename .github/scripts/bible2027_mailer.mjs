#!/usr/bin/env node
/*
 * Bible 2027 mailer: confirmation emails and the 5:30am daily reading.
 * Run by .github/workflows/bible2027-mailer.yml. Node 20+, no dependencies.
 *
 *   JOB                    confirmations | daily   (daily also sends pending confirmations)
 *   SUPABASE_URL           https://<ref>.supabase.co
 *   SUPABASE_SERVICE_KEY   secret (service_role / sb_secret_) key — never in the page
 *   BREVO_API_KEY          Brevo API v3 key
 *   MAIL_FROM              verified sender, e.g. bible@yourdomain.com
 *   MAIL_FROM_NAME         optional, default "Bible 2027"
 *   MAIL_REPLY_TO          optional reply-to address
 *   B27_TODAY              optional YYYY-MM-DD to act as if it were that Lagos day
 *   DRY_RUN                "1" = write previews to ./mail-preview/ and send/update nothing
 *
 * Safe to run twice: each subscriber's last_sent_on is set right after their
 * email goes out, and the daily query skips anyone already sent today.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = k => (process.env[k] || '').trim();
const JOB = env('JOB') || 'confirmations';
const DRY = env('DRY_RUN') === '1';
const SB_URL = env('SUPABASE_URL').replace(/\/+$/, '');
const SB_KEY = env('SUPABASE_SERVICE_KEY');
const BREVO = env('BREVO_API_KEY');
const FROM = env('MAIL_FROM');
const FROM_NAME = env('MAIL_FROM_NAME') || 'Bible 2027';
const REPLY_TO = env('MAIL_REPLY_TO');
const BREVO_URL = /^http:\/\/127\.0\.0\.1:\d+\//.test(env('BREVO_API_URL')) ? env('BREVO_API_URL') : 'https://api.brevo.com/v3/smtp/email'; // local test override only

const missing = [['SUPABASE_URL', SB_URL], ['SUPABASE_SERVICE_KEY', SB_KEY]].concat(DRY ? [] : [['BREVO_API_KEY', BREVO], ['MAIL_FROM', FROM]]).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) { console.error(`Missing settings: ${missing.join(', ')}`); process.exit(1); }
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(SB_URL) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(SB_URL)) { console.error('SUPABASE_URL looks wrong.'); process.exit(1); }

/* The page's own data and plan engine, so emails match the site exactly. */
const ctx = vm.createContext({});
vm.runInContext(['data.js', 'engine.js'].map(f => fs.readFileSync(path.join(ROOT, 'bible2027', f), 'utf8')).join('\n') +
  '\n;globalThis.E = { BOOKS, TIERS, VERSES, SITE, buildSchedule, groups, gLabel, gSearch, label, minutes, fmtMin, addDays, diffDays, weekIdx };', ctx);
const E = ctx.E;
const SITE = E.SITE;

const lagosToday = () => new Date(Date.now() + 3600e3).toISOString().slice(0, 10); // Africa/Lagos = UTC+1, no DST
const TODAY = /^\d{4}-\d{2}-\d{2}$/.test(env('B27_TODAY')) ? env('B27_TODAY') : lagosToday();
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Actions logs are public for a public repo: never print an address.
const redact = t => String(t).replace(/[^\s"'<>@]+@[^\s"'<>@]+\.[a-z]{2,}/gi, '[email]');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const longDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/* ── Supabase REST (service key) ── */
async function sb(pathAndQuery, opt = {}) {
  const headers = { apikey: SB_KEY, 'Content-Type': 'application/json', ...(opt.headers || {}) };
  if (!SB_KEY.startsWith('sb_')) headers.Authorization = `Bearer ${SB_KEY}`; // legacy JWT keys
  const r = await fetch(`${SB_URL}/rest/v1/${pathAndQuery}`, { ...opt, headers });
  if (!r.ok) throw new Error(`Supabase ${opt.method || 'GET'} ${pathAndQuery.split('?')[0]} → ${r.status} ${redact((await r.text()).slice(0, 200))}`);
  return r.status === 204 ? null : r.json();
}
const patch = (id, body) => DRY ? null : sb(`b27_subscribers?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify(body), headers: { Prefer: 'return=minimal' } });

/* ── Brevo ── */
let previewN = 0;
async function send(to, name, subject, html, text, unsubUrl) {
  if (DRY) {
    const dir = path.join(ROOT, 'mail-preview'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${String(++previewN).padStart(3, '0')}.html`), `<!-- To: ${esc(to)} | ${esc(subject)} -->\n${html}`);
    return;
  }
  const body = { sender: { name: FROM_NAME, email: FROM }, to: [{ email: to, ...(name ? { name } : {}) }], subject, htmlContent: html, textContent: text };
  if (REPLY_TO) body.replyTo = { email: REPLY_TO };
  if (unsubUrl) body.headers = { 'List-Unsubscribe': `<${unsubUrl}>` };
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(BREVO_URL, { method: 'POST', headers: { 'api-key': BREVO, 'Content-Type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) return;
    const detail = redact((await r.text()).slice(0, 300));
    if ((r.status === 429 || r.status >= 500) && attempt < 4) { await sleep(2000 * attempt); continue; }
    throw new Error(`Brevo ${r.status}: ${detail}`);
  }
}

/* ── Email layout (inline styles only: Gmail and Outlook strip <style>) ── */
function shell(preheader, bodyHtml, footerHtml) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>Bible 2027</title></head>
<body style="margin:0;padding:0;background:#f3efe7;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3efe7;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fdfbf7;border:1px solid #e5ddd0;">
<tr><td style="background:#0d1526;padding:18px 26px;font-family:Georgia,serif;font-size:22px;font-weight:bold;color:#ffffff;"><span style="color:#f59e0b;">✝</span> Bible <span style="color:#f59e0b;">2027</span></td></tr>
<tr><td style="padding:26px 26px 8px;font-family:Georgia,'Times New Roman',serif;color:#1f2937;">${bodyHtml}</td></tr>
<tr><td style="padding:16px 26px 24px;border-top:1px solid #e5ddd0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#64748b;">${footerHtml}</td></tr>
</table></td></tr></table></body></html>`;
}
const P = (t, extra = '') => `<p style="margin:0 0 14px;font-size:16px;line-height:1.65;${extra}">${t}</p>`;
const button = (href, label) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 20px;"><tr><td style="background:#f97316;border-radius:8px;"><a href="${esc(href)}" style="display:inline-block;padding:13px 22px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;">${esc(label)}</a></td></tr></table>`;
const bg = (search, version) => `https://www.biblegateway.com/passage/?search=${encodeURIComponent(search)}&version=${encodeURIComponent(version)}`;

function confirmEmail(s) {
  const link = `${SITE}#confirm/${s.confirm_token}`;
  const tier = E.TIERS.find(t => t.id === s.tier);
  const hi = s.first_name ? `Hello ${esc(s.first_name)},` : 'Hello,';
  const html = shell('One click to start your daily Bible reading emails.',
    P(hi) + P(`Please confirm that you want the daily reading for the <b>${esc(tier.name)}</b> challenge (${tier.days} days, starting ${esc(longDate(s.start_date))}).`) +
    button(link, 'Yes, send me the daily reading') +
    P('If you did not sign up, ignore this email. Unconfirmed addresses are deleted after 14 days.', 'font-size:14px;color:#64748b;'),
    `You are receiving this one email because this address was entered at <a href="${SITE}" style="color:#b45309;">${SITE}</a>.`);
  const text = `${s.first_name ? 'Hello ' + s.first_name : 'Hello'},\n\nConfirm your daily Bible reading emails (${tier.name}, ${tier.days} days, starting ${longDate(s.start_date)}):\n${link}\n\nIf you did not sign up, ignore this email. Unconfirmed addresses are deleted after 14 days.`;
  return { subject: 'Confirm your Bible 2027 daily reading', html, text };
}

function dailyEmail(s, d, schedule) {
  const tier = E.TIERS.find(t => t.id === s.tier);
  const list = schedule[Math.max(0, d)];
  const gs = E.groups(list);
  const verse = E.VERSES[E.weekIdx(TODAY)];
  const unsub = `${SITE}#unsub/${s.unsub_token}`;
  const pre = d < 0;                    // the day before Day 1
  const last = d === tier.days - 1;
  const dayTitle = pre ? `Tomorrow is Day 1 of ${tier.days}` : `Day ${d + 1} of ${tier.days}`;
  const short = gs.length > 3 ? `${E.gLabel(gs[0])} to ${E.gLabel(gs[gs.length - 1])}` : E.label(list);
  const subject = pre ? `Your ${tier.name} challenge starts tomorrow: ${short}` : `${dayTitle} · ${short}`;
  const greet = pre ? 'Your journey through the whole Bible begins tomorrow. Here is your first reading, so you can set aside the time.'
    : last ? 'This is the final day of your challenge. Finish strong! 👑'
    : d === 0 ? 'Day 1! You\'re starting the most important book in the world. Let\'s go.'
    : 'Here is today\'s reading.';
  const passages = gs.map(g => `<tr><td style="padding:10px 0;border-top:1px dashed #e5ddd0;"><a href="${esc(bg(E.gSearch(g), s.version))}" style="font-size:18px;font-weight:bold;color:#0d1526;text-decoration:none;">${esc(E.gLabel(g))} <span style="color:#b45309;font-size:14px;">↗</span></a></td></tr>`).join('');
  const html = shell(`${dayTitle}: ${E.label(list)}`,
    `<div style="font-family:Consolas,Menlo,monospace;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#b45309;margin:0 0 6px;">${esc(tier.name)} challenge · ${esc(longDate(TODAY))}</div>` +
    `<h1 style="margin:0 0 12px;font-size:26px;line-height:1.2;color:#0d1526;">${esc(dayTitle)}</h1>` +
    P(`${s.first_name ? 'Good morning, ' + esc(s.first_name) + '. ' : 'Good morning. '}${greet}`) +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;">${passages}</table>` +
    P(`${list.length} chapter${list.length > 1 ? 's' : ''} · about ${esc(E.fmtMin(E.minutes(list)))} · links open in ${esc(s.version)}`, 'font-size:14px;color:#64748b;') +
    button(bg(gs.map(E.gSearch).join('; '), s.version), pre ? 'Preview Day 1' : 'Read it all') +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;"><tr><td style="background:#f8f2e6;border-left:4px solid #f59e0b;padding:16px 18px;">` +
    `<div style="font-family:Consolas,Menlo,monospace;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#b45309;margin:0 0 8px;">Memory verse · week ${E.weekIdx(TODAY) + 1}</div>` +
    `<div style="font-size:17px;line-height:1.6;font-style:italic;">“${esc(verse[2])}”</div><div style="margin-top:6px;font-weight:bold;color:#b45309;">${esc(verse[0])} (KJV)</div></td></tr></table>` +
    P(`Tick off your chapters, take a quiz and practise the verse at <a href="${SITE}" style="color:#b45309;">${SITE.replace('https://', '')}</a>.`, 'font-size:14px;'),
    `You signed up for the Bible 2027 daily reading (${esc(tier.name)}, from ${esc(longDate(s.start_date))}).<br><a href="${esc(unsub)}" style="color:#b45309;">Unsubscribe</a> and your address is deleted.`);
  const text = `${dayTitle} (${tier.name})\n\n${gs.map(g => `• ${E.gLabel(g)}: ${bg(E.gSearch(g), s.version)}`).join('\n')}\n\n${list.length} chapters, about ${E.fmtMin(E.minutes(list))}.\n\nMemory verse: "${verse[2]}" ${verse[0]} (KJV)\n\n${SITE}\n\nUnsubscribe: ${unsub}`;
  return { subject, html, text, unsub };
}

/* ── Jobs ── */
async function confirmations() {
  const rows = await sb('b27_subscribers?status=eq.pending&confirm_sent_at=is.null&confirm_sends=lt.3&select=*&order=id&limit=100');
  let n = 0;
  for (const s of rows) {
    try {
      const m = confirmEmail(s);
      await send(s.email, s.first_name, m.subject, m.html, m.text);
      await patch(s.id, { confirm_sent_at: new Date().toISOString(), confirm_sends: s.confirm_sends + 1 });
      n++; await sleep(150);
    } catch (e) { console.error(`Confirmation to subscriber #${s.id} failed: ${redact(e.message)}`); }
  }
  console.log(`Confirmations sent: ${n} of ${rows.length} pending.`);
}

async function daily() {
  const rows = await sb(`b27_subscribers?status=eq.active&or=(last_sent_on.is.null,last_sent_on.lt.${TODAY})&select=*&order=id`);
  const cache = new Map();
  let sent = 0, skipped = 0, failed = 0;
  for (const s of rows) {
    const tier = E.TIERS.find(t => t.id === s.tier);
    const d = E.diffDays(s.start_date, TODAY);
    if (!tier || d < -1 || d >= tier.days) { skipped++; continue; } // not started yet, or finished
    const key = `${s.tier}:${s.reading_order}`;
    if (!cache.has(key)) cache.set(key, E.buildSchedule(s.reading_order, tier.days));
    try {
      const m = dailyEmail(s, d, cache.get(key));
      await send(s.email, s.first_name, m.subject, m.html, m.text, m.unsub);
      await patch(s.id, { last_sent_on: TODAY });
      sent++; await sleep(150);
    } catch (e) { failed++; console.error(`Daily email to subscriber #${s.id} failed: ${redact(e.message)}`); }
  }
  console.log(`Daily ${TODAY}: sent ${sent}, not in their challenge window ${skipped}, failed ${failed}, due ${rows.length}.`);
  if (rows.length > 280) console.warn('Over 280 subscribers due today: Brevo\'s free plan sends 300 a day. Consider upgrading.');
  if (failed) process.exitCode = 1;
}

try {
  if (!DRY) await sb('rpc/b27_cleanup', { method: 'POST', body: '{}' }).then(n => n && console.log(`Removed ${n} unconfirmed sign-ups older than 14 days.`));
  await confirmations();
  if (JOB === 'daily') await daily();
} catch (e) {
  console.error(redact(e.message));
  process.exit(1);
}
