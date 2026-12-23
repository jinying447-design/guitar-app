// 曲の一覧と読み込み。PC ではサーバー、スマホでは端末の中にある曲を、同じ呼び方で扱う。
// 採譜の手直しの保存と書き出しは PC にしかない機能なので、app.js がサーバーへ直接頼む。
import { readPack } from "./pack.js";

export const onPhone = document.documentElement.dataset.place === "phone";

const server = {
  async list() {
    return (await fetch("/api/songs")).json();
  },
  async load(id) {
    const base = `/songs/${encodeURIComponent(id)}/`;
    const res = await fetch(`${base}song.json`);
    if (!res.ok) throw new Error("曲を読み込めませんでした");
    const song = await res.json();
    const { mix, guitar } = song.audio;
    return { song, audio: { mix: base + mix, guitar: guitar && base + guitar } };
  },
};

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("guitar-practice", 1);
    // 一覧を出すたびに音源まで読まないように、題名と中身を分けて置く
    req.onupgradeneeded = () => {
      for (const name of ["titles", "songs"]) req.result.createObjectStore(name, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// iPhone では別のアプリに移っている間に接続が切れることがあるため、使うたびに開いて閉じる
async function transact(mode, work) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(["titles", "songs"], mode);
      const req = work(tx.objectStore("titles"), tx.objectStore("songs"));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

let urls = []; // 今の曲の音源の URL。次の曲を開くときに片付ける

const phone = {
  async list() {
    const all = await transact("readonly", (titles) => titles.getAll());
    return all.sort((a, b) => b.added - a.added);
  },
  async load(id) {
    const saved = await transact("readonly", (_, songs) => songs.get(id));
    if (!saved) throw new Error("曲を読み込めませんでした");
    urls.forEach((u) => URL.revokeObjectURL(u));
    const audio = {};
    for (const [key, { type, data }] of Object.entries(saved.audio)) {
      audio[key] = URL.createObjectURL(new Blob([data], { type }));
    }
    urls = Object.values(audio);
    return { song: saved.song, audio };
  },
  // 同じ曲なら置き換える。読めないファイルや空きが足りないときは、入っている曲を変えずに失敗する
  async add(file) {
    const { id, song, audio } = await readPack(file);
    const { title } = song;
    try {
      await transact("readwrite", (titles, songs) => {
        songs.put({ id, song, audio });
        return titles.put({ id, title, added: Date.now() });
      });
    } catch (e) {
      throw e?.name === "QuotaExceededError" ? new Error("端末の空きが足りないため、入れられませんでした") : e;
    }
    navigator.storage?.persist?.(); // 端末の都合で消されにくくする
    return { id, title };
  },
  remove(id) {
    return transact("readwrite", (titles, songs) => {
      songs.delete(id);
      return titles.delete(id);
    });
  },
};

export const library = onPhone ? phone : server;
