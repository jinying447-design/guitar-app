// 採譜の手直し。直した音には edited: true、弦・指まで指定した音には locked: true を付ける
// （サーバー側の再計算は locked の音の押さえ方を変えない）。
import { OPEN_MIDI, candidates, gridTime } from "./util.js";

const MAX_UNDO = 100;

export class Editor extends EventTarget {
  constructor() {
    super();
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
  }

  attach(song, key) {
    this.song = song;
    this.key = key;
  }

  reset() {
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.emit();
  }

  get notes() {
    return this.song.versions[this.key].notes;
  }

  find(id) {
    return this.notes.find((n) => n.id === id);
  }

  emit(detail = {}) {
    this.dispatchEvent(new CustomEvent("change", { detail }));
  }

  // 編集するのは今の版の音だけなので、その版の音だけを控える
  capture() {
    return { key: this.key, notes: JSON.stringify(this.notes) };
  }

  restore(snap) {
    this.song.versions[snap.key].notes = JSON.parse(snap.notes);
  }

  // 変更の直前に呼ぶ
  snapshot() {
    this.undoStack.push(this.capture());
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
  }

  commit(select) {
    this.notes.sort((a, b) => a.q - b.q || b.pitch - a.pitch); // サーバーと同じ並び（位置の順、同じ位置は高い音から）
    this.dirty = true;
    this.emit({ select });
  }

  undo() {
    return this.swap(this.undoStack, this.redoStack);
  }

  redo() {
    return this.swap(this.redoStack, this.undoStack);
  }

  swap(from, to) {
    if (!from.length) return false;
    const snap = from.pop();
    to.push({ key: snap.key, notes: JSON.stringify(this.song.versions[snap.key].notes) });
    this.restore(snap);
    this.commit();
    return true;
  }

  // 押さえ方が変わったとき、ポジションと指を「1 フレット 1 指」で合わせ直す
  refinger(n) {
    if (n.fret === 0) {
      n.finger = 0;
      return;
    }
    if (!n.position || n.fret < n.position || n.fret > n.position + 3) n.position = Math.max(1, n.fret - 1);
    n.finger = n.fret - n.position + 1;
  }

  // lock: 弦・フレット・指を本人が指定したとき true。運指の再計算で押さえ方を変えなくなる
  touch(n, lock = false) {
    n.edited = true;
    if (lock) n.locked = true;
    n.reason = n.locked
      ? "手動で指定した押さえ方（保存して「運指を再計算」を押すと、前後の音の運指も見直します）。"
      : "音を手直しした（保存して「運指を再計算」を押すと、押さえる場所を前後の音に合わせて決め直します）。";
  }

  // 前の音の手の位置に近く、高すぎないフレットを選ぶ
  naturalPlace(n, pitch) {
    const c = candidates(pitch);
    if (!c.length) return null;
    const prev = this.notes.findLast((m) => m.q < n.q && m.fret > 0);
    const ref = prev?.position ?? n.position ?? 1;
    const cost = ([, f]) => (f === 0 ? 0.5 : Math.abs(f - (ref + 1.5))) + Math.max(0, f - 12);
    return c.reduce((a, b) => (cost(b) < cost(a) ? b : a));
  }

  // 半音上下する。押さえる場所は、前の音に近い自然な場所を仮に選ぶ（固定はしない）
  shiftPitch(id, d) {
    const n = this.find(id);
    if (!n) return;
    const pitch = n.pitch + d;
    // 押さえ方を固定した音は、出せる限り同じ弦のまま
    const sameString = n.locked && candidates(pitch).find(([s]) => s === n.string);
    const place = sameString || this.naturalPlace(n, pitch);
    if (!place) return;
    this.snapshot();
    [n.string, n.fret] = place;
    n.pitch = pitch;
    this.forgetMeasured(n);
    this.refinger(n);
    this.touch(n);
    this.commit(id);
  }

  // 録音から測った強さと高さの動きは、別の高さ・別の位置の音には当てはまらない
  forgetMeasured(n) {
    n.loud = n.curve = null;
  }

  // 同じ音のまま、隣の弦へ移す（d = -1 で高音側）
  shiftString(id, d) {
    const n = this.find(id);
    if (!n) return;
    const place = candidates(n.pitch).find(([s]) => s === n.string + d);
    if (!place) return;
    this.snapshot();
    [n.string, n.fret] = place;
    this.refinger(n);
    this.touch(n, true);
    this.commit(id);
  }

  setString(id, s) {
    const n = this.find(id);
    if (!n || n.string === s) return;
    this.shiftString(id, s - n.string);
  }

  setFinger(id, finger) {
    const n = this.find(id);
    if (!n || n.fret === 0) return;
    const position = n.fret - finger + 1;
    if (position < 1) return;
    this.snapshot();
    n.finger = finger;
    n.position = position;
    this.touch(n, true);
    this.commit(id);
  }

  unlock(id) {
    const n = this.find(id);
    if (!n || !n.locked) return;
    this.snapshot();
    n.locked = false;
    this.touch(n);
    this.commit(id);
  }

  // 同じ位置・同じ弦に別の音があるか（別の弦なら和音として置ける）
  occupied(q, string, exceptId) {
    return this.notes.some((m) => m.q === q && m.string === string && m.id !== exceptId);
  }

  move(id, dq) {
    const n = this.find(id);
    if (!n) return false;
    const q = n.q + dq;
    if (q < 0 || q >= this.song.grid.length - 1 || this.occupied(q, n.string, id)) return false;
    this.snapshot();
    n.q = q;
    n.t = gridTime(this.song.grid, q);
    this.forgetMeasured(n);
    n.dur = gridTime(this.song.grid, q + n.q_len) - n.t;
    this.touch(n);
    this.commit(id);
    return true;
  }

  resize(id, d) {
    const n = this.find(id);
    if (!n) return;
    const next = this.notes.find((m) => m.q > n.q);
    const maxLen = next ? next.q - n.q : 64;
    const len = Math.min(maxLen, Math.max(1, n.q_len + d));
    if (len === n.q_len) return;
    this.snapshot();
    n.q_len = len;
    n.dur = gridTime(this.song.grid, n.q + len) - n.t;
    this.touch(n);
    this.commit(id);
  }

  remove(id) {
    const i = this.notes.findIndex((n) => n.id === id);
    if (i < 0) return null;
    this.snapshot();
    this.notes.splice(i, 1);
    const neighbor = this.notes[i] || this.notes[i - 1];
    this.commit(neighbor?.id ?? null);
    return neighbor?.id ?? null;
  }

  add(q, string, fret = null) {
    if (q < 0 || q >= this.song.grid.length - 1) return null;
    const existing = this.notes.find((m) => m.q === q && m.string === string);
    if (existing) return existing.id;
    const prev = this.notes.findLast((m) => m.q < q);
    const next = this.notes.find((m) => m.q > q);
    const chordmate = this.notes.find((m) => m.q === q);
    if (fret == null) fret = prev && prev.string === string ? prev.fret : 0;
    const qLen = chordmate?.q_len ?? Math.max(1, Math.min(2, next ? next.q - q : 2));
    const t = gridTime(this.song.grid, q);
    const n = {
      id: `u${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`,
      t,
      dur: gridTime(this.song.grid, q + qLen) - t,
      pitch: OPEN_MIDI[string] + fret,
      q,
      q_len: qLen,
      velocity: 0.8,
      bend: 0,
      string,
      fret,
      position: prev?.position ?? 1,
      pick: "down",
      simplified_from: null,
      change: "",
    };
    this.refinger(n);
    this.touch(n, true); // 弦を選んで置いた音なので、その弦のまま固定する
    this.snapshot();
    this.notes.push(n);
    this.commit(n.id);
    return n.id;
  }
}
