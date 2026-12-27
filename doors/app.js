import { linesQuery, stopsQuery, parseLines, parseStops, candidates, doorSide, stopName, dist, bearing, inJapan, wikiURL, wikiSide, wikidataURL, parseWikidata } from './core.js';
import * as G from './guesses.js';
const $ = s => document.querySelector(s), el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const SERVERS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const STORE = 'doors-data';
let run = 0, touched = -1, fix = null, list = [], data = null;

/* ---------- saved data ---------- */
const save = async (k, v) => { try { await (await caches.open(STORE)).put('./_' + k, new Response(JSON.stringify(v))); } catch {} };
const load = async k => { try { return await (await (await caches.open(STORE)).match('./_' + k))?.json(); } catch { return null; } };
const chosen = { get() { try { const c = JSON.parse(localStorage.getItem('doors-train')); return c && Date.now() - c.t < 54e5 ? c : null; } catch { return null; } },
  set(s) { try { localStorage.setItem('doors-train', JSON.stringify({ id: s.id, k: s.name + '|' + s.to, t: Date.now() })); } catch {} } };

// Ask one server, and bring in the others if it is slow or refuses. First good answer wins.
function overpass(q) {
  const ac = new AbortController(), body = () => new URLSearchParams({ data: q });
  return new Promise((ok, no) => {
    let started = 0, failed = 0, done = false; const timers = [];
    const stop = () => { done = true; timers.forEach(clearTimeout); ac.abort(); };
    timers.push(setTimeout(() => { if (!done) { stop(); no(new Error('timeout')); } }, 22000));
    const next = () => {
      if (done || started >= SERVERS.length) return;
      const url = SERVERS[started++];
      timers.push(setTimeout(next, 5000));
      fetch(url, { method: 'POST', body: body(), signal: ac.signal }).then(async r => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json(); if (/error|timed out/i.test(j.remark || '')) throw new Error(j.remark);
        if (!done) { stop(); ok(j); }
      }).catch(e => { if (done) return; if (++failed >= SERVERS.length) { stop(); no(e); } else next(); });
    };
    next();
  });
}

/* Saved line maps for the last few places, newest first */
async function saveLines(j, f) {
  const ix = (await load('index') || []).filter(e => dist(e, f) > 700), id = 'lines-' + Date.now();
  await save(id, j); ix.unshift({ id, lat: f.lat, lon: f.lon });
  try { const c = await caches.open(STORE); for (const e of ix.splice(8)) await c.delete('./_' + e.id); } catch {}
  await save('index', ix);
}
async function savedLines(f) {
  const fits = d => candidates(d, f, f.heading, f.speed < 3).length;
  for (const e of await load('index') || []) {
    const j = await load(e.id); if (!j) continue;
    const d = parseLines(j); if (fits(d)) return d;
  }
  return savedBase(f, fits);
}

/* Station order for the wider area: small, quick, kept on the phone for a month */
async function savedBase(f, fits) {
  for (const e of await load('base') || []) if (dist(e, f) < 15000) { const j = await load(e.id); if (j) { const d = parseWikidata(j); if (!fits || fits(d)) return d; } }
  return null;
}
async function base(f) {
  const ix = await load('base') || [], old = ix.find(e => dist(e, f) < 9000 && Date.now() - e.t < 2592e6);
  if (old) { const d = await savedBase(f); if (d) return d; }
  const r = await fetch(wikidataURL(f, 15), { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json(), id = 'base-' + Date.now(); await save(id, j);
  await save('base', [{ id, lat: f.lat, lon: f.lon, t: Date.now() }, ...ix.filter(e => dist(e, f) > 9000)].slice(0, 5));
  return parseWikidata(j);
}

/* Where the map has no platforms, use the station's published layout */
async function fillSides(c, sides) {
  await Promise.all(sides.map(async (r, i) => {
    const s = c.svc.stops[c.next + i]; if (r.side && r.sure || r.side === 'both' || !s.ja || !inJapan(s)) return;
    const key = `layout2-${c.svc.id}-${s.id}`; let v = (await load(key))?.v;
    if (v === undefined) { try { const res = await fetch(wikiURL(s), { signal: AbortSignal.timeout(10000) }); v = wikiSide(await res.json(), s, c.svc); save(key, { v }); } catch { return; } }
    if (v && (!r.side || r.side !== v)) sides[i] = { side: v, sure: false, layout: true, terminus: r.terminus }; 
    else if (v) sides[i] = { ...r, sure: !r.terminus };
  }));
  return sides;
}

/* ---------- location and heading ---------- */
function getFix(mine) {
  const m = /test=([-\d.]+),([-\d.]+),([-\d.]*),([\d.]*)/.exec(location.hash);
  if (m) return Promise.resolve({ lat: +m[1], lon: +m[2], acc: 15, heading: m[3] === '' ? null : +m[3], speed: +m[4] || 0 });
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no({ code: 0 });
    const seen = []; let id, t;
    const end = f => { clearTimeout(t); navigator.geolocation.clearWatch(id); f ? ok(f) : no({ code: 2 }); };
    const best = () => { const l = seen.at(-1); return l && { ...l, heading: null }; };
    t = setTimeout(() => end(best()), 14000);
    id = navigator.geolocation.watchPosition(p => {
      if (mine !== run) return end(best());
      const c = p.coords, f = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, speed: c.speed ?? 0, t: p.timestamp };
      seen.push(f);
      if (c.heading != null && !Number.isNaN(c.heading) && c.speed > 2 && c.accuracy < 200) return end({ ...f, heading: c.heading });
      const a = seen.find(s => s.acc < 100 && dist(s, f) > Math.max(30, (s.acc + f.acc) * .8));
      if (a && f.acc < 100) return end({ ...f, heading: bearing(a, f), speed: Math.max(f.speed, dist(a, f) / Math.max(1, (f.t - a.t) / 1000)) });
      if (seen.length === 1) say('Watching which way you’re moving…');
    }, e => { if (e.code === 1 || !seen.length && e.code === 2) { clearTimeout(t); navigator.geolocation.clearWatch(id); no(e); } }, { enableHighAccuracy: true, maximumAge: 0, timeout: 14000 });
  });
}

/* ---------- choosing the most likely service ---------- */
const spacing = s => { let d = 0; for (let i = 1; i < s.stops.length; i++) d += dist(s.stops[i - 1], s.stops[i]); return d / (s.stops.length - 1); };
function rank(cs, f) {
  const want = f.speed > 45 ? 45000 : 1300;
  return cs.map(c => ({ ...c, score: Math.abs(Math.log(spacing(c.svc) / want)) + Math.max(0, c.off - f.acc) / 60 + (c.diff ?? 0) / 60 })).sort((a, b) => a.score - b.score);
}

/* ---------- screen ---------- */
const say = t => $('#status').textContent = t;
function message(...lines) { $('#msg').hidden = !lines.length; $('#msg').replaceChildren(...lines.map(l => el('p', '', l))); }
const arrow = '<svg width="30" height="26" viewBox="0 0 30 26" aria-hidden="true"><path d="M15 2 28 24H2z" fill="currentColor"/></svg>';

const guessing = { get on() { try { return localStorage.getItem('doors-guess-first') !== 'off'; } catch { return true; } }, set on(v) { try { localStorage.setItem('doors-guess-first', v ? 'on' : 'off'); } catch {} } };
let view = null, peek = false;                                    // peek: a grown-up's look, never recorded
function clearStops() { view = null; peek = false; $('#stops').replaceChildren(); $('#train').hidden = true; $('#peek').hidden = true; }
function setPeek(v) { peek = v; drawStops(); }
const word = s => s === 'both' ? 'BOTH SIDES' : s.toUpperCase();
const btn = (cls, text, fn) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; };

function showStops(...v) { view = v; drawStops(); drawScore(); }

function drawStops() {
  if (!view) return; const [c, sd, sides] = view; let secrets = false;
  const box = $('#stops'); box.replaceChildren();
  $('#train').hidden = false; $('#train b').textContent = c.svc.name; $('#train span').textContent = c.svc.to ? 'Toward ' + c.svc.to : '';
  c.svc.stops.slice(c.next, c.next + 2).forEach((s, i) => {
    const nm = stopName(s, sd), r = sides ? sides[i] : { side: null, wait: true }, named = { ...s, name: nm.name, ja: nm.ja };
    const at = c.next + i, dir = at ? bearing(c.svc.stops[at - 1], s) : bearing(s, c.svc.stops[at + 1]);
    let g = i ? null : G.find(named, dir);
    if (g && !r.wait) { G.patch(g.id, { app: r.side, firm: !!(r.side && (r.sure || r.layout) && !r.terminus) }); g = G.find(named, dir); }
    const secret = guessing.on && !g, hide = secret && !peek, ask = hide && !i; secrets ||= secret;
    const L = !hide && (r.side === 'left' || r.side === 'both'), Rr = !hide && (r.side === 'right' || r.side === 'both');
    const card = el('article', 'stop' + (i ? ' two' : ''));
    card.append(el('h2', '', nm.name), el('p', 'sub', [i ? 'Then' : 'Next stop', nm.ja !== nm.name ? nm.ja : ''].filter(Boolean).join(' · ')));
    const edge = (side, on) => {
      const k = side[0]; if (!ask) return el('div', 'edge ' + k + (on ? ' on' : ''), on ? word(side) : '');
      const b = btn('edge pickside ' + k, word(side), () => { if (!G.add(named, dir, c.svc.name, side)) return say('Couldn’t save the guess: this phone’s storage is blocked.'); drawStops(); drawScore(); });
      b.setAttribute('aria-label', 'Guess ' + side); return b;
    };
    const car = el('div', 'car' + (L ? ' l' : '') + (Rr ? ' r' : '')), inner = el('div'); inner.innerHTML = arrow; inner.append(el('span', '', 'Front')); car.append(inner);
    card.append(edge('left', L), car, edge('right', Rr));
    if (ask) {
      card.append(el('p', 'note', 'Which side will the doors open? Tap your guess.')); return box.append(card);
    }
    if (hide) { card.append(el('p', 'note', 'Hidden until it’s the next stop.')); return box.append(card); }
    if (g) card.append(verdict(g, r));
    const note = r.wait ? 'Checking the platform…' : r.side === null ? 'Side not known for this stop.'
      : r.side === 'both' ? 'Platforms on both sides. Watch for the announcement.'
      : r.terminus ? 'Usual side. This is the last stop, where trains often use different platforms.'
      : r.layout ? 'Based on the station’s platform layout.'
      : !r.sure ? 'Probably this side, but the map is less clear here.' : '';
    if (note) card.append(el('p', 'note', note));
    box.append(card);
  });
  $('#peek').hidden = !secrets; $('#peek').textContent = peek ? 'Hide so he can guess' : 'Show temporarily';
  if (c.next === c.svc.stops.length - 1) box.append(el('p', 'note', 'That’s the end of the line.'));
}

/* Result of one guess, and a way to record what the doors really did */
function verdict(g, r) {
  const d = el('div', 'verdict'), ok = G.correct(g), t = G.truth(g), redo = () => { drawStops(); drawScore(); };
  const set = v => () => { G.patch(g.id, { actual: v }); redo(); };
  d.append(el('b', '', ok === null ? 'Guess saved: ' + word(g.guess) : (ok ? '✓ Correct!' : '✗ Not this time.') + ' You guessed ' + word(g.guess) + '.'));
  if (ok === null) { if (r?.wait) return d; d.append(el('span', '', 'Which side opened?'), openedButtons(set)); }
  else if (g.actual) { const u = el('span', '', 'You marked: doors opened ' + word(t) + '. '); u.append(btn('link', 'Undo', set(null))); d.append(u); }
  else d.append(btn('link', 'Doors opened on the other side?', set(t === 'left' ? 'right' : 'left')));
  return d;
}
const openedButtons = set => { const w = el('div', 'opened'); w.append(btn('small', 'Left', set('left')), btn('small', 'Right', set('right'))); return w; };

function drawScore() {
  const s = G.score(); $('#scorebtn').textContent = s.n ? `Score ${s.pct}% · ${s.hit} of ${s.n}` : 'Score';
  const sw = $('#mode'); sw.setAttribute('aria-checked', guessing.on);
  if (!$('#score').open) return;
  const b = $('#scorebody'); b.replaceChildren();
  if (s.n) b.append(el('p', 'hero', s.pct + '%'), el('p', 'sub', `${s.hit} correct out of ${s.n}. Pure luck would be about 50%.`));
  else b.append(el('p', 'sub', 'No scored guesses yet. Guess at the next stop and the score starts here.'));
  if (s.days.length) {
    b.append(el('h3', '', 'By day'));
    for (const d of s.days) {
      const row = el('div', 'day'), p = Math.round(100 * d.hit / d.n), track = el('div', 'track'), bar = el('div', 'bar'); bar.style.width = p + '%'; track.append(bar);
      row.append(el('span', '', new Date(d.t).toLocaleDateString([], { month: 'short', day: 'numeric' })), track, el('span', 'val', `${p}% · ${d.hit} of ${d.n}`)); b.append(row);
    }
  }
  const l = G.all(); if (l.length) b.append(el('h3', '', 'All guesses'));
  for (const g of l) {
    const row = el('div', 'guess'), ok = G.correct(g), t = G.truth(g), redo = () => { drawStops(); drawScore(); };
    const info = el('div'); info.append(el('b', '', (ok === null ? '? ' : ok ? '✓ ' : '✗ ') + g.name),
      el('span', '', `Guessed ${word(g.guess)}` + (t ? `, opened ${word(t)}` : '') + ' · ' + new Date(g.t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
    if (ok === null) { info.append(el('span', '', 'Not scored yet. Which side opened?'), openedButtons(v => () => { G.patch(g.id, { actual: v }); redo(); })); }
    const del = btn('link', 'Delete', () => { if (del.dataset.sure) { G.remove(g.id); redo(); } else { del.dataset.sure = 1; del.textContent = 'Tap to confirm'; } }); del.setAttribute('aria-label', 'Delete guess for ' + g.name);
    row.append(info, del); b.append(row);
  }
}

function showPick(title) {
  const p = $('#pick'); p.hidden = false; p.replaceChildren(el('h2', '', title));
  for (const c of list) {
    const b = el('button'); b.append(el('b', '', c.svc.name + (c.svc.to ? ' to ' + c.svc.to : '')),
      el('span', '', 'Next: ' + c.svc.stops.slice(c.next, c.next + 2).map(s => s.name || 'unnamed stop').join(', ')));
    b.onclick = () => { touched = run; chosen.set(c.svc); p.hidden = true; scrollTo(0, 0); show(c, run); };
    p.append(b);
  }
}

async function show(c, mine) {
  message(); $('#pick').hidden = true;
  const key = 'stops-' + c.svc.id, two = c.svc.stops.slice(c.next, c.next + 2).map(s => s.id);
  const old = await load(key), hit = old && two.every(i => old.ids.includes(i));
  if (mine !== run) return;
  const draw = async json => {
    const sd = parseStops(json), sides = c.svc.stops.slice(c.next, c.next + 2).map((_, i) => doorSide(c.svc, c.next + i, sd));
    for (const s of c.svc.stops.slice(c.next, c.next + 2)) if (!s.name) { const n = stopName(s, sd); if (n.name !== 'Unnamed stop') { s.name = n.name; s.ja = n.ja; } }
    showStops(c, sd, sides.map(r => r.side ? r : { side: null, wait: true }));
    await fillSides(c, sides); if (mine === run) showStops(c, sd, sides);
    // quietly fetch layouts for the stops after these, ready for tunnels
    c.svc.stops.slice(c.next + 2, c.next + 8).forEach((_, i) => fillSides({ svc: c.svc, next: c.next + 2 + i }, [doorSide(c.svc, c.next + 2 + i, sd)]));
  };
  if (hit) await draw(old.json);
  else {                                                          // published layouts answer first, the platform map refines
    const same = [...document.querySelectorAll('.stop h2')].map(h => h.textContent).join() === c.svc.stops.slice(c.next, c.next + 2).map(s => s.name).join();
    if (!same) showStops(c, null);
    if (!c.svc.basic) {
      const quick = c.svc.stops.slice(c.next, c.next + 2).map(() => ({ side: null }));
      await fillSides(c, quick); if (mine !== run) return true;
      if (!same || quick.every(r => r.side)) showStops(c, null, quick.map(r => r.side ? r : { side: null, wait: true }));
    }
  }
  if (hit && Date.now() - old.t < 6048e5) return true;
  if (c.svc.basic) {
    const sides = c.svc.stops.slice(c.next, c.next + 2).map(() => ({ side: null }));
    await fillSides(c, sides); if (mine === run) showStops(c, null, sides);
    fillSides({ svc: c.svc, next: c.next + 2 }, c.svc.stops.slice(c.next + 2, c.next + 8).map(() => ({ side: null })));
    return true;
  }
  try {
    const ahead = c.svc.stops.slice(c.next, c.next + 8);          // a few extra, so tunnels are fine
    const json = await overpass(stopsQuery(c.svc, ahead));
    save(key, { ids: ahead.map(s => s.id), t: Date.now(), json });
    if (mine === run) await draw(json);
  } catch {
    if (mine === run && !hit) {
      const sides = c.svc.stops.slice(c.next, c.next + 2).map(() => ({ side: null }));
      await fillSides(c, sides); if (mine === run) showStops(c, null, sides);
    }
  }
  return true;
}

async function decide(f, mine) {
  const slow = f.speed < 3;
  list = rank(candidates(data, f, f.heading, slow), f);
  if (!list.length) return false;
  const c0 = chosen.get(), kept = c0 && (list.find(c => c.svc.id === c0.id) || list.find(c => c.svc.name + '|' + c.svc.to === c0.k));
  if (kept) { list = [kept, ...list.filter(c => c !== kept)]; await show(kept, mine); return true; }
  const calls = new Set(list.map(c => c.svc.stops.slice(c.next, c.next + 2).map(s => s.name || s.id).join('|')));
  if (f.heading == null && calls.size > 1) {
    clearStops(); message();
    showPick('Which train are you on?'); return true;
  }
  await show(list[0], mine); return true;
}

async function check() {
  if (peek) setPeek(false);
  const mine = ++run; $('#go').disabled = true; $('#pick').hidden = true;
  if (!$('#stops').children.length) message('Finding your train…');
  say('Getting your location…');
  try {
    try { fix = await getFix(mine); }
    catch (e) {
      clearStops();
      if (e.code === 1) message('Location is blocked.', 'Allow location for this site in Chrome (tap the icon beside the address, then Permissions), then tap “Check again”.');
      else message('Can’t get a location fix.', 'This is common in tunnels. Try again at the next station or near a window.');
      return say('');
    }
    if (mine !== run) return;
    say('Looking up lines around you…');
    let level = 0, ended = false;                                  // 1 saved, 2 base network, 3 full map
    const use = async (d, n) => {
      if (!d || mine !== run || n <= level || touched === mine) return;
      const before = data; data = d;
      if (await decide(fix, mine)) level = Math.max(level, n); else data = before;
    };
    const full = overpass(linesQuery(fix, Math.min(800, Math.max(90, fix.acc * 1.5)))).then(j => { const d = parseLines(j); if (d.services.length) saveLines(j, fix); return d; }).catch(() => null);
    const net = inJapan(fix) ? base(fix).catch(() => null) : Promise.resolve(null);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const early = wait(700).then(() => ended ? null : savedLines(fix)).then(d => ended ? null : use(d, 1));
    const middle = Promise.all([net, Promise.race([wait(3500), full])]).then(([d]) => use(d, 2));
    const f3 = await full; ended = true;
    await Promise.all([early, middle]); await use(f3, 3);
    if (mine !== run) return;
    if (!level && touched !== mine) await use(await savedLines(fix), 1);
    if (mine !== run) return;
    const how = level === 2 ? ' · all-stops trains only' : level === 1 ? ' · saved map data' : '';
    if (!level && touched !== mine) {
      clearStops();
      if (!f3 && !(await net)) { message('Couldn’t reach the map services.', 'Check your signal and tap “Check again”.'); return say(''); }
      message('No train line found here.', 'Open this once you’re on the train and moving. If you are, tap “Check again” for a better location fix.');
    }
    say('Checked ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + how + ' · © OpenStreetMap, Wikidata');
  } finally { if (mine === run) $('#go').disabled = false; }
}

$('#go').onclick = check;
$('#scorebtn').onclick = () => { $('#score').showModal(); drawScore(); };
$('#scoreclose').onclick = () => $('#score').close();
$('#peek').onclick = () => setPeek(!peek);
// Forgot to hide? Leaving the app hides it too.
document.addEventListener('visibilitychange', () => { if (document.hidden && peek) setPeek(false); });
$('#mode').onclick = () => { peek = false; guessing.on = !guessing.on; drawStops(); drawScore(); };
drawScore();
$('#train').onclick = () => { if ($('#pick').hidden) { touched = run; showPick('Which train are you on?'); $('#pick').scrollIntoView({ behavior: 'smooth' }); } else $('#pick').hidden = true; };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
check();
