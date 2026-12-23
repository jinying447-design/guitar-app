import { Editor } from "./editor.js";
import { Fretboard } from "./fretboard.js";
import { library, onPhone } from "./library.js";
import { Player } from "./player.js";
import { TabView } from "./tab.js";
import { PICKUP_LABELS, TONES } from "./tone.js";
import {
  $, FINGER_NAMES, LOW_CONF, PICK_NAMES, barOf, barStartQ, candidates, el, fingerLabel, fmtTime, isUnsure, gridTime, noteName, qAt, store,
} from "./util.js";

// 曲の入れ方は PC（音楽ファイルを採譜する）と iPhone（採譜済みのファイルを入れる）で違う
const { setupImport } = await import(onPhone ? "./phone.js" : "./import.js");

const TOUCH = matchMedia("(hover: none)"); // 指で操作する端末か（iPad などで PC の練習ページを開いたときも）
const RATE_STEPS = [0.6, 0.7, 0.8, 0.9, 1.0];
const PRESETS = {
  practice: { mix: 1, guitar: 0, synth: 0, alternate: false },
  compare: { mix: 0, guitar: 1, synth: 0.8, alternate: false },
  alternate: { mix: 0, guitar: 1, synth: 1, alternate: true },
  synth: { mix: 0, guitar: 0, synth: 1, alternate: false },
};

const state = {
  id: null,
  song: null,
  key: "simple",
  rate: 0.6,
  loopQ: null,
  selected: null,
  editMode: false,
  step: null, // { spot, index }
  panel: "info",
};
const player = new Player();
const tab = new TabView($("#tab"));
const fretboard = new Fretboard($("#fretboard"));
const editor = new Editor();

const version = () => state.song.versions[state.key];
const notes = () => version().notes;
// id → 今の版の音の位置。音の並びが変わるたび renderAll で作り直す
let noteIndex = new Map();
const indexOfNote = (id) => noteIndex.get(id) ?? -1;
const noteById = (id) => notes()[indexOfNote(id)];
const prefsKey = () => `gp:${state.id}:prefs`;
const passKeyStore = () => `gp:${state.id}:passes`;

// ---- 通知 ------------------------------------------------------------------
function toast(msg, action, ms = 6000) {
  const t = el("div", { class: "toast" }, el("span", {}, msg));
  if (action) {
    t.append(el("button", { onclick: () => { action.run(); t.remove(); } }, action.label));
  }
  $("#toasts").append(t);
  setTimeout(() => t.remove(), ms);
}

// ---- 読み込み ---------------------------------------------------------------
const importer = setupImport({ onDone: (id) => refreshSongs(id), toast, player });

async function init() {
  $("#songSelect").addEventListener("change", () => loadSong($("#songSelect").value));
  const wanted = new URLSearchParams(location.search).get("song") || store.get("gp:last", null);
  await refreshSongs(wanted);
}

async function refreshSongs(wanted) {
  let songs = [];
  try {
    songs = await library.list();
  } catch {
    return showEmpty(importer.unreachable);
  }
  if (!songs.length) return showEmpty(importer.noSongs, importer.ready);
  const select = $("#songSelect");
  select.replaceChildren(...songs.map((s) => el("option", { value: s.id }, s.title)));
  const id = songs.some((s) => s.id === wanted) ? wanted : songs[0].id;
  select.value = id;
  await loadSong(id);
}

// 曲がないときは案内だけを出し、曲を扱う部品を隠す
function setEmpty(on) {
  $("#empty").hidden = !on;
  for (const s of ["#songSelect", "#versionSeg", "#packBtn", "#editToggle", ".transport", ".fbwrap", ".side"]) $(s).hidden = on;
}

function showEmpty(html, withButton = false) {
  const box = $("#empty");
  box.innerHTML = html;
  if (withButton) box.append(el("button", { class: "primary", onclick: importer.open }, $("#addBtn").textContent));
  $("#tab").replaceChildren();
  setEmpty(true);
}

async function loadSong(id) {
  if (editor.dirty && !confirm("保存していない編集があります。破棄して曲を切り替えますか？")) {
    $("#songSelect").value = state.id;
    return;
  }
  let song, audio;
  try {
    ({ song, audio } = await library.load(id));
  } catch (e) {
    return toast(e.message);
  }
  setEmpty(false);
  state.song = song;
  state.id = id;
  store.set("gp:last", id);
  history.replaceState(null, "", `?song=${encodeURIComponent(id)}`);
  const prefs = store.get(prefsKey(), {});
  state.key = state.song.versions[prefs.key] ? prefs.key : "simple";
  state.rate = prefs.rate ?? 0.6;
  state.loopQ = null;
  state.selected = null;
  state.step = null;
  await player.load(song, audio);
  player.setRate(state.rate);
  player.setLoop(null);
  applyMixer(store.get("gp:mixer", PRESETS.practice));
  player.ranges = playRanges();
  $("#skipBtn").hidden = !player.ranges.length;
  editor.attach(state.song, state.key);
  editor.reset();
  showWarnings();
  renderAll();
}

function showWarnings() {
  const w = state.song.warnings || [];
  $("#warnings").hidden = !w.length;
  $("#warnings").textContent = w.map((x) => `⚠ ${x}`).join("　");
}

function savePrefs() {
  store.set(prefsKey(), { key: state.key, rate: state.rate });
}

// ---- 描画 ------------------------------------------------------------------
function renderAll() {
  noteIndex = new Map(notes().map((n, i) => [n.id, i]));
  for (const b of $("#versionSeg").children) b.classList.toggle("on", b.dataset.key === state.key);
  tab.render(state.song, version());
  tab.setSelected(state.selected);
  tab.setLoopQ(state.loopQ);
  tab.setFocus(state.step ? currentStep().note_ids : []);
  player.setNotes(notes());
  renderRate();
  renderLoop();
  renderInfo();
  renderHard();
  renderEditor();
  renderPasses();
  lastShown = null;
}

function renderRate() {
  $("#rate").value = state.rate;
  $("#rateLabel").textContent = `${Math.round(state.rate * 100)}%`;
  for (const b of $("#rateSeg").children) b.classList.toggle("on", Math.abs(Number(b.dataset.rate) - state.rate) < 0.001);
}

function loopLabel(loopQ) {
  const a = barOf(state.song, loopQ.startQ) + 1;
  const b = barOf(state.song, loopQ.endQ - 1) + 1;
  const onBar = (q) => barStartQ(state.song, barOf(state.song, q)) === q;
  const whole = onBar(loopQ.startQ) && onBar(loopQ.endQ);
  if (!whole) return a === b ? `小節${a}の一部` : `小節${a}〜${b}の一部`;
  return a === b ? `小節${a}` : `小節${a}〜${b}`;
}

function renderLoop() {
  $("#loopBtn").classList.toggle("on", !!state.loopQ);
  $("#loopLabel").textContent = state.loopQ ? loopLabel(state.loopQ) : "くり返しなし";
}

// 選んだ音と同じ位置で鳴り始める音（和音なら複数）
function chordOf(n) {
  const [a, b] = groupRange(indexOfNote(n.id));
  return notes().slice(a, b + 1);
}

// ギターの区間ごとに、入る 1 小節前から区間の終わり＋1 秒までを再生範囲にする
function playRanges() {
  const song = state.song;
  const ranges = [];
  for (const [s, e] of song.guitar_sections ?? []) {
    const bar = barOf(song, Math.floor(qAt(song.grid, s)));
    const start = gridTime(song.grid, Math.max(0, barStartQ(song, bar - 1)));
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], e + 1);
    else ranges.push([start, e + 1]);
  }
  return ranges;
}

function sectionList() {
  const song = state.song;
  const sections = song.guitar_sections ?? [];
  if (!sections.length) return null;
  const items = sections.map(([s, e]) => {
    const a = barOf(song, Math.floor(qAt(song.grid, s)));
    const b = barOf(song, Math.floor(qAt(song.grid, e)));
    const label = a === b ? `小節 ${a + 1}` : `小節 ${a + 1}〜${b + 1}`;
    return el("button", {
      title: "この区間をくり返す",
      onclick: () => { setLoopQ(barStartQ(song, a), barStartQ(song, b + 1)); tab.scrollToQ(barStartQ(song, a)); },
    }, `${label}（${fmtTime(s)}〜${fmtTime(e)}）`);
  });
  return el("div", {}, el("h3", {}, `ギターの区間（${sections.length}）`), el("div", { class: "sections" }, items));
}

function checkSummary() {
  const c = state.song.check;
  if (!c || !c.notes) return null;
  const unsure = notes().filter(isUnsure).length;
  return el("div", { class: "accuracy" },
    el("h3", {}, "答え合わせ"),
    el("p", {}, `拍へのずれ: 中央値 ${c.offset_median_ms}ms（16 分音符 ${c.sixteenth_ms}ms に対して）`),
    c.confident_ratio != null
      ? el("p", {}, `音の高さ: ${Math.round(c.confident_ratio * 100)}% の音が、分離したギター音と一致`)
      : null,
    unsure ? el("p", { class: "muted" }, `点線で囲んだ ${unsure} 音は自信がありません（ギター以外の楽器と判定された音で補った ${notes().filter((n) => n.filled).length} 音を含む）。耳で確かめてください。`,
      el("span", { class: "pc-only" }, "違えば編集で直せます。")) : null,
  );
}

function renderInfo() {
  const p = $("#panel-info");
  const n = state.selected && noteById(state.selected);
  if (!n) {
    const v = version();
    p.replaceChildren(
      el("h3", {}, state.song.title),
      el("div", { class: "chips" },
        el("span", { class: "chip" }, state.key === "simple" ? "簡易版" : "原曲版"),
        el("span", { class: "chip" }, `テンポ ${Math.round(state.song.tempo)}`),
        el("span", { class: "chip" }, `${v.notes.length} 音`),
        el("span", { class: "chip" }, `難所 ${v.hard_spots.length}`),
      ),
      el("p", { class: "muted" }, "TAB の数字（フレット）を押すと、その音の押さえ方と、なぜその指なのかを表示します。小節番号を押すと、その小節をくり返せます。"),
      sectionList(),
      checkSummary(),
    );
    return;
  }
  const where = n.fret === 0 ? `${n.string}弦 開放` : `${n.string}弦 ${n.fret}フレット`;
  const parts = [
    el("div", { class: "noteinfo" },
      el("div", { class: "big" }, `${where}`),
      el("div", { class: "chips" },
        el("span", { class: `chip f${n.finger ?? 0}` }, fingerLabel(n)),
        el("span", { class: "chip" }, FINGER_NAMES[n.finger ?? 0]),
        el("span", { class: "chip" }, `音名 ${noteName(n.pitch)}`),
        n.pick ? el("span", { class: "chip" }, `${PICK_NAMES[n.pick]}ピッキング`) : null,
        n.fret ? el("span", { class: "chip" }, `ポジション ${n.position}フレット`) : null,
        el("span", { class: "chip" }, `小節 ${barOf(state.song, n.q) + 1}`),
        chordOf(n).length > 1
          ? el("span", { class: "chip" }, `和音 ${chordOf(n).map((m) => noteName(m.pitch)).join("・")}`)
          : null,
        n.bend ? el("span", { class: "chip" }, `チョーキング ${n.bend === 1 ? "半音" : "全音"}`) : null,
        n.edited ? el("span", { class: "chip" }, "手直し済み") : null,
        n.locked ? el("span", { class: "chip" }, "🔒 押さえ方を固定") : null,
        n.filled ? el("span", { class: "chip warn" }, "他の楽器と判定された音で補った（要確認）") : null,
        n.conf != null ? el("span", { class: n.conf < LOW_CONF ? "chip warn" : "chip" },
          `確かさ ${Math.round(n.conf * 100)}%${n.conf < LOW_CONF ? "（要確認）" : ""}`) : null,
      ),
      el("div", { class: "reason" }, n.reason || "（運指の説明はありません）"),
      n.change ? el("p", { class: "change" }, `簡易版での変更: ${n.change}`) : null,
      el("button", { onclick: () => player.preview(n) }, "🔊 この音を鳴らす"),
    ),
  ];
  p.replaceChildren(...parts);
}

// ---- 難所 ------------------------------------------------------------------
function stepRange(step) {
  const ns = step.note_ids.map(noteById).filter(Boolean);
  if (!ns.length) return null;
  const startQ = Math.min(...ns.map((n) => n.q));
  const endQ = Math.max(...ns.map((n) => n.q + n.q_len));
  return { startQ, endQ };
}

function currentStep() {
  return state.step ? version().hard_spots[state.step.spot]?.steps[state.step.index] : null;
}

function renderHard() {
  const p = $("#panel-hard");
  const spots = version().hard_spots;
  if (!spots.length) {
    p.replaceChildren(el("h3", {}, "難所の練習"), el("p", { class: "muted" }, "この版には、特に難しい小節は見つかりませんでした。"));
    return;
  }
  const progress = store.get(passKeyStore(), {});
  const cards = spots.map((spot, si) => {
    const steps = spot.steps.map((st, i) => {
      const r = stepRange(st);
      const done = r && (progress[passKey(r, st.tempo)] || 0) >= 3;
      const cur = state.step && state.step.spot === si && state.step.index === i;
      return el("button", {
        class: `${done ? "done" : ""} ${cur ? "current" : ""}`,
        title: `${st.note_ids.length} 音・${Math.round(st.tempo * 100)}%`,
        onclick: () => practiceStep(si, i),
      }, `${st.label} ${Math.round(st.tempo * 100)}%`);
    });
    const active = state.step?.spot === si;
    return el("div", { class: `spot ${active ? "active" : ""}` },
      el("header", {},
        el("b", {}, `小節 ${spot.bar + 1}`),
        el("button", { onclick: () => practiceStep(si, 0) }, "ここを練習"),
      ),
      el("div", { class: "why" }, spot.why.map((w) => el("span", { class: "chip" }, w))),
      el("div", { class: "steps" }, steps),
    );
  });
  p.replaceChildren(
    el("h3", {}, "難所の練習"),
    el("p", { class: "muted" }, "難しい小節を 2〜4 音のまとまり（A, B, …）に分けました。左から順に、各段階を 3 回通せたら次へ進みます。"),
    state.step ? el("button", { onclick: endStep }, "段階練習を終える") : null,
    ...cards,
  );
}

function practiceStep(spotIndex, index) {
  const spot = version().hard_spots[spotIndex];
  const step = spot?.steps[index];
  if (!step) return;
  const r = stepRange(step);
  if (!r) return;
  state.step = { spot: spotIndex, index };
  setRate(step.tempo, false);
  setLoopQ(r.startQ, r.endQ, true);
  tab.setFocus(step.note_ids);
  tab.scrollToQ(r.startQ);
  showPanel("hard");
  renderHard();
}

function endStep() {
  state.step = null;
  tab.setFocus([]);
  clearLoop();
  renderHard();
}

// ---- 速さ・くり返し・通せた回数 ------------------------------------------------
function setRate(r, save = true) {
  state.rate = Math.round(r * 100) / 100;
  player.setRate(state.rate);
  renderRate();
  renderPasses();
  if (save) savePrefs();
}

function setLoopQ(startQ, endQ, keepStep = false) {
  if (!keepStep && state.step) { state.step = null; tab.setFocus([]); renderHard(); }
  state.loopQ = { startQ, endQ };
  const g = state.song.grid;
  player.setLoop({ start: Math.max(0, gridTime(g, startQ) - 0.03), end: gridTime(g, endQ) });
  tab.setLoopQ(state.loopQ);
  if (!player.playing) player.seek(Math.max(0, gridTime(g, startQ) - 0.03));
  renderLoop();
  renderPasses();
}

function clearLoop() {
  state.loopQ = null;
  player.setLoop(null);
  tab.setLoopQ(null);
  renderLoop();
  renderPasses();
}

function loopBar(bar, extend) {
  const s = barStartQ(state.song, bar), e = s + 16;
  // Shift キーのない端末では、くり返し中に範囲の外の小節を押したら、そこまで広げる
  if (TOUCH.matches && state.loopQ) extend = s >= state.loopQ.endQ || e <= state.loopQ.startQ;
  if (extend && state.loopQ) setLoopQ(Math.min(state.loopQ.startQ, s), Math.max(state.loopQ.endQ, e));
  else setLoopQ(s, e);
}

function passKey(loopQ = state.loopQ, rate = state.rate) {
  const where = loopQ ? `${loopQ.startQ}-${loopQ.endQ}` : "all";
  return `${state.key}|${where}|${Math.round(rate * 100)}`;
}

function renderPasses() {
  const n = store.get(passKeyStore(), {})[passKey()] || 0;
  $("#passDots").textContent = "●".repeat(Math.min(n, 3)) + "○".repeat(Math.max(0, 3 - n)) + (n > 3 ? ` +${n - 3}` : "");
}

function onPass() {
  const progress = store.get(passKeyStore(), {});
  const key = passKey();
  progress[key] = (progress[key] || 0) + 1;
  store.set(passKeyStore(), progress);
  renderPasses();
  if (state.step) renderHard();
  if (progress[key] !== 3) return;
  const next = RATE_STEPS.find((r) => r > state.rate + 0.001);
  if (state.step) {
    const spot = version().hard_spots[state.step.spot];
    if (state.step.index + 1 < spot.steps.length) {
      const nx = spot.steps[state.step.index + 1];
      toast(`3 回通せました！次は「${nx.label}」（${Math.round(nx.tempo * 100)}%）です`, {
        label: "次の段階へ", run: () => practiceStep(state.step.spot, state.step.index + 1),
      });
      return;
    }
    toast(`小節 ${spot.bar + 1} を原速で通せました。お見事です！`, { label: "段階練習を終える", run: endStep });
    return;
  }
  if (next) {
    toast(`3 回通せました！速さを ${Math.round(next * 100)}% に上げてみましょう`, {
      label: `${Math.round(next * 100)}% にする`, run: () => setRate(next),
    });
  } else if (state.key === "simple") {
    toast("簡易版を原速で 3 回通せました。原曲版に挑戦してみましょう", {
      label: "原曲版へ", run: () => setVersion("original"),
    });
  } else {
    toast("原速で 3 回通せました。この区間は完成です！");
  }
}

// ---- 音源の設定 -------------------------------------------------------------
function applyMixer(m) {
  const levels = { mix: m.mix, guitar: m.guitar, synth: m.synth, metro: m.metro ?? 0 };
  player.alternate = !!m.alternate;
  player.setLevels(levels);
  for (const input of document.querySelectorAll("[data-level]")) input.value = levels[input.dataset.level];
  $("#metroBtn").classList.toggle("on", levels.metro > 0);
  for (const b of document.querySelectorAll("[data-preset]")) {
    const p = PRESETS[b.dataset.preset];
    b.classList.toggle("on", p.mix === m.mix && p.guitar === m.guitar && p.synth === m.synth && p.alternate === !!m.alternate);
  }
  store.set("gp:mixer", { ...levels, alternate: player.alternate });
}

function applyTone(id, pickup) {
  player.setTone(id, pickup);
  const { pickups } = player;
  $("#tone").value = player.tone.id;
  $("#pickup").replaceChildren(...pickups.map((p) => el("option", { value: p }, PICKUP_LABELS[p])));
  $("#pickup").value = player.pickup;
  $("#pickup").parentElement.hidden = pickups.length < 2;
  store.set("gp:tone", { id: player.tone.id, pickup: player.pickup });
}

// ---- 版と編集 ----------------------------------------------------------------
function setVersion(key) {
  if (key === state.key) return;
  state.key = key;
  state.selected = null;
  state.step = null;
  editor.attach(state.song, key);
  savePrefs();
  renderAll();
}

function setEditMode(on) {
  if (onPhone) return; // 直した採譜を保存する先は PC にしかない
  state.editMode = on;
  document.body.classList.toggle("editing", on);
  $("#editToggle").classList.toggle("on", on);
  $("#editTabBtn").hidden = !on;
  tab.editMode = on;
  showPanel(on ? "edit" : "info");
  renderEditor();
}

editor.addEventListener("change", (e) => {
  if (!state.song) return;
  if (e.detail.select !== undefined) state.selected = e.detail.select;
  renderAll();
});

function renderEditor() {
  const p = $("#panel-edit");
  if (!state.editMode) return;
  const n = state.selected && noteById(state.selected);
  const status = el("p", { class: editor.dirty ? "dirty" : "muted" }, editor.dirty ? "● 保存していない変更があります" : "変更はすべて保存済みです");
  const actions = el("div", { class: "actions" },
    el("button", { onclick: () => editor.undo(), disabled: !editor.undoStack.length }, "↶ 元に戻す"),
    el("button", { onclick: () => editor.redo(), disabled: !editor.redoStack.length }, "↷ やり直す"),
    el("button", { class: "primary", onclick: save, disabled: !editor.dirty }, "保存"),
    el("button", { onclick: recompute, title: "保存してから、直した音を固定したまま、ほかの音の運指・簡易版・難所を計算し直します" }, "運指を再計算"),
  );
  const intro = el("p", { class: "muted" },
    "音を押して選び、下のボタンかキーで直します。何もない所を押すと音を追加できます。",
    "「ギター → 合成音を交互に照合」（🎚️ 音源）で聴き比べると、違う音を見つけやすくなります。");
  if (!n) {
    p.replaceChildren(el("h3", {}, "採譜の手直し"), intro, status, actions);
    return;
  }
  const places = candidates(n.pitch);
  p.replaceChildren(
    el("h3", {}, `${noteName(n.pitch)}（${n.string}弦 ${n.fret}フレット）`),
    el("div", { class: "editor" },
      el("div", { class: "row" }, el("span", { class: "label" }, "音の高さ"),
        el("button", { onclick: () => editor.shiftPitch(n.id, -1) }, "♭ 半音下"),
        el("button", { onclick: () => editor.shiftPitch(n.id, +1) }, "♯ 半音上"),
        el("button", { onclick: () => player.preview(n) }, "🔊")),
      el("div", { class: "row" }, el("span", { class: "label" }, "弦"),
        ...places.map(([s, f]) => el("button", {
          class: s === n.string ? "toggle on" : "toggle", onclick: () => editor.setString(n.id, s),
        }, `${s}弦 ${f}`))),
      n.fret ? el("div", { class: "row" }, el("span", { class: "label" }, "指"),
        ...[1, 2, 3, 4].filter((f) => n.fret - f + 1 >= 1).map((f) => el("button", {
          class: f === n.finger ? `toggle on` : "toggle", onclick: () => editor.setFinger(n.id, f),
        }, `${f} ${FINGER_NAMES[f]}`))) : null,
      el("div", { class: "row" }, el("span", { class: "label" }, "位置"),
        el("button", { onclick: () => moveSelected(-1) }, "← 16分前"),
        el("button", { onclick: () => moveSelected(+1) }, "16分後 →")),
      el("div", { class: "row" }, el("span", { class: "label" }, "長さ"),
        el("button", { onclick: () => editor.resize(n.id, -1) }, "短く"),
        el("button", { onclick: () => editor.resize(n.id, +1) }, "長く"),
        el("span", { class: "muted" }, `16分 × ${n.q_len}`)),
      el("div", { class: "row" },
        el("button", { onclick: () => editor.remove(n.id) }, "🗑 この音を削除"),
        el("button", { onclick: () => addAfter(n) }, "＋ 後ろに音を追加")),
      n.locked ? el("div", { class: "row" },
        el("span", { class: "muted" }, "🔒 弦・指を指定したので、再計算しても押さえ方は変わりません。"),
        el("button", { onclick: () => editor.unlock(n.id) }, "固定を外す")) : null,
    ),
    status,
    actions,
  );
}

function moveSelected(d) {
  if (!state.selected) return;
  if (!editor.move(state.selected, d)) toast("そこには別の音があるため動かせません");
}

function addAfter(n) {
  let q = n.q + n.q_len;
  while (editor.occupied(q, n.string)) q++;
  editor.add(q, n.string, n.fret);
}

async function save() {
  const res = await fetch(`/songs/${encodeURIComponent(state.id)}/song.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state.song),
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    toast(e.error || "保存に失敗しました");
    return false;
  }
  editor.dirty = false;
  renderEditor();
  toast("保存しました（前の版はバックアップとして残しています）", null, 3000);
  return true;
}

async function recompute() {
  if (editor.dirty && !(await save())) return;
  const res = await fetch(`/api/songs/${encodeURIComponent(state.id)}/arrange`, { method: "POST" });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    toast(e.error || "再計算に失敗しました");
    return;
  }
  const selected = state.selected;
  state.song = await res.json();
  editor.attach(state.song, state.key);
  editor.reset();
  state.step = null;
  state.selected = noteById(selected) ? selected : null;
  renderAll();
  toast("運指・簡易版・難所を計算し直しました", null, 3000);
}

// ---- 画面の切り替え ----------------------------------------------------------
function showPanel(name) {
  state.panel = name;
  for (const b of $("#sideTabs").children) b.classList.toggle("active", b.dataset.panel === name);
  for (const p of document.querySelectorAll(".panel")) p.hidden = p.id !== `panel-${name}`;
}

function selectNote(id) {
  state.selected = id;
  tab.setSelected(id);
  renderInfo();
  renderEditor();
  if (!state.editMode && state.panel !== "info") showPanel("info");
  if ($(".side").classList.contains("folded")) {
    // iPhone では説明が畳んであるので開く。譜面が狭くなっても、押した音は見えるようにする
    $(".side").classList.remove("folded");
    tab.scrollToQ(noteById(id).q, "auto");
  }
  lastShown = null;
}

function selectNeighbor(d) {
  const ns = notes();
  if (!ns.length) return;
  const i = ns.findIndex((n) => n.id === state.selected);
  const j = i < 0 ? 0 : Math.min(ns.length - 1, Math.max(0, i + d));
  selectNote(ns[j].id);
  tab.scrollToQ(ns[j].q, "auto");
}

// ---- 再生中の表示 ------------------------------------------------------------
let lastShown = null; // null にすると次のフレームで指板図と再生位置を描き直す
const seekEl = $("#seek"), timeEl = $("#timeLabel");
let lastRow = null;
let userScrolledAt = 0;

// i 番目の音と同じ位置で鳴り始める音（和音）の範囲 [最初, 最後]
function groupRange(i) {
  const ns = notes();
  let a = i, b = i;
  while (a > 0 && ns[a - 1].q === ns[i].q) a--;
  while (b + 1 < ns.length && ns[b + 1].q === ns[i].q) b++;
  return [a, b];
}

// 時刻 t に鳴っている発音と、次の発音（それぞれ和音なら複数の音）
function currentAndNext(t) {
  const ns = notes();
  let lo = 0, hi = ns.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ns[mid].t <= t + 0.02) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (idx < 0) return { cur: [], next: ns.length ? ns.slice(...rangeEnd(groupRange(0))) : [] };
  const [a, b] = groupRange(idx);
  const group = ns.slice(a, b + 1);
  const ringing = group.some((n) => t < n.t + Math.max(n.dur, 0.15));
  const next = b + 1 < ns.length ? ns.slice(...rangeEnd(groupRange(b + 1))) : [];
  return { cur: ringing ? group : [], next };
}

const rangeEnd = ([a, b]) => [a, b + 1];

let lastT = -1, lastTimeText = "";
function frame() {
  const t = player.time;
  // 止まっていて位置も表示も変わらない間は何もしない
  if (state.song && (t !== lastT || lastShown === null)) {
    lastT = t;
    const row = tab.setPlayhead(t);
    const { cur, next } = currentAndNext(t);
    tab.setNow(player.playing ? cur.map((n) => n.id) : []);
    // 止めて音を選んでいるときは、その音（和音）と次の発音を指板図に出す
    const selIdx = !player.playing && state.selected ? indexOfNote(state.selected) : -1;
    let shownCur = cur, shownNext = next;
    if (selIdx >= 0) {
      const [a, b] = groupRange(selIdx);
      shownCur = notes().slice(a, b + 1);
      shownNext = b + 1 < notes().length ? notes().slice(...rangeEnd(groupRange(b + 1))) : [];
    }
    const key = `${shownCur.map((n) => n.id)}|${shownNext.map((n) => n.id)}`;
    if (key !== lastShown) { fretboard.show(shownCur, shownNext); lastShown = key; }
    if (player.playing && row && row !== lastRow && Date.now() - userScrolledAt > 2500) keepVisible(row);
    lastRow = row;
    const dur = player.duration || state.song.duration;
    if (!seeking) { seekEl.max = dur; seekEl.value = t; }
    const text = `${fmtTime(t)} / ${fmtTime(dur)}`;
    if (text !== lastTimeText) timeEl.textContent = lastTimeText = text;
  }
  requestAnimationFrame(frame);
}

function keepVisible(row) {
  const box = $("#tabScroll");
  const r = row.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (r.top < b.top + 8 || r.bottom > b.bottom - 8) {
    box.scrollTo({ top: box.scrollTop + (r.top - b.top) - 12, behavior: "smooth" });
  }
}

// ---- イベント ----------------------------------------------------------------
let seeking = false;
function bind() {
  $("#playBtn").addEventListener("click", () => player.toggle());
  player.addEventListener("state", () => {
    $("#playBtn").textContent = player.busy ? "⏸" : "▶";
  });
  player.addEventListener("blocked", () => {
    toast("音を鳴らせませんでした。もう一度 ▶ を押してください。続くときは、このページを開き直してください");
  });
  player.addEventListener("loop", () => {
    if (player.alternate) toast(player.altPhase % 2 === 0 ? "🎸 分離したギターの音" : "🎹 TAB の合成音", null, 1500);
  });
  const seek = $("#seek");
  seek.addEventListener("pointerdown", () => { seeking = true; });
  seek.addEventListener("input", () => player.seek(Number(seek.value)));
  seek.addEventListener("change", () => { seeking = false; });

  $("#rate").addEventListener("input", (e) => setRate(Number(e.target.value)));
  for (const b of $("#rateSeg").children) b.addEventListener("click", () => setRate(Number(b.dataset.rate)));
  for (const b of $("#versionSeg").children) b.addEventListener("click", () => setVersion(b.dataset.key));

  $("#loopBtn").addEventListener("click", () => {
    if (state.loopQ) return state.step ? endStep() : clearLoop();
    loopBar(barOf(state.song, Math.floor(qAt(state.song.grid, player.time))), false);
  });
  $("#metroBtn").addEventListener("click", toggleMetro);
  $("#countBtn").addEventListener("click", () => {
    player.countIn = !player.countIn;
    $("#countBtn").classList.toggle("on", player.countIn);
    store.set("gp:countin", player.countIn);
  });
  player.countIn = store.get("gp:countin", false);
  const delay = $("#delay");
  const showDelay = (ms) => { $("#delayLabel").textContent = `${ms > 0 ? "+" : ms < 0 ? "−" : "±"}${Math.abs(ms)}ms`; };
  delay.value = store.get("gp:delay", 0);
  player.synthDelay = Number(delay.value) / 1000;
  showDelay(Number(delay.value));
  delay.addEventListener("input", () => {
    player.synthDelay = Number(delay.value) / 1000;
    showDelay(Number(delay.value));
    store.set("gp:delay", Number(delay.value));
  });
  $("#tone").append(...TONES.map((t) => el("option", { value: t.id }, t.label)));
  const tone = store.get("gp:tone", {});
  applyTone(tone.id, tone.pickup);
  $("#tone").addEventListener("change", () => applyTone($("#tone").value, player.pickup));
  $("#pickup").addEventListener("change", () => applyTone(player.tone.id, $("#pickup").value));
  player.skipGaps = store.get("gp:skip", true);
  $("#skipBtn").classList.toggle("on", player.skipGaps);
  $("#skipBtn").addEventListener("click", () => {
    player.skipGaps = !player.skipGaps;
    $("#skipBtn").classList.toggle("on", player.skipGaps);
    store.set("gp:skip", player.skipGaps);
  });
  $("#countBtn").classList.toggle("on", player.countIn);
  $("#mixerBtn").addEventListener("click", () => {
    $("#mixer").hidden = !$("#mixer").hidden;
    $("#mixerBtn").classList.toggle("on", !$("#mixer").hidden);
  });
  for (const b of document.querySelectorAll("[data-preset]")) {
    b.addEventListener("click", () => applyMixer({ ...PRESETS[b.dataset.preset], metro: player.levels.metro }));
  }
  for (const input of document.querySelectorAll("[data-level]")) {
    input.addEventListener("input", () => {
      const m = { ...player.levels, alternate: player.alternate, [input.dataset.level]: Number(input.value) };
      applyMixer(m);
    });
  }
  $("#passBtn").addEventListener("click", onPass);
  $("#editToggle").addEventListener("click", () => setEditMode(!state.editMode));
  $("#packBtn").addEventListener("click", () => {
    toast("スマホ用のファイルを作っています。できると保存が始まります");
    el("a", { href: `/api/songs/${encodeURIComponent(state.id)}/pack`, download: "" }).click();
  });
  const side = $(".side");
  side.classList.toggle("folded", onPhone);
  for (const b of $("#sideTabs").children) {
    b.addEventListener("click", () => {
      // iPhone では TAB 譜を広く見せるため、開いているタブをもう一度押すと畳む
      side.classList.toggle("folded", onPhone && state.panel === b.dataset.panel && !side.classList.contains("folded"));
      showPanel(b.dataset.panel);
    });
  }

  tab.addEventListener("note", (e) => {
    const n = noteById(e.detail.id);
    selectNote(e.detail.id);
    if (n && !player.playing) {
      player.seek(Math.max(0, n.t - 0.02));
      if (state.editMode) player.preview(n);
    }
  });
  tab.addEventListener("bar", (e) => loopBar(e.detail.bar, e.detail.shift));
  tab.addEventListener("empty", (e) => {
    if (!state.editMode) return;
    editor.add(e.detail.q, e.detail.string);
  });
  const tip = $("#tooltip");
  tab.addEventListener("hover", (e) => {
    const n = e.detail.id && noteById(e.detail.id);
    if (!n || TOUCH.matches) { tip.hidden = true; return; }
    tip.textContent = `${n.string}弦 ${n.fret}フレット・${FINGER_NAMES[n.finger ?? 0]}　${n.reason}`;
    tip.hidden = false;
    const x = Math.min(e.detail.x + 14, innerWidth - 330);
    tip.style.left = `${x}px`;
    tip.style.top = `${e.detail.y + 16}px`;
  });

  const box = $("#tabScroll");
  for (const ev of ["wheel", "touchmove", "keydown"]) box.addEventListener(ev, () => { userScrolledAt = Date.now(); }, { passive: true });

  addEventListener("beforeunload", (e) => { if (editor.dirty) { e.preventDefault(); e.returnValue = ""; } });
  addEventListener("keydown", onKey);
}

function toggleMetro() {
  applyMixer({ ...player.levels, alternate: player.alternate, metro: player.levels.metro > 0 ? 0 : 0.8 });
}

function onKey(e) {
  if (!state.song) return;
  const tag = e.target.tagName;
  if ((tag === "INPUT" && e.target.type !== "range") || tag === "SELECT" || tag === "TEXTAREA") return;
  const ctrl = e.ctrlKey || e.metaKey;
  const sel = state.selected;
  const k = e.key;

  if (ctrl && k.toLowerCase() === "s") { e.preventDefault(); if (state.editMode) save(); return; }
  if (ctrl && k.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? editor.redo() : editor.undo(); return; }
  if (ctrl && k.toLowerCase() === "y") { e.preventDefault(); editor.redo(); return; }
  if (ctrl || e.altKey && !state.editMode) return;

  if (k === " ") { e.preventDefault(); player.toggle(); return; }
  if (k === "Escape") { selectNote(null); return; }

  if (state.editMode && sel) {
    const actions = {
      ArrowUp: () => (e.shiftKey ? editor.shiftString(sel, -1) : editor.shiftPitch(sel, +1)),
      ArrowDown: () => (e.shiftKey ? editor.shiftString(sel, +1) : editor.shiftPitch(sel, -1)),
      ArrowLeft: () => (e.altKey ? editor.resize(sel, -1) : moveSelected(-1)),
      ArrowRight: () => (e.altKey ? editor.resize(sel, +1) : moveSelected(+1)),
      Delete: () => editor.remove(sel),
      Backspace: () => editor.remove(sel),
    };
    if (actions[k]) {
      e.preventDefault();
      actions[k]();
      if (k.startsWith("Arrow") && state.selected) player.preview(noteById(state.selected) ?? { pitch: 60 });
      return;
    }
  }

  const key = k.toLowerCase();
  if (k === "ArrowLeft" || k === "ArrowRight") {
    e.preventDefault();
    const bar = barOf(state.song, Math.floor(qAt(state.song.grid, player.time + 0.05)));
    const target = k === "ArrowLeft" ? bar - 1 : bar + 1;
    player.seek(Math.max(0, gridTime(state.song.grid, Math.max(0, barStartQ(state.song, target)))));
  } else if (key === "l") {
    $("#loopBtn").click();
  } else if (key === "m") {
    toggleMetro();
  } else if (key === "p") {
    onPass();
  } else if (key === "e") {
    setEditMode(!state.editMode);
  } else if (k === "1" || k === "2" || k === "3") {
    setRate([0.6, 0.8, 1][Number(k) - 1]);
  } else if (k === "[" || k === "]" || k === "Tab") {
    e.preventDefault();
    selectNeighbor(k === "[" || e.shiftKey ? -1 : +1);
  }
}

bind();
requestAnimationFrame(frame);
init();
