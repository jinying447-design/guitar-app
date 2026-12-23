// エレキギターの弦の音を計算で作る。倍音ごとに減っていく波を足し合わせ、
// 弾く位置・ピックアップの位置・弾く強さ・弦ごとの減り方を反映する（アンプを通す前の音）。
//
// 数値は実録音 FreePats FSBS（Fender 系、後ろのピックアップ、CC0）を測って当てはめたもの。
// 測り方と、録音との差は bench/tone.py。録音そのものはアプリに含めない。

import { OPEN_MIDI, candidates } from "./util.js";

const dB = Math.LN10 / 20;

// 弦の硬さで倍音が上へずれる度合い（開放弦）。押さえて短くなるほど大きい
const STIFFNESS = [0, 1.1e-5, 2.6e-5, 8e-5, 4.6e-5, 9e-5, 1.6e-4];
// 減る速さ（dB/秒）= base × 基音 + 弦ごとの rise × その倍音の高さ（どちらも kHz）。弾いた直後とその後で違う
const EARLY = { base: 17.8, rise: [0, 2.9, 3.5, 2.0, 1.9, 4.3, 5.1] };
const LATE = { base: 12.6, rise: [0, 3.6, 3.8, 2.5, 4.7, 6.4, 6.4] };
const PICK_MM = 100; // 弾く位置（ブリッジから）
const COIL_MM = 9; // ハムバッカーの 2 つのコイルの、中心からの距離

// 位置はブリッジからの mm。テレキャスターと箱物の位置は、確かな資料がないので近い値
export const GUITARS = {
  strat: {
    scale: 648, resonance: 2850, q: 1.4, damp: 1, muffle: 1,
    pickups: { neck: [162], "neck+middle": [162, 98], middle: [98], "middle+bridge": [98, 41], bridge: [41] },
  },
  tele: {
    scale: 648, resonance: 3100, q: 1.5, damp: 1, muffle: 1,
    pickups: { neck: [160], "neck+bridge": [160, 38], bridge: [38] },
  },
  teleHum: { scale: 648, resonance: 2400, q: 1.1, damp: 1, muffle: 1, humbucker: true, pickups: { neck: [155] } },
  // 箱物＋フラット弦: 胴に力が逃げて早く減り、高い倍音はさらに早く消える
  hollow: { scale: 629, resonance: 2200, q: 1, damp: 1.35, muffle: 1.8, humbucker: true, pickups: { neck: [150] } },
};

// 弦の情報がない音に使う弦。5 フレットに一番近い弦
export function pickString(pitch) {
  const [best] = candidates(pitch).sort(([, a], [, b]) => Math.abs(a - 5) - Math.abs(b - 5));
  return best ? best[0] : pitch < OPEN_MIDI[6] ? 6 : 1;
}

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const decay = (c, string, f0, f, g) => (g.damp * (c.base * f0 + g.muffle * c.rise[string] * f)) / 1000;

// 端で完全には消えない正弦（指やコイルに幅があるため）
const comb = (x) => { const s = Math.sin(x); return Math.sign(s || 1) * Math.hypot(s, 0.16); };

// velocity: 弾く強さ（0〜1）  take: 弾くたびの小さな違いの番号。string がなければ弾きやすい弦を選ぶ
export function renderNote({ pitch, string, velocity, guitar, pickup, take, seconds, sampleRate }) {
  const g = GUITARS[guitar];
  const coils = g.pickups[pickup].flatMap((p) => (g.humbucker ? [p - COIL_MM, p + COIL_MM] : [p]));
  const s = OPEN_MIDI[string] ? string : pickString(pitch);
  const fret = Math.min(24, Math.max(0, pitch - OPEN_MIDI[s]));
  const length = g.scale * 2 ** (-fret / 12);
  const f0 = 440 * 2 ** ((pitch - 69) / 12);
  const stiff = STIFFNESS[s] * 2 ** (fret / 6);
  const rnd = random(pitch * 7919 + s * 104729 + take * 1299709);
  const pick = PICK_MM + (rnd() - 0.5) * 14; // 弾くたびに少し違う
  const hard = Math.min(1, Math.max(0, velocity + (rnd() - 0.5) * 0.06));
  const cutoff = 50 * 27.5 ** ((hard - 0.2) / 0.6); // 強いほど高い倍音まで出る
  const split = 0.0002 + 0.0004 * rnd(); // 縦と横の揺れの高さの差。ゆっくりしたうなりになる

  const total = Math.max(1, Math.round(seconds * sampleRate));
  const y = new Float64Array(total);
  const top = Math.min(9000, sampleRate * 0.45);
  for (let n = 1; ; n++) {
    const f = n * f0 * Math.sqrt((1 + stiff * n * n) / (1 + stiff));
    if (f > top) break;
    const k = (n * Math.PI) / length, x = f / g.resonance;
    let heard = 0;
    for (const c of coils) heard += comb(k * Math.min(c, length * 0.95)) / coils.length;
    const amp = (comb(k * Math.min(pick, length * 0.95)) * heard) / n
      / Math.hypot(1 - x * x, x / g.q) / Math.hypot(1, f / cutoff);
    const slow = decay(LATE, s, f0, f, g), share = 0.5 + 0.3 * rnd();
    const fast = Math.max(slow, (decay(EARLY, s, f0, f, g) - share * slow) / (1 - share));
    ring(y, amp * (1 - share), f * (1 - split), fast, sampleRate);
    ring(y, amp * share, f * (1 + split), slow, sampleRate);
  }
  pickNoise(y, rnd, hard, sampleRate);
  return finish(y, sampleRate);
}

// 減っていく正弦を 1 本足す。聞こえなくなったら打ち切る
function ring(y, amp, f, decayDb, sampleRate) {
  const w = (2 * Math.PI * f) / sampleRate, r = Math.exp((-decayDb * dB) / sampleRate);
  const audible = Math.log(Math.abs(amp) / 1e-5) / dB; // これだけ下がったら聞こえない
  const n = Math.min(y.length, Math.ceil((audible / decayDb) * sampleRate));
  const c1 = 2 * r * Math.cos(w), c2 = r * r;
  let a = 0, b = (-amp * Math.sin(w)) / r;
  for (let i = 0; i < n; i++) { y[i] += a; const next = c1 * a - c2 * b; b = a; a = next; }
}

// ピックが弦をこする短い音
function pickNoise(y, rnd, hard, sampleRate) {
  const n = Math.min(y.length, Math.round(0.012 * sampleRate)), a = Math.exp(-1 / (0.0025 * sampleRate));
  const smooth = Math.exp((-2 * Math.PI * 3500) / sampleRate);
  let g = 0.03 * hard, low = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    low = smooth * low + (1 - smooth) * (rnd() * 2 - 1);
    y[i] += g * (low - prev); prev = low; g *= a;
  }
}

// 出だしの大きさをそろえ、終わりを短く消す
function finish(y, sampleRate) {
  const head = Math.min(y.length, Math.round(0.2 * sampleRate));
  let sum = 0, peak = 0;
  for (let i = 0; i < y.length; i++) { if (i < head) sum += y[i] * y[i]; peak = Math.max(peak, Math.abs(y[i])); }
  const gain = Math.min(0.2 / Math.sqrt(sum / head || 1), 0.98 / (peak || 1));
  const fade = Math.min(y.length, Math.round(0.01 * sampleRate));
  const out = new Float32Array(y.length);
  for (let i = 0; i < y.length; i++) out[i] = y[i] * gain * Math.min(1, (y.length - 1 - i) / fade);
  return out;
}

// ---- 以前の音（Karplus-Strong 法）。聴き比べ用に残す ----
export function renderPluck({ pitch, seconds = 2.5, sampleRate }) {
  const period = sampleRate / (440 * 2 ** ((pitch - 69) / 12)) - 0.5;
  const n = Math.floor(period), d = period - n;
  const total = Math.floor(sampleRate * seconds), off = 2;
  const y = new Float32Array(total + off);
  let seed = pitch * 9301 + 49297;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280) * 2 - 1;
  let prev = 0;
  for (let i = 0; i < n; i++) { const r = rnd(); y[off + i] = 0.5 * (r + prev); prev = r; }
  const decay = pitch < 60 ? 0.996 : 0.993;
  for (let i = off + n; i < total + off; i++) {
    y[i] = decay * 0.5 * ((1 - d) * y[i - n] + y[i - n - 1] + d * y[i - n - 2]);
  }
  return y.slice(off);
}
