// TAB 譜の描画。1 行 = 数小節の SVG。音の横位置は 16 分音符グリッドに比例させる。
import { barOf, barStartQ, el, fingerLabel, isUnsure, onResize, qAt, svg } from "./util.js";

const LEFT = 30, RIGHT = 12;
const BAR_Y = 14, PICK_Y = 29, STAFF_Y = 44, S = 15;
const FINGER_Y = STAFF_Y + 5 * S + 21;
const HEIGHT = FINGER_Y + 16;
const stringY = (s) => STAFF_Y + (s - 1) * S;
const BEND_LABEL = { 1: "½", 2: "1" };

export class TabView extends EventTarget {
  constructor(root) {
    super();
    this.root = root;
    this.rows = [];
    this.noteEls = new Map();
    this.selected = null;
    this.now = [];
    this.focus = new Set();
    this.loopQ = null;
    this.editMode = false;
    this.playhead = svg("line", { class: "playhead", y1: BAR_Y + 4, y2: FINGER_Y + 10 });
    this.bindEvents();
    onResize(root, () => {
      if (!this.song || this.root.clientWidth === this.lastWidth) return;
      // 段の組み方が変わっても（画面の向きを変えたときなど）、見ていた所を保つ
      const box = this.root.parentElement, view = box.getBoundingClientRect();
      const seen = box.scrollTop > 0 && this.rows.find((r) => r.el.getBoundingClientRect().bottom >= (view.top + view.bottom) / 2);
      this.draw();
      if (seen) this.scrollToQ(seen.startQ, "auto");
    });
  }

  render(song, version) {
    this.song = song;
    this.version = version;
    this.draw();
  }

  draw() {
    const { song, version } = this;
    const notes = version.notes;
    this.lastWidth = this.root.clientWidth;
    const px = (this.px = this.lastWidth < 640 ? 16 : 20);
    const barW = 16 * px;
    const perRow = Math.max(1, Math.floor((this.lastWidth - LEFT - RIGHT) / barW));
    const hardBars = new Map(version.hard_spots.map((h) => [h.bar, h]));

    this.root.replaceChildren();
    this.rows = [];
    this.barRow = new Map();
    this.noteEls.clear();
    let prevEnd = null;
    for (const [runStart, runEnd] of this.barRuns()) {
      if (prevEnd != null) this.root.append(el("div", { class: "gap" }, `— ギターなし ${runStart - prevEnd - 1} 小節 —`));
      prevEnd = runEnd;
      for (let b = runStart; b <= runEnd; b += perRow) this.drawRow(b, Math.min(perRow, runEnd - b + 1), barW, hardBars);
    }

    // 同じ位置で鳴り始める音（和音）ごとに描く。ピッキングと指番号は発音ごとに 1 つだけ
    const groups = new Map();
    for (const n of notes) (groups.get(n.q) ?? groups.set(n.q, []).get(n.q)).push(n);
    for (const group of groups.values()) {
      group.sort((a, b) => b.pitch - a.pitch);
      group.forEach((n, i) => this.drawNote(n, i === 0 ? group : null));
    }
    this.applyStates();
    if (this.lastT != null) this.setPlayhead(this.lastT); // 描き直しで消えた再生位置の線を戻す
  }

  // 表示する小節を、続いている範囲 [最初, 最後] の列にする。
  // ギターの区間があれば、その区間にかかる小節と音のある小節だけ。1 小節だけの切れ目は埋める
  barRuns() {
    const { song } = this;
    const notes = this.version.notes;
    const bars = new Set(notes.map((n) => barOf(song, n.q)));
    const sections = song.guitar_sections ?? [];
    const spans = sections.length
      ? sections.map(([s, e]) => [s, e])
      : notes.length ? [[0, notes[notes.length - 1].t]] : [];
    for (const [s, e] of spans) {
      const a = Math.min(sections.length ? Infinity : 0, barOf(song, Math.floor(qAt(song.grid, s))));
      const b = barOf(song, Math.floor(qAt(song.grid, e)));
      for (let x = Math.min(a, b); x <= b; x++) bars.add(x);
    }
    const sorted = [...bars].sort((a, b) => a - b);
    const runs = [];
    for (const b of sorted) {
      const last = runs[runs.length - 1];
      if (last && b - last[1] <= 2) last[1] = b;
      else runs.push([b, b]);
    }
    return runs;
  }

  drawRow(b, bars, barW, hardBars) {
    const { song, px } = this;
    const startQ = barStartQ(song, b);
    const width = LEFT + bars * barW + RIGHT;
    const row = svg("svg", { class: "tabrow", width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}` });
    row.dataset.startQ = startQ;
    const bg = svg("g"), under = svg("g"), fg = svg("g");
    const loopRect = svg("rect", { class: "loop", y: BAR_Y + 4, height: FINGER_Y - BAR_Y + 6, visibility: "hidden" });
    bg.append(loopRect);
    row.append(bg, under, fg);
    row.dataset.row = this.rows.length;
    const info = { el: row, startQ, endQ: startQ + bars * 16, bars, loopRect, fg };
    this.rows.push(info);
    for (let i = 0; i < bars; i++) this.barRow.set(b + i, info);

    for (let i = 0; i < bars; i++) {
      const bar = b + i;
      const x = LEFT + i * barW;
      const hard = hardBars.get(bar);
      if (hard) {
        bg.append(svg("rect", { class: "hardbar", x, y: STAFF_Y - 8, width: barW, height: 5 * S + 16 }));
        const tag = svg("text", { class: "hardtag", x: x + barW - 4, y: BAR_Y, "text-anchor": "end" }, "難所");
        tag.dataset.bar = bar;
        fg.append(tag);
      }
      for (let k = 1; k < 4; k++) {
        const bx = x + k * 4 * px;
        under.append(svg("line", { class: "beat", x1: bx, x2: bx, y1: STAFF_Y, y2: STAFF_Y + 5 * S }));
      }
      under.append(svg("line", { class: "barline", x1: x, x2: x, y1: STAFF_Y, y2: STAFF_Y + 5 * S }));
      const num = svg("text", { class: "barnum", x: x + 3, y: BAR_Y }, String(bar + 1));
      num.dataset.bar = bar;
      // 指で操作する端末では番号が小さくて押しにくいので、小節の上の余白全体で受ける
      const pad = svg("rect", { class: "barhit", x, y: 0, width: barW, height: STAFF_Y - S });
      pad.dataset.bar = bar;
      fg.append(num, pad);
    }
    const endX = LEFT + bars * barW;
    under.append(svg("line", { class: "barline", x1: endX, x2: endX, y1: STAFF_Y, y2: STAFF_Y + 5 * S }));
    for (let s = 1; s <= 6; s++) {
      under.append(svg("line", { class: "string", x1: LEFT, x2: endX, y1: stringY(s), y2: stringY(s) }));
    }
    ["T", "A", "B"].forEach((ch, i) =>
      under.append(svg("text", { class: "tablabel", x: 14, y: STAFF_Y + 20 + i * 17, "text-anchor": "middle" }, ch)),
    );
    // 編集モードで空いている所を押したときの当たり判定
    const hit = svg("rect", { class: "hit", x: LEFT, y: STAFF_Y - S / 2, width: bars * barW, height: 6 * S });
    under.append(hit);
    this.root.append(row);
  }

  // その位置の小節を表示している行（ギターのない小節は null）
  rowOf(q) {
    return this.barRow?.get(barOf(this.song, q)) ?? null;
  }

  xOf(row, q) {
    return LEFT + (q - row.startQ) * this.px + this.px / 2;
  }

  // group を渡したとき（発音の先頭の音）は、ピッキングと指番号もその位置に描く
  drawNote(n, group = null) {
    const row = this.rowOf(n.q);
    if (!row || !n.string) return;
    const x = this.xOf(row, n.q);
    const y = stringY(n.string);
    const unsure = isUnsure(n) ? " unsure" : "";
    const g = svg("g", { class: `note f${n.finger ?? 0}${unsure}`, transform: `translate(${x},${y})` });
    g.dataset.id = n.id;
    const len = Math.max(4, n.q_len * this.px - 8);
    g.append(svg("rect", { class: "sustain", x: 4, y: -2, width: len, height: 4, rx: 2 }));
    const label = String(n.fret);
    const w = label.length > 1 ? 20 : 15;
    g.append(svg("rect", { class: "nbg", x: -w / 2, y: -8, width: w, height: 16, rx: 4 }));
    g.append(svg("text", { class: "fret", y: 4.5, "text-anchor": "middle" }, label));
    if (n.bend) {
      g.append(svg("text", { class: "bend", x: 9, y: -9 }, `↗${BEND_LABEL[n.bend] ?? n.bend}`));
    }
    if (group && n.pick) {
      const py = PICK_Y - y;
      const d = n.pick === "down" ? `M-4 ${py + 3} V${py - 4} H4 V${py + 3}` : `M-4 ${py - 4} L0 ${py + 4} L4 ${py - 4}`;
      g.append(svg("path", { class: "pick", d }));
    }
    if (group) this.drawFingers(g, group, FINGER_Y - y);
    if (n.edited) g.append(svg("circle", { class: "editdot", cx: w / 2, cy: -8, r: 2.5 }));
    row.fg.append(g);
    this.noteEls.set(n.id, g);
  }

  // 行を描き直してもイベントを付け直さずに済むよう、root で一度だけ受け取る
  // 単音は丸に指番号。和音は高い弦から順に「1·3·4」のように並べる（開放弦は 0）
  drawFingers(g, group, fy) {
    if (group.length === 1) {
      g.append(svg("circle", { class: "fcirc", cy: fy, r: 7.5 }));
      g.append(svg("text", { class: "fnum", y: fy + 4, "text-anchor": "middle" }, fingerLabel(group[0])));
      return;
    }
    const byString = [...group].sort((a, b) => a.string - b.string);
    const text = byString.map(fingerLabel).join("·");
    const w = 6 + text.length * 6.2;
    g.append(svg("rect", { class: "fpill", x: -w / 2, y: fy - 8, width: w, height: 16, rx: 8 }));
    g.append(svg("text", { class: "fnum", y: fy + 4, "text-anchor": "middle" }, text));
  }

  bindEvents() {
    this.root.addEventListener("click", (e) => {
      const noteEl = e.target.closest(".note");
      if (noteEl) return this.emit("note", { id: noteEl.dataset.id });
      const bar = e.target.dataset?.bar;
      if (bar != null) return this.emit("bar", { bar: Number(bar), shift: e.shiftKey });
      const rowEl = e.target.closest(".tabrow");
      if (rowEl && e.target.classList.contains("hit") && this.editMode) {
        const row = this.rows[Number(rowEl.dataset.row)];
        const pt = this.localPoint(rowEl, e);
        const q = row.startQ + Math.floor((pt.x - LEFT) / this.px);
        const string = Math.min(6, Math.max(1, Math.round((pt.y - STAFF_Y) / S) + 1));
        this.emit("empty", { q, string });
      }
    });
    this.root.addEventListener("pointerover", (e) => {
      const noteEl = e.target.closest(".note");
      if (noteEl) this.emit("hover", { id: noteEl.dataset.id, x: e.clientX, y: e.clientY });
    });
    this.root.addEventListener("pointerout", (e) => {
      if (e.target.closest(".note")) this.emit("hover", { id: null });
    });
  }

  localPoint(svgEl, e) {
    const r = svgEl.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  // ---- 状態の反映 ----
  applyStates() {
    this.setSelected(this.selected);
    this.nowKey = null; // 描き直した音に付け直す
    this.setNow(this.now);
    this.setFocus([...this.focus]);
    this.setLoopQ(this.loopQ);
  }

  setSelected(id) {
    this.noteEls.get(this.selected)?.classList.remove("selected");
    this.selected = id;
    this.noteEls.get(id)?.classList.add("selected");
  }

  // 今鳴っている音（和音ならその全部）を強調する
  setNow(ids) {
    const key = ids.join(",");
    if (key === this.nowKey) return;
    for (const id of this.now ?? []) this.noteEls.get(id)?.classList.remove("now");
    this.now = ids;
    this.nowKey = key;
    for (const id of ids) this.noteEls.get(id)?.classList.add("now");
  }

  setFocus(ids) {
    for (const id of this.focus) this.noteEls.get(id)?.classList.remove("focus");
    this.focus = new Set(ids);
    for (const id of this.focus) this.noteEls.get(id)?.classList.add("focus");
    this.root.classList.toggle("has-focus", this.focus.size > 0);
  }

  setLoopQ(loopQ) {
    this.loopQ = loopQ;
    for (const row of this.rows) {
      if (!loopQ || loopQ.endQ <= row.startQ || loopQ.startQ >= row.endQ) {
        row.loopRect.setAttribute("visibility", "hidden");
        continue;
      }
      const a = Math.max(loopQ.startQ, row.startQ), b = Math.min(loopQ.endQ, row.endQ);
      row.loopRect.setAttribute("x", LEFT + (a - row.startQ) * this.px);
      row.loopRect.setAttribute("width", (b - a) * this.px);
      row.loopRect.setAttribute("visibility", "visible");
    }
  }

  // 再生位置の線を動かし、その行の要素を返す
  setPlayhead(t) {
    this.lastT = t;
    if (!this.song || !this.rows.length) return null;
    const qf = qAt(this.song.grid, t);
    const row = this.rowOf(Math.floor(qf));
    if (!row) { // ギターのない所（表示していない小節）では線を出さない
      this.playhead.remove();
      return null;
    }
    const x = Math.min(Math.max(this.xOf(row, qf), LEFT), LEFT + row.bars * 16 * this.px);
    if (this.playhead.parentNode !== row.fg) row.fg.append(this.playhead);
    this.playhead.setAttribute("x1", x);
    this.playhead.setAttribute("x2", x);
    return row.el;
  }

  scrollToQ(q, behavior = "smooth") {
    const row = this.rowOf(q);
    row?.el.scrollIntoView({ block: "center", behavior });
  }
}
