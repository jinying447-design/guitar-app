// 共通の小さな関数。弦番号は 1 = 高音 E、6 = 低音 E。
export const OPEN_MIDI = { 1: 64, 2: 59, 3: 55, 4: 50, 5: 45, 6: 40 };
export const MAX_FRET = 22;
export const LOW_CONF = 0.6; // これ未満の確かさの音は「要確認」（pipeline/verify.py と同じ値）

// 確かさが低い音と、ギター以外と判定された音で補った音は、点線で囲んで要確認として示す
export const isUnsure = (n) => n.filled || (n.conf != null && n.conf < LOW_CONF);
export const FINGER_NAMES = { 0: "開放弦", 1: "人差し指", 2: "中指", 3: "薬指", 4: "小指" };
export const PICK_NAMES = { down: "ダウン", up: "アップ" };
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export const noteName = (p) => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
export const fingerLabel = (n) => (n.fret === 0 ? "0" : String(n.finger));
export const $ = (s) => document.querySelector(s);

export function candidates(pitch) {
  const out = [];
  for (const s of [1, 2, 3, 4, 5, 6]) {
    const f = pitch - OPEN_MIDI[s];
    if (f >= 0 && f <= MAX_FRET) out.push([s, f]);
  }
  return out;
}

// 時刻 → 16 分音符グリッド上の位置（小数）
export function qAt(grid, t) {
  if (t <= grid[0]) return 0;
  let lo = 0, hi = grid.length - 1;
  if (t >= grid[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (grid[mid] <= t) lo = mid; else hi = mid;
  }
  return lo + (t - grid[lo]) / (grid[hi] - grid[lo]);
}

export function gridTime(grid, q) {
  if (q < grid.length) return grid[Math.max(0, q)];
  const step = grid[grid.length - 1] - grid[grid.length - 2];
  return grid[grid.length - 1] + step * (q - grid.length + 1);
}

export const barOf = (song, q) => Math.floor((q - song.bar_offset) / 16);
export const barStartQ = (song, bar) => song.bar_offset + bar * 16;

export function fmtTime(t) {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null) e.append(c);
  return e;
}

const SVG_NS = "http://www.w3.org/2000/svg";
export function svg(tag, attrs = {}, ...children) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  for (const c of children.flat()) if (c != null) e.append(c);
  return e;
}

// el の大きさが変わったら fn を呼ぶ。続けて変わる間は、画面の書き換えごとに 1 回にまとめる
export function onResize(el, fn) {
  let pending = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(fn);
  }).observe(el);
}

export const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できない環境では記憶しない */ }
  },
};
