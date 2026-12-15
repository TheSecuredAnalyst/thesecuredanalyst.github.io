#!/usr/bin/env node
/*
 * Bible 2027 phone reminders through ntfy (https://ntfy.sh). Run by
 * .github/workflows/bible2027-ntfy.yml. Node 20+, no dependencies, no secrets.
 *
 * Each main challenge that starts on the 1st of a month in 2027 has two public topics,
 * one for a 7am and one for an 8am reminder (see ntfyTopic in bible2027/engine.js). The
 * evening before, this script queues the next morning's reading on every active topic,
 * scheduled by ntfy itself for that hour, Lagos time, so a late GitHub cron start does
 * not make the reminder late.
 *
 *   B27_TARGET   optional YYYY-MM-DD: the Lagos day to send for (default: tomorrow)
 *   TEST_TOPIC   optional: send only the first reminder, to this topic, TEST_DELAY_MIN
 *                minutes from now (default 10). For checking delivery on a phone.
 *   DRY_RUN      "1" = print the messages, send nothing
 *   NTFY_URL     local test override only (http://127.0.0.1:<port>)
 *
 * Safe to run twice: before publishing it reads the topic's queued and recent
 * messages and skips the topic if that day's reminder is already there.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = k => (process.env[k] || '').trim();
const DRY = env('DRY_RUN') === '1';

const ctx = vm.createContext({});
vm.runInContext(['data.js', 'engine.js'].map(f => fs.readFileSync(path.join(ROOT, 'bible2027', f), 'utf8')).join('\n') +
  '\n;globalThis.E = { TIERS, VERSES, SITE, NTFY_HOST, NTFY_HOURS, ntfyTopic, buildSchedule, groups, gSearch, label, minutes, fmtMin, addDays, diffDays, weekIdx };', ctx);
const E = ctx.E;
const NTFY = /^http:\/\/127\.0\.0\.1:\d+$/.test(env('NTFY_URL')) ? env('NTFY_URL') : `https://${E.NTFY_HOST}`;

const lagosToday = () => new Date(Date.now() + 3600e3).toISOString().slice(0, 10); // Africa/Lagos = UTC+1, no DST
const TARGET = /^\d{4}-\d{2}-\d{2}$/.test(env('B27_TARGET')) ? env('B27_TARGET') : E.addDays(lagosToday(), 1);
const TEST = /^[-_A-Za-z0-9]{8,64}$/.test(env('TEST_TOPIC')) ? env('TEST_TOPIC') : '';
const now = () => Math.floor(Date.now() / 1000);
const atHour = hour => TEST ? now() + 60 * (Number(env('TEST_DELAY_MIN')) || 10)
  : Math.floor(Date.parse(`${TARGET}T${String(hour).padStart(2, '0')}:00:00+01:00`) / 1000);
if (!DRY && !TEST && atHour(8) - now() > 3 * 86400 - 600) { console.error(`${TARGET} is too far ahead: ntfy queues messages up to 3 days.`); process.exit(1); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const short = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const long = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const bg = s => `https://www.biblegateway.com/passage/?search=${encodeURIComponent(s)}&version=KJV`;

/* ntfy.sh lets an anonymous client burst about 60 requests, then about one every 5 s. */
let calls = 0;
async function call(url, opt) {
  if (++calls > 45) await sleep(5500);
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, opt);
    if (r.status === 429 && attempt < 4) { await sleep(15000 * attempt); continue; }
    return r;
  }
}

/* Every message on a topic in the last 72 hours, queued ones included. */
async function existingTitles(topic) {
  const r = await call(`${NTFY}/${topic}/json?poll=1&sched=1&since=72h`);
  if (!r.ok) throw new Error(`poll ${topic} → ${r.status}`);
  return new Set((await r.text()).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } })
    .filter(m => m.event === 'message').map(m => m.title));
}

function messages() {
  const out = [];
  const verse = E.VERSES[E.weekIdx(TARGET)];
  for (const t of E.TIERS) for (const order of ['canonical', 'parallel']) {
    let sched = null;
    for (let m = 1; m <= 12; m++) {
      const start = `2027-${String(m).padStart(2, '0')}-01`, i = E.diffDays(start, TARGET);
      if (i < -1 || i >= t.days) continue;
      sched = sched || E.buildSchedule(order, t.days);
      for (const hour of E.NTFY_HOURS) {
      const topic = E.ntfyTopic(t.id, order, start, hour), at = atHour(hour);
      const day = sched[Math.max(0, i)], gs = E.groups(day);
      const what = `${E.label(day)}\n${day.length} chapter${day.length > 1 ? 's' : ''} · about ${E.fmtMin(E.minutes(day))}`;
      if (i === -1) {
        out.push({ topic, at, title: `Bible 2027 starts tomorrow · ${t.name}`, tags: ['sunrise'],
          message: `Day 1 is ${long(start)}:\n${what}\n\nPick your time and place tonight. You've got this!` });
      } else {
        const last = i === t.days - 1;
        out.push({ topic, at, title: `Day ${i + 1} of ${t.days} · ${short(TARGET)}`, tags: [last ? 'crown' : 'book'],
          message: `${what}${last ? '\n\nLast day! Finish strong 👑' : ''}\n\nMemory verse, ${verse[0]}: "${verse[2]}"`,
          actions: [{ action: 'view', label: 'Read (KJV)', url: bg(gs.map(E.gSearch).join('; ')) }, { action: 'view', label: 'Tick it off', url: E.SITE + '#today' }] });
      }
      }
    }
  }
  return out;
}

let list = messages();
if (TEST) list = list.slice(0, 1).map(m => ({ ...m, topic: TEST, title: `[Test] ${m.title}` }));
console.log(`Bible 2027 ntfy: ${list.length} reminder(s) for ${TARGET}${TEST ? ' (test topic)' : ', at 7:00 and 8:00 Lagos'}${DRY ? ' (dry run)' : ''}`);
let sent = 0, skipped = 0, failed = 0;
for (const msg of list) {
  if (DRY) { console.log(`\n── ${msg.topic}\n${msg.title}\n${msg.message}`); continue; }
  try {
    if ((await existingTitles(msg.topic)).has(msg.title)) { skipped++; continue; }
    const { at, ...rest } = msg;
    const body = { ...rest, click: E.SITE + '#today' };
    if (at - now() > 30) body.delay = String(at); // ntfy holds it until then; if that time has passed, send now
    const r = await call(`${NTFY}/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`publish → ${r.status} ${(await r.text()).slice(0, 200)}`);
    sent++;
  } catch (e) { failed++; console.error(`${msg.topic}: ${e.message}`); }
}
if (!DRY) console.log(`Queued ${sent}, already there ${skipped}, failed ${failed}.`);
if (failed) process.exit(1);
