import { linesQuery, stopsQuery, parseLines, parseStops, candidates, doorSide, stopName, dist, bearing } from './core.js';
const $ = s => document.querySelector(s), el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const STORE = 'doors-data';
let run = 0, fix = null, list = [], data = null;

/* ---------- saved data ---------- */
const save = async (k, v) => { try { await (await caches.open(STORE)).put('./_' + k, new Response(JSON.stringify(v))); } catch {} };
const load = async k => { try { return await (await (await caches.open(STORE)).match('./_' + k))?.json(); } catch { return null; } };
const chosen = { get() { try { const c = JSON.parse(localStorage.getItem('doors-train')); return c && Date.now() - c.t < 54e5 ? c : null; } catch { return null; } },
  set(s) { try { localStorage.setItem('doors-train', JSON.stringify({ id: s.id, k: s.name + '|' + s.to, t: Date.now() })); } catch {} } };

async function overpass(q) {
  let err;
  for (const url of SERVERS) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 20000);
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal: ac.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json(); if (/error|timed out/i.test(j.remark || '')) throw new Error(j.remark);
      return j;
    } catch (e) { err = e; } finally { clearTimeout(t); }
  }
  throw err;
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

function showStops(c, sd) {
  const box = $('#stops'); box.replaceChildren();
  $('#train').hidden = false; $('#train b').textContent = c.svc.name; $('#train span').textContent = c.svc.to ? 'Toward ' + c.svc.to : '';
  c.svc.stops.slice(c.next, c.next + 2).forEach((s, i) => {
    const nm = stopName(s, sd), r = sd ? doorSide(c.svc, c.next + i, sd) : { side: null, wait: true };
    const L = r.side === 'left' || r.side === 'both', Rr = r.side === 'right' || r.side === 'both';
    const card = el('article', 'stop' + (i ? ' two' : ''));
    card.append(el('h2', '', nm.name), el('p', 'sub', [i ? 'Then' : 'Next stop', nm.ja !== nm.name ? nm.ja : ''].filter(Boolean).join(' · ')));
    const l = el('div', 'edge l' + (L ? ' on' : ''), L ? 'LEFT' : ''), car = el('div', 'car' + (L ? ' l' : '') + (Rr ? ' r' : '')), rr = el('div', 'edge r' + (Rr ? ' on' : ''), Rr ? 'RIGHT' : '');
    const inner = el('div'); inner.innerHTML = arrow; inner.append(el('span', '', 'Front')); car.append(inner); card.append(l, car, rr);
    const note = r.wait ? 'Checking the platform…' : r.side === null ? 'No platform is mapped here, so the side is unknown.'
      : r.side === 'both' ? 'Platforms on both sides. Watch for the announcement.'
      : r.terminus ? 'Usual side. This is the last stop, where trains often use different platforms.'
      : !r.sure ? 'Probably this side, but the map is less clear here.' : '';
    if (note) card.append(el('p', 'note', note));
    box.append(card);
  });
  if (c.next === c.svc.stops.length - 1) box.append(el('p', 'note', 'That’s the end of the line.'));
}

function showPick(title) {
  const p = $('#pick'); p.hidden = false; p.replaceChildren(el('h2', '', title));
  for (const c of list) {
    const b = el('button'); b.append(el('b', '', c.svc.name + (c.svc.to ? ' to ' + c.svc.to : '')),
      el('span', '', 'Next: ' + c.svc.stops.slice(c.next, c.next + 2).map(s => s.name || 'unnamed stop').join(', ')));
    b.onclick = () => { chosen.set(c.svc); p.hidden = true; scrollTo(0, 0); show(c, run); };
    p.append(b);
  }
}

async function show(c, mine) {
  message(); $('#pick').hidden = true;
  const key = 'stops-' + c.svc.id, two = c.svc.stops.slice(c.next, c.next + 2).map(s => s.id);
  const old = await load(key), hit = old && two.every(i => old.ids.includes(i));
  if (mine !== run) return;
  showStops(c, hit ? parseStops(old.json) : null);
  if (hit && Date.now() - old.t < 6048e5) return true;
  try {
    const ahead = c.svc.stops.slice(c.next, c.next + 8);          // a few extra, so tunnels are fine
    const json = await overpass(stopsQuery(c.svc, ahead));
    save(key, { ids: ahead.map(s => s.id), t: Date.now(), json });
    if (mine === run) showStops(c, parseStops(json));
  } catch {
    if (mine === run && !hit) { document.querySelectorAll('.note').forEach(n => n.textContent = 'Couldn’t load the platform map. Tap “Check again” when you have signal.'); }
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
    $('#stops').replaceChildren(); $('#train').hidden = true; message();
    showPick('Which train are you on?'); return true;
  }
  await show(list[0], mine); return true;
}

async function check() {
  const mine = ++run; $('#go').disabled = true; $('#pick').hidden = true;
  if (!$('#stops').children.length) message('Finding your train…');
  say('Getting your location…');
  try {
    try { fix = await getFix(mine); }
    catch (e) {
      $('#stops').replaceChildren(); $('#train').hidden = true;
      if (e.code === 1) message('Location is blocked.', 'Allow location for this site in Chrome (tap the icon beside the address, then Permissions), then tap “Check again”.');
      else message('Can’t get a location fix.', 'This is common in tunnels. Try again at the next station or near a window.');
      return say('');
    }
    if (mine !== run) return;
    say('Looking up lines around you…');
    let settled = false;
    const early = setTimeout(async () => {                         // slow signal: answer from saved data meanwhile
      const old = await load('lines'); if (!old || settled || mine !== run) return;
      data = parseLines(old); if (await decide(fix, mine) && !settled) say('Showing saved data while the map loads…');
    }, 2500);
    let how = '';
    try {
      const j = await overpass(linesQuery(fix, Math.min(800, Math.max(90, fix.acc * 1.5))));
      settled = true; clearTimeout(early);
      if (mine !== run) return;
      data = parseLines(j); if (data.services.length) save('lines', j);
    } catch {
      settled = true; clearTimeout(early);
      const old = await load('lines'); if (mine !== run) return;
      if (!old) { $('#stops').replaceChildren(); $('#train').hidden = true; message('Couldn’t reach the map service.', 'Check your signal and tap “Check again”.'); return say(''); }
      data = parseLines(old); how = ' · saved map data';
    }
    const found = await decide(fix, mine);
    if (mine !== run) return;
    if (!found) {
      $('#stops').replaceChildren(); $('#train').hidden = true;
      message('No train line found here.', 'Open this once you’re on the train and moving. If you are, tap “Check again” for a better location fix.');
    }
    say('Checked ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + how + ' · Map data © OpenStreetMap');
  } finally { if (mine === run) $('#go').disabled = false; }
}

$('#go').onclick = check;
$('#train').onclick = () => { if ($('#pick').hidden) { showPick('Which train are you on?'); $('#pick').scrollIntoView({ behavior: 'smooth' }); } else $('#pick').hidden = true; };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
check();
