import { GUITARS, renderNote, renderPluck } from "./strings.js";
import { TONES, buildTone } from "./tone.js";
import { barOf, barStartQ, qAt } from "./util.js";

// 再生エンジン。原曲・分離ギターは <audio>（音程を保ったままスロー再生できる）で鳴らし、
// Web Audio に通して音量を管理する。TAB の合成音とメトロノームは Web Audio で先読みして鳴らす。
const LOOKAHEAD = 0.15; // 先読みする実時間（秒）
const TICK_MS = 25;
const WAKE_MS = 3000; // 音の回路が動き出すのを待つ上限
const DRIFT = 0.04; // これ以上ずれたら同期し直す（秒）
const PREPARE = 8; // 弦の音を何秒先まで作り置きするか（実時間）

// 並んだ配列で、key(x) >= t となる最初の位置
function lowerBound(arr, t, key) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (key(arr[m]) < t) lo = m + 1; else hi = m; }
  return lo;
}

// 音の鳴らし方: 大きさ、弾く強さ（音の明るさ）、長さ、高さの動き [[秒, セント], …]。
// 測った値（loud・curve）があれば使い、なければ既定の値。遅く再生するときは時間も伸ばす
export function noteShape(n, rate) {
  const dur = Math.max(0.08, n.dur / rate);
  let vel = 0.35 + 0.5 * (n.velocity ?? 0.8), hard = 0.6;
  if (n.loud != null) {
    const db = Math.min(8, Math.max(-15, n.loud)); // 消えたり割れたりしない範囲
    vel = 0.75 * 10 ** (db / 20);
    hard = 0.6 + 0.025 * db;
  }
  let curve = [];
  if (n.curve) curve = n.curve.map(([t, cents]) => [t / rate, cents]);
  else if (n.bend) curve = [[0, 0], [dur * 0.15, 0], [dur * 0.45, 100 * n.bend]];
  return { vel, hard, dur, curve };
}

// ---- 弦の音の作り置き。同じ音は使い回し、上限を超えたら長く使っていないものから捨てる ----
const BANK_SECONDS = 400; // 音の長さの合計。48kHz で約 77MB
class Bank {
  constructor(ctx) {
    this.ctx = ctx;
    this.made = new Map();
    this.seconds = 0;
  }

  // 引数は strings.js の renderNote と同じ。guitar がなければ以前の音。新しく作ったかどうかも返す。
  // 手持ちが足りる長さならそれを使い、足りないときだけ長いものに置き換える
  get({ seconds, ...spec }) {
    const key = JSON.stringify(spec);
    let buf = this.made.get(key);
    const fresh = !buf || seconds > buf.duration;
    if (fresh) {
      if (buf) this.seconds -= buf.duration;
      const sampleRate = this.ctx.sampleRate;
      const wave = (spec.guitar ? renderNote : renderPluck)({ ...spec, seconds, sampleRate });
      buf = this.ctx.createBuffer(1, wave.length, sampleRate);
      buf.copyToChannel(wave, 0);
      this.seconds += buf.duration;
    }
    this.made.delete(key);
    this.made.set(key, buf);
    for (const [old, b] of this.made) {
      if (this.seconds <= BANK_SECONDS) break;
      this.made.delete(old);
      this.seconds -= b.duration;
    }
    return { buf, fresh };
  }
}

// 予定した音量の変化を取り消し、時刻 t から短く消す
function fadeOut(param, t) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else param.cancelScheduledValues(t);
  param.setTargetAtTime(0, t, 0.004);
}

export class Player extends EventTarget {
  constructor() {
    super();
    this.mix = new Audio();
    this.gtr = new Audio();
    for (const a of [this.mix, this.gtr]) {
      a.preload = "auto";
      a.preservesPitch = true;
      a.mozPreservesPitch = true;
      a.webkitPreservesPitch = true;
    }
    this.ctx = null;
    this.unlocked = false;
    this.rate = 1;
    this.playing = false;
    this.loop = null; // { start, end }（秒）
    this.notes = [];
    this.takes = new Map(); // 音の id → 弾き方の揺らぎの番号
    this.beats = [];
    this.accents = [];
    this.noteIdx = 0;
    this.beatIdx = 0;
    this.levels = { mix: 1, guitar: 0, synth: 0, metro: 0 };
    this.alternate = false; // 照合用: ループごとにギター音と合成音を交互に鳴らす
    this.ranges = []; // ギターのある所だけ流すときの再生範囲 [開始秒, 終了秒]
    this.skipGaps = false;
    this.synthDelay = 0; // 合成音とメトロノームを遅らせる秒数（機器の遅れを耳で合わせる。負なら早める）
    this.altPhase = 0;
    this.voices = new Set(); // 鳴っている音と、これから鳴る音 { src, level }
    this.chains = {}; // 音色の回路。play: 再生用、preview: 試し弾き用
    this.setTone();
    this.timer = null;
    this.anchor = null; // { ctxT, mediaT }
    this.schedFrom = 0;
    this.countIn = false;
    this.pendingStart = null;
    this.mix.addEventListener("ended", () => this.pause());
    this.mix.addEventListener("playing", () => this.reanchor());
  }

  // audio: { mix, guitar }（音源の URL。分離したギターがない曲では guitar を省ける）
  async load(song, audio) {
    this.pause();
    this.mix.src = audio.mix;
    this.gtr.src = audio.guitar || audio.mix;
    this.beats = song.beats;
    // 小節頭の拍にアクセントを付ける
    this.accents = song.beats.map((b) => {
      const q = Math.round(qAt(song.grid, b));
      return barStartQ(song, barOf(song, q)) === q;
    });
    this.seek(0);
  }

  ensureContext() {
    if (this.ctx) return;
    // iPhone で、消音スイッチが入っていても鳴るようにする
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx({ latencyHint: "interactive" });
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.bank = new Bank(this.ctx);
    this.gains = {};
    for (const k of ["mix", "guitar", "synth", "metro"]) {
      this.gains[k] = this.ctx.createGain();
      this.gains[k].connect(this.master);
    }
    this.ctx.createMediaElementSource(this.mix).connect(this.gains.mix);
    this.ctx.createMediaElementSource(this.gtr).connect(this.gains.guitar);
    this.applyLevels();
  }

  setLevels(levels) {
    Object.assign(this.levels, levels);
    this.applyLevels();
    this.syncGuitar().catch(() => {}); // 開けないときも、原曲は鳴らし続ける
  }

  // 再生中か、再生前のカウント中か
  get busy() {
    return this.playing || this.pendingStart !== null;
  }

  // 分離したギターの音を使う設定か
  get usesGuitar() {
    return this.levels.guitar > 0 || this.alternate;
  }

  // 合成音を使う設定か
  get usesSynth() {
    return this.levels.synth > 0 || this.alternate;
  }

  // いま合成音が聞こえる番か。交互のときは、偶数回目はギター音だけ、奇数回目は合成音だけ
  get synthTurn() {
    return this.alternate ? this.altPhase % 2 === 1 : this.levels.synth > 0;
  }

  applyLevels() {
    if (!this.ctx) return;
    let { mix, guitar, synth, metro } = this.levels;
    if (this.alternate) {
      const g = Math.max(guitar, synth, 0.8);
      [guitar, synth] = this.synthTurn ? [0, g] : [g, 0];
    }
    const now = this.ctx.currentTime;
    for (const [k, v] of Object.entries({ mix, guitar, synth, metro })) {
      this.gains[k].gain.setTargetAtTime(v, now, 0.015);
    }
  }

  setNotes(notes) {
    this.notes = [...notes].sort((a, b) => a.t - b.t);
    // 同じ音が続いても機械的にならないように、同じ弦・高さの音に 0・1・2 を順に付ける
    const count = {};
    this.takes = new Map(this.notes.map((n) => {
      const key = `${n.string}/${n.pitch}`;
      count[key] = (count[key] ?? -1) + 1;
      return [n.id, count[key] % 3];
    }));
    this.resetSchedule(this.time);
  }

  // 合成音の音色。知らない名前なら先頭の音色、選べないピックアップならその音色の先頭にする
  setTone(id, pickup) {
    this.tone = TONES.find((t) => t.id === id) ?? TONES[0];
    this.pickups = Object.keys(GUITARS[this.tone.guitar]?.pickups ?? {});
    this.pickup = this.pickups.includes(pickup) ? pickup : this.pickups[0];
    this.dropChain("play");
    this.dropChain("preview");
    this.readyIdx = this.noteIdx;
  }

  chain(name) {
    if (!this.chains[name]) {
      const made = buildTone(this.ctx, this.tone);
      made.output.connect(name === "play" ? this.gains.synth : this.master);
      made.strings = {}; // 弦ごとの、最後に鳴らした音
      this.chains[name] = made;
    }
    return this.chains[name];
  }

  dropChain(name) {
    this.chains[name]?.dispose();
    delete this.chains[name];
  }

  get time() {
    return this.mix.currentTime || 0;
  }

  get duration() {
    return this.mix.duration || 0;
  }

  setRate(r) {
    this.rate = r;
    this.mix.playbackRate = r;
    this.gtr.playbackRate = r;
    this.reanchor();
    this.resetSchedule(this.time);
  }

  setLoop(loop) {
    this.loop = loop;
    this.altPhase = 0;
    this.applyLevels();
  }

  // iPhone では、押した直後に鳴らした音源しか後から鳴らせない。最初の再生で両方の許可を取っておく
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;
    for (const a of [this.mix, this.gtr]) {
      a.play().catch((e) => { if (e.name === "NotAllowedError") this.unlocked = false; });
      a.pause();
    }
  }

  // 音の回路を動かす。iPhone では返事が来ないことがあるため、待つ時間に上限を置く
  async wake() {
    if (this.ctx.state === "running") return true;
    let timer;
    const limit = new Promise((done) => { timer = setTimeout(done, WAKE_MS); });
    await Promise.race([this.ctx.resume().catch(() => {}), limit]);
    clearTimeout(timer);
    return this.ctx.state === "running";
  }

  async play() {
    this.ensureContext();
    this.unlock();
    if (!(await this.wake())) return this.dispatchEvent(new Event("blocked"));
    if (this.busy) return;
    if (this.loop && (this.time < this.loop.start - 0.01 || this.time >= this.loop.end)) this.seek(this.loop.start);
    else if (!this.loop) this.jumpIntoRange(this.time, true);
    this.resetSchedule(this.time);
    this.warmUp();
    if (this.countIn) {
      const iv = this.beatInterval(this.time) / this.rate;
      const t0 = this.ctx.currentTime + 0.1;
      for (let k = 0; k < 4; k++) this.click(t0 + k * iv, k === 0, true);
      this.pendingStart = setTimeout(() => { this.pendingStart = null; this.startMedia(); }, (0.1 + 4 * iv) * 1000);
      this.dispatchEvent(new Event("state"));
      return;
    }
    await this.startMedia();
  }

  // 分離したギターの音源は、使う間だけ原曲に合わせて流す（使わないのに 2 本を流すと電池が減る）
  async syncGuitar() {
    if (!this.playing || !this.usesGuitar) return this.gtr.pause();
    if (!this.gtr.paused) return;
    this.gtr.currentTime = this.mix.currentTime;
    await this.gtr.play();
  }

  async startMedia() {
    this.playing = true;
    const [mix, gtr] = await Promise.allSettled([this.mix.play(), this.syncGuitar()]);
    if (!this.playing) return; // 始まる前に止められた
    if ((mix.reason && mix.reason.name !== "AbortError") || gtr.reason?.name === "NotAllowedError") {
      this.pause();
      this.dispatchEvent(new Event("blocked"));
      return;
    }
    this.reanchor();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.dispatchEvent(new Event("state"));
  }

  pause() {
    if (this.pendingStart) { clearTimeout(this.pendingStart); this.pendingStart = null; }
    this.playing = false;
    this.mix.pause();
    this.gtr.pause();
    clearInterval(this.timer);
    this.timer = null;
    this.stopVoices();
    this.dispatchEvent(new Event("state"));
  }

  // 画面が隠れたとき。回路ごと止めて電池を使わないようにする（次の再生で動かし直す）
  rest() {
    this.pause();
    this.ctx?.suspend();
  }

  toggle() {
    return this.busy ? this.pause() : this.play();
  }

  seek(t) {
    t = Math.max(0, Math.min(t, this.duration || t));
    this.mix.currentTime = t;
    this.gtr.currentTime = t;
    this.stopVoices();
    this.resetSchedule(t);
    this.reanchor();
  }

  // ギターのない所にいたら次の再生範囲の頭へ飛ぶ。最後の範囲を過ぎたら止める（再生前は先頭へ戻る）
  jumpIntoRange(t, starting) {
    if (!this.skipGaps || !this.ranges.length || this.ranges.some(([s, e]) => t >= s && t < e)) return false;
    const next = this.ranges.find(([s]) => s > t);
    if (next) {
      this.seek(next[0]);
      this.dispatchEvent(new Event("skip"));
    } else if (starting) {
      this.seek(this.ranges[0][0]);
    } else {
      this.pause();
    }
    return true;
  }

  beatInterval(t) {
    const b = this.beats;
    for (let i = 1; i < b.length; i++) if (b[i] > t) return b[i] - b[i - 1];
    return b.length > 1 ? b[b.length - 1] - b[b.length - 2] : 0.5;
  }

  reanchor() {
    if (!this.ctx) return;
    this.anchor = { ctxT: this.ctx.currentTime, mediaT: this.mix.currentTime };
  }

  // 音源の時刻を Web Audio の時刻に換算する（揺れの少ない予定時刻を得るため）
  mediaNow() {
    if (!this.anchor) return this.mix.currentTime;
    return this.anchor.mediaT + (this.ctx.currentTime - this.anchor.ctxT) * this.rate;
  }

  // 次に鳴らす音と拍の位置を t に合わせる（tick では先頭から探さずに進めるだけにする）
  resetSchedule(t) {
    this.schedFrom = t;
    this.noteIdx = lowerBound(this.notes, t, (n) => n.t);
    this.readyIdx = this.noteIdx;
    this.beatIdx = lowerBound(this.beats, t, (b) => b);
  }

  tick() {
    if (!this.playing) return;
    const actual = this.mix.currentTime;
    if (Math.abs(this.mediaNow() - actual) > DRIFT) this.reanchor();
    if (!this.gtr.paused && Math.abs(this.gtr.currentTime - actual) > DRIFT) this.gtr.currentTime = actual;

    if (this.loop && actual >= this.loop.end) {
      this.altPhase++;
      this.applyLevels();
      this.seek(this.loop.start);
      this.dispatchEvent(new Event("loop"));
      return;
    }
    if (!this.loop && this.jumpIntoRange(actual, false)) return;
    const cur = this.mediaNow();
    const horizon = cur + LOOKAHEAD * this.rate;
    const from = this.schedFrom;
    const until = this.loop ? Math.min(horizon, this.loop.end) : horizon;
    if (until <= from) return;
    // 音源の時刻 t は Web Audio の base + t / rate。耳で合わせた遅れを足す
    const base = this.ctx.currentTime - cur / this.rate + this.synthDelay;
    const { synthTurn } = this;
    for (; this.noteIdx < this.notes.length && this.notes[this.noteIdx].t < until; this.noteIdx++) {
      const n = this.notes[this.noteIdx];
      if (synthTurn && n.t >= from) this.voice(n, base + n.t / this.rate);
    }
    const metroOn = this.levels.metro > 0;
    for (; this.beatIdx < this.beats.length && this.beats[this.beatIdx] < until; this.beatIdx++) {
      const b = this.beats[this.beatIdx];
      if (metroOn && b >= from) this.click(base + b / this.rate, this.accents[this.beatIdx]);
    }
    this.schedFrom = until;
    if (this.usesSynth) this.prepare(Math.min(cur + PREPARE * this.rate, this.loop?.end ?? Infinity));
  }

  // 鳴らし始めに処理が重ならないよう、回路と頭の音を先に作っておく
  warmUp() {
    if (this.synthTurn) this.chain("play");
    if (this.usesSynth) while (this.prepare(this.time + 2 * LOOKAHEAD * this.rate));
  }

  // 先の音を 1 回に 1 つだけ作っておく（まとめて作ると画面と音が途切れる）。作ったら true
  prepare(until) {
    this.readyIdx = Math.max(this.readyIdx, this.noteIdx);
    while (this.readyIdx < this.notes.length && this.notes[this.readyIdx].t < until) {
      const n = this.notes[this.readyIdx++];
      if (this.sound(n, noteShape(n, this.rate)).fresh) return true;
    }
    return false;
  }

  // この音に使う波形。強さと長さは段階に丸めて使い回す
  sound(n, { hard, dur, curve }) {
    const { guitar } = this.tone;
    if (!guitar) return this.bank.get({ pitch: n.pitch });
    const top = Math.max(0, ...curve.map(([, cents]) => cents)); // 高く鳴らすぶん早く読み終わる
    const need = (dur + 0.1) * 2 ** (top / 1200);
    return this.bank.get({
      guitar, pickup: this.pickup, pitch: n.pitch, string: n.string, take: this.takes.get(n.id) ?? 0,
      velocity: Math.round(hard * 10) / 10, seconds: [0.5, 1, 2, 4].find((s) => s >= need) ?? 8,
    });
  }

  voice(n, when, chain = this.chain("play")) {
    const ctx = this.ctx;
    if (when < ctx.currentTime - 0.02) return;
    const shape = noteShape(n, this.rate), { vel, dur, curve } = shape;
    const src = ctx.createBufferSource();
    src.buffer = this.sound(n, shape).buf;
    when = Math.max(when, ctx.currentTime);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vel, when);
    g.gain.setValueAtTime(vel, when + dur);
    g.gain.linearRampToValueAtTime(0, when + dur + 0.06);
    curve.forEach(([t, cents], i) => {
      if (i) src.detune.linearRampToValueAtTime(cents, when + t);
      else src.detune.setValueAtTime(cents, when + t);
    });
    // 同じ弦で次の音を弾いたら、前の音は止まる
    const last = chain.strings[n.string];
    if (last && last.end > when) fadeOut(last.level, when);
    if (n.string) chain.strings[n.string] = { level: g.gain, end: when + dur };
    src.connect(g).connect(chain.input);
    src.start(when);
    src.stop(when + dur + 0.1);
    this.track(src, g.gain);
  }

  track(src, level) {
    const v = { src, level };
    this.voices.add(v);
    src.onended = () => this.voices.delete(v);
  }

  click(when, accent, force = false) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = accent ? 2000 : 1400;
    g.gain.setValueAtTime(accent ? 0.9 : 0.55, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.04);
    osc.connect(g).connect(force ? this.master : this.gains.metro);
    osc.start(when);
    osc.stop(when + 0.05);
    this.track(osc, g.gain);
  }

  // 鳴っている音も、ディレイと残響の残りも止める
  stopVoices() {
    const now = this.ctx?.currentTime;
    for (const { src, level } of this.voices) {
      fadeOut(level, now);
      src.stop(now + 0.05);
    }
    this.voices.clear();
    this.dropChain("play");
  }

  // 単音を試し弾きする（編集時の確認用）
  preview({ pitch, string }) {
    this.ensureContext();
    this.ctx.resume();
    this.voice({ pitch, string, dur: 0.5 * this.rate }, this.ctx.currentTime + 0.01, this.chain("preview"));
  }
}
