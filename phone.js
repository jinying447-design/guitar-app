// iPhone だけの動き: 曲を入れる・消す、通信なしで開く準備、再生中に画面を消さない、隠れたら止める。
import { library } from "./library.js";
import { $, el } from "./util.js";

// ホーム画面のアプリと Safari のタブは、曲の置き場所が別になっている
const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;

const HOW_TO_INSTALL =
  "<h3>先にホーム画面へ追加してください</h3>" +
  "<ol><li>共有ボタン（四角から矢印が出ている印。見当たらないときは「…」の中）を押す</li>" +
  "<li><b>ホーム画面に追加</b>を選ぶ</li>" +
  "<li>ホーム画面にできた<b>ギター練習</b>を開き、そこで曲を入れる</li></ol>" +
  "<p>この Safari の画面で入れた曲は、ホーム画面のアプリには引き継がれません。</p>";

const HOW_TO_ADD =
  "<h3>まだ曲がありません</h3>" +
  "<ol><li>PC の練習ページで曲を開き、<b>📱 スマホ用に保存</b>を押す</li>" +
  "<li>できたファイル（.gpsong）を、この iPhone の「ファイル」アプリに移す</li>" +
  "<li>下のボタンで、そのファイルを選ぶ</li></ol>";

export function setupImport({ onDone, toast, player }) {
  const addBtn = $("#addBtn");
  addBtn.textContent = "＋ 曲を入れる";
  addBtn.title = "PC で保存したスマホ用のファイルを入れる";

  // 知らない拡張子を accept に書くと iPhone では選べなくなるので、何も書かない
  const input = el("input", { type: "file", multiple: true, hidden: true });
  document.body.append(input);
  const open = () => input.click();
  addBtn.addEventListener("click", open);
  input.addEventListener("change", async () => {
    let added = null;
    for (const file of input.files) {
      try {
        added = await library.add(file);
        toast(`「${added.title}」を入れました`);
      } catch (e) {
        toast(`${file.name}: ${e.message}`);
      }
    }
    input.value = ""; // 同じファイルをもう一度選べるようにする
    if (added) onDone(added.id);
  });

  $("#removeBtn").addEventListener("click", async () => {
    const [song] = $("#songSelect").selectedOptions;
    if (!confirm(`「${song.text}」をこの iPhone から消しますか？ PC の曲は消えません。`)) return;
    player.pause();
    await library.remove(song.value);
    onDone(null);
  });

  prepareOffline(toast);
  keepAwake(player);
  // 裏に回ったまま鳴らし続けると、戻ったときに音が出なくなることがある
  document.addEventListener("visibilitychange", () => { if (document.hidden) player.rest(); });

  return {
    open,
    ready: installed,
    unreachable: "<p>曲の置き場所を開けませんでした。アプリを閉じて、開き直してください。</p>",
    noSongs: installed ? HOW_TO_ADD : HOW_TO_INSTALL,
  };
}

// 画面の部品を端末に保存し、次からは通信なしで開けるようにする
async function prepareOffline(toast) {
  const say = (text) => { $("#offlineState").textContent = text; };
  say("通信なしで開くための準備をしています…");
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    if (!reg.active) {
      await settled(reg.installing ?? reg.waiting);
      toast("準備ができました。次からは通信なしでも開けます");
    }
    say("✓ 通信なしでも開けます");
  } catch {
    const text = "通信なしで開く準備ができませんでした。通信できる所で開き直してください";
    say(text);
    toast(text);
  }
}

function settled(worker) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (worker.state === "activated") resolve();
      if (worker.state === "redundant") reject(new Error("保存に失敗"));
    };
    worker.addEventListener("statechange", check);
    check();
  });
}

// 弾いている間は画面に触らないので、再生中だけ自動で消えないようにする（使えない機種では何もしない）
function keepAwake(player) {
  let lock = null; // 許可の返事（Promise）
  player.addEventListener("state", () => {
    if (player.busy && !lock) {
      lock = navigator.wakeLock?.request("screen").catch(() => null);
    } else if (!player.busy && lock) {
      lock.then((held) => held?.release());
      lock = null;
    }
  });
}
