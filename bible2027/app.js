'use strict';
/* Bible 2027 — reading challenges, quiz and memory helper.
   Reading progress is stored in this browser (localStorage) only. The optional daily-email
   sign-up sends email, first name and chosen pace to Supabase (see supabase.sql).
   All rendering builds DOM nodes with textContent; no innerHTML with data. */

const KEY = 'bible2027.v1';
const VERSIONS = ['KJV', 'NKJV', 'NIV', 'ESV', 'NLT', 'AMP', 'MSG'];


/* ── DOM helper ─────────────────────────────────────── */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, allowed by the CSP (no inline style attributes)
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : String(k));
  }
  return el;
}
const $ = s => document.querySelector(s);

/* ── Dates (calendar days, UTC maths to avoid DST drift) ── */
function today() {
  const o = new URLSearchParams(location.search).get('today'); // for testing a future date
  if (isISO(o)) return o;
  const n = new Date();
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
}
const nice = (s, opt) => parse(s).toLocaleDateString(undefined, Object.assign({ day: 'numeric', month: 'short', timeZone: 'UTC' }, opt));

/* ── State ──────────────────────────────────────────── */
const blank = () => ({ name: '', version: 'KJV', main: null, quests: {}, activity: {}, journal: {},
  quiz: { answered: 0, correct: 0, sessions: 0, perfect: 0, best: 0, deepPerfect: 0, deepCorrect: 0 }, memory: {}, mail: '', phone: false, ntfyHour: 7, created: today() });
let S = load();
function load() {
  try { const raw = localStorage.getItem(KEY); if (raw) return sanitize(JSON.parse(raw)) || blank(); } catch (e) { /* fall through */ }
  return blank();
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Could not save: storage is full or blocked.'); } }

/* Validate anything read from storage or an imported file. Unknown keys are dropped. */
function sanitize(o) {
  if (!o || typeof o !== 'object') return null;
  const out = blank();
  const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi ? v : null;
  const chList = a => Array.isArray(a) ? [...new Set(a.filter(x => int(x, 0, TOTAL_CH - 1) !== null))] : [];
  const plan = p => {
    if (!p || typeof p !== 'object' || !isISO(p.start) || int(p.days, 1, 400) === null) return null;
    if (!Array.isArray(p.schedule) || p.schedule.length !== p.days) return null;
    return { id: str(p.id, 40), title: str(p.title, 80), tier: str(p.tier, 20), order: str(p.order, 20), start: p.start, days: p.days,
      schedule: p.schedule.map(chList), read: chList(p.read), finished: isISO(p.finished) ? p.finished : null };
  };
  out.name = str(o.name, 40);
  out.version = VERSIONS.includes(o.version) ? o.version : 'KJV';
  out.main = plan(o.main);
  if (o.quests && typeof o.quests === 'object') for (const q of QUESTS) { const p = plan(o.quests[q.id]); if (p) out.quests[q.id] = p; }
  if (o.activity && typeof o.activity === 'object') for (const [d, n] of Object.entries(o.activity)) if (isISO(d) && int(n, 0, 100000) !== null) out.activity[d] = n;
  if (o.journal && typeof o.journal === 'object') for (const [d, t] of Object.entries(o.journal)) if (isISO(d) && typeof t === 'string' && t.trim()) out.journal[d] = t.slice(0, 2000);
  if (o.quiz && typeof o.quiz === 'object') for (const k of Object.keys(out.quiz)) { const v = int(o.quiz[k], 0, 1e7); if (v !== null) out.quiz[k] = v; }
  if (o.memory && typeof o.memory === 'object') for (const [ref, m] of Object.entries(o.memory)) {
    if (VERSES.some(v => v[0] === ref) && m && typeof m === 'object') out.memory[ref] = { mastered: m.mastered === true, best: int(m.best, 0, 100) ?? 0, date: isISO(m.date) ? m.date : null };
  }
  if (isISO(o.created)) out.created = o.created;
  if (['', 'sent', 'active'].includes(o.mail)) out.mail = o.mail;
  out.phone = o.phone === true;
  if (NTFY_HOURS.includes(o.ntfyHour)) out.ntfyHour = o.ntfyHour;
  return out;
}

function newMain(tierId, order, start) {
  const t = TIERS.find(x => x.id === tierId);
  return { id: 'main', title: t.name, tier: t.id, order, start, days: t.days, schedule: buildSchedule(order, t.days), read: [], finished: null };
}
function newQuest(q, start) {
  const list = range(BOOK_START[bookIdx(q.books[0])], BOOK_START[bookIdx(q.books[1])] + BOOKS[bookIdx(q.books[1])][1]);
  return { id: q.id, title: q.name, tier: '', order: 'canonical', start, days: q.days, schedule: split(list, q.days), read: [], finished: null };
}
const planChapters = p => p.schedule.flat();
const readSet = p => new Set(p.read);
const dayIndex = p => diffDays(p.start, today()); // may be <0 (not started) or >= days (past end)
const clampDay = p => Math.max(0, Math.min(p.days - 1, dayIndex(p)));
function dayDone(p, d, rs = readSet(p)) { return p.schedule[d].every(c => rs.has(c)); } // empty days (emptied by a rebalance) count as done
function pct(p) { const tot = planChapters(p).length; return tot ? p.read.length / tot : 0; }
function behind(p) {
  const rs = readSet(p), upto = Math.min(dayIndex(p), p.days); const out = [];
  for (let d = 0; d < upto; d++) if (!dayDone(p, d, rs)) out.push(d);
  return out;
}
/* Spread every unread chapter over the days left (from today to the end date). */
function rebalance(p) {
  const t = clampDay(p); const rs = readSet(p);
  const unread = planChapters(p).filter(c => !rs.has(c));
  const keep = p.schedule.map(d => d.filter(c => rs.has(c)));
  const fresh = split(unread, p.days - t);
  p.schedule = keep.map((d, i) => i < t ? d : d.concat(fresh[i - t]).sort((a, b) => a - b));
}
function setRead(p, chapters, on) {
  const rs = readSet(p); let added = 0;
  for (const c of chapters) { if (on && !rs.has(c)) { rs.add(c); added++; } else if (!on) rs.delete(c); }
  p.read = [...rs];
  if (added) { const t = today(); S.activity[t] = (S.activity[t] || 0) + added; }
  const total = planChapters(p).length;
  if (p.read.length >= total && !p.finished) { p.finished = today(); celebrate(p); }
  if (p.read.length < total) p.finished = null;
  save(); checkBadges();
}

const bgUrl = search => `https://www.biblegateway.com/passage/?search=${encodeURIComponent(search)}&version=${encodeURIComponent(S.version)}`;

/* ── Streaks & badges ───────────────────────────────── */
function streak() {
  let d = today(); if (!S.activity[d]) d = addDays(d, -1);
  let n = 0; while (S.activity[d]) { n++; d = addDays(d, -1); }
  return n;
}
function bestStreak() {
  const ds = Object.keys(S.activity).sort(); let best = 0, run = 0, prev = null;
  for (const d of ds) { run = prev && diffDays(prev, d) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return best;
}
function allRead() { const s = new Set(); if (S.main) S.main.read.forEach(c => s.add(c)); Object.values(S.quests).forEach(p => p.read.forEach(c => s.add(c))); return s; }
function sectionDone(sec, rs) { return BOOKS.every((b, i) => b[3] !== sec || bookChapters(i).every(c => rs.has(c))); }
const mastered = () => Object.values(S.memory).filter(m => m.mastered).length;
const questsDone = () => Object.values(S.quests).filter(p => p.finished).length;

const BADGES = [
  { id: 'first', icon: '🌅', name: 'First Light', desc: 'Read your first chapter', test: rs => rs.size >= 1 },
  { id: 's3', icon: '🔥', name: 'Kindled', desc: 'A 3-day reading streak', test: () => bestStreak() >= 3 },
  { id: 's7', icon: '📅', name: 'One Full Week', desc: 'A 7-day reading streak', test: () => bestStreak() >= 7 },
  { id: 's21', icon: '🧱', name: 'Habit Formed', desc: 'A 21-day reading streak', test: () => bestStreak() >= 21 },
  { id: 's30', icon: '🏔️', name: 'Unbroken Month', desc: 'A 30-day reading streak', test: () => bestStreak() >= 30 },
  { id: 'c100', icon: '💯', name: 'Century', desc: 'Read 100 chapters', test: rs => rs.size >= 100 },
  { id: 'half', icon: '⛰️', name: 'Halfway There', desc: 'Pass 50% of your main challenge', test: () => S.main && pct(S.main) >= 0.5 },
  ...Object.entries(SECTIONS).map(([k, v]) => ({ id: 'sec-' + k, icon: v.icon, name: v.name, desc: `Finish every chapter of ${v.name}`, test: rs => sectionDone(k, rs) })),
  { id: 'ot', icon: '📜', name: 'Old Testament', desc: 'All 929 chapters of the Old Testament', test: rs => range(0, OT_END).every(c => rs.has(c)) },
  { id: 'nt', icon: '✝️', name: 'New Testament', desc: 'All 260 chapters of the New Testament', test: rs => range(OT_END, TOTAL_CH).every(c => rs.has(c)) },
  { id: 'all', icon: '👑', name: 'Genesis to Revelation', desc: 'Read the whole Bible', test: rs => rs.size === TOTAL_CH },
  { id: 'ontime', icon: '🏆', name: 'Finished on Time', desc: 'Complete your main challenge by its end date', test: () => S.main && S.main.finished && diffDays(S.main.finished, addDays(S.main.start, S.main.days - 1)) >= 0 },
  { id: 'blaze', icon: '☄️', name: 'Blaze Finisher', desc: 'Complete the one-month Blaze challenge on time', test: () => S.main && S.main.tier === 'blaze' && S.main.finished && diffDays(S.main.finished, addDays(S.main.start, 29)) >= 0 },
  { id: 'q1', icon: '🗺️', name: 'Side Quest', desc: 'Complete a side quest', test: () => questsDone() >= 1 },
  { id: 'q5', icon: '🧭', name: 'Adventurer', desc: 'Complete 5 side quests', test: () => questsDone() >= 5 },
  { id: 'quiz10', icon: '❓', name: 'Curious', desc: 'Answer 10 quiz questions correctly', test: () => S.quiz.correct >= 10 },
  { id: 'quiz100', icon: '🧠', name: 'Scholar', desc: 'Answer 100 quiz questions correctly', test: () => S.quiz.correct >= 100 },
  { id: 'quizp', icon: '🎯', name: 'Perfect Ten', desc: 'Score 10/10 in a quiz round', test: () => S.quiz.perfect >= 1 },
  { id: 'deep50', icon: '🔬', name: 'Close Reader', desc: 'Answer 50 deep-study questions correctly', test: () => S.quiz.deepCorrect >= 50 },
  { id: 'deepp', icon: '🏺', name: 'Berean', desc: 'Score 10/10 in a deep-study round (Acts 17:11)', test: () => S.quiz.deepPerfect >= 1 },
  { id: 'm1', icon: '💎', name: 'Hidden in My Heart', desc: 'Memorise your first verse', test: () => mastered() >= 1 },
  { id: 'm12', icon: '💍', name: 'Twelve Stones', desc: 'Memorise 12 verses', test: () => mastered() >= 12 },
  { id: 'm52', icon: '👑', name: 'Word Keeper', desc: 'Memorise all 52 verses of 2027', test: () => mastered() >= 52 },
  { id: 'j7', icon: '✍️', name: 'Reflector', desc: 'Write 7 journal notes', test: () => Object.keys(S.journal).length >= 7 },
];
function earned() { const rs = allRead(); return BADGES.filter(b => { try { return !!b.test(rs); } catch (e) { return false; } }).map(b => b.id); }
let known = null;
function checkBadges() {
  const now = earned();
  if (known) for (const id of now) if (!known.includes(id)) { const b = BADGES.find(x => x.id === id); toast(`${b.icon} Badge earned: ${b.name}`); }
  known = now;
}

/* ── UI chrome ──────────────────────────────────────── */
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
function celebrate(p) {
  toast(p.id === 'main' ? '🎉 You finished the whole Bible! Glory to God!' : `🎉 Quest complete: ${p.title}`);
  const box = $('#confetti'); box.replaceChildren();
  const colors = ['#f59e0b', '#f97316', '#10b981', '#8b5cf6', '#dc2626', '#2563eb'];
  for (let i = 0; i < 80; i++) box.append(h('i', { style: `left:${Math.random() * 100}%;background:${colors[i % 6]};animation-delay:${Math.random() * 0.8}s;transform:rotate(${Math.random() * 360}deg)` }));
  setTimeout(() => box.replaceChildren(), 4000);
}
const TABS = [['today', '☀️', 'Today'], ['plan', '🗓️', 'Plan'], ['challenges', '🏁', 'Challenges'], ['quiz', '❓', 'Quiz'], ['memorize', '💎', 'Memorise'], ['badges', '🏅', 'Badges'], ['more', '⚙️', 'More']];
function nav() {
  const cur = route().tab;
  $('#tabs').replaceChildren(...TABS.map(([id, ic, nm]) => h('a', { href: '#' + id, class: 'tab' + (cur === id ? ' on' : '') }, h('span', { class: 'ic' }, ic), h('span', null, nm))));
  const p = S.main;
  $('#top-progress').replaceChildren(p ? h('div', { class: 'tp' }, h('div', { class: 'tp-bar' }, h('i', { style: `width:${(pct(p) * 100).toFixed(1)}%` })), h('span', null, `${Math.floor(pct(p) * 100)}%`), h('span', { class: 'tp-streak', title: 'Reading streak' }, `🔥 ${streak()}`)) : '');
}
function route() { const [tab, arg] = (location.hash.slice(1) || 'today').split('/'); return { tab: TABS.some(t => t[0] === tab) ? tab : 'today', arg }; }
function render(top) {
  nav();
  const [act, token] = location.hash.slice(1).split('/');
  if (act === 'sync') { $('#app').replaceChildren(vSync(token)); window.scrollTo(0, 0); return; }
  if (act === 'confirm' || act === 'unsub') { $('#app').replaceChildren(vEmailLink(act, token)); window.scrollTo(0, 0); return; }
  const { tab, arg } = route();
  const view = { today: vToday, plan: vPlan, challenges: vChallenges, quiz: vQuiz, memorize: vMemorize, badges: vBadges, more: vMore }[tab];
  $('#app').replaceChildren(view(arg));
  if (top === true) window.scrollTo(0, 0);
}
const card = (cls, ...kids) => h('section', { class: 'card ' + (cls || '') }, ...kids);
const btn = (text, onclick, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick }, text);
const bar = v => h('div', { class: 'bar' }, h('i', { style: `width:${Math.min(100, v * 100).toFixed(1)}%` }));
/* Two-step confirm without browser dialogs. */
function confirmBtn(text, sure, action, cls = '') {
  const b = btn(text, () => {
    if (b.dataset.armed) { action(); return; }
    b.dataset.armed = '1'; b.textContent = sure; b.classList.add('armed');
    setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = text; b.classList.remove('armed'); } }, 4000);
  }, cls);
  return b;
}

/* ── Reading card (used by Today and Plan) ──────────── */
function readingCard(p, d, opts = {}) {
  const rs = readSet(p), list = p.schedule[d], date = addDays(p.start, d), done = dayDone(p, d, rs);
  const gs = groups(list);
  const rows = gs.map(g => {
    const chs = list.filter(c => CH[c].b === g.b && CH[c].c >= g.from && CH[c].c <= g.to);
    return h('div', { class: 'passage' },
      h('div', { class: 'p-head' },
        h('a', { href: bgUrl(gSearch(g)), target: '_blank', rel: 'noopener noreferrer', class: 'p-name' }, gLabel(g), h('span', { class: 'ext' }, ' ↗')),
        chs.length > 1 ? btn(chs.every(c => rs.has(c)) ? 'Undo' : 'All read', () => { setRead(p, chs, !chs.every(c => rs.has(c))); render(); }, 'tiny') : null),
      h('div', { class: 'chips' }, chs.map(c => h('button', {
        type: 'button', class: 'chip' + (rs.has(c) ? ' on' : ''), title: `${BOOKS[CH[c].b][0]} ${CH[c].c}`, 'aria-pressed': rs.has(c),
        onclick: () => { setRead(p, [c], !rs.has(c)); render(); },
      }, CH[c].c))));
  });
  return card('reading' + (done ? ' done' : ''),
    h('div', { class: 'r-top' },
      h('div', null, h('div', { class: 'eyebrow' }, opts.eyebrow || `${p.title} · Day ${d + 1} of ${p.days}`), h('h2', null, nice(date, { weekday: 'long', day: 'numeric', month: 'long' }))),
      h('div', { class: 'r-meta' }, h('b', null, list.length), ' chapters', h('br'), '≈ ', fmtMin(minutes(list)))),
    list.length ? rows : h('p', { class: 'muted' }, 'Nothing scheduled for this day.'),
    h('div', { class: 'r-actions' },
      list.length ? h('a', { class: 'btn ghost', href: bgUrl(gs.map(gSearch).join('; ')), target: '_blank', rel: 'noopener noreferrer' }, `Open all in ${S.version} ↗`) : null,
      list.length ? btn(done ? '✓ Day complete (undo)' : 'Mark whole day read', () => { setRead(p, list, !done); render(); }, done ? 'ok' : 'primary') : null));
}

/* ── Views ──────────────────────────────────────────── */
function vToday() {
  const wrap = h('div');
  if (!S.main) { wrap.append(hero(), tierPicker()); return wrap; }
  const p = S.main, di = dayIndex(p), t = today();
  const end = addDays(p.start, p.days - 1);
  wrap.append(statsRow(p));
  if (p.finished) wrap.append(card('win', h('h2', null, '👑 Challenge complete'), h('p', null, `You finished ${p.title} on ${nice(p.finished, { year: 'numeric' })}. Try a side quest, keep memorising, or start a new challenge.`), h('a', { class: 'btn primary', href: '#challenges' }, 'Choose what\'s next')));
  if (di < 0) wrap.append(card('soon', h('div', { class: 'eyebrow' }, 'Get ready'), h('h2', null, `${-di} day${di === -1 ? '' : 's'} until Day 1`),
    h('p', null, `Your ${p.title} challenge starts ${nice(p.start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}. Here is Day 1, so you can prepare. You may start early: ticks count.`)));
  const late = behind(p);
  if (late.length && !p.finished && di < p.days) wrap.append(card('catch',
    h('div', { class: 'eyebrow' }, 'Catch up'),
    h('h3', null, `${late.length} earlier day${late.length > 1 ? 's' : ''} not finished`),
    h('p', null, 'No guilt: grace wins. Read the missed days, or spread every unread chapter evenly over the days you have left.'),
    h('div', { class: 'row' }, late.slice(0, 6).map(d => h('a', { class: 'pill warn', href: `#plan/${d}` }, `Day ${d + 1}`)), late.length > 6 ? h('span', { class: 'muted' }, ` +${late.length - 6} more`) : null),
    h('div', { class: 'row' }, confirmBtn('Rebalance my plan', `Yes, spread them to ${nice(end)}`, () => { rebalance(p); save(); toast('Plan rebalanced: you are on track again.'); render(); }, 'primary'))));
  if (di >= p.days && !p.finished) wrap.append(card('catch', h('h3', null, 'Your end date has passed'), h('p', null, `You have read ${Math.round(pct(p) * 100)}%. Keep going at your own pace: tick off the remaining days in the Plan tab, or start a new challenge.`)));
  if (!p.finished) wrap.append(readingCard(p, clampDay(p), { eyebrow: di < 0 ? `Preview · Day 1 of ${p.days}` : undefined }));
  for (const [id, q] of Object.entries(S.quests)) {
    if (q.finished) continue; const qd = dayIndex(q);
    if (qd < 0) continue;
    wrap.append(readingCard(q, clampDay(q), { eyebrow: `Side quest · ${q.title} · Day ${clampDay(q) + 1} of ${q.days}` }));
  }
  wrap.append(verseMini(), journalCard(t));
  if (!S.phone) wrap.append(phoneCard(true));
  if (mailOn() && S.mail !== 'active') wrap.append(emailCard(true));
  return wrap;
}
function hero() {
  return card('hero',
    h('div', { class: 'eyebrow' }, 'The 2027 Bible Challenge'),
    h('h1', null, 'Read it. Know it. ', h('em', null, 'Hide it in your heart.')),
    h('p', { class: 'lead' }, 'Pick your pace, from the whole Bible in one month to a steady six months. Tick off chapters as you go, keep your streak alive, take quizzes on what you\'ve read and memorise a verse each week.'),
    h('p', { class: 'kjv' }, '"Thy word is a lamp unto my feet, and a light unto my path." Psalm 119:105'));
}
function tierPicker(current) {
  let order = current?.order || 'canonical';
  let start = current?.start || (today() < YEAR_START ? YEAR_START : today());
  const totalV = CH.reduce((s, c) => s + c.w, 0);
  const grid = h('div', { class: 'tiers' }, TIERS.map(t => h('div', { class: 'tier' + (current?.tier === t.id ? ' cur' : '') },
    h('div', { class: 'tier-ic' }, t.icon),
    h('div', { class: 'tier-tag' }, t.tag),
    h('h3', null, t.name),
    h('p', null, t.blurb),
    h('ul', { class: 'facts' },
      h('li', null, h('b', null, Math.round(TOTAL_CH / t.days)), ' chapters a day'),
      h('li', null, '≈ ', h('b', null, fmtMin(Math.round(totalV / t.days / VPM))), ' a day')),
    h('div', { class: 'tier-end', 'data-days': t.days }),
    current?.tier === t.id ? h('div', { class: 'pill' }, 'Your current challenge') :
      current ? confirmBtn(`Switch to ${t.name}`, 'Tap again: progress resets', () => choose(t.id), 'primary') : btn(`Start ${t.name}`, () => choose(t.id), 'primary'))));
  const ends = () => grid.querySelectorAll('.tier-end').forEach(e => { e.textContent = `Finish by ${nice(addDays(start, +e.dataset.days - 1), { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })}`; });
  function choose(id) {
    S.main = newMain(id, order, start); save(); checkBadges();
    toast(`${TIERS.find(t => t.id === id).name} challenge set. Let's go! 🙌`); location.hash = '#today'; render();
  }
  const orderSel = h('select', { onchange: e => { order = e.target.value; } },
    h('option', { value: 'canonical' }, 'Genesis → Revelation (in order)'),
    h('option', { value: 'parallel' }, 'Old + New Testament every day'));
  orderSel.value = order;
  const startIn = h('input', { type: 'date', value: start, min: '2026-12-01', max: '2027-12-31', onchange: e => { if (isISO(e.target.value)) { start = e.target.value; ends(); } } });
  ends();
  return h('div', null,
    card('opts', h('h2', null, current ? 'Change your challenge' : 'Choose your challenge'),
      h('div', { class: 'form-row' },
        h('label', null, 'Reading order', orderSel),
        h('label', null, 'Day 1 is', startIn)),
      h('p', { class: 'muted small' }, 'Daily portions are balanced by verse count, not chapter count, so a long Psalm 119 day is matched by a lighter one.')),
    grid);
}
function statsRow(p) {
  const di = dayIndex(p), rs = readSet(p), tot = planChapters(p).length;
  const doneDays = p.schedule.filter((_, d) => dayDone(p, d, rs)).length;
  const stat = (v, l) => h('div', { class: 'stat' }, h('b', null, v), h('span', null, l));
  return card('statcard',
    h('div', { class: 'stats-top' },
      h('div', null, h('div', { class: 'eyebrow' }, `${TIERS.find(t => t.id === p.tier)?.icon || ''} ${p.title} challenge`), h('h2', null, S.name ? `Keep going, ${S.name}` : 'Keep going')),
      h('div', { class: 'big-pct' }, `${Math.floor(pct(p) * 100)}`, h('small', null, '%'))),
    bar(pct(p)),
    h('div', { class: 'stats' },
      stat(di < 0 ? '–' : Math.min(di + 1, p.days), `day of ${p.days}`),
      stat(`${p.read.length}`, `of ${tot} chapters`),
      stat(doneDays, 'days complete'),
      stat(`🔥 ${streak()}`, 'day streak')));
}
function verseMini() {
  const w = weekIdx(today()), [ref, theme, text] = VERSES[w];
  return card('verse-mini',
    h('div', { class: 'eyebrow' }, `Memory verse · week ${w + 1} · ${theme}`),
    h('blockquote', null, text), h('cite', null, ref + ' (KJV)'),
    h('a', { class: 'btn ghost', href: `#memorize/${w}` }, S.memory[ref]?.mastered ? '✓ Memorised: review' : 'Practise this verse'));
}
function journalCard(date) {
  const ta = h('textarea', { rows: 3, maxlength: 2000, placeholder: 'One thing God showed me today… (saved on this device only)' }, S.journal[date] || '');
  let tmr;
  ta.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => { const v = ta.value.trim(); if (v) S.journal[date] = ta.value.slice(0, 2000); else delete S.journal[date]; save(); checkBadges(); }, 400); });
  return card('journal', h('div', { class: 'eyebrow' }, 'Reflect · S.O.A.P.'),
    h('p', { class: 'muted small' }, 'Scripture: write the verse that stood out. Observation: what does it say? Application: what will I do? Prayer: talk to God about it.'), ta);
}

function vPlan(arg) {
  const p = S.main; const wrap = h('div');
  if (!p) { wrap.append(card('', h('h2', null, 'No challenge yet'), h('p', null, 'Choose a challenge first.'), h('a', { class: 'btn primary', href: '#today' }, 'Choose a challenge'))); return wrap; }
  const sel = arg != null && /^\d+$/.test(arg) ? Math.min(+arg, p.days - 1) : clampDay(p);
  const rs = readSet(p), di = dayIndex(p);
  wrap.append(statsRow(p));
  const grid = h('div', { class: 'daygrid' }, p.schedule.map((list, d) => {
    const st = dayDone(p, d, rs) ? 'done' : d < di ? 'missed' : d === di ? 'today' : 'future';
    const part = list.filter(c => rs.has(c)).length;
    return h('a', { href: `#plan/${d}`, class: `day ${st}${d === sel ? ' sel' : ''}`, title: `${nice(addDays(p.start, d))}: ${label(list)}` },
      h('b', null, d + 1), h('span', null, nice(addDays(p.start, d))), part && st !== 'done' ? h('i', { style: `width:${part / list.length * 100}%` }) : null);
  }));
  wrap.append(card('', h('div', { class: 'legend' }, h('span', { class: 'lg done' }, 'Read'), h('span', { class: 'lg today' }, 'Today'), h('span', { class: 'lg missed' }, 'Missed'), h('span', { class: 'lg future' }, 'Ahead')), grid));
  wrap.append(readingCard(p, sel));
  // Book-by-book progress
  const allCh = new Set(planChapters(p));
  wrap.append(card('books', h('h3', null, 'Book by book'), h('div', { class: 'booklist' }, BOOKS.map((b, i) => {
    const chs = bookChapters(i).filter(c => allCh.has(c)); if (!chs.length) return null;
    const r = chs.filter(c => rs.has(c)).length;
    return h('div', { class: 'bk' + (r === chs.length ? ' full' : '') }, h('span', null, b[0]), h('small', null, `${r}/${chs.length}`), bar(r / chs.length));
  }))));
  return wrap;
}

function vChallenges() {
  const wrap = h('div');
  wrap.append(card('hero slim', h('div', { class: 'eyebrow' }, 'Challenges'), h('h1', null, 'Main challenge + side quests'),
    h('p', { class: 'lead' }, 'Run one main challenge for the whole Bible. Add side quests for extra fire, or if a full-Bible pace is too much right now.')));
  wrap.append(tierPicker(S.main));
  if (S.main) wrap.append(card('', h('h3', null, 'Leave the main challenge'), h('p', { class: 'muted' }, 'This removes the main plan and its ticks. Side quests, quiz and memory progress stay.'),
    confirmBtn('Remove main challenge', 'Tap again to remove', () => { S.main = null; save(); render(); }, 'danger')));
  wrap.append(h('h2', { class: 'section-h' }, '🗺️ Side quests'));
  wrap.append(h('div', { class: 'quests' }, QUESTS.map(q => {
    const p = S.quests[q.id]; const chs = range(BOOK_START[bookIdx(q.books[0])], BOOK_START[bookIdx(q.books[1])] + BOOKS[bookIdx(q.books[1])][1]);
    return h('div', { class: 'quest' + (p?.finished ? ' won' : p ? ' active' : '') },
      h('div', { class: 'q-ic' }, q.icon), h('h3', null, q.name), h('p', null, q.blurb),
      h('div', { class: 'muted small' }, `${chs.length} chapters · ${q.days} day${q.days > 1 ? 's' : ''} · ≈ ${fmtMin(minutes(chs) / q.days | 0 || 1)} a day`),
      p ? h('div', null, bar(pct(p)), h('div', { class: 'small' }, p.finished ? `✓ Completed ${nice(p.finished)}` : `${Math.round(pct(p) * 100)}% · ends ${nice(addDays(p.start, p.days - 1))}`),
        h('div', { class: 'row' }, !p.finished ? h('a', { class: 'btn tiny', href: '#today' }, 'Read today') : null,
          confirmBtn(p.finished ? 'Do it again' : 'Restart', 'Tap again to restart', () => { S.quests[q.id] = newQuest(q, today()); save(); render(); }, 'tiny ghost'),
          confirmBtn('Drop', 'Tap again to drop', () => { delete S.quests[q.id]; save(); render(); }, 'tiny ghost')))
        : btn('Start today', () => { S.quests[q.id] = newQuest(q, today()); save(); toast(`${q.icon} ${q.name} started`); render(); }, 'primary'));
  })));
  return wrap;
}

/* ── Quiz ───────────────────────────────────────────── */
let Q = null; // current round
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function readBooks() { const rs = allRead(); return new Set(BOOKS.map((b, i) => bookChapters(i).some(c => rs.has(c)) ? b[0] : null).filter(Boolean)); }
function startQuiz(mode, book) {
  let pool = QUIZ;
  if (mode === 'read') { const rb = readBooks(); pool = QUIZ.filter(q => !q.b || rb.has(q.b)); }
  if (mode === 'book') pool = QUIZ.filter(q => q.b === book);
  if (mode === 'ot') pool = QUIZ.filter(q => q.b && bookIdx(q.b) < bookIdx('Matthew'));
  if (mode === 'nt') pool = QUIZ.filter(q => q.b && bookIdx(q.b) >= bookIdx('Matthew'));
  if (mode === 'deep') pool = QUIZ.filter(q => q.deep);
  if (mode === 'deepread') { const rb = readBooks(); pool = QUIZ.filter(q => q.deep && rb.has(q.b)); }
  if (mode === 'who') pool = QUIZ.filter(q => q.kind === 'who');
  if (mode === 'link') pool = QUIZ.filter(q => q.kind === 'link');
  if (!pool.length) { toast('Read a few chapters first to unlock this round.'); return; }
  const qs = shuffle(pool).slice(0, 10).map(q => ({ ...q, opts: shuffle(q.o), pick: null }));
  Q = { mode, qs, i: 0, score: 0 };
  render();
}
function vQuiz() {
  const wrap = h('div');
  if (!Q) {
    const rb = readBooks(); const readable = QUIZ.filter(q => !q.b || rb.has(q.b)).length;
    const deepN = QUIZ.filter(q => q.deep).length, deepRead = QUIZ.filter(q => q.deep && rb.has(q.b)).length;
    const bookSel = h('select', null, [...new Set(QUIZ.filter(q => q.b).map(q => q.b))].map(b => h('option', { value: b }, `${b} (${QUIZ.filter(q => q.b === b).length})`)));
    wrap.append(card('hero slim', h('div', { class: 'eyebrow' }, 'Bible quiz'), h('h1', null, 'How well do you know it?'),
      h('p', { class: 'lead' }, `${QUIZ.length} questions, 10 per round, each with its Bible reference so you can check the answer yourself. The "What I've read" round only asks about books you have started.`)),
      h('div', { class: 'quiz-modes' },
        h('div', { class: 'qm' }, h('h3', null, '📖 What I\'ve read'), h('p', null, readable >= 4 ? `${readable} questions unlocked so far` : 'Read a few chapters to unlock more'), btn('Start round', () => startQuiz('read'), 'primary')),
        h('div', { class: 'qm' }, h('h3', null, '🎲 Whole Bible'), h('p', null, 'Random mix from Genesis to Revelation'), btn('Start round', () => startQuiz('all'), 'primary')),
        h('div', { class: 'qm' }, h('h3', null, '📜 Old Testament'), h('p', null, 'Patriarchs, kings and prophets'), btn('Start round', () => startQuiz('ot'))),
        h('div', { class: 'qm' }, h('h3', null, '✝️ New Testament'), h('p', null, 'Gospels, Acts and the letters'), btn('Start round', () => startQuiz('nt'))),
        h('div', { class: 'qm deep' }, h('h3', null, '🔬 Deep study'), h('p', null, `${deepN} detail questions: names, numbers, places and exact wording. Only careful readers pass.`), btn('Start round', () => startQuiz('deep'), 'primary')),
        h('div', { class: 'qm deep' }, h('h3', null, '📖🔬 Deep: what I\'ve read'), h('p', null, deepRead ? `${deepRead} deep questions on books you have started` : 'Start reading to unlock deep questions on your books'), btn('Start round', () => startQuiz('deepread'), 'primary')),
        h('div', { class: 'qm deep' }, h('h3', null, '🗣️ Who said it?'), h('p', null, `${QUIZ.filter(q => q.kind === 'who').length} famous lines. Name the speaker.`), btn('Start round', () => startQuiz('who'))),
        h('div', { class: 'qm deep' }, h('h3', null, '🔗 Old in the New'), h('p', null, 'Where does the New Testament quote or point back to the Old?'), btn('Start round', () => startQuiz('link'))),
        h('div', { class: 'qm' }, h('h3', null, '🔎 One book'), bookSel, btn('Start round', () => startQuiz('book', bookSel.value)))),
      card('', h('h3', null, 'Your quiz record'), h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('b', null, S.quiz.sessions), h('span', null, 'rounds')),
        h('div', { class: 'stat' }, h('b', null, S.quiz.correct), h('span', null, 'correct')),
        h('div', { class: 'stat' }, h('b', null, S.quiz.answered ? Math.round(S.quiz.correct / S.quiz.answered * 100) + '%' : '–'), h('span', null, 'accuracy')),
        h('div', { class: 'stat' }, h('b', null, S.quiz.perfect), h('span', null, 'perfect rounds')))));
    return wrap;
  }
  if (Q.i >= Q.qs.length) {
    const n = Q.qs.length;
    wrap.append(card('hero slim center', h('div', { class: 'eyebrow' }, 'Round complete'), h('h1', null, `${Q.score} / ${n}`),
      h('p', { class: 'lead' }, Q.score === n ? 'Perfect! "Study to shew thyself approved unto God." 2 Timothy 2:15' : Q.score >= n * 0.7 ? 'Well done! Keep reading, keep growing.' : 'Every question is a reason to read. Check the references below.'),
      h('div', { class: 'row center' }, btn('Play again', () => startQuiz(Q.mode, Q.qs[0]?.b), 'primary'), btn('Back to quizzes', () => { Q = null; render(); }))),
      card('', h('h3', null, 'Review'), Q.qs.map(q => h('div', { class: 'review ' + (q.pick === q.o[0] ? 'right' : 'wrong') },
        h('div', null, q.q), h('div', { class: 'small' }, q.pick === q.o[0] ? '✓ ' : `✗ You said "${q.pick}". `, `Answer: ${q.o[0]} · `,
          h('a', { href: bgUrl(refSearch(q.r)), target: '_blank', rel: 'noopener noreferrer' }, q.r + ' ↗'))))));
    return wrap;
  }
  const q = Q.qs[Q.i], answered = q.pick != null;
  wrap.append(card('quiz',
    h('div', { class: 'q-top' }, h('span', { class: 'eyebrow' }, `Question ${Q.i + 1} of ${Q.qs.length}${q.b ? ' · ' + q.b : ''}${q.deep ? ' · 🔬 ' + ({ who: 'Who said it?', link: 'Old in the New', meaning: 'Meaning' }[q.kind] || 'Deep study') : ''}`), h('span', { class: 'row tight' }, h('span', { class: 'pill' }, `Score ${Q.score}`), btn('Quit', () => { Q = null; render(); }, 'tiny ghost'))),
    bar(Q.i / Q.qs.length),
    h('h2', { class: 'q-text' }, q.q),
    h('div', { class: 'answers' }, q.opts.map(o => h('button', {
      type: 'button', disabled: answered,
      class: 'ans' + (answered && o === q.o[0] ? ' right' : '') + (answered && o === q.pick && o !== q.o[0] ? ' wrong' : ''),
      onclick: () => {
        q.pick = o; const ok = o === q.o[0]; if (ok) Q.score++;
        S.quiz.answered++; if (ok) S.quiz.correct++; if (ok && q.deep) S.quiz.deepCorrect++;
        if (Q.i === Q.qs.length - 1) { S.quiz.sessions++; S.quiz.best = Math.max(S.quiz.best, Q.score); if (Q.score === Q.qs.length && Q.qs.length >= 10) { S.quiz.perfect++; if (Q.qs.every(x => x.deep)) S.quiz.deepPerfect++; } }
        save(); checkBadges(); render();
      },
    }, o))),
    answered ? h('div', { class: 'q-foot' },
      h('span', null, q.pick === q.o[0] ? '✓ Correct! ' : '✗ Not quite. ', h('a', { href: bgUrl(refSearch(q.r)), target: '_blank', rel: 'noopener noreferrer' }, 'Read ' + q.r + ' ↗')),
      btn(Q.i === Q.qs.length - 1 ? 'See results' : 'Next →', () => { Q.i++; render(); }, 'primary')) : null));
  return wrap;
}

/* ── Memorise ───────────────────────────────────────── */

const words = t => t.split(/\s+/).filter(Boolean);
const norm = w => w.toLowerCase().replace(/[^a-z0-9']/g, '').replace(/'/g, '');
function score(target, typed) { // word-level LCS, as a percentage of the target
  const a = words(target).map(norm).filter(Boolean), b = words(typed).map(norm).filter(Boolean);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  // which target words were matched
  const hit = new Array(a.length).fill(false); let i = a.length, j = b.length;
  while (i > 0 && j > 0) { if (a[i - 1] === b[j - 1]) { hit[i - 1] = true; i--; j--; } else if (dp[i - 1][j] >= dp[i][j - 1]) i--; else j--; }
  const extra = Math.max(0, b.length - dp[a.length][b.length]);
  return { pct: Math.max(0, Math.round((dp[a.length][b.length] - extra * 0.5) / a.length * 100)), hit };
}
let memMode = 'read', hidePct = 30, seed = 1;
function vMemorize(arg) {
  const wrap = h('div'), cw = weekIdx(today());
  const idx = arg != null && /^\d+$/.test(arg) ? Math.min(51, +arg) : cw;
  const [ref, theme, text] = VERSES[idx];
  const m = S.memory[ref] || { mastered: false, best: 0, date: null };
  wrap.append(card('hero slim', h('div', { class: 'eyebrow' }, 'Memorise · 52 verses for 2027'),
    h('h1', null, 'Hide the Word in your heart'),
    h('p', { class: 'lead' }, 'One verse a week. Read it, look at the first letters, fill in the gaps, then type it from memory. Score 90% or more to mark it memorised.'),
    h('div', { class: 'stats' }, h('div', { class: 'stat' }, h('b', null, mastered()), h('span', null, 'memorised')), h('div', { class: 'stat' }, h('b', null, `Week ${cw + 1}`), h('span', null, 'this week')))));
  const body = h('div', { class: 'mem-body' });
  const tw = words(text);
  const draw = () => {
    body.replaceChildren();
    if (memMode === 'read') body.append(h('blockquote', { class: 'mem-text' }, text));
    if (memMode === 'letters') body.append(h('blockquote', { class: 'mem-text letters' }, tw.map(w => { const mm = w.match(/^([^A-Za-z]*)([A-Za-z])[A-Za-z']*(.*)$/); return (mm ? mm[1] + mm[2] + mm[3] : w) + ' '; }).join('')),
      h('p', { class: 'muted small' }, 'Say the whole verse aloud using only the first letter of each word.'));
    if (memMode === 'gaps') {
      const rnd = i => { const x = Math.sin((i + 1) * 9301 + seed * 49297) * 233280; return x - Math.floor(x); };
      const slider = h('input', { type: 'range', min: 10, max: 100, step: 10, value: hidePct, oninput: e => { hidePct = +e.target.value; draw(); } });
      body.append(h('div', { class: 'row' }, h('label', { class: 'small' }, `Hide ${hidePct}% of words `, slider), btn('Shuffle', () => { seed++; draw(); }, 'tiny ghost')),
        h('blockquote', { class: 'mem-text' }, tw.map((w, i) => rnd(i) < hidePct / 100
          ? h('button', { type: 'button', class: 'gap', title: 'Tap to peek', onclick: e => { e.target.textContent = w + ' '; e.target.classList.add('peek'); } }, w.replace(/[A-Za-z']/g, '_') + ' ')
          : w + ' ')),
        h('p', { class: 'muted small' }, 'Say the verse aloud and fill each blank. Tap a blank to peek. Raise the slider as you improve.'));
    }
    if (memMode === 'type') {
      const ta = h('textarea', { rows: 4, placeholder: 'Type the verse from memory…', autocapitalize: 'off', spellcheck: 'false' });
      const out = h('div');
      body.append(ta, h('div', { class: 'row' }, btn('Check', () => {
        const r = score(text, ta.value);
        const cur = S.memory[ref] || { mastered: false, best: 0, date: null };
        cur.best = Math.max(cur.best, r.pct);
        if (r.pct >= 90 && !cur.mastered) { cur.mastered = true; cur.date = today(); toast(`💎 ${ref} memorised!`); }
        S.memory[ref] = cur; save(); checkBadges();
        out.replaceChildren(h('div', { class: 'mem-score ' + (r.pct >= 90 ? 'good' : r.pct >= 60 ? 'mid' : 'low') }, `${r.pct}%`),
          h('blockquote', { class: 'mem-text' }, tw.map((w, i) => h('span', { class: r.hit[i] ? 'hit' : 'miss' }, w + ' '))),
          h('p', { class: 'muted small' }, r.pct >= 90 ? 'Excellent! Come back tomorrow and type it again to make it stick.' : 'Red words were missed. Go back to Gaps for a minute, then try again.'));
      }, 'primary')), out);
    }
  };
  const modes = [['read', '1 · Read'], ['letters', '2 · First letters'], ['gaps', '3 · Gaps'], ['type', '4 · Type it']];
  const modeBar = h('div', { class: 'seg' }, modes.map(([k, n]) => h('button', { type: 'button', class: memMode === k ? 'on' : '', onclick: () => { memMode = k; render(); } }, n)));
  draw();
  wrap.append(card('mem',
    h('div', { class: 'q-top' }, h('span', { class: 'eyebrow' }, `Week ${idx + 1} · ${theme} · ${nice(addDays(YEAR_START, idx * 7), { day: 'numeric', month: 'short' })}`),
      m.mastered ? h('span', { class: 'pill ok' }, '✓ Memorised') : m.best ? h('span', { class: 'pill' }, `Best ${m.best}%`) : null),
    h('h2', null, ref), modeBar, body,
    h('div', { class: 'row between' },
      idx > 0 ? h('a', { class: 'btn ghost tiny', href: `#memorize/${idx - 1}` }, '← Previous') : h('span'),
      h('a', { class: 'btn ghost tiny', href: bgUrl(ref.replace('Psalm ', 'Psalms ')), target: '_blank', rel: 'noopener noreferrer' }, `Context in ${S.version} ↗`),
      idx < 51 ? h('a', { class: 'btn ghost tiny', href: `#memorize/${idx + 1}` }, 'Next →') : h('span'))));
  wrap.append(card('', h('h3', null, 'All 52 verses'), h('div', { class: 'vgrid' }, VERSES.map(([r, th], i) =>
    h('a', { href: `#memorize/${i}`, class: 'v' + (i === idx ? ' sel' : '') + (S.memory[r]?.mastered ? ' ok' : '') + (i === cw ? ' now' : '') },
      h('small', null, `W${i + 1}`), h('span', null, r))))));
  return wrap;
}

/* ── Badges ─────────────────────────────────────────── */
function vBadges() {
  const got = new Set(earned());
  const rs = allRead();
  return h('div', null,
    card('hero slim', h('div', { class: 'eyebrow' }, 'Badges'), h('h1', null, `${got.size} of ${BADGES.length} earned`),
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('b', null, rs.size), h('span', null, 'unique chapters read')),
        h('div', { class: 'stat' }, h('b', null, `🔥 ${streak()}`), h('span', null, 'current streak')),
        h('div', { class: 'stat' }, h('b', null, bestStreak()), h('span', null, 'best streak')),
        h('div', { class: 'stat' }, h('b', null, Object.values(S.activity).reduce((a, b) => a + b, 0)), h('span', null, 'chapters ticked')))),
    h('div', { class: 'badges' }, BADGES.map(b => h('div', { class: 'badge' + (got.has(b.id) ? ' got' : '') }, h('div', { class: 'b-ic' }, b.icon), h('b', null, b.name), h('small', null, b.desc)))),
    heatmap());
}
function heatmap() {
  const start = '2027-01-01'; const first = parse(start).getUTCDay();
  const cells = [];
  for (let i = 0; i < first; i++) cells.push(h('i', { class: 'pad' }));
  for (let d = 0; d < 365; d++) {
    const ds = addDays(start, d), n = S.activity[ds] || 0;
    cells.push(h('i', { class: 'l' + (n === 0 ? 0 : n < 4 ? 1 : n < 10 ? 2 : n < 25 ? 3 : 4) + (ds === today() ? ' t' : ''), title: `${nice(ds, { weekday: 'short', year: 'numeric' })}: ${n} chapter${n === 1 ? '' : 's'}` }));
  }
  return card('', h('h3', null, 'Your 2027 in the Word'), h('div', { class: 'heat' }, cells), h('p', { class: 'muted small' }, 'Each square is a day. The darker it is, the more chapters you ticked that day.'));
}

/* ── More: settings, share, calendar, backup, tips ──── */
function vMore() {
  const nameIn = h('input', { type: 'text', maxlength: 40, value: S.name, placeholder: 'Your first name (optional)', oninput: e => { S.name = e.target.value.slice(0, 40); save(); } });
  const verSel = h('select', { onchange: e => { if (VERSIONS.includes(e.target.value)) { S.version = e.target.value; save(); toast(`Links now open in ${S.version}`); } } }, VERSIONS.map(v => h('option', { value: v }, v)));
  verSel.value = S.version;
  const file = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden', onchange: importFile });
  return h('div', null,
    mailOn() ? emailCard(false) : null,
    card('', h('h2', null, 'Settings'), h('div', { class: 'form-row' }, h('label', null, 'Name', nameIn), h('label', null, 'Translation for reading links', verSel)),
      h('p', { class: 'muted small' }, 'Passages open on BibleGateway.com. Memory verses use the King James Version (public domain).')),
    card('', h('h2', null, 'Invite others'), h('p', null, 'The challenge is better together. Share your progress with your family, cell group or church WhatsApp group.'),
      h('div', { class: 'share-preview' }, shareText()),
      h('div', { class: 'row' },
        navigator.share ? btn('Share…', () => navigator.share({ title: 'Bible 2027 Challenge', text: shareText(), url: SITE }).catch(() => {}), 'primary') : null,
        h('a', { class: 'btn primary', href: 'https://wa.me/?text=' + encodeURIComponent(shareText() + '\n' + SITE), target: '_blank', rel: 'noopener noreferrer' }, 'Share on WhatsApp'),
        btn('Copy text', () => navigator.clipboard?.writeText(shareText() + '\n' + SITE).then(() => toast('Copied!'), () => toast('Copy failed'))))),
    phoneCard(false),
    card('', h('h2', null, 'Calendar reminders'), h('p', null, 'Download your plan as a calendar file. Every day becomes an event listing its reading, with a 6:00 am reminder. It works with Google Calendar, Outlook and Apple Calendar.'),
      h('div', { class: 'row' },
        S.main ? btn(`Download ${S.main.title} plan (.ics)`, () => downloadICS(S.main), 'primary') : h('span', { class: 'muted' }, 'Choose a main challenge first.'),
        Object.values(S.quests).filter(q => !q.finished).map(q => btn(`${q.title} (.ics)`, () => downloadICS(q), 'ghost')))),
    card('', h('h2', null, 'Backup & move devices'), h('p', null, 'Your progress lives only in this browser. Export a backup file now and then, and import it on a new phone or laptop.'),
      h('div', { class: 'row' }, btn('Export backup', exportFile, 'primary'), btn('Import backup', () => file.click()), file,
        confirmBtn('Reset everything', 'Tap again: erase all progress', () => { S = blank(); save(); known = null; checkBadges(); Q = null; location.hash = '#today'; render(); }, 'danger'))),
    tips());
}
function shareText() {
  const p = S.main; const who = S.name ? `${S.name} here! ` : '';
  if (!p) return `${who}I'm joining the 2027 Bible Challenge: the whole Bible in 1 to 6 months, with quizzes and a memory verse every week. Come read with me 📖`;
  const di = dayIndex(p);
  if (p.finished) return `${who}I finished the whole Bible with the ${p.title} challenge (${p.days} days)! 👑 Your turn: pick a pace from 1 to 6 months 📖`;
  return `${who}I'm on the ${p.title} challenge: the whole Bible in ${p.days} days. ${di < 0 ? `We start ${nice(p.start, { day: 'numeric', month: 'long' })}.` : `Day ${Math.min(di + 1, p.days)}, ${Math.floor(pct(p) * 100)}% read, 🔥 ${streak()}-day streak.`} Join me 📖`;
}
function downloadFile(name, type, text) {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function downloadICS(p) {
  const esc = s => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const fold = line => { const out = []; let s = line; while (s.length > 70) { out.push(s.slice(0, 70)); s = ' ' + s.slice(70); } out.push(s); return out.join('\r\n'); };
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Bible 2027 Challenge//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc('Bible 2027 · ' + p.title)}`];
  p.schedule.forEach((list, d) => {
    const ds = addDays(p.start, d).replace(/-/g, ''), de = addDays(p.start, d + 1).replace(/-/g, '');
    L.push('BEGIN:VEVENT', `UID:b27-${p.id}-${p.start}-${d}@thesecuredanalyst.github.io`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ds}`, `DTEND;VALUE=DATE:${de}`, 'TRANSP:TRANSPARENT',
      fold(`SUMMARY:${esc(`📖 Day ${d + 1}/${p.days}: ${label(list)}`)}`),
      fold(`DESCRIPTION:${esc(`${p.title}: ${list.length} chapters, about ${fmtMin(minutes(list))}.\nTick them off at ${SITE}`)}`),
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT6H', 'DESCRIPTION:Bible reading', 'END:VALARM', 'END:VEVENT');
  });
  L.push('END:VCALENDAR');
  downloadFile(`bible2027-${p.id}.ics`, 'text/calendar', L.join('\r\n'));
}
function exportFile() { downloadFile(`bible2027-backup-${today()}.json`, 'application/json', JSON.stringify(S)); }
function importFile(e) {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (f.size > 2_000_000) { toast('That file is too large to be a backup.'); return; }
  f.text().then(t => {
    let o; try { o = JSON.parse(t); } catch (err) { toast('Not a valid backup file.'); return; }
    const clean = sanitize(o); if (!clean) { toast('Not a valid backup file.'); return; }
    S = clean; save(); known = null; checkBadges(); toast('Backup restored ✓'); render();
  });
}
function tips() {
  const T = [
    ['⏰', 'Same time, same place', 'Tie reading to something you already do every day: after morning prayer, at lunch, or before bed. A habit beats motivation.'],
    ['🎧', 'Listen when you can\'t sit', 'Use an audio Bible on the commute or in traffic, then tick the chapters. For Blaze and Marathon, audio is a lifesaver.'],
    ['🤝', 'Get a reading partner', 'Pick the same challenge as a friend or spouse and send each other your progress every Sunday. Accountability doubles completion.'],
    ['👨‍👩‍👧', 'Read aloud as a family', 'One chapter at dinner, with each person reading a few verses. Children remember what they hear their parents read.'],
    ['✍️', 'S.O.A.P. one verse', 'Don\'t only cover ground. Each day, write down one verse and what it means for you. Knowing the Bible means letting it read you.'],
    ['💎', 'One verse a week', 'Practise the weekly memory verse for 2 minutes a day. By December you will carry 52 verses with you everywhere.'],
    ['❓', 'Quiz on Sundays', 'Play a "What I\'ve read" round each week. Missing a question is a nudge to go back and look.'],
    ['🗺️', 'Use side quests', 'If the full-Bible pace feels heavy, keep going but add short wins: Mark in a Day, Proverbs in a Month.'],
    ['🔁', 'Behind? Rebalance, don\'t quit', 'Missing days is normal. Tap "Rebalance" to spread what\'s left over the remaining days, and keep walking.'],
    ['🙏', 'Pray before you read', '"Open thou mine eyes, that I may behold wondrous things out of thy law." (Psalm 119:18) Ask the Author to teach you.'],
    ['📱', 'Start a church group', 'Share this page in your church WhatsApp group with one start date. Post one encouragement and one verse each day.'],
    ['📚', 'Use one Bible', 'Read from one physical Bible all year and underline as you go. It becomes a record of the year God spoke to you.'],
  ];
  return card('', h('h2', null, 'How to actually read it and know it'), h('div', { class: 'tips' }, T.map(([i, t, d]) => h('div', { class: 'tip' }, h('div', { class: 'tip-ic' }, i), h('b', null, t), h('p', null, d)))));
}

/* ── Email sign-up (Supabase, double opt-in) ──────── */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function mailOn() {
  return typeof B27_SUPABASE_URL === 'string' && /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(B27_SUPABASE_URL) && typeof B27_SUPABASE_KEY === 'string' && B27_SUPABASE_KEY.length > 20;
}
async function rpc(fn, args) {
  const headers = { 'Content-Type': 'application/json', apikey: B27_SUPABASE_KEY };
  if (!B27_SUPABASE_KEY.startsWith('sb_')) headers.Authorization = `Bearer ${B27_SUPABASE_KEY}`; // legacy anon JWT
  const r = await fetch(`${B27_SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args), credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function emailCard(compact) {
  const p = S.main;
  const email = h('input', { type: 'email', required: true, maxlength: 254, autocomplete: 'email', placeholder: 'you@example.com' });
  const name = h('input', { type: 'text', maxlength: 40, autocomplete: 'given-name', value: S.name, placeholder: 'First name (optional)' });
  const tier = h('select', null, TIERS.map(t => h('option', { value: t.id }, `${t.name}: ${t.days} days`)));
  tier.value = p?.tier || 'ninety';
  const order = h('select', null, h('option', { value: 'canonical' }, 'Genesis → Revelation'), h('option', { value: 'parallel' }, 'Old + New every day'));
  order.value = p?.order || 'canonical';
  const start = h('input', { type: 'date', value: p?.start || (today() < YEAR_START ? YEAR_START : today()), min: '2026-12-01', max: '2027-12-31' });
  const trap = h('input', { type: 'text', tabindex: '-1', autocomplete: 'off', class: 'hp', 'aria-hidden': 'true' }); // bots fill this
  const consent = h('input', { type: 'checkbox', required: true });
  const msg = h('p', { class: 'small', role: 'status' });
  const go = h('button', { type: 'submit', class: 'btn primary' }, 'Send me the daily reading');
  const form = h('form', { class: 'mailform', novalidate: true, onsubmit: async e => {
    e.preventDefault();
    const em = email.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em) || em.length > 254) { msg.textContent = 'Please enter a valid email address.'; email.focus(); return; }
    if (!consent.checked) { msg.textContent = 'Please tick the box to agree to receive the emails.'; return; }
    if (!isISO(start.value)) { msg.textContent = 'Please choose a start date.'; return; }
    go.disabled = true; msg.textContent = 'Sending…';
    try {
      const res = trap.value ? 'ok' : await rpc('b27_subscribe', { p_email: em, p_first_name: name.value.trim().slice(0, 40), p_tier: tier.value, p_order: order.value, p_start: start.value, p_version: S.version });
      if (res === 'ok') { S.mail = 'sent'; save(); form.replaceChildren(h('p', { class: 'ok-msg' }, `📬 Almost done! We're sending a confirmation link to ${em}. Open it within 14 days to start your daily reading emails. It can take up to 15 minutes; check Spam or Promotions too.`)); return; }
      msg.textContent = res === 'busy' ? 'Lots of people are signing up right now. Please try again in an hour.' : 'Something in the form was not accepted. Please check it and try again.';
    } catch (err) { msg.textContent = 'Could not reach the sign-up service. Check your connection and try again.'; }
    go.disabled = false;
  } },
    h('label', null, 'Email', email), h('label', null, 'First name', name),
    h('label', null, 'Pace', tier), h('label', null, 'Order', order), h('label', null, 'Day 1', start), trap,
    h('label', { class: 'consent' }, consent, h('span', null, 'Yes, email me each morning with my reading. I can unsubscribe with one click in any email. My email is used only for this and deleted when I unsubscribe.')),
    h('div', { class: 'row' }, go), msg);
  return card('mail' + (compact ? ' compact' : ''),
    h('div', { class: 'eyebrow' }, '📬 Daily email'),
    h('h2', null, S.mail === 'sent' ? 'Waiting for your confirmation' : 'Get each day\'s reading by email'),
    h('p', { class: 'muted small' }, S.mail === 'sent' ? 'Open the link we emailed you. Lost it? Sign up again below and we will resend it.' : 'Every morning at 7:00 am (Lagos time): your passages with links, how long they take, and the memory verse of the week.'),
    form);
}
function vEmailLink(act, token) {
  const box = card('hero slim center', h('div', { class: 'eyebrow' }, '📬 Daily email'), h('h1', null, 'One moment…'));
  if (!mailOn() || !UUID.test(token || '')) { box.querySelector('h1').textContent = 'This link is not valid.'; return box; }
  history.replaceState(null, '', location.pathname + location.search + '#today'); // keep the token out of history
  const set = (t, p) => { box.querySelector('h1').textContent = t; box.append(h('p', { class: 'lead' }, p), h('a', { class: 'btn primary', href: '#today' }, 'Go to my reading')); };
  rpc(act === 'confirm' ? 'b27_confirm' : 'b27_unsubscribe', { p_token: token }).then(r => {
    if (act === 'unsub') { S.mail = ''; save(); set('You are unsubscribed', 'Your email address has been deleted from the list. Your reading progress on this device is unchanged. God bless your reading!'); return; }
    if (r === 'ok' || r === 'already') { S.mail = 'active'; save(); set('You\'re subscribed! 🎉', 'Your daily reading will arrive each morning at 7:00 am (Lagos time), starting on your Day 1. Every email has a one-click unsubscribe link.'); }
    else if (r === 'expired') set('That link has expired', 'Please sign up again from the Today page.');
    else set('Link not found', 'It may already have been used to unsubscribe, or it was copied incompletely.');
  }).catch(() => set('Could not reach the server', 'Please check your connection and open the link again.'));
  return box;
}

/* ── Phone: copy the plan by QR code, morning reminders by ntfy ── */
/* Sync link: #sync/1.<tier>.<c|p>.<YYYYMMDD>.<r|->.<read chapters>. Read chapters are ranges in base 36
   (a-b_c), or, when that is longer, '~' + a base64url bitmap of all 1189 chapters. No personal data. */
function syncPayload(p) {
  const ids = [...p.read].sort((a, b) => a - b), parts = [];
  for (let i = 0; i < ids.length; i++) {
    let j = i; while (j + 1 < ids.length && ids[j + 1] === ids[j] + 1) j++;
    parts.push(j > i ? `${ids[i].toString(36)}-${ids[j].toString(36)}` : ids[i].toString(36)); i = j;
  }
  const moved = JSON.stringify(p.schedule) !== JSON.stringify(buildSchedule(p.order, p.days));
  let reads = parts.join('_');
  if (reads.length > 200) {
    const bytes = new Uint8Array(Math.ceil(TOTAL_CH / 8)); ids.forEach(c => { bytes[c >> 3] |= 128 >> (c & 7); });
    reads = '~' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  return ['1', p.tier, p.order === 'parallel' ? 'p' : 'c', p.start.replace(/-/g, ''), moved ? 'r' : '-', reads].join('.');
}
function parseSync(s) {
  const m = /^1\.([a-z]{2,20})\.([cp])\.(\d{4})(\d{2})(\d{2})\.([r-])\.([0-9a-z_-]{0,4000}|~[A-Za-z0-9_-]{199})$/.exec(s || '');
  if (!m || !TIERS.some(t => t.id === m[1])) return null;
  const start = `${m[3]}-${m[4]}-${m[5]}`;
  if (!isISO(start) || iso(parse(start)) !== start || start < '2026-01-01' || start > '2028-12-31') return null;
  const read = new Set();
  if (m[7][0] === '~') {
    let bin; try { bin = atob(m[7].slice(1).replace(/-/g, '+').replace(/_/g, '/') + '='); } catch (e) { return null; }
    for (let c = 0; c < TOTAL_CH; c++) if (bin.charCodeAt(c >> 3) & (128 >> (c & 7))) read.add(c);
    return { tier: m[1], order: m[2] === 'p' ? 'parallel' : 'canonical', start, moved: m[6] === 'r', read };
  }
  for (const part of m[7] ? m[7].split('_') : []) {
    const [a, b = a, extra] = part.split('-');
    if (extra !== undefined || !a || !b) return null;
    const x = parseInt(a, 36), y = parseInt(b, 36);
    if (!(x >= 0 && y >= x && y < TOTAL_CH)) return null;
    for (let c = x; c <= y; c++) read.add(c);
  }
  return { tier: m[1], order: m[2] === 'p' ? 'parallel' : 'canonical', start, moved: m[6] === 'r', read };
}
const syncUrl = p => `${SITE}#sync/${syncPayload(p)}`;

function vSync(payload) {
  const d = parseSync(payload);
  const box = card('hero slim center', h('div', { class: 'eyebrow' }, '📱 From your other device'));
  if (!d) { box.append(h('h1', null, 'This link is not valid.'), h('p', { class: 'lead' }, 'Scan the QR code again, holding the phone steady.'), h('a', { class: 'btn primary', href: '#today' }, 'Go to my reading')); return box; }
  const t = TIERS.find(x => x.id === d.tier);
  const same = S.main && S.main.tier === d.tier && S.main.order === d.order && S.main.start === d.start;
  box.append(h('h1', null, same ? 'Update this device?' : 'Copy this plan here?'),
    h('p', { class: 'lead' }, `${t.name} · ${t.days} days · ${d.order === 'parallel' ? 'Old + New every day' : 'Genesis → Revelation'} · Day 1 on ${nice(d.start, { day: 'numeric', month: 'long', year: 'numeric' })} · ${d.read.size} chapters read`),
    h('p', { class: 'muted' }, same ? 'Ticks from both devices are combined. Nothing is removed.'
      : S.main ? `This replaces the main challenge on this device (${S.main.title}, ${S.main.read.length} chapters ticked). Side quests, quiz and memory progress stay.`
      : 'Side quests, quiz and memory progress on this device are not affected.'),
    h('div', { class: 'row center' },
      btn(same ? 'Yes, update it' : 'Yes, copy it here', () => {
        const p = same ? S.main : newMain(d.tier, d.order, d.start);
        const rs = readSet(p); d.read.forEach(c => rs.add(c)); p.read = [...rs];
        if (d.moved && !same && dayIndex(p) > 0) rebalance(p);
        const total = planChapters(p).length;
        p.finished = p.read.length >= total ? (p.finished || today()) : null;
        S.main = p; save(); checkBadges();
        history.replaceState(null, '', location.pathname + location.search + '#more');
        toast('Plan copied to this device ✓'); render(true);
      }, 'primary'),
      h('a', { class: 'btn ghost', href: '#today' }, 'No thanks')));
  return box;
}

const APPS = [['Google Play', 'https://play.google.com/store/apps/details?id=io.heckel.ntfy'], ['F-Droid', 'https://f-droid.org/en/packages/io.heckel.ntfy/'], ['App Store (iPhone)', 'https://apps.apple.com/us/app/ntfy/id1625396347']];
function phoneCard(compact) {
  const p = S.main;
  const head = [h('div', { class: 'eyebrow' }, '📱 On your phone'), h('h2', null, 'Reading reminder on your phone')];
  if (!p) return card('phone', ...head, h('p', { class: 'muted' }, 'Choose a main challenge first. Then you can copy it to your phone and get a 7 am or 8 am reminder there.'));
  const topic = ntfyTopic(p.tier, p.order, p.start, S.ntfyHour);
  const hourSel = h('select', { onchange: e => { const v = +e.target.value; if (NTFY_HOURS.includes(v)) { S.ntfyHour = v; save(); render(); } } }, NTFY_HOURS.map(x => h('option', { value: x }, `${x}:00 am`)));
  hourSel.value = String(S.ntfyHour);
  const link = (text, href) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
  const steps = topic ? h('ol', { class: 'steps' },
    h('li', null, 'Install the free ', h('b', null, 'ntfy'), ' app: ', APPS.map(([n, u], i) => [i ? ' · ' : '', link(n, u)])),
    h('li', null, h('label', { class: 'inline' }, 'Choose your reminder time: ', hourSel)),
    h('li', null, 'Subscribe to your plan\'s reminders:',
      h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: `ntfy://${NTFY_HOST}/${topic}?display=${encodeURIComponent('Bible 2027 · ' + p.title + ' · ' + S.ntfyHour + 'am')}` }, 'Subscribe in ntfy (Android)'),
        btn('Copy topic', () => navigator.clipboard?.writeText(topic).then(() => toast('Topic copied'), () => toast('Copy failed')))),
      h('p', { class: 'small muted' }, 'iPhone, or if the button does nothing: open ntfy, tap +, and enter ', h('code', null, topic), '.')),
    h('li', null, `Every morning at ${S.ntfyHour}:00 am (Lagos time) the day's reading arrives. Tap it to open this page and tick it off. Changed the time? Subscribe again, and unsubscribe from the old one in ntfy.`))
    : h('p', null, `Phone reminders go out for challenges whose Day 1 is the 1st of a month in 2027, so everyone on the same pace reads together. Yours starts on ${nice(p.start, { day: 'numeric', month: 'long', year: 'numeric' })}. To get them, choose a Day 1 on the 1st in `, h('a', { href: '#challenges' }, 'Challenges'), '.');
  const side = h('div', { class: 'qrside' }, qrSvg(syncUrl(p), 'QR code: open this plan on your phone'),
    h('p', { class: 'small muted' }, 'Scan with your phone camera to copy your plan and ticks to the phone, then follow the steps there. Scan again any time to bring the phone up to date.'));
  return card('phone' + (compact ? ' compact' : ''), ...head,
    h('div', { class: 'phone-grid' }, side, h('div', null, steps,
      topic ? h('p', { class: 'small muted' }, 'No account and no email. These reminders are a public broadcast to everyone on the same plan, so anyone with the topic name can see them.') : null,
      compact ? h('div', { class: 'row' }, btn('Done, hide this', () => { S.phone = true; save(); toast('Hidden. It is still under More.'); render(); }, 'ghost tiny')) : null)));
}

/* ── Boot ───────────────────────────────────────────── */
window.addEventListener('hashchange', () => render(true));
known = earned();
render();
