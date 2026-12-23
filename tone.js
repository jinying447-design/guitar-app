// 合成音の音色。弦の音（strings.js）をまとめて
// 音質調整 → 歪み → スピーカー → 左右の広がり → ディレイ → 残響 の順に通し、最後に割れないように抑える。
//
// 「〜風」は公開されている機材の情報から作った近い音で、本人の音の再現ではない。
// level は「以前の音」と同じ大きさに聞こえるように、書き出した音を測って決めた値。

export const PICKUP_LABELS = {
  neck: "フロント", "neck+middle": "フロント＋センター", middle: "センター",
  "middle+bridge": "センター＋リア", bridge: "リア", "neck+bridge": "フロント＋リア",
};

// guitar: strings.js の GUITARS の名前（選べるピックアップもそこで決まる）
// eq: 低音・中音・高音の上げ下げ（dB）  drive: 歪みの深さ  speaker: スピーカーが出せる高さの上限（Hz）
// wide: 左右に足す短い遅れ。rate・depth は揺れの速さ（Hz）と幅（ms）、cents は高さのずれ
const FENDER_AMP = { eq: [2, -5, 3], drive: 0.5, speaker: 5200 };
export const TONES = [
  {
    id: "strat", label: "Fender ストラト", guitar: "strat",
    ...FENDER_AMP, reverb: { seconds: 1.6, mix: 0.16 }, level: 0.96,
  },
  {
    id: "tele", label: "Fender テレキャスター", guitar: "tele",
    ...FENDER_AMP, reverb: { seconds: 1.6, mix: 0.14 }, level: 0.92,
  },
  {
    id: "metheny", label: "メセニー風", guitar: "hollow",
    eq: [1, 1, -9], drive: 0.4, speaker: 3400,
    wide: [
      { pan: -1, ms: 14, gain: 0.7, rate: 0.9, depth: 0.45 },
      { pan: 1, ms: 26, gain: 0.7, rate: 1.3, depth: 0.45 },
    ],
    echo: { seconds: 0.38, feedback: 0.25, mix: 0.12 }, reverb: { seconds: 2.4, mix: 0.22 }, level: 0.54,
  },
  {
    id: "stern", label: "スターン風", guitar: "teleHum",
    eq: [1, -2, 1], drive: 1.8, speaker: 4600,
    wide: [
      { pan: -1, ms: 15, gain: 0.8, cents: -9 },
      { pan: 1, ms: 25, gain: 0.8, cents: 9 },
    ],
    echo: { seconds: 0.42, feedback: 0.3, mix: 0.16 }, reverb: { seconds: 1.8, mix: 0.12 }, level: 0.70,
  },
  { id: "old", label: "以前の音" },
];

// 音色の回路を作る。dispose() は響きの残りごと短く消してから外す
export function buildTone(ctx, tone) {
  const input = gain(ctx, 1), output = gain(ctx, 1);
  const sources = []; // 揺れを作る発振器など、止める必要のあるもの
  if (!tone.guitar) input.connect(output);
  else series(effects(ctx, tone, series(input, ...amp(ctx, tone)), sources), ...limiter(ctx, tone.level), output);
  return {
    input,
    output,
    dispose() {
      output.gain.setTargetAtTime(0, ctx.currentTime, 0.005);
      setTimeout(() => {
        for (const s of sources) s.stop();
        output.disconnect();
      }, 80);
    },
  };
}

const gain = (ctx, value) => new GainNode(ctx, { gain: value });
const filter = (ctx, type, frequency, more) => new BiquadFilterNode(ctx, { type, frequency, ...more });
// 順につなぎ、最後の部品を返す
const series = (first, ...rest) => rest.reduce((a, b) => a.connect(b), first);

// 大きさ ±range までの波を f で変形する部品と、その曲線（WaveShaper は ±1 しか扱えないので先に下げる）
const reshape = (ctx, range, curve, more) => [gain(ctx, 1 / range), new WaveShaperNode(ctx, { curve, ...more })];
const curveOf = (range, f) => Float32Array.from({ length: 8193 }, (_, i) => f((i / 4096 - 1) * range));

// 作るのに時間のかかる波形は、ctx ごとに 1 度だけ作って使い回す
const kept = new WeakMap();
function once(ctx, key, make) {
  if (!kept.has(ctx)) kept.set(ctx, new Map());
  const made = kept.get(ctx);
  if (!made.has(key)) made.set(key, make());
  return made.get(key);
}

// アンプとスピーカー。実機を学習したモデルに替えるときは、ここだけを差し替える
function amp(ctx, { eq: [low, mid, high], drive, speaker }) {
  return [
    filter(ctx, "lowshelf", 160, { gain: low }),
    filter(ctx, "peaking", 480, { gain: mid, Q: 0.6 }),
    filter(ctx, "highshelf", 2200, { gain: high }),
    ...reshape(ctx, HEADROOM, (tubes[drive] ??= tube(drive)), { oversample: "4x" }),
    filter(ctx, "highpass", 75, { Q: 0.8 }),
    filter(ctx, "peaking", speaker * 0.55, { gain: 3, Q: 1 }),
    filter(ctx, "lowpass", speaker, { Q: 0.8 }),
    filter(ctx, "lowpass", speaker * 1.25, { Q: 0.6 }),
  ];
}

// 真空管に似た、上下で少し違うなめらかなつぶれ方。小さな音はそのままの大きさで通す
const HEADROOM = 8; // 和音で重なっても範囲を外れないようにする余裕
const tubes = {};
function tube(drive) {
  const bias = 0.2, slope = 1 - Math.tanh(bias) ** 2;
  return curveOf(HEADROOM, (x) => (Math.tanh(x * drive + bias) - Math.tanh(bias)) / (slope * drive));
}

function effects(ctx, { wide = [], echo, reverb }, dry, sources) {
  const spread = gain(ctx, 1);
  dry.connect(spread);
  for (const w of wide) {
    const side = new StereoPannerNode(ctx, { pan: w.pan });
    series(w.cents ? detune(ctx, dry, w, sources) : sway(ctx, dry, w, sources), gain(ctx, w.gain), side, spread);
  }
  const out = gain(ctx, 1);
  spread.connect(out);
  if (echo) {
    const delay = new DelayNode(ctx, { delayTime: echo.seconds, maxDelayTime: 1 });
    const dull = filter(ctx, "lowpass", 2400, { Q: 0.5 });
    series(spread, delay, dull, gain(ctx, echo.mix), out);
    series(dull, gain(ctx, echo.feedback), delay);
  }
  const room = new ConvolverNode(ctx, { buffer: once(ctx, `room ${reverb.seconds}`, () => impulse(ctx, reverb.seconds)) });
  series(spread, room, gain(ctx, reverb.mix), out);
  return out;
}

// 単音はそのまま通し、和音や強い音で大きくなった所だけ抑える。残った頂点は 0.98 未満に丸める
const ROUND = curveOf(4, (x) => (Math.abs(x) < 0.7 ? x : Math.sign(x) * (0.7 + 0.28 * Math.tanh((Math.abs(x) - 0.7) / 0.28))));
function limiter(ctx, level) {
  return [
    gain(ctx, level),
    new DynamicsCompressorNode(ctx, { threshold: -6, knee: 4, ratio: 12, attack: 0.002, release: 0.12 }),
    ...reshape(ctx, 4, ROUND),
  ];
}

// わずかに揺れる短い遅れ
function sway(ctx, from, { ms, rate, depth }, sources) {
  const delay = new DelayNode(ctx, { delayTime: ms / 1000, maxDelayTime: 0.1 });
  const lfo = new OscillatorNode(ctx, { frequency: rate });
  series(lfo, gain(ctx, depth / 1000)).connect(delay.delayTime);
  lfo.start();
  sources.push(lfo);
  return from.connect(delay);
}

// 高さをわずかにずらした音。遅れを一定の速さで変え続け、端に来たら半周期ずれたもう 1 本へ移る
const SLIDE = 0.02; // 遅れを動かす幅（秒）
function detune(ctx, from, { ms, cents }, sources) {
  const period = SLIDE / Math.abs(2 ** (cents / 1200) - 1);
  const shapes = once(ctx, `slide ${cents}`, () => {
    const size = Math.round(period * ctx.sampleRate);
    const buffer = ctx.createBuffer(2, size, ctx.sampleRate); // 0: 遅れの動き 1: 音量
    const slide = buffer.getChannelData(0), fade = buffer.getChannelData(1);
    for (let i = 0; i < size; i++) {
      const x = i / size;
      slide[i] = SLIDE * (cents > 0 ? 1 - x : x);
      fade[i] = Math.sin(Math.PI * x) ** 2;
    }
    return buffer;
  });
  const out = gain(ctx, 1);
  for (const offset of [0, period / 2]) {
    const src = new AudioBufferSourceNode(ctx, { buffer: shapes, loop: true });
    const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    const delay = new DelayNode(ctx, { delayTime: ms / 1000, maxDelayTime: 0.1 });
    const level = gain(ctx, 0);
    src.connect(split);
    split.connect(delay.delayTime, 0);
    split.connect(level.gain, 1);
    series(from, delay, level, out);
    src.start(0, offset);
    sources.push(src);
  }
  return out;
}

// 残響の元になる、左右で別々の減っていく雑音。高い音ほど早く消える
function impulse(ctx, seconds) {
  const sr = ctx.sampleRate, size = Math.round(seconds * sr), gap = Math.round(0.018 * sr);
  const buffer = ctx.createBuffer(2, size, sr);
  let seed = 1;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 1073741823.5) - 1;
  for (const channel of [0, 1]) {
    const y = buffer.getChannelData(channel);
    let low = 0;
    for (let i = gap; i < size; i++) {
      const x = (i - gap) / (size - gap);
      low += (0.45 - 0.35 * x) * (rnd() - low);
      y[i] = low * 10 ** (-3 * x) * Math.min(1, (i - gap) / 200);
    }
  }
  return buffer;
}
