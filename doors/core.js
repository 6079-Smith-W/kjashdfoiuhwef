// Pure logic: which services am I on, what are the next stops, which side is the platform.
// Data: OpenStreetMap via Overpass. No DOM in here.
const R = 6371000, rad = Math.PI / 180;
export const TRACK = '^(rail|subway|light_rail|monorail|narrow_gauge|tram|funicular)$';
const ROUTE = '^(train|subway|light_rail|monorail|tram|funicular)$';

export const dist = (a, b) => {
  const x = (b.lon - a.lon) * rad * Math.cos((a.lat + b.lat) / 2 * rad), y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * R;
};
export const bearing = (a, b) =>
  (Math.atan2((b.lon - a.lon) * Math.cos((a.lat + b.lat) / 2 * rad), b.lat - a.lat) / rad + 360) % 360;
export const angDiff = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const local = o => p => ({ x: (p.lon - o.lon) * rad * R * Math.cos(o.lat * rad), y: (p.lat - o.lat) * rad * R });

/* ---------- queries ---------- */
export const linesQuery = (p, radius) => `[out:json][timeout:25];
way(around:${Math.round(radius)},${p.lat.toFixed(6)},${p.lon.toFixed(6)})[railway~"${TRACK}"]->.w;
.w out geom;
rel(bw.w)[type=route][route~"${ROUTE}"]->.r;
.r out body;
node(r.r)->.n;
.n out body;
way(r.r)(bn.n);
out skel;`;

export function stopsQuery(svc, stops) {
  const ways = new Set();
  for (const s of stops) for (let k = s.way - 3; k <= s.way + 3; k++) if (s.way >= 0 && svc.ways[k]) ways.add(svc.ways[k]);
  return `[out:json][timeout:25];
node(id:${stops.map(s => s.id).join(',')})->.s;
(way(around.s:160)[railway~"${TRACK}"];${ways.size ? `way(id:${[...ways].join(',')});` : ''});
out geom;
(way(around.s:180)[railway=platform];way(around.s:180)[public_transport=platform];way(around.s:180)[railway=platform_edge];
rel(around.s:180)[railway=platform];rel(around.s:180)[public_transport=platform];);
out geom;
node(around.s:300)[railway~"^(station|halt|stop)$"][name];
out body;`;
}

/* ---------- parse step 1 ---------- */
const en = t => t['name:en'] || t['name:ja-Latn'] || t['name:ja_rm'] || t.name || '';
const cleanService = n => n.replace(/\s*[([（:：][^()（）[\]]*(=\s*>|→|->|⇒|=>|>)[^()（）[\]]*[)\]）]?\s*$/, '').replace(/\s*[:：]\s*(=\s*>)?.*(=\s*>|→).*$/, '').trim() || n;
const isStopNode = (m, n) => n && (/^stop/.test(m.role) || (!/^(platform|guidepost|signal)/.test(m.role) && (/^(station|halt|stop)$/.test(n.tags?.railway || '') || n.tags?.public_transport === 'stop_position')));

export function parseLines(json) {
  const nodes = {}, near = {}, skel = {}, rels = [];
  for (const e of json.elements) {
    if (e.type === 'node') nodes[e.id] = e;
    else if (e.type === 'way') { if (e.geometry) near[e.id] = e; skel[e.id] = e.nodes; }
    else rels.push(e);
  }
  const services = [];
  for (const r of rels) {
    const ways = r.members.filter(m => m.type === 'way' && !/platform/.test(m.role)).map(m => m.ref);
    const platforms = r.members.filter(m => /platform/.test(m.role)).map(m => m.type[0] + m.ref);
    const byNode = {};
    ways.forEach((w, i) => (skel[w] || []).forEach(n => (byNode[n] ||= []).push(i)));
    let last = -1; const stops = [];
    for (const m of r.members) {
      if (m.type !== 'node' || !isStopNode(m, nodes[m.ref])) continue;
      const n = nodes[m.ref], c = byNode[m.ref] || [];
      // A looping or out-and-back service passes a node twice: take the first occurrence after the previous stop.
      const way = c.find(i => i >= last) ?? c[0] ?? -1;
      if (way >= 0) last = way;
      if (stops.length && stops.at(-1).id === n.id) continue;
      stops.push({ id: n.id, lat: n.lat, lon: n.lon, way, name: en(n.tags || {}), ja: n.tags?.name || '' });
    }
    if (stops.length < 2) continue;
    const seq = stops.filter(s => s.way >= 0);
    let up = 0; for (let i = 1; i < seq.length; i++) if (seq[i].way >= seq[i - 1].way) up++;
    const t = r.tags || {};
    services.push({
      id: r.id, route: t.route, name: cleanService(en(t)), fullName: en(t), ja: (t['name:ja'] || t.name || '') + ' ' + (t.name || ''), ref: t.ref || '', colour: t.colour || '',
      to: stops.at(-1).name || t['to:en'] || t.to || '', loop: stops[0].id === stops.at(-1).id || t.roundtrip === 'yes',
      ways, platforms, stops, ordered: seq.length > 1 && up >= (seq.length - 1) * .85 && seq.length >= stops.length * .85
    });
  }
  // keep only node lists we need to place stops along their way
  const keep = {}; services.forEach(s => s.stops.forEach(p => { const w = s.ways[p.way]; if (w && skel[w]) keep[w] = skel[w]; }));
  Object.values(near).forEach(w => keep[w.id] = w.nodes);
  return { services, near, skel: keep };
}

/* Is relation way k traversed in the way's own node order? true / false / null (unknown) */
function forward(svc, k, nodesOf) {
  const a = nodesOf(svc.ways[k]); if (!a) return null;
  const first = a[0], last = a.at(-1);
  const p = nodesOf(svc.ways[k - 1]), n = nodesOf(svc.ways[k + 1]);
  if (first === last) return null;
  const ends = x => x && [x[0], x.at(-1)];
  if (p) { const e = ends(p); if (e.includes(first) !== e.includes(last)) return e.includes(first); }
  if (n) { const e = ends(n); if (e.includes(first) !== e.includes(last)) return e.includes(last); }
  return null;
}

/* ---------- where am I along a service ---------- */
function nearestOnWay(w, p) {
  const f = local(p); let best = { d: Infinity };
  for (let i = 1; i < w.geometry.length; i++) {
    const a = f(w.geometry[i - 1]), b = f(w.geometry[i]), dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy || 1e-9;
    const t = Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / L)), d = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (d < best.d) best = { d, frac: (i - 1 + t) / (w.geometry.length - 1), brg: bearing(w.geometry[i - 1], w.geometry[i]) };
  }
  return best;
}

export function locate(svc, data, pos, heading, slow) {
  const nodesOf = id => data.near[id]?.nodes || data.skel[id];
  const S = svc.stops, n = S.length;
  // direction implied by the stop list
  const legs = [];
  for (let i = 0; i + 1 < n; i++) {
    const L = dist(S[i], S[i + 1]);
    const f = local(pos), a = f(S[i]), b = f(S[i + 1]), t = Math.max(0, Math.min(1, -(a.x * (b.x - a.x) + a.y * (b.y - a.y)) / (L * L || 1)));
    legs.push({ i, detour: Math.hypot(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)), brg: bearing(S[i], S[i + 1]), L });
  }
  let next = null, diff = null, off = Infinity;
  // exact: position on the ordered list of ways
  const hits = [];
  svc.ways.forEach((id, k) => { const w = data.near[id]; if (!w) return; const q = nearestOnWay(w, pos); if (q.d < 1200) hits.push({ k, w, ...q }); });
  if (hits.length) {
    off = Math.min(...hits.map(h => h.d));
    for (const h of hits) {
      const fw = forward(svc, h.k, nodesOf);
      h.fw = fw;
      if (fw !== null) h.dir = fw ? h.brg : (h.brg + 180) % 360;
      h.diff = heading != null && h.dir != null ? angDiff(h.dir, heading) : null;
    }
    const pool = hits.filter(h => h.d <= off + 25);
    pool.sort((a, b) => ((a.diff ?? 90) - (b.diff ?? 90)) || a.d - b.d);
    const h = pool[0]; diff = h.diff;
    if (svc.ordered && h.fw !== null) {
      const here = h.k + (h.fw ? h.frac : 1 - h.frac);
      const at = s => {
        if (s.way < 0) return null;
        const nn = nodesOf(svc.ways[s.way]), ix = nn ? nn.indexOf(s.id) : -1, fw = forward(svc, s.way, nodesOf);
        if (ix < 0) return s.way + .5;
        const f = ix / (nn.length - 1); return s.way + (fw === false ? 1 - f : f);
      };
      const places = S.map(at); next = n;
      for (let i = 0; i < n; i++) if (places[i] !== null && places[i] > here) { next = i; break; }
      if (next === n && svc.loop) next = 1;
    }
  }
  if (next === null) {
    const ok = legs.filter(l => heading == null || angDiff(l.brg, heading) < 100);
    if (!ok.length) return null;
    const l = ok.reduce((a, b) => a.detour <= b.detour ? a : b);
    if (!hits.length) { off = l.detour; if (l.detour > Math.max(350, l.L * .2)) return null; }
    next = l.i + 1;
    if (diff === null && heading != null) diff = angDiff(l.brg, heading);
  }
  // Standing at a platform: that stop is "here", not "next".
  let here = null;
  if (slow) for (const i of [next, next - 1]) if (S[i] && dist(S[i], pos) < 130) { here = i; next = i + 1; break; }
  if (next >= n) return null;
  return { svc, next, here, diff, off };
}

export function candidates(data, pos, heading, slow) {
  const out = [];
  for (const s of data.services) {
    const c = locate(s, data, pos, heading, slow);
    if (c && (heading == null || c.diff == null || c.diff < (s.basic ? 80 : 65))) out.push(c);
  }
  // Same calling pattern and destination = same choice for the passenger
  const seen = new Map();
  for (const c of out.sort((a, b) => a.off - b.off)) {
    const k = [c.svc.name, c.svc.to, ...c.svc.stops.slice(c.next, c.next + 2).map(s => s.name || s.id)].join('|');
    if (!seen.has(k)) seen.set(k, c);
  }
  return [...seen.values()];
}

/* ---------- platform side ---------- */
const lay = e => { const t = e.tags || {}; const v = parseInt(t.layer ?? '', 10); return Number.isNaN(v) ? null : v; };

export function parseStops(json) {
  const tracks = {}, plats = [], names = [];
  for (const e of json.elements) {
    const t = e.tags || {};
    if (e.type === 'node') { names.push(e); continue; }
    const isP = /^platform/.test(t.railway || '') || t.public_transport === 'platform';
    if (isP) {
      const lines = e.type === 'way' ? [e.geometry] : e.members.filter(m => m.type === 'way' && m.geometry).map(m => m.geometry);
      plats.push({ id: e.type[0] + e.id, lines: lines.map(l => l.filter(Boolean)), layer: lay(e), edge: t.railway === 'platform_edge', ref: t.ref || t.local_ref || '' });
    } else if (e.type === 'way' && e.geometry) tracks[e.id] = e;
  }
  return { tracks, plats, names };
}

function ray(o, nx, ny, lines, max) {           // nearest crossing of o + t·n, 0<t<max
  let best = Infinity;
  for (const l of lines) for (let i = 1; i < l.length; i++) {
    const a = l[i - 1], b = l[i], ex = b.x - a.x, ey = b.y - a.y, den = nx * ey - ny * ex;
    if (Math.abs(den) < 1e-9) continue;
    const ax = a.x - o.x, ay = a.y - o.y, t = (ax * ey - ay * ex) / den, u = (ax * ny - ay * nx) / den;
    if (u >= 0 && u <= 1 && t > 0 && t < max && t < best) best = t;
  }
  return best;
}

export function doorSide(svc, idx, sd) {
  const stop = svc.stops[idx], f = local(stop), none = why => ({ side: null, why });
  const nodesOf = id => sd.tracks[id]?.nodes;
  let k = stop.way, w = sd.tracks[svc.ways[k]];
  if (!w) { // stop is a station marker, not on the track: use the closest track of this service
    let b = Infinity;
    svc.ways.forEach((id, i) => { const c = sd.tracks[id]; if (!c) return; const d = nearestOnWay(c, stop).d; if (d < b) { b = d; k = i; w = c; } });
    if (!w || b > 150) return none('track');
  }
  let fw = forward(svc, k, nodesOf), sure = true;
  if (fw === null) {
    const a = svc.stops[idx - 1] || stop, b = svc.stops[idx - 1] ? stop : svc.stops[idx + 1];
    fw = angDiff(nearestOnWay(w, stop).brg, bearing(a, b)) < 90; sure = false;
  }
  const oriented = (way, fwd) => { const g = way.geometry.map(f); return fwd ? g : g.reverse(); };
  let line = oriented(w, fw); const used = new Set([w.id]);
  const join = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < .5;
  for (let j = k - 1; j >= k - 3; j--) { const c = sd.tracks[svc.ways[j]]; if (!c || used.has(c.id)) break; let g = c.geometry.map(f); if (join(g[0], line[0])) g.reverse(); if (!join(g.at(-1), line[0])) break; line = g.concat(line.slice(1)); used.add(c.id); }
  for (let j = k + 1; j <= k + 3; j++) { const c = sd.tracks[svc.ways[j]]; if (!c || used.has(c.id)) break; let g = c.geometry.map(f); if (join(g.at(-1), line.at(-1))) g.reverse(); if (!join(g[0], line.at(-1))) break; line = line.concat(g.slice(1)); used.add(c.id); }

  // sample points every 8 m within 130 m of the stop
  const pts = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], L = Math.hypot(b.x - a.x, b.y - a.y); if (L < .01) continue;
    const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    // only walk the part of long segments that is near the stop
    const mid = -(a.x * ux + a.y * uy), s0 = Math.max(0, mid - 130), s1 = Math.min(L, mid + 130);
    for (let s = s0 + 1; s < s1; s += 8) { const x = a.x + ux * s, y = a.y + uy * s; if (Math.hypot(x, y) < 130) pts.push({ x, y, ux, uy }); }
  }
  if (!pts.length) return none('track');
  const myLayer = lay(w);
  const others = Object.values(sd.tracks).filter(t => !used.has(t.id) && !(lay(t) !== null && myLayer !== null && lay(t) !== myLayer)).map(t => t.geometry.map(f));
  const nearPl = sd.plats.map(p => ({ ...p, xy: p.lines.map(l => l.map(f)) }));

  const measure = pl => {
    const L = [], Rr = []; const lines = pl.flatMap(p => p.xy);
    for (const p of pts) {
      for (const [arr, nx, ny] of [[L, -p.uy, p.ux], [Rr, p.uy, -p.ux]]) {
        const d = ray(p, nx, ny, lines, 14); if (d === Infinity) continue;
        const block = ray({ x: p.x + nx * 1.2, y: p.y + ny * 1.2 }, nx, ny, others, 14) + 1.2;
        if (block < d - .3) continue;            // another track is in between: not our platform
        arr.push(d);
      }
    }
    const med = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : Infinity;
    return { l: L.length, r: Rr.length, dl: med(L), dr: med(Rr) };
  };
  const mine = nearPl.filter(p => svc.platforms.includes(p.id));
  const sameLayer = nearPl.filter(p => myLayer === null || p.layer === null || p.layer === myLayer);
  let m = null, src = '';
  for (const [name, set] of [['member', mine], ['layer', sameLayer]]) {
    if (!set.length) continue; m = measure(set); src = name; if (m.l + m.r >= 3) break;
  }
  if (!m || Math.max(m.l, m.r) < 4 || Math.min(m.dl, m.dr) > 10) return none('platform');
  const lo = Math.min(m.l, m.r), hi = Math.max(m.l, m.r);
  const terminus = idx === svc.stops.length - 1 && !svc.loop;
  const side = lo >= 3 && lo > hi * .35 ? 'both' : m.l > m.r ? 'left' : 'right';
  return { side, sure: sure && !terminus && side !== 'both' && (side === 'left' ? m.dl : m.dr) < 9, terminus, src, m };
}

export function stopName(stop, sd) {
  if (stop.name) return { name: stop.name, ja: stop.ja };
  let b = null, bd = 400;
  for (const n of sd?.names || []) { const d = dist(n, stop); if (n.tags?.name && d < bd) { bd = d; b = n; } }
  return b ? { name: en(b.tags), ja: b.tags.name } : { name: 'Unnamed stop', ja: '' };
}

/* ---------- fallback: platform layout from Japanese Wikipedia ----------
   Trains keep left in Japan, so on a plain two-track line:
   1面2線 (one island, two tracks) = right-hand doors; 2面2線 (two side platforms) = left-hand doors. */
export const inJapan = p => p.lat > 24 && p.lat < 46 && p.lon > 122.9 && p.lon < 146 && !(p.lat > 33.8 && p.lon < 129.0);
export const wikiURL = stop => 'https://ja.wikipedia.org/w/api.php?' + new URLSearchParams({
  action: 'query', generator: 'search', gsrsearch: `intitle:"${stop.ja.replace(/駅$/, '')}駅" nearcoord:1km,${stop.lat},${stop.lon}`,
  gsrlimit: 4, prop: 'revisions', rvprop: 'content', rvslots: 'main', format: 'json', formatversion: 2, origin: '*' });

const tokens = s => (s || '').normalize('NFKC').match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+?(本線|支線|新幹線|線)/gu) || [];
const layoutOf = s => { const m = [...s.replace(/[（(]計[^）)]*[）)]/g, '').matchAll(/(\d+)面(\d+)線/g)].map(x => x[1] + '/' + x[2]); return m; };

export function wikiSide(json, stop, svc) {
  const base = stop.ja.replace(/駅$/, '');
  const pages = (json.query?.pages || []).filter(p => p.title.replace(/\s*\(.*$/, '') === base + '駅');
  const entries = []; let count = 0;                   // {lines:[..], layout}
  for (const page of pages) {
    const text = page.revisions?.[0]?.slots?.main?.content || '';
    // Tracks stacked on two levels, or a later extra platform, break the keep-left rule
    const odd = (text.match(/[^。\n]*ホーム[^。\n]*/g) || []).some(l => /上下\s*[2２二]\s*(層|段)|[2２二]\s*(層|段)(構造|式|の)|1面2線[）)]?であった/.test(l));
    const boxes = text.split(/\{\{\s*駅情報/).slice(1).map(b => b.split(/\n'''|\n==/)[0]);
    count += boxes.length;
    for (const b of boxes) {
      const get = k => [...b.matchAll(new RegExp(`^\\s*\\|\\s*${k}\\d*\\s*=(.*)$`, 'gm'))].map(m => m[1].replace(/<!--.*?-->/g, ''));
      const lines = get('所属路線').flatMap(l => tokens(l.replace(/\{\{[Rr]efnest.*|\{\{[Ee]fn.*/, '')));
      for (const h of get('ホーム')) {
        const parts = [...h.matchAll(/(\d+面\d+線)\s*[（(]([^）)]*線[^）)]*)[）)]/g)].filter(m => !/計/.test(m[2]));
        if (parts.length) parts.forEach(m => entries.push({ lines: tokens(m[2]), layout: odd ? 'odd' : layoutOf(m[1])[0] }));
        else { const l = new Set(layoutOf(h)); if (l.size === 1) entries.push({ lines, layout: odd ? 'odd' : [...l][0] }); }
      }
    }
  }
  if (!entries.length) return null;
  const mine = tokens(svc.ja);
  const same = (a, b) => a === b || a.endsWith(b) && b.length > 2 || b.endsWith(a) && a.length > 2;
  let hit = entries.filter(e => e.lines.some(l => mine.some(m => same(l, m))));
  // Through services are named after another railway, so accept a lone subway station
  if (!hit.length && !svc.basic && /地下鉄|メトロ/.test(svc.ja) && count === 1 && entries.length === 1 && entries[0].lines.some(l => /地下鉄|メトロ/.test(l))) hit = entries;
  const L = new Set(hit.map(e => e.layout)); if (L.size !== 1) return null;
  return { '1/2': 'right', '2/2': 'left' }[[...L][0]] || null;
}

/* ---------- dependable base for Japan: station order from Wikidata (CC0) ---------- */
export const wikidataURL = (p, km) => 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(`SELECT ?s ?c ?ja ?en ?adj ?line ?lja ?len ?on WHERE{
SERVICE wikibase:around{?s wdt:P625 ?c. bd:serviceParam wikibase:center "Point(${p.lon.toFixed(2)} ${p.lat.toFixed(2)})"^^geo:wktLiteral. bd:serviceParam wikibase:radius "${km}".}
?s p:P197 ?st. ?st ps:P197 ?adj. OPTIONAL{?s wdt:P81 ?on.} FILTER NOT EXISTS{?s wdt:P576 ?x1} FILTER NOT EXISTS{?s wdt:P3999 ?x2}
OPTIONAL{?st pq:P81 ?line. OPTIONAL{?line rdfs:label ?lja. FILTER(LANG(?lja)="ja")} OPTIONAL{?line rdfs:label ?len. FILTER(LANG(?len)="en")}}
OPTIONAL{?s rdfs:label ?ja. FILTER(LANG(?ja)="ja")} OPTIONAL{?s rdfs:label ?en. FILTER(LANG(?en)="en")}}`);

export function parseWikidata(json) {
  const q = u => u.split('/').pop(), st = {}, label = {}, raw = [];
  for (const b of json.results.bindings) {
    const id = q(b.s.value), m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.c.value); if (!m) continue;
    st[id] ||= { id, lon: +m[1], lat: +m[2], ja: (b.ja?.value || '').replace(/\s*[（(].*$/, '').replace(/駅$/, '').replace(/^.+?(地下鉄|メトロ|旅客鉄道|JR[東西]日本|電鉄|急行|鉄道)\s*(?=.)|^JR[東西]日本\s*/, ''), name: (b.en?.value || '').replace(/ (Station|station)\b.*$/, '').replace(/^(JR (East|West|Central|Kyushu)|Tokyu Railways and Tokyo Metro|Tokyo Metro|Toei Subway|Toei|Osaka Metro|Kyoto Municipal Subway) (?=\S)/, '').trim(), way: -1, on: [] };
    if (b.on && !st[id].on.includes(q(b.on.value))) st[id].on.push(q(b.on.value));
    if (!st[id].name) st[id].name = st[id].ja;
    const line = b.line ? q(b.line.value) : null;
    if (line) label[line] = { ja: b.lja?.value || '', en: b.len?.value || b.lja?.value || '' };
    raw.push([id, q(b.adj.value), line]);
  }
  const lines = {};                                     // line -> station -> Set(neighbours)
  const add = (l, a, b) => { const g = lines[l] ||= {}; (g[a] ||= new Set()).add(b); (g[b] ||= new Set()).add(a); };
  const known = new Set(raw.filter(r => r[2]).map(r => [r[0], r[1]].sort().join()));
  for (const [a, b, l0] of raw) {
    if (!st[a] || !st[b] || a === b || dist(st[a], st[b]) > 60000) continue;
    let l = l0;
    if (!l) { if (known.has([a, b].sort().join())) continue; const both = st[a].on.filter(x => st[b].on.includes(x)); l = both.length === 1 ? both[0] : both.length ? both.sort()[0] : null; }
    if (l) add(l, a, b);
  }
  // Old links that skip a newer station in between
  for (const g of Object.values(lines)) for (const a in g) for (const b of [...g[a]]) for (const c of g[a])
    if (c !== b && g[c].has(b) && dist(st[a], st[c]) + dist(st[c], st[b]) < 1.25 * dist(st[a], st[b])) { g[a].delete(b); g[b].delete(a); break; }
  const services = [];
  for (const [l, g] of Object.entries(lines)) {
    const nm = label[l] || { ja: '', en: '' }; if (/構想|貨物|中央新幹線|計画/.test(nm.ja)) continue;
    const left = new Set(Object.keys(g));
    while (left.size) {
      const comp = [], stack = [left.values().next().value]; left.delete(stack[0]);
      while (stack.length) { const x = stack.pop(); comp.push(x); for (const y of g[x]) if (left.delete(y)) stack.push(y); }
      const ends = comp.filter(x => g[x].size === 1), paths = [];
      const walk = (path, used) => {                    // trails that end when there is no unused edge left
        if (paths.length > 12) return; const x = path.at(-1);
        const nx = [...g[x]].filter(y => !used.has([x, y].sort().join()) && y !== path.at(-2));
        if (!nx.length || path.length > 1 && path.indexOf(x) < path.length - 1) return void paths.push(path);
        for (const y of nx) walk([...path, y], new Set(used).add([x, y].sort().join()));
      };
      if (ends.length) ends.slice(0, 6).forEach(e => walk([e], new Set()));
      else { const [a, b] = [comp[0], [...g[comp[0]]]]; b.slice(0, 2).forEach(y => { const p = [a, y]; while (p.at(-1) !== a && p.length < 80) { const n = [...g[p.at(-1)]].find(z => z !== p.at(-2)); if (!n) break; p.push(n); } paths.push(p); }); }
      const seen = new Set();
      for (const p of paths.flatMap(p => [p, [...p].reverse()])) {
        const k = p.join(); if (p.length < 2 || seen.has(k)) continue; seen.add(k);
        if (p.length >= 80) continue;
        const stops = p.map(i => st[i]), loop = p[0] === p.at(-1);
        const len = nm.en && nm.en !== nm.ja ? nm.en : nm.ja || 'Local train';
        services.push({ id: 'w' + l + p[0] + p.at(-1) + (loop ? p[1] : p.length), route: 'train', basic: true, name: len, fullName: len, ja: nm.ja, ref: '', colour: '', to: loop ? stops[1].name : stops.at(-1).name, loop, ways: [], platforms: [], stops, ordered: false });
      }
    }
  }
  return { services, near: {}, skel: {}, basic: true };
}
