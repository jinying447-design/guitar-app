// 指板図（0〜22 フレット）。今の音（塗り）と次の音（枠）を指番号付きで示し、手の位置（4 フレット）を囲む。
// 単音のときは、同じ音を出せる別の場所も薄く示す。
import { MAX_FRET, candidates, fingerLabel, onResize, svg } from "./util.js";

// 広い所では一定の形で描いて拡大・縮小する。狭い所（NARROW_BELOW 未満）では、縮めると指番号が読めないので、
// 縮小せずにその幅へ合わせて描く（22 フレット全体が見えることは変わらない）。
const WIDE = { W: 1100, PAD_L: 34, PAD_R: 10, TOP: 16, S: 16, R: 7.5 };
const NARROW_BELOW = 880;
const NARROW = { PAD_L: 30, PAD_R: 6, TOP: 10, S: 14, R: 7 };
const MARKERS = [3, 5, 7, 9, 15, 17, 19, 21];

export class Fretboard {
  constructor(root) {
    this.root = root;
    this.shown = [];
    this.draw();
    onResize(root, () => {
      if (this.fit().W === this.size.W) return;
      this.draw();
      this.show(...this.shown);
    });
  }

  fit() {
    const w = this.root.clientWidth;
    return w > 0 && w < NARROW_BELOW ? { ...NARROW, W: w } : WIDE;
  }

  draw() {
    this.size = this.fit();
    const { W, PAD_L, PAD_R, TOP, S } = this.size;
    const H = TOP + 5 * S + 22;
    const fw = (this.fw = (W - PAD_L - PAD_R) / MAX_FRET);
    const s = svg("svg", { class: "fretboard", viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "xMidYMid meet" });
    const board = svg("g");
    board.append(svg("rect", { class: "fb-wood", x: PAD_L, y: TOP - 6, width: W - PAD_L - PAD_R, height: 5 * S + 12, rx: 3 }));
    this.posBox = svg("rect", { class: "fb-pos", y: TOP - 6, height: 5 * S + 12, visibility: "hidden" });
    board.append(this.posBox);
    for (const m of MARKERS) board.append(svg("circle", { class: "fb-mark", cx: PAD_L + (m - 0.5) * fw, cy: TOP + 2.5 * S, r: 4 }));
    const cx12 = PAD_L + 11.5 * fw;
    board.append(svg("circle", { class: "fb-mark", cx: cx12, cy: TOP + 1.5 * S, r: 4 }));
    board.append(svg("circle", { class: "fb-mark", cx: cx12, cy: TOP + 3.5 * S, r: 4 }));
    for (let f = 0; f <= MAX_FRET; f++) {
      const x = PAD_L + f * fw;
      board.append(svg("line", { class: f === 0 ? "fb-nut" : "fb-fret", x1: x, x2: x, y1: TOP - 6, y2: TOP + 5 * S + 6 }));
      if (f > 0) board.append(svg("text", { class: "fb-num", x: x - fw / 2, y: H - 4, "text-anchor": "middle" }, String(f)));
    }
    for (let st = 1; st <= 6; st++) {
      const y = TOP + (st - 1) * S;
      board.append(svg("line", { class: "fb-string", x1: PAD_L, x2: W - PAD_R, y1: y, y2: y, "stroke-width": 0.6 + st * 0.35 }));
      board.append(svg("text", { class: "fb-sname", x: PAD_L - 22, y: y + 4, "text-anchor": "middle" }, String(st)));
    }
    this.layer = svg("g");
    s.append(board, this.layer);
    this.root.replaceChildren(s);
  }

  place(string, fret) {
    const { PAD_L, TOP, S } = this.size;
    return [fret === 0 ? PAD_L - 12 : PAD_L + (fret - 0.5) * this.fw, TOP + (string - 1) * S];
  }

  dot(n, kind) {
    const [x, y] = this.place(n.string, n.fret);
    const g = svg("g", { class: `fb-dot ${kind} f${n.finger ?? 0}`, transform: `translate(${x},${y})` });
    g.append(svg("circle", { r: this.size.R }));
    g.append(svg("text", { y: 4, "text-anchor": "middle" }, fingerLabel(n)));
    return g;
  }

  // cur / next はそれぞれ同時に鳴る音の配列（和音なら複数）
  show(cur = [], next = []) {
    this.shown = [cur, next];
    this.layer.replaceChildren();
    const ref = cur.find((n) => n.fret) ?? next.find((n) => n.fret);
    if (ref?.position) {
      this.posBox.setAttribute("x", this.size.PAD_L + (ref.position - 1) * this.fw);
      this.posBox.setAttribute("width", 4 * this.fw);
      this.posBox.setAttribute("visibility", "visible");
    } else {
      this.posBox.setAttribute("visibility", "hidden");
    }
    if (cur.length === 1 && cur[0].string) {
      const n = cur[0];
      for (const [s, f] of candidates(n.pitch)) {
        if (s === n.string && f === n.fret) continue;
        const [x, y] = this.place(s, f);
        this.layer.append(svg("circle", { class: "fb-alt", cx: x, cy: y, r: 5 }));
      }
    }
    for (const n of next) if (n.string && !cur.includes(n)) this.layer.append(this.dot(n, "next"));
    for (const n of cur) if (n.string) this.layer.append(this.dot(n, "cur"));
  }
}
