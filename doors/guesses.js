// Guess log and scoring. Kept only on this phone.
const KEY = 'doors-guesses';
export const norm = s => (s.ja || s.name || String(s.id)).replace(/駅$/, '').replace(/\s+/g, '').toLowerCase();
const turn = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

export const all = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
function put(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; } }

// What really happened: what a person saw wins, then the app's answer if the app was confident.
export const truth = g => g.actual || (g.firm && (g.app === 'left' || g.app === 'right') ? g.app : null);
export const correct = g => { const t = truth(g); return t ? t === 'both' || t === g.guess : null; };

// The same stop, same direction, within 3 hours is the same visit
export const find = (stop, dir, now = Date.now()) => all().find(g => g.key === norm(stop) && now - g.t < 108e5 && turn(g.dir, dir) < 90);

export function add(stop, dir, line, guess) {
  const g = { id: Date.now().toString(36), t: Date.now(), key: norm(stop), name: stop.name || stop.ja, line, dir: Math.round(dir), guess, app: null, firm: false, actual: null };
  navigator.storage?.persist?.().catch(() => {});
  return put([g, ...all()]) ? g : null;
}
export function patch(id, change) { const l = all(), g = l.find(x => x.id === id); if (!g) return; if (Object.keys(change).every(k => g[k] === change[k])) return; Object.assign(g, change); put(l); }
export const remove = id => put(all().filter(g => g.id !== id));

export function score(list = all()) {
  const done = list.filter(g => correct(g) !== null), hit = done.filter(correct).length;
  const days = new Map();
  for (const g of done) { const d = new Date(g.t), k = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); const e = days.get(k) || { t: g.t, n: 0, hit: 0 }; e.n++; if (correct(g)) e.hit++; days.set(k, e); }
  return { n: done.length, hit, pct: done.length ? Math.round(100 * hit / done.length) : null, waiting: list.length - done.length, days: [...days.values()].sort((a, b) => b.t - a.t) };
}
