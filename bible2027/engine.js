'use strict';
/* Bible 2027 — shared plan engine. Used by the page (app.js) and by the email mailer
   (.github/scripts/bible2027_mailer.mjs), so both compute exactly the same daily readings.
   Needs data.js loaded first. No DOM, no storage. */

const SITE = 'https://thesecuredanalyst.github.io/bible2027/';
const YEAR_START = '2027-01-01';
const DAY_MS = 86400000;
const VPM = 7; // verses per minute, rough reading pace

/* ── Chapters ───────────────────────────────────────── */
const CH = []; // {b, c, w}
const BOOK_START = [];
BOOKS.forEach(([name, chs, verses], b) => {
  BOOK_START[b] = CH.length;
  for (let c = 1; c <= chs; c++) {
    let w = verses / chs;
    if (name === 'Psalms') w = c === 119 ? 176 : c === 117 ? 2 : (verses - 178) / 148;
    CH.push({ b, c, w });
  }
});
const TOTAL_CH = CH.length;
const OT_END = BOOK_START[BOOKS.findIndex(b => b[0] === 'Matthew')];
const bookIdx = name => BOOKS.findIndex(b => b[0] === name);
const range = (a, z) => Array.from({ length: z - a }, (_, i) => a + i);
const bookChapters = b => range(BOOK_START[b], BOOK_START[b] + BOOKS[b][1]);

const pad = n => String(n).padStart(2, '0');
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const iso = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => iso(new Date(parse(s).getTime() + n * DAY_MS));
const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / DAY_MS);
const isISO = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parse(s));

/* ── Plan engine ───────────────────────────────────── */
/* Split an ordered list of chapters into n days of roughly equal reading (by verse weight). */
function split(list, n) {
  const days = Array.from({ length: n }, () => []);
  const W = list.reduce((s, c) => s + CH[c].w, 0);
  let cum = 0;
  for (const c of list) {
    const mid = cum + CH[c].w / 2;
    days[Math.min(n - 1, Math.floor(mid / W * n))].push(c);
    cum += CH[c].w;
  }
  // No empty days when there are enough chapters: borrow from a neighbour.
  if (list.length >= n) for (let guard = 0; guard < n * 4; guard++) {
    const e = days.findIndex(d => d.length === 0);
    if (e < 0) break;
    let l = e - 1; while (l >= 0 && days[l].length < 2) l--;
    let r = e + 1; while (r < n && days[r].length < 2) r++;
    if (l >= 0 && (r >= n || e - l <= r - e)) for (let k = l; k < e; k++) days[k + 1].unshift(days[k].pop());
    else if (r < n) for (let k = r; k > e; k--) days[k - 1].push(days[k].shift());
    else break;
  }
  return days;
}
function buildSchedule(order, n) {
  const all = range(0, TOTAL_CH);
  if (order === 'parallel') {
    const ot = split(all.slice(0, OT_END), n), nt = split(all.slice(OT_END), n);
    return ot.map((d, i) => d.concat(nt[i]));
  }
  return split(all, n);
}

/* ── Labels & links ─────────────────────────────────── */
function groups(list) { // consecutive chapters of the same book → [{b, from, to}]
  const out = [];
  for (const c of [...list].sort((a, b) => a - b)) {
    const { b, c: n } = CH[c]; const last = out[out.length - 1];
    if (last && last.b === b && last.to === n - 1) last.to = n; else out.push({ b, from: n, to: n });
  }
  return out;
}
const gLabel = g => { const n = BOOKS[g.b][0]; return BOOKS[g.b][1] === 1 ? n : g.from === g.to ? `${n} ${g.from}` : `${n} ${g.from}–${g.to}`; };
const gSearch = g => { const n = BOOKS[g.b][0]; return BOOKS[g.b][1] === 1 ? n : g.from === g.to ? `${n} ${g.from}` : `${n} ${g.from}-${g.to}`; };
const label = list => groups(list).map(gLabel).join(' · ');
const refSearch = r => r.replace(/\s*\(.*?\)/g, '').replace(/\s*·\s*/g, '; ');
const minutes = list => Math.max(1, Math.round(list.reduce((s, c) => s + CH[c].w, 0) / VPM));
const fmtMin = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;

/* Week index (0–51) of the 2027 memory verse for a date. */
const weekIdx = d => Math.max(0, Math.min(51, Math.floor(diffDays(YEAR_START, d) / 7)));

/* ntfy phone reminders: one public topic per pace, order, start month and reminder hour
   (Lagos time). Only main challenges whose Day 1 is the 1st of a month in 2027 have a topic. */
const NTFY_HOST = 'ntfy.sh';
const NTFY_HOURS = [7, 8];
const ntfyTopic = (tier, order, start, hour) =>
  TIERS.some(t => t.id === tier) && (order === 'canonical' || order === 'parallel') && /^2027-(0[1-9]|1[0-2])-01$/.test(start || '') && NTFY_HOURS.includes(hour)
    ? `bible2027-${tier}-${order === 'parallel' ? 'p' : 'c'}-${start.slice(5, 7)}-${hour}am` : null;
