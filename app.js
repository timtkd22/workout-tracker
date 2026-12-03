'use strict';

/* ---------- Constants & small helpers ---------- */
const STORE = 'wt-state-v2';
const SYNC_KEY = 'wt-sync-v1';
const GIST_FILE = 'workout-tracker-data.json';
const BUILTIN_FILES = ['programs/back-to-fitness.json'];
const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=Workout%20tracker%20sync';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now();
const uid = () => now().toString(36) + Math.random().toString(36).slice(2, 7);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayStart = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const fmtNum = (n) => (Math.round(n * 10) / 10).toLocaleString();
const fmtDate = (t, o = { day: 'numeric', month: 'short' }) => new Date(t).toLocaleDateString(undefined, o);
const weekStart = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime(); };

function fmtClock(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
// "25" = 25 minutes, "25:30" = 25 min 30 s, "1:02:03" = 1 h 2 min 3 s
function parseClock(str) {
  if (!str) return 0;
  const parts = String(str).trim().split(':').map(Number);
  if (parts.some(isNaN)) return 0;
  if (parts.length === 1) return parts[0] * 60;
  return parts.reduce((a, b) => a * 60 + b, 0);
}
function ago(t) {
  const s = (now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return fmtDate(t);
}
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2600);
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- State ---------- */
function blankState() {
  return { v: 2, activeProgramId: 'back-to-fitness', startDate: isoDay(), settingsUpdatedAt: 0, programs: {}, sessions: {} };
}
function loadState() {
  try { const s = JSON.parse(localStorage.getItem(STORE)); return s ? { ...blankState(), ...s } : blankState(); }
  catch { return blankState(); }
}
let S = loadState();
let syncCfg = JSON.parse(localStorage.getItem(SYNC_KEY) || '{}');
const saveSyncCfg = () => localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));

function save() {
  localStorage.setItem(STORE, JSON.stringify(S));
  scheduleSync();
}
const touchSettings = () => { S.settingsUpdatedAt = now(); };

/* ---------- Programs ---------- */
let BUILTINS = {};
// programs/index.json lists the program files that ship with the app, e.g. ["back-to-fitness.json"].
async function loadBuiltins() {
  let files = BUILTIN_FILES;
  try {
    const list = await (await fetch('programs/index.json')).json();
    if (Array.isArray(list) && list.length) files = list.map((f) => `programs/${f}`);
  } catch (e) { console.warn('Could not load programs/index.json', e); }
  const loaded = await Promise.all(files.map(async (f) => {
    try { const p = await (await fetch(f)).json(); p.builtin = true; return p; }
    catch (e) { console.warn('Could not load', f, e); return null; }
  }));
  for (const p of loaded) if (p && p.id) BUILTINS[p.id] = p;
}
function programs() {
  const out = { ...BUILTINS };
  for (const [id, p] of Object.entries(S.programs || {})) if (!p.deleted) out[id] = p;
  return out;
}
function prog(id = S.activeProgramId) { const all = programs(); return all[id] || Object.values(all)[0]; }
const dayOf = (p, dayId) => p?.days.find((d) => d.id === dayId);
function resolveEx(ex, week) {
  if (!ex.byWeek || !ex.byWeek.length) return ex;
  return { ...ex, ...ex.byWeek[Math.min(week, ex.byWeek.length) - 1] };
}
function currentWeek(p = prog()) {
  const days = Math.floor((dayStart(isoDay()) - dayStart(S.startDate)) / 864e5);
  return Math.min(Math.max(Math.floor(days / 7) + 1, 1), p?.weeks || 1);
}
function validateProgram(p) {
  if (!p || typeof p !== 'object') throw new Error('That file is not a program.');
  if (!p.name) throw new Error('The program needs a "name".');
  if (!Array.isArray(p.days) || !p.days.length) throw new Error('The program needs a "days" list.');
  let maxWeeks = 1;
  p.days.forEach((d, i) => {
    if (!d.name) throw new Error(`Day ${i + 1} needs a "name".`);
    d.id = d.id || `d${i + 1}`;
    if (!Array.isArray(d.exercises) || !d.exercises.length) throw new Error(`"${d.name}" needs an "exercises" list.`);
    d.exercises.forEach((e, j) => {
      if (!e.name) throw new Error(`Exercise ${j + 1} in "${d.name}" needs a "name".`);
      e.type = e.type || 'strength';
      if (!['strength', 'timed', 'run'].includes(e.type)) throw new Error(`"${e.name}" has an unknown type "${e.type}". Use strength, timed or run.`);
      e.id = e.id || slug(e.name);
      if (Array.isArray(e.byWeek)) maxWeeks = Math.max(maxWeeks, e.byWeek.length);
    });
  });
  p.weeks = Math.max(1, Math.round(+p.weeks || maxWeeks));
  if (!p.id || BUILTINS[p.id]) p.id = `${slug(p.name)}-${uid()}`;
  delete p.builtin;
  return p;
}

/* ---------- Sessions ---------- */
const allSessions = () => Object.values(S.sessions).filter((s) => !s.deleted);
const finished = () => allSessions().filter((s) => s.finishedAt).sort((a, b) => b.startedAt - a.startedAt);
const activeSession = () => allSessions().find((s) => !s.finishedAt);
const hasData = (l) => !!l && ((l.sets || []).some((x) => x.done) || !!l.distance || !!l.time);
function lastLog(exId, exceptId) {
  for (const s of finished()) if (s.id !== exceptId && hasData(s.log?.[exId])) return s.log[exId];
  return null;
}
const repsLow = (r) => { const m = String(r ?? '').match(/\d+/); return m ? +m[0] : ''; };
function initLog(ex) {
  if (ex.type === 'run') return { distance: '', time: '', effort: '' };
  const last = lastLog(ex.id);
  const prevDone = (last?.sets || []).filter((x) => x.done);
  const sets = [];
  for (let i = 0; i < (+ex.sets || 1); i++) {
    const prev = prevDone[Math.min(i, prevDone.length - 1)];
    if (ex.type === 'timed') sets.push({ s: ex.seconds ? String(ex.seconds) : '', done: false });
    else sets.push({ w: prev?.w ?? '', r: String(prev?.r || repsLow(ex.reps)), done: false });
  }
  return { sets };
}
function sessionExercises(s) {
  const d = dayOf(programs()[s.programId], s.dayId);
  const list = d ? d.exercises.map((e) => resolveEx(e, s.week)) : Object.keys(s.meta || {}).map((id) => ({ id, ...s.meta[id] }));
  const seen = new Set(list.map((e) => e.id));
  for (const e of s.extra || []) if (!seen.has(e.id)) list.push(e);
  return list;
}
function startSession(dayId, week) {
  const p = prog(); const d = dayOf(p, dayId); const a = activeSession();
  if (a) {
    if (a.programId === p.id && a.dayId === dayId && a.week === week) return go(`session/${a.id}`);
    if (!confirm(`You have "${a.dayName}" in progress. Discard it and start this workout instead?`)) return go(`session/${a.id}`);
    a.deleted = true; a.updatedAt = now();
  }
  const s = { id: uid(), programId: p.id, dayId, dayName: d.name, week, startedAt: now(), finishedAt: null, updatedAt: now(), log: {}, meta: {}, extra: [], notes: '' };
  for (const e of d.exercises) {
    const ex = resolveEx(e, week);
    s.log[ex.id] = initLog(ex);
    s.meta[ex.id] = { name: ex.name, type: ex.type };
  }
  S.sessions[s.id] = s; save(); go(`session/${s.id}`);
}
const doneSession = (p, week, dayId) => finished().find((s) => s.programId === p.id && s.week === week && s.dayId === dayId);
function sessionSummary(s) {
  let vol = 0, sets = 0, km = 0;
  for (const l of Object.values(s.log || {})) {
    for (const x of l.sets || []) if (x.done) { sets++; vol += (+x.w || 0) * (+x.r || 0); }
    km += +l.distance || 0;
  }
  const bits = [];
  if (s.finishedAt) bits.push(`${Math.round((s.finishedAt - s.startedAt) / 60000)} min`);
  if (sets) bits.push(`${sets} sets`);
  if (vol) bits.push(`${Math.round(vol).toLocaleString()} kg lifted`);
  if (km) bits.push(`${fmtNum(km)} km`);
  return bits.join(' · ');
}

/* ---------- Routing & rendering ---------- */
const go = (path) => { location.hash = '#/' + path; };
function route() {
  const [view, ...args] = location.hash.replace(/^#\/?/, '').split('/');
  return { view: view || 'home', args };
}
let lastKey = '';
function render() {
  const { view, args } = route();
  const views = { home: viewHome, day: viewDay, session: viewSession, progress: viewProgress, history: viewHistory, timer: viewTimer, settings: viewSettings };
  const fn = views[view] || viewHome;
  $('#view').innerHTML = fn(...args);
  const tab = { day: 'home', session: activeSession()?.id === args[0] ? 'home' : 'history' }[view] || view;
  $$('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  const key = location.hash;
  if (key !== lastKey) { window.scrollTo(0, 0); lastKey = key; }
  bindCharts();
}
// Re-render after a sync, unless the person is typing.
function softRender() {
  const a = document.activeElement;
  if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && $('#view').contains(a)) return;
  render();
}
window.addEventListener('hashchange', render);

/* ---------- View: Home ---------- */
let homeWeek = null;
function syncPill() {
  if (!syncCfg.token) return `<a class="pill" href="#/settings">Sync off</a>`;
  if (syncState.status === 'error') return `<button class="pill err" data-act="sync">Sync failed · retry</button>`;
  if (syncState.status === 'syncing') return `<button class="pill">Syncing…</button>`;
  return `<button class="pill ok" data-act="sync">${syncCfg.lastSync ? 'Synced ' + ago(syncCfg.lastSync) : 'Sync'}</button>`;
}
function viewHome() {
  const p = prog();
  if (!p) return `<p class="empty">No program loaded yet. Check your connection and reopen the app.</p>`;
  const cw = currentWeek(p);
  const wk = homeWeek ?? cw;
  const a = activeSession();
  const next = p.days.find((d) => !doneSession(p, cw, d.id));
  const doneCount = p.days.filter((d) => doneSession(p, wk, d.id)).length;

  const days = p.days.map((d, i) => {
    const done = doneSession(p, wk, d.id);
    const isNext = wk === cw && next && next.id === d.id && !(a && a.dayId === d.id);
    const live = a && a.programId === p.id && a.dayId === d.id && a.week === wk;
    const badge = done ? `<span class="badge">✓ ${fmtDate(done.startedAt, { weekday: 'short' })}</span>`
      : live ? `<span class="badge next">In progress</span>`
      : isNext ? `<span class="badge next">Up next</span>` : '';
    return `<a class="card daycard ${done ? 'done' : ''} ${isNext ? 'next' : ''}" href="#/day/${esc(d.id)}/${wk}">
      <div class="num">${done ? '✓' : i + 1}</div>
      <div class="grow"><h3>${esc(d.name)}</h3><div class="sub">${d.minutes ? `~${d.minutes} min · ` : ''}${d.exercises.length} exercises</div></div>
      ${badge}<span class="chev">›</span></a>`;
  }).join('');

  const recent = finished().slice(0, 3);
  return `
  <div class="home-h">
    <div><h1>${esc(p.name)}</h1><div class="sub">Week ${cw} of ${p.weeks}</div></div>
    ${syncPill()}
  </div>
  ${a ? `<a class="card banner" href="#/session/${a.id}"><div class="row between"><div><strong>Workout in progress</strong><div class="sub">${esc(a.dayName)} · started ${fmtDate(a.startedAt, { hour: 'numeric', minute: '2-digit' })}</div></div><span class="chev">›</span></div></a>` : ''}
  ${!syncCfg.token ? `<a class="card banner" href="#/settings"><strong>Sync between phone and computer</strong><div class="sub">Takes 2 minutes to set up. Until then your workouts stay on this device only.</div></a>` : ''}
  <div class="weekbar">
    <button data-act="week" data-d="-1" ${wk <= 1 ? 'disabled' : ''} aria-label="Previous week">‹</button>
    <div class="wk">Week ${wk}${wk === cw ? ' · this week' : ''} <span class="muted">(${doneCount}/${p.days.length})</span></div>
    <button data-act="week" data-d="1" ${wk >= p.weeks ? 'disabled' : ''} aria-label="Next week">›</button>
  </div>
  ${days}
  ${recent.length ? `<h2>Recent</h2><div class="card">${recent.map(historyItem).join('')}</div>` : ''}
  ${p.description ? `<details class="card small muted"><summary>About this program</summary><p style="margin-top:8px">${esc(p.description)}</p></details>` : ''}`;
}

/* ---------- View: Day preview ---------- */
function exTarget(ex) {
  const side = ex.perSide ? ' each side' : '';
  const rest = ex.rest ? ` · rest ${ex.rest}s` : '';
  if (ex.type === 'run') return ex.distance ? `${ex.distance} km` : '';
  if (ex.type === 'timed') return `${(+ex.sets || 1) > 1 ? ex.sets + ' × ' : ''}${ex.seconds ? fmtClock(ex.seconds) : 'timed'}${side}${rest}`;
  const reps = /amrap|max/i.test(ex.reps) ? 'max reps' : `${ex.reps ?? ''} reps`;
  return `${ex.sets || 1} × ${reps}${side}${rest}`;
}
function viewDay(dayId, weekStr) {
  const p = prog(); const d = dayOf(p, dayId);
  if (!d) return `<p class="empty">Day not found. <a href="#/">Back</a></p>`;
  const week = Math.min(Math.max(+weekStr || currentWeek(p), 1), p.weeks);
  const a = activeSession();
  const resume = a && a.programId === p.id && a.dayId === dayId && a.week === week;
  const done = doneSession(p, week, dayId);
  return `
  <div class="topbar"><a href="#/" class="back">‹</a><div><div class="title">${esc(d.name)}</div><div class="sub">Week ${week} of ${p.weeks}${d.minutes ? ` · ~${d.minutes} min` : ''}</div></div></div>
  ${done ? `<a class="card banner" href="#/session/${done.id}"><strong>Done on ${fmtDate(done.startedAt, { weekday: 'long', day: 'numeric', month: 'short' })}</strong><div class="sub">${esc(sessionSummary(done))} · tap to see it</div></a>` : ''}
  ${d.exercises.map((e) => {
    const ex = resolveEx(e, week);
    return `<div class="card ex"><h3>${esc(ex.name)}</h3><div class="target">${esc(exTarget(ex))}</div>
      ${ex.plan ? `<p class="plan">${esc(ex.plan)}</p>` : ''}
      ${ex.notes ? `<p class="sub" style="margin:6px 0 0">${esc(ex.notes)}</p>` : ''}</div>`;
  }).join('')}
  <button class="primary" data-act="start" data-day="${esc(dayId)}" data-week="${week}">${resume ? 'Resume workout' : done ? 'Do it again' : 'Start workout'}</button>`;
}

/* ---------- View: Session (logging) ---------- */
function lastHint(ex, s) {
  const l = lastLog(ex.id, s.id);
  if (!l) return '';
  if (ex.type === 'run') return l.distance || l.time ? `Last time: ${l.distance ? l.distance + ' km' : ''}${l.time ? ' in ' + l.time : ''}` : '';
  const done = (l.sets || []).filter((x) => x.done);
  if (ex.type === 'timed') return `Last time: ${done.map((x) => fmtClock(+x.s || 0)).join(', ')}`;
  return `Last time: ${done.map((x) => (+x.w ? `${x.w} kg × ${x.r}` : `${x.r} reps`)).join(', ')}`;
}
function paceText(l) {
  const d = +l.distance, t = parseClock(l.time);
  return d > 0 && t > 0 ? `Pace ${fmtClock(t / d)} per km` : '';
}
function runPhases(ex) {
  if (!ex.repeat || !ex.run) return null;
  const ph = [];
  if (ex.warmup) ph.push({ label: 'Warm-up walk', secs: ex.warmup, kind: 'walk' });
  for (let i = 0; i < ex.repeat; i++) {
    ph.push({ label: ex.repeat > 1 ? `Run ${i + 1} of ${ex.repeat}` : 'Run', secs: ex.run, kind: 'run' });
    if (ex.walk && (i < ex.repeat - 1 || !ex.cooldown)) ph.push({ label: 'Walk', secs: ex.walk, kind: 'walk' });
  }
  if (ex.cooldown) ph.push({ label: 'Cool-down walk', secs: ex.cooldown, kind: 'walk' });
  return ph;
}
function exCard(s, ex) {
  const l = s.log[ex.id] || (s.log[ex.id] = initLog(ex));
  const hint = lastHint(ex, s);
  const a = `data-ex="${esc(ex.id)}"`;
  let body = '';
  if (ex.type === 'run') {
    const ph = runPhases(ex);
    body = `${ex.plan ? `<p class="plan">${esc(ex.plan)}</p>` : ''}
    <div class="btnrow">
      ${ph ? `<button class="secondary" data-act="run-timer" ${a}>▶ Interval timer</button>` : ''}
      <button class="secondary" data-act="stopwatch" ${a}>⏱ Stopwatch</button>
    </div>
    <div class="grid3">
      <div><label>Distance (km)</label><input inputmode="decimal" ${a} data-k="distance" value="${esc(l.distance)}" placeholder="${esc(ex.distance || 'km')}"></div>
      <div><label>Time</label><input ${a} data-k="time" value="${esc(l.time)}" placeholder="mm:ss"></div>
      <div><label>Effort</label><select ${a} data-k="effort"><option value="">–</option>${[...Array(10)].map((_, i) => `<option ${String(i + 1) === String(l.effort) ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></div>
    </div>
    <div class="pace" id="pace-${esc(ex.id)}">${paceText(l)}</div>`;
  } else {
    const rows = l.sets.map((x, i) => ex.type === 'timed'
      ? `<div class="set timed ${x.done ? 'done' : ''}"><span class="n">${i + 1}</span>
          <input inputmode="numeric" ${a} data-i="${i}" data-k="s" value="${esc(x.s)}" placeholder="sec"><span class="u">sec</span>
          <button class="play" data-act="hold" ${a} data-i="${i}" aria-label="Start timer">▶</button>
          <button class="check" data-act="done" ${a} data-i="${i}" aria-label="Mark set done">✓</button></div>`
      : `<div class="set ${x.done ? 'done' : ''}"><span class="n">${i + 1}</span>
          <input inputmode="decimal" ${a} data-i="${i}" data-k="w" value="${esc(x.w)}" placeholder="kg">
          <span class="u">kg ×</span>
          <input inputmode="numeric" ${a} data-i="${i}" data-k="r" value="${esc(x.r)}" placeholder="reps">
          <button class="check" data-act="done" ${a} data-i="${i}" aria-label="Mark set done">✓</button></div>`).join('');
    body = `<div class="sets">${rows}</div>
      <div class="setbtns"><button data-act="add-set" ${a}>+ Set</button><button data-act="rm-set" ${a}>− Set</button></div>`;
  }
  return `<section class="card ex">
    <h3>${esc(ex.name)}</h3><div class="target">${esc(exTarget(ex))}</div>
    ${ex.notes ? `<details><summary>How to</summary><p style="margin:6px 0 0">${esc(ex.notes)}</p></details>` : ''}
    ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}
    ${body}</section>`;
}
function viewSession(id) {
  const s = S.sessions[id];
  if (!s || s.deleted) return `<p class="empty">Workout not found. <a href="#/">Back</a></p>`;
  const dur = ((s.finishedAt || now()) - s.startedAt) / 1000;
  return `
  <div class="topbar"><a href="${s.finishedAt ? '#/history' : '#/'}" class="back">‹</a><div class="grow">
    <div class="title">${esc(s.dayName)}</div>
    <div class="sub">Week ${s.week} · ${fmtDate(s.startedAt, { weekday: 'short', day: 'numeric', month: 'short' })} · <span id="elapsed" data-live="${s.finishedAt ? '' : s.startedAt}">${fmtClock(dur)}</span></div>
  </div></div>
  ${sessionExercises(s).map((ex) => exCard(s, ex)).join('')}
  <button class="ghost" data-act="add-ex">+ Add an exercise</button>
  <h2>Notes</h2>
  <textarea data-k="notes" placeholder="How did it feel?">${esc(s.notes)}</textarea>
  ${s.finishedAt
    ? `<button class="primary" data-act="back-history">Done</button><button class="danger" data-act="delete-session">Delete this workout</button>`
    : `<button class="primary" data-act="finish">Finish workout</button><button class="linkbtn" data-act="discard">Discard workout</button>`}`;
}
setInterval(() => {
  const el = $('#elapsed');
  if (el && el.dataset.live) el.textContent = fmtClock((now() - +el.dataset.live) / 1000);
}, 1000);

/* ---------- Timer engine ---------- */
let AC = null, wake = null;
function ensureAudio() {
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    if (AC.state === 'suspended') AC.resume();
  } catch { /* no audio */ }
}
function beep(freq = 880, dur = 0.15, vol = 0.35) {
  if (!AC) return;
  const t = AC.currentTime, o = AC.createOscillator(), g = AC.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur + 0.05);
}
const vibrate = (p) => { try { navigator.vibrate?.(p); } catch { /* ignore */ } };
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => (wake = null)); }
    else if (!on && wake) { await wake.release(); wake = null; }
  } catch { /* not allowed */ }
}

const T = { st: null, iv: null };
// cfg: { title, phases:[{label, secs, kind}], stopwatch, compact, onDone(totalSec), onStop(totalSec) }
function startTimer(cfg) {
  ensureAudio();
  stopTimer(true);
  T.st = { ...cfg, idx: 0, phaseStart: now(), startedAt: now(), pausedAt: null };
  const el = $('#timer');
  el.hidden = false;
  el.classList.toggle('compact', !!cfg.compact);
  $('.t-title', el).textContent = cfg.title || '';
  const show = (k, on) => { $(`[data-t="${k}"]`, el).hidden = !on; };
  show('minus', cfg.compact); show('plus', cfg.compact);
  show('pause', !cfg.compact); show('skip', !cfg.stopwatch);
  $('[data-t="stop"]', el).textContent = cfg.stopwatch ? 'Done' : cfg.compact ? 'Close' : 'Stop';
  $('[data-t="pause"]', el).textContent = 'Pause';
  document.body.classList.add('timer-open');
  keepAwake(true);
  tick();
  T.iv = setInterval(tick, 200);
}
function stopTimer(silent) {
  const t = T.st;
  clearInterval(T.iv); T.st = null;
  $('#timer').hidden = true;
  document.body.classList.remove('timer-open');
  keepAwake(false);
  if (t && !silent) t.onStop?.(elapsedOf(t));
}
const elapsedOf = (t) => ((t.pausedAt || now()) - t.startedAt) / 1000;
function tick() {
  const t = T.st; if (!t) return;
  const el = $('#timer');
  const n = t.pausedAt || now();
  $('.t-total', el).textContent = t.stopwatch ? '' : `Total ${fmtClock(elapsedOf(t))}`;
  if (t.stopwatch) {
    el.className = 'timer run';
    $('.t-phase', el).textContent = t.pausedAt ? 'Paused' : 'Stopwatch';
    $('.t-big', el).textContent = fmtClock(elapsedOf(t));
    $('.t-next', el).textContent = '';
    $('.t-bar i', el).style.width = '0';
    return;
  }
  let ph = t.phases[t.idx];
  let inPhase = (n - t.phaseStart) / 1000;
  while (ph && inPhase >= ph.secs) {
    t.phaseStart += ph.secs * 1000; t.idx++;
    ph = t.phases[t.idx];
    inPhase = (n - t.phaseStart) / 1000;
    if (ph) { beep(ph.kind === 'run' ? 990 : 660, 0.45); vibrate([250, 120, 250]); }
  }
  if (!ph) return finishTimer();
  const left = Math.max(0, Math.ceil(ph.secs - inPhase));
  if (left <= 3 && left >= 1 && !t.pausedAt && t.lastBeep !== `${t.idx}:${left}`) { t.lastBeep = `${t.idx}:${left}`; beep(520, 0.1); }
  el.className = `timer ${ph.kind || ''} ${t.compact ? 'compact' : ''}`;
  $('.t-phase', el).textContent = t.pausedAt ? `Paused · ${ph.label}` : ph.label;
  $('.t-big', el).textContent = fmtClock(left);
  const nx = t.phases[t.idx + 1];
  $('.t-next', el).textContent = nx ? `Next: ${nx.label} · ${fmtClock(nx.secs)}` : 'Last one';
  $('.t-bar i', el).style.width = `${Math.min(100, (inPhase / ph.secs) * 100)}%`;
}
function finishTimer() {
  const t = T.st;
  beep(1100, 0.7, 0.45); setTimeout(() => beep(1100, 0.7, 0.45), 350);
  vibrate([400, 150, 400]);
  stopTimer(true);
  t.onDone?.(elapsedOf(t));
}
$('#timer').addEventListener('click', (e) => {
  const k = e.target.closest('button')?.dataset.t; const t = T.st;
  if (!k || !t) return;
  const ph = t.phases?.[t.idx];
  if (k === 'stop') return stopTimer(false);
  if (k === 'plus' && ph) ph.secs += 15;
  if (k === 'minus' && ph) ph.secs = Math.max(1, ph.secs - 15);
  if (k === 'skip') {
    if (t.idx >= t.phases.length - 1) return finishTimer();
    t.idx++; t.phaseStart = t.pausedAt || now();
    beep(880, 0.2);
  }
  if (k === 'pause') {
    if (t.pausedAt) { const d = now() - t.pausedAt; t.phaseStart += d; t.startedAt += d; t.pausedAt = null; e.target.textContent = 'Pause'; }
    else { t.pausedAt = now(); e.target.textContent = 'Resume'; }
  }
  tick();
});

/* ---------- Session actions ---------- */
function currentSession() {
  const { view, args } = route();
  return view === 'session' ? S.sessions[args[0]] : null;
}
function exById(s, exId) { return sessionExercises(s).find((e) => e.id === exId); }
function setDone(s, exId, i, done) {
  const x = s.log[exId].sets[i];
  x.done = done; s.updatedAt = now(); save();
  const btn = $(`.check[data-ex="${CSS.escape(exId)}"][data-i="${i}"]`);
  btn?.closest('.set').classList.toggle('done', done);
}
function startRest(ex) {
  if (!ex.rest) return;
  startTimer({ title: `Rest · ${ex.name}`, phases: [{ label: 'Rest', secs: +ex.rest, kind: 'rest' }], compact: true });
}
function setRunTime(s, exId, sec) {
  s.log[exId].time = fmtClock(sec); s.updatedAt = now(); save();
  const inp = $(`input[data-ex="${CSS.escape(exId)}"][data-k="time"]`);
  if (inp) inp.value = s.log[exId].time;
  const pace = document.getElementById(`pace-${exId}`);
  if (pace) pace.textContent = paceText(s.log[exId]);
  toast(`Time saved: ${s.log[exId].time}`);
}

const actions = {
  week(el) { const p = prog(); homeWeek = Math.min(Math.max((homeWeek ?? currentWeek(p)) + +el.dataset.d, 1), p.weeks); render(); },
  start(el) { startSession(el.dataset.day, +el.dataset.week); },
  sync() { syncNow(true); },
  done(el) {
    const s = currentSession(); const exId = el.dataset.ex, i = +el.dataset.i;
    const x = s.log[exId].sets[i];
    setDone(s, exId, i, !x.done);
    if (x.done) { vibrate(40); startRest(exById(s, exId)); }
  },
  hold(el) {
    const s = currentSession(); const exId = el.dataset.ex, i = +el.dataset.i;
    const ex = exById(s, exId); const secs = +s.log[exId].sets[i].s || +ex.seconds || 30;
    startTimer({
      title: `${ex.name} · set ${i + 1}`,
      phases: [{ label: 'Get ready', secs: 5, kind: 'rest' }, { label: ex.name, secs, kind: 'run' }],
      onDone: () => { setDone(s, exId, i, true); startRest(ex); },
    });
  },
  'run-timer'(el) {
    const s = currentSession(); const ex = exById(s, el.dataset.ex);
    startTimer({ title: ex.name, phases: runPhases(ex), onDone: (sec) => setRunTime(s, ex.id, sec), onStop: (sec) => sec > 60 && setRunTime(s, ex.id, sec) });
  },
  stopwatch(el) {
    const s = currentSession(); const ex = exById(s, el.dataset.ex);
    startTimer({ title: ex.name, stopwatch: true, onStop: (sec) => sec > 5 && setRunTime(s, ex.id, sec) });
  },
  'add-set'(el) {
    const s = currentSession(); const sets = s.log[el.dataset.ex].sets;
    const last = sets[sets.length - 1] || {};
    sets.push({ ...last, done: false }); s.updatedAt = now(); save(); render();
  },
  'rm-set'(el) {
    const s = currentSession(); const sets = s.log[el.dataset.ex].sets;
    if (sets.length > 1) { sets.pop(); s.updatedAt = now(); save(); render(); }
  },
  'add-ex'() {
    const s = currentSession();
    const name = prompt('Exercise name (e.g. Push-ups)');
    if (!name || !name.trim()) return;
    const ex = { id: slug(name), name: name.trim(), type: 'strength', sets: 3, reps: '10' };
    if (sessionExercises(s).some((e) => e.id === ex.id)) return toast('That exercise is already in this workout');
    s.extra = s.extra || []; s.extra.push(ex);
    s.meta = s.meta || {}; s.meta[ex.id] = { name: ex.name, type: ex.type };
    s.log[ex.id] = initLog(ex); s.updatedAt = now(); save(); render();
  },
  finish() {
    const s = currentSession();
    const any = Object.values(s.log).some(hasData);
    if (!any && !confirm('Nothing is ticked off yet. Finish anyway?')) return;
    s.finishedAt = now(); s.updatedAt = now(); save();
    stopTimer(true);
    toast(`Workout saved · ${Math.round((s.finishedAt - s.startedAt) / 60000)} min`);
    go('');
  },
  discard() {
    const s = currentSession();
    if (!confirm('Discard this workout? What you have logged will be lost.')) return;
    s.deleted = true; s.updatedAt = now(); save(); stopTimer(true); go('');
  },
  'delete-session'() {
    const s = currentSession();
    if (!confirm('Delete this workout from your history?')) return;
    s.deleted = true; s.updatedAt = now(); save(); go('history');
  },
  'back-history'() { go('history'); },

  // Progress
  'pick-metric'(el) { progMetric = el.dataset.m; render(); },

  // Timer page
  'sw-start'() { startTimer({ title: 'Stopwatch', stopwatch: true }); },
  'cd-start'() {
    const secs = (+$('#cd-m').value || 0) * 60 + (+$('#cd-s').value || 0);
    if (secs > 0) startTimer({ title: 'Countdown', phases: [{ label: 'Countdown', secs, kind: 'run' }] });
  },
  'iv-start'() {
    const work = +$('#iv-w').value || 0, rest = +$('#iv-r').value || 0, rounds = +$('#iv-n').value || 0;
    if (!work || !rounds) return;
    const phases = [{ label: 'Get ready', secs: 5, kind: 'rest' }];
    for (let i = 0; i < rounds; i++) {
      phases.push({ label: `Work ${i + 1} of ${rounds}`, secs: work, kind: 'run' });
      if (rest && i < rounds - 1) phases.push({ label: 'Rest', secs: rest, kind: 'walk' });
    }
    startTimer({ title: 'Intervals', phases });
  },

  // Settings
  'sync-connect'() {
    const tok = $('#tok').value.trim();
    if (!tok) return toast('Paste your token first');
    syncCfg = { token: tok }; saveSyncCfg();
    syncNow(true).then(render);
    render();
  },
  'sync-off'() {
    if (!confirm('Stop syncing on this device? Your workouts stay here and on GitHub; you can reconnect any time.')) return;
    syncCfg = {}; saveSyncCfg(); render();
  },
  'import-program'() { fileMode = 'program'; $('#file').click(); },
  'import-backup'() { fileMode = 'backup'; $('#file').click(); },
  'export-program'(el) {
    const p = programs()[el.dataset.id]; if (!p) return;
    const { builtin, updatedAt, deleted, ...clean } = p;
    download(`${slug(p.name)}.json`, JSON.stringify(clean, null, 2));
  },
  'delete-program'(el) {
    const p = S.programs[el.dataset.id];
    if (!p || !confirm(`Remove the program "${p.name}"? Workouts you logged with it stay in your history.`)) return;
    p.deleted = true; p.updatedAt = now();
    if (S.activeProgramId === p.id) { S.activeProgramId = Object.keys(BUILTINS)[0]; touchSettings(); }
    save(); render();
  },
  'export-backup'() { download(`workouts-backup-${isoDay()}.json`, JSON.stringify(S, null, 2)); },
};

let fileMode = 'program';
$('#file').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (fileMode === 'backup') {
      if (!data.sessions) throw new Error('That file is not a backup from this app.');
      S = merge(S, data); save(); render(); toast('Backup imported');
      return;
    }
    const p = validateProgram(data);
    p.updatedAt = now();
    S.programs[p.id] = p;
    if (confirm(`"${p.name}" added (${p.days.length} days, ${p.weeks} weeks). Switch to it now, starting week 1 today?`)) {
      S.activeProgramId = p.id; S.startDate = isoDay(); homeWeek = null; touchSettings();
    }
    save(); render();
  } catch (err) {
    alert(`Couldn't import that file.\n\n${err.message}`);
  }
});

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
  const fn = actions[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el); }
});

document.addEventListener('input', (e) => {
  const t = e.target; const s = currentSession();
  if (!s || !t.dataset.k) return;
  const k = t.dataset.k;
  if (k === 'notes') s.notes = t.value;
  else {
    const l = s.log[t.dataset.ex];
    if (t.dataset.i != null) {
      const i = +t.dataset.i;
      const old = String(l.sets[i][k] ?? '');
      l.sets[i][k] = t.value;
      // Changing a weight carries it into later, unticked sets that were empty or had the same weight.
      if (k === 'w') {
        for (let j = i + 1; j < l.sets.length; j++) {
          const x = l.sets[j];
          if (x.done || (String(x.w ?? '') !== '' && String(x.w) !== old)) continue;
          x.w = t.value;
          const inp = $(`input[data-ex="${CSS.escape(t.dataset.ex)}"][data-i="${j}"][data-k="w"]`);
          if (inp) inp.value = t.value;
        }
      }
    } else l[k] = t.value;
    if (k === 'distance' || k === 'time') { const el = document.getElementById(`pace-${t.dataset.ex}`); if (el) el.textContent = paceText(l); }
  }
  s.updatedAt = now(); save();
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'prog-ex') { progEx = t.value; progMetric = null; render(); }
  if (t.name === 'program' && t.value !== S.activeProgramId) {
    const p = programs()[t.value];
    if (confirm(`Switch to "${p.name}" and start at week 1 today?`)) {
      S.activeProgramId = p.id; S.startDate = isoDay(); homeWeek = null; touchSettings(); save();
    }
    render();
  }
  if (t.id === 'set-week') {
    const n = +t.value;
    const d = new Date(); d.setDate(d.getDate() - (n - 1) * 7);
    S.startDate = isoDay(d); homeWeek = null; touchSettings(); save(); toast(`You're on week ${n}`);
  }
});

/* ---------- View: Progress ---------- */
let progEx = null, progMetric = null;
const METRICS = {
  weight: { label: 'Heaviest', fmt: (v) => `${fmtNum(v)} kg`, tick: fmtNum },
  reps: { label: 'Best reps', fmt: (v) => `${fmtNum(v)} reps`, tick: fmtNum },
  volume: { label: 'Volume', fmt: (v) => `${Math.round(v).toLocaleString()} kg`, tick: (v) => Math.round(v).toLocaleString() },
  hold: { label: 'Longest hold', fmt: fmtClock, tick: fmtClock },
  pace: { label: 'Pace', fmt: (v) => `${fmtClock(v * 60)} /km`, tick: (v) => fmtClock(v * 60), note: 'Minutes per km: lower is faster.' },
  distance: { label: 'Distance', fmt: (v) => `${fmtNum(v)} km`, tick: fmtNum },
  time: { label: 'Time', fmt: (v) => fmtClock(v * 60), tick: (v) => fmtClock(v * 60), note: 'Lower is faster.' },
};
const METRICS_BY_TYPE = { strength: ['weight', 'reps', 'volume'], timed: ['hold'], run: ['time', 'pace', 'distance'] };
const METRIC_NOTES = {
  weight: 'Heaviest dumbbell you used for a completed set.',
  reps: 'Most reps in one completed set.',
  volume: 'Weight × reps added up across all completed sets.',
};
function exerciseIndex() {
  const idx = {};
  for (const p of Object.values(programs())) for (const d of p.days) for (const e of d.exercises) idx[e.id] = idx[e.id] || { name: e.name, type: e.type || 'strength' };
  for (const s of allSessions()) for (const [id, m] of Object.entries(s.meta || {})) idx[id] = idx[id] || m;
  return idx;
}
function seriesFor(exId, metric) {
  const pts = [];
  for (const s of finished().slice().reverse()) {
    const l = s.log?.[exId]; if (!hasData(l)) continue;
    const done = (l.sets || []).filter((x) => x.done);
    let y = null;
    if (metric === 'weight') y = Math.max(0, ...done.map((x) => +x.w || 0)) || null;
    if (metric === 'reps') y = Math.max(0, ...done.map((x) => +x.r || 0)) || null;
    if (metric === 'volume') y = done.reduce((a, x) => a + (+x.w || 0) * (+x.r || 0), 0) || null;
    if (metric === 'hold') y = Math.max(0, ...done.map((x) => +x.s || 0)) || null;
    if (metric === 'distance') y = +l.distance || null;
    if (metric === 'time') y = parseClock(l.time) / 60 || null;
    if (metric === 'pace') { const d = +l.distance, t = parseClock(l.time); y = d > 0 && t > 0 ? t / 60 / d : null; }
    if (y != null) pts.push({ t: s.startedAt, y });
  }
  return pts;
}
function niceTicks(lo, hi, n = 4) {
  const raw = (hi - lo) / n || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = []; let v = Math.floor(lo / step) * step;
  out.push(+v.toFixed(6));
  while (out[out.length - 1] < hi - 1e-9 && out.length < 12) { v += step; out.push(+v.toFixed(6)); }
  return out;
}
const CW = 340, CH = 190, CL = 46, CR = 14, CT = 14, CB = 28;
function lineChart(pts, m) {
  if (!pts.length) return `<p class="empty">Nothing logged yet. Finish a workout with this exercise and your progress shows up here.</p>`;
  const ys = pts.map((p) => p.y);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (lo === hi) { lo -= lo ? Math.abs(lo) * 0.1 : 1; hi += hi ? Math.abs(hi) * 0.1 : 1; }
  const ticks = niceTicks(lo, hi);
  lo = ticks[0]; hi = ticks[ticks.length - 1];
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const X = (t) => (t1 === t0 ? (CL + CW - CR) / 2 : CL + ((t - t0) / (t1 - t0)) * (CW - CL - CR));
  const Y = (v) => CT + ((hi - v) / (hi - lo)) * (CH - CT - CB);
  const grid = ticks.map((v) => `<line class="grid" x1="${CL}" x2="${CW - CR}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${CL - 6}" y="${Y(v) + 3}" text-anchor="end">${esc(m.tick(v))}</text>`).join('');
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const dots = pts.length <= 40 ? pts.map((p) => `<circle class="dot" r="4" cx="${X(p.t).toFixed(1)}" cy="${Y(p.y).toFixed(1)}"/>`).join('') : '';
  const xl = pts.length > 1
    ? `<text class="axis" x="${CL}" y="${CH - 8}">${fmtDate(t0)}</text><text class="axis" x="${CW - CR}" y="${CH - 8}" text-anchor="end">${fmtDate(t1)}</text>`
    : `<text class="axis" x="${X(t0)}" y="${CH - 8}" text-anchor="middle">${fmtDate(t0)}</text>`;
  const data = pts.map((p) => ({ x: +X(p.t).toFixed(1), y: +Y(p.y).toFixed(1), l: `${fmtDate(p.t)} · ${m.fmt(p.y)}` }));
  return `<div class="chart" data-pts="${esc(JSON.stringify(data))}"><svg viewBox="0 0 ${CW} ${CH}" role="img">${grid}<path class="line" d="${d}"/>${dots}${xl}<circle class="hl" r="5" cx="0" cy="0" visibility="hidden"/></svg><div class="tip" hidden></div></div>`;
}
function barChart(bars, goal) {
  const hi = Math.max(goal || 0, ...bars.map((b) => b.v), 1);
  const ticks = niceTicks(0, hi, Math.min(4, hi));
  const top = ticks[ticks.length - 1];
  const Y = (v) => CT + ((top - v) / top) * (CH - CT - CB);
  const slot = (CW - CL - CR) / bars.length, w = Math.max(4, slot - 2);
  const grid = ticks.map((v) => `<line class="grid" x1="${CL}" x2="${CW - CR}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${CL - 6}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`).join('');
  const base = Y(0);
  const rects = bars.map((b, i) => {
    if (!b.v) return '';
    const x = CL + i * slot + 1, y = Y(b.v), r = Math.min(4, (base - y) / 2, w / 2);
    return `<path class="bar" d="M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z"/>`;
  }).join('');
  const goalLine = goal ? `<line class="goal" x1="${CL}" x2="${CW - CR}" y1="${Y(goal)}" y2="${Y(goal)}"/>` : '';
  const xl = `<text class="axis" x="${CL}" y="${CH - 8}">${fmtDate(bars[0].t)}</text><text class="axis" x="${CW - CR}" y="${CH - 8}" text-anchor="end">This week</text>`;
  const data = bars.map((b, i) => ({ x: +(CL + i * slot + slot / 2).toFixed(1), y: +Y(b.v).toFixed(1), l: `Week of ${fmtDate(b.t)} · ${b.v} workout${b.v === 1 ? '' : 's'}` }));
  return `<div class="chart" data-pts="${esc(JSON.stringify(data))}"><svg viewBox="0 0 ${CW} ${CH}" role="img">${grid}${goalLine}${rects}${xl}</svg><div class="tip" hidden></div></div>`;
}
function bindCharts() {
  for (const el of $$('.chart')) {
    const pts = JSON.parse(el.dataset.pts || '[]'); if (!pts.length) continue;
    const svg = $('svg', el), tip = $('.tip', el), hl = $('.hl', el);
    const show = (e) => {
      const r = svg.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * CW;
      const p = pts.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
      tip.textContent = p.l; tip.hidden = false;
      tip.style.left = `${Math.min(Math.max((p.x / CW) * r.width, 70), r.width - 70)}px`;
      tip.style.top = `${(p.y / CH) * r.height}px`;
      if (hl) { hl.setAttribute('cx', p.x); hl.setAttribute('cy', p.y); hl.setAttribute('visibility', 'visible'); }
    };
    svg.addEventListener('pointermove', show);
    svg.addEventListener('pointerdown', show);
    svg.addEventListener('pointerleave', () => { tip.hidden = true; hl?.setAttribute('visibility', 'hidden'); });
  }
}
function viewProgress() {
  const fin = finished();
  const p = prog();
  const thisWeek = fin.filter((s) => s.startedAt >= weekStart(now())).length;
  let km = 0, secs = 0;
  for (const s of fin) {
    secs += (s.finishedAt - s.startedAt) / 1000;
    for (const l of Object.values(s.log || {})) km += hasData(l) ? +l.distance || 0 : 0;
  }
  const ws = weekStart(now());
  const bars = [...Array(12)].map((_, i) => {
    const t = new Date(ws); t.setDate(t.getDate() - (11 - i) * 7);
    const start = t.getTime(), end = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 7).getTime();
    return { t: start, v: fin.filter((s) => s.startedAt >= start && s.startedAt < end).length };
  });

  const idx = exerciseIndex();
  const logged = Object.keys(idx).filter((id) => fin.some((s) => hasData(s.log?.[id])));
  if (!progEx || !idx[progEx]) progEx = logged.includes('5k') ? '5k' : logged[0] || null;
  let exSection = `<p class="empty">Finish your first workout and your progress for each exercise shows up here.</p>`;
  if (progEx) {
    const type = idx[progEx].type || 'strength';
    const options = METRICS_BY_TYPE[type] || ['weight'];
    if (!progMetric || !options.includes(progMetric)) {
      progMetric = type === 'strength' ? (seriesFor(progEx, 'weight').length ? 'weight' : 'reps') : options[0];
    }
    const m = METRICS[progMetric];
    const pts = seriesFor(progEx, progMetric);
    const listIds = logged.length ? logged : [progEx];
    exSection = `
      <select id="prog-ex">${listIds.map((id) => `<option value="${esc(id)}" ${id === progEx ? 'selected' : ''}>${esc(idx[id].name)}</option>`).join('')}</select>
      ${options.length > 1 ? `<div class="seg">${options.map((k) => `<button data-act="pick-metric" data-m="${k}" class="${k === progMetric ? 'on' : ''}">${METRICS[k].label}</button>`).join('')}</div>` : ''}
      <div class="sub small" style="margin-top:6px">${esc(m.note || METRIC_NOTES[progMetric] || '')}</div>
      ${lineChart(pts, m)}
      ${pts.length ? `<details class="data"><summary>Show the numbers</summary><table class="datatable">${pts.slice().reverse().map((pt) => `<tr><td>${fmtDate(pt.t, { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' })}</td><td>${esc(m.fmt(pt.y))}</td></tr>`).join('')}</table></details>` : ''}`;
  }

  return `
  <h1>Progress</h1>
  <h2>Overview</h2>
  <div class="tiles">
    <div class="tile"><div class="v">${thisWeek}<span class="muted" style="font-size:16px"> / ${p?.days.length || 4}</span></div><div class="k">Workouts this week</div></div>
    <div class="tile"><div class="v">${fin.length}</div><div class="k">Workouts in total</div></div>
    <div class="tile"><div class="v">${fmtNum(km)}</div><div class="k">Km run</div></div>
    <div class="tile"><div class="v">${fmtNum(secs / 3600)}</div><div class="k">Hours trained</div></div>
  </div>
  <h2>Workouts per week</h2>
  <div class="card"><div class="sub small">Last 12 weeks. Dashed line: ${p?.days.length || 4} a week.</div>${barChart(bars, p?.days.length)}</div>
  <h2>Exercise progress</h2>
  <div class="card">${exSection}</div>`;
}

/* ---------- View: History ---------- */
function historyItem(s) {
  return `<a class="hitem" href="#/session/${s.id}"><div class="grow"><div><strong>${esc(s.dayName)}</strong></div>
    <div class="sub">${fmtDate(s.startedAt, { weekday: 'short', day: 'numeric', month: 'short' })} · ${esc(sessionSummary(s))}</div></div><span class="chev">›</span></a>`;
}
function viewHistory() {
  const fin = finished();
  if (!fin.length) return `<h1>History</h1><p class="empty">No workouts yet. Pick a day on the Today tab to get started.</p>`;
  const groups = {};
  for (const s of fin) { const k = fmtDate(s.startedAt, { month: 'long', year: 'numeric' }); (groups[k] = groups[k] || []).push(s); }
  return `<h1>History</h1>${Object.entries(groups).map(([k, list]) => `<h2>${esc(k)}</h2><div class="card">${list.map(historyItem).join('')}</div>`).join('')}`;
}

/* ---------- View: Timer ---------- */
function viewTimer() {
  return `
  <h1>Timers</h1>
  <h2>Stopwatch</h2>
  <div class="card"><button class="primary" style="margin:0" data-act="sw-start">Start stopwatch</button></div>
  <h2>Countdown</h2>
  <div class="card">
    <div class="grid2"><div><label for="cd-m">Minutes</label><input id="cd-m" inputmode="numeric" value="1"></div><div><label for="cd-s">Seconds</label><input id="cd-s" inputmode="numeric" value="0"></div></div>
    <button class="primary" data-act="cd-start">Start countdown</button>
  </div>
  <h2>Intervals</h2>
  <div class="card">
    <div class="grid3"><div><label for="iv-w">Work (sec)</label><input id="iv-w" inputmode="numeric" value="40"></div><div><label for="iv-r">Rest (sec)</label><input id="iv-r" inputmode="numeric" value="20"></div><div><label for="iv-n">Rounds</label><input id="iv-n" inputmode="numeric" value="8"></div></div>
    <button class="primary" data-act="iv-start">Start intervals</button>
  </div>
  <p class="sub small">Timers beep and vibrate (on Android) at each switch. Your screen stays on while a timer runs, but if it locks, beeps pause until you unlock.</p>`;
}

/* ---------- View: Settings ---------- */
function viewSettings() {
  const p = prog(); const all = Object.values(programs());
  const syncCard = syncCfg.token
    ? `<div class="card">
        <div class="row between"><strong>Sync is on</strong>${syncPill()}</div>
        <p class="sub" style="margin-top:8px">Your workouts are saved to a private file on your GitHub account, and every device you connect shows the same data.${syncState.error ? `<br><span style="color:var(--danger)">${esc(syncState.error)}</span>` : ''}</p>
        <div class="btnrow"><button class="secondary" data-act="sync">Sync now</button><button class="secondary" data-act="sync-off">Turn off on this device</button></div>
      </div>`
    : `<div class="card">
        <p><strong>Use the same data on your phone and computer.</strong></p>
        <ol class="steps">
          <li><a href="${TOKEN_URL}" target="_blank" rel="noopener">Open this GitHub page</a> (sign in if asked).</li>
          <li>Set <em>Expiration</em> to <em>No expiration</em>. Leave only <em>gist</em> ticked.</li>
          <li>Press <em>Generate token</em> and copy the code that starts with <code>ghp_</code>.</li>
          <li>Paste it below. Do this once on each device, using the same code.</li>
        </ol>
        <input id="tok" type="password" autocomplete="off" placeholder="ghp_…">
        <button class="primary" data-act="sync-connect">Connect</button>
        <p class="sub small" style="margin-top:10px">The code can only read and write your gists (small private files on GitHub), nothing else on your account.</p>
      </div>`;

  return `
  <h1>Settings</h1>
  <h2>Sync</h2>
  ${syncCard}
  <h2>Program</h2>
  <div class="card">
    ${all.map((x) => `<label class="opt"><input type="radio" name="program" value="${esc(x.id)}" ${x.id === p?.id ? 'checked' : ''}>
      <div class="grow"><strong style="color:var(--text)">${esc(x.name)}</strong><div class="sub">${x.days.length} days a week · ${x.weeks} week${x.weeks > 1 ? 's' : ''}${x.builtin ? ' · built in' : ''}</div>
      <div class="btnrow" style="margin-bottom:0"><button class="secondary" data-act="export-program" data-id="${esc(x.id)}">Download</button>${x.builtin ? '' : `<button class="secondary" data-act="delete-program" data-id="${esc(x.id)}">Remove</button>`}</div></div></label>`).join('')}
    <button class="primary" data-act="import-program">Upload a program (.json)</button>
    <p class="sub small" style="margin-top:10px">To make a new program, download one above as a template, change it, and upload it. You can also ask Claude to write one in the same format.</p>
  </div>
  ${p && p.weeks > 1 ? `<h2>Current week</h2>
  <div class="card"><label for="set-week">Which week of "${esc(p.name)}" are you on?</label>
    <select id="set-week">${[...Array(p.weeks)].map((_, i) => `<option value="${i + 1}" ${i + 1 === currentWeek(p) ? 'selected' : ''}>Week ${i + 1}</option>`).join('')}</select>
  </div>` : ''}
  <h2>Backup</h2>
  <div class="card">
    <div class="btnrow" style="margin:0"><button class="secondary" data-act="export-backup">Download backup</button><button class="secondary" data-act="import-backup">Restore a backup</button></div>
    <p class="sub small" style="margin-top:10px">Restoring merges the backup with what's already here; nothing is deleted.</p>
  </div>`;
}

/* ---------- Sync (GitHub gist) ---------- */
const syncState = { status: 'idle', error: '' };
let syncing = false, syncAgain = false, syncTimer = null;
function scheduleSync() {
  if (!syncCfg.token) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(), 1500);
}
function stable(o) {
  if (Array.isArray(o)) return `[${o.map(stable).join(',')}]`;
  if (o && typeof o === 'object') return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
  return JSON.stringify(o);
}
function mergeMap(x = {}, y = {}) {
  const o = { ...x };
  for (const [k, v] of Object.entries(y)) if (!o[k] || (v.updatedAt || 0) > (o[k].updatedAt || 0)) o[k] = v;
  return o;
}
// Newest change wins, per workout and per uploaded program. Settings follow whichever side changed them last.
function merge(local, remote) {
  const base = (local.settingsUpdatedAt || 0) > (remote.settingsUpdatedAt || 0) ? local : remote;
  return {
    ...blankState(),
    v: 2,
    activeProgramId: base.activeProgramId,
    startDate: base.startDate,
    settingsUpdatedAt: base.settingsUpdatedAt || 0,
    sessions: mergeMap(local.sessions, remote.sessions),
    programs: mergeMap(local.programs, remote.programs),
  };
}
async function gh(path, opts = {}) {
  const r = await fetch(`https://api.github.com${path}`, {
    ...opts, cache: 'no-store',
    headers: { Authorization: `Bearer ${syncCfg.token}`, Accept: 'application/vnd.github+json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (r.status === 401) throw new Error('GitHub did not accept the token. Turn sync off and connect again with a new one.');
  if (r.status === 404 && path.startsWith('/gists/')) { const e = new Error('gist-missing'); e.missing = true; throw e; }
  if (!r.ok) throw new Error(`GitHub error ${r.status}`);
  return r.json();
}
async function findOrCreateGist() {
  for (let page = 1; page <= 10; page++) {
    const list = await gh(`/gists?per_page=100&page=${page}`);
    const g = list.find((x) => x.files && x.files[GIST_FILE]);
    if (g) return g.id;
    if (list.length < 100) break;
  }
  const g = await gh('/gists', { method: 'POST', body: JSON.stringify({ description: 'Workout tracker data (managed by the app, please do not edit)', public: false, files: { [GIST_FILE]: { content: JSON.stringify(S) } } }) });
  return g.id;
}
async function syncNow(manual) {
  if (!syncCfg.token) return;
  if (syncing) { syncAgain = true; return; }
  if (!navigator.onLine) { syncState.status = 'error'; syncState.error = 'Offline. It will sync when you are back online.'; return; }
  syncing = true; syncState.status = 'syncing';
  const pill = $('.pill'); if (pill && manual) pill.textContent = 'Syncing…';
  try {
    if (!syncCfg.gistId) { syncCfg.gistId = await findOrCreateGist(); saveSyncCfg(); }
    const g = await gh(`/gists/${syncCfg.gistId}`);
    const f = g.files[GIST_FILE];
    let remote = null;
    if (f) remote = JSON.parse(f.truncated ? await (await fetch(f.raw_url, { cache: 'no-store' })).text() : f.content);
    const merged = remote ? merge(S, remote) : S;
    if (stable(merged) !== stable(S)) { S = merged; localStorage.setItem(STORE, JSON.stringify(S)); softRender(); }
    if (!remote || stable(merged) !== stable(remote)) {
      await gh(`/gists/${syncCfg.gistId}`, { method: 'PATCH', body: JSON.stringify({ files: { [GIST_FILE]: { content: JSON.stringify(S) } } }) });
    }
    syncCfg.lastSync = now(); saveSyncCfg();
    syncState.status = 'ok'; syncState.error = '';
    if (manual) toast('Synced');
  } catch (e) {
    if (e.missing) { delete syncCfg.gistId; saveSyncCfg(); syncAgain = true; }
    syncState.status = 'error'; syncState.error = e.missing ? '' : e.message;
    if (manual && !e.missing) toast('Sync failed');
  } finally {
    syncing = false;
    const p = $('.pill'); if (p && route().view === 'home') p.outerHTML = syncPill();
    if (route().view === 'settings') softRender();
    if (syncAgain) { syncAgain = false; scheduleSync(); }
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { if (T.st) keepAwake(true); syncNow(); }
});
window.addEventListener('online', () => syncNow());
setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60000);

/* ---------- Start ---------- */
(async function init() {
  await loadBuiltins();
  if (!programs()[S.activeProgramId]) S.activeProgramId = Object.keys(programs())[0];
  render();
  syncNow();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
