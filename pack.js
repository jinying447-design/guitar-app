// PC で作った曲のファイル（.gpsong）を読む。並びは pipeline/phone.py を参照。
const MAGIC = "GPSONG1\n";
const BROKEN = "ファイルが壊れているか、途中で切れています。PC で作り直してください";

// 大きな動画などをまちがえて選んでも困らないように、先頭から要る分だけ読む
export async function readPack(file) {
  let pos = 0;
  const read = (size) => file.slice(pos, (pos += size)).arrayBuffer();
  const text = (data) => new TextDecoder().decode(data);
  const lead = await read(12);
  const magic = text(lead.slice(0, 8));
  if (magic !== MAGIC) {
    throw new Error(magic.startsWith("GPSONG")
      ? "このアプリより新しい形式のファイルです。アプリを更新してから入れてください"
      : "曲のファイル（.gpsong）ではありません");
  }
  if (lead.byteLength < 12) throw new Error(BROKEN);
  const raw = await read(new DataView(lead).getUint32(8, true));
  let head;
  try {
    head = JSON.parse(text(raw));
  } catch {
    throw new Error(BROKEN);
  }
  const audio = {};
  for (const { key, type, size } of head.audio) audio[key] = { type, data: await read(size) };
  if (pos !== file.size || !audio.mix || !head.song.versions) throw new Error(BROKEN);
  return { id: head.id, song: head.song, audio };
}
