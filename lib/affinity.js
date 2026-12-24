// 住人の「好み」の深化（改善項目2）。
// 既存の taste / strictness と名前ハッシュから決定的に導く。新しい保存先は
// 作らない：同じ住人・同じ作品の並びには、毎回同じ好みが返る。
//
// - favorites: その住人が寄りがちな作品（1〜2点）。タグの一致度と
//   住人×作品の決定的ハッシュで選び、古い作品に少しだけ寄せる
//   （新作に入れ替わりにくく、昔の作品の再発見の材料にもなる）。
// - shyNew: 新作が出たばかりの数日は反応が薄く、好きな作品を好む人。
// - lobbyLover: 来館しても作品よりロビーで過ごす人。
// - fishingLover: 釣り場の席に座りやすい人。
//
// 呼び出し側は parseResident 済みの住人（taste が配列）を渡すこと。

const NEW_WORK_DAYS = 3; // 「出たばかり」とみなす日数（shyNew の判定）

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
// 0..1 の決定的な値（resident_life.js の hash01 と同じ式）
function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
// SQLite の 'YYYY-MM-DD HH:MM:SS'（UTC）と Supabase の ISO 文字列の両方を読む
function parseTs(s) {
  if (!s) return null;
  let t = String(s);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(t)) t = t.replace(' ', 'T') + 'Z';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

// audience.js の computeMatch と同じ式（循環参照を避けるため、ここにも持つ）
function matchOf(resident, workTags) {
  const taste = Array.isArray(resident.taste) ? resident.taste : [];
  const overlap = taste.filter((t) => workTags.includes(t)).length;
  return workTags.length ? overlap / Math.max(1, Math.min(workTags.length, taste.length)) : 0.34;
}

function parseTags(workRow) {
  return String((workRow && workRow.tags) || '').split(',').map((s) => s.trim()).filter(Boolean);
}

// 住人1人の好みを、現在の作品一覧から導く。
function affinityFor(resident, works, nowMs = Date.now()) {
  const name = resident.name || '';
  const shyNew = hash01(hashStr(`${name}:shy-new`)) < 0.20;
  const lobbyLover = hash01(hashStr(`${name}:lobby`)) < 0.22;
  const fishingLover = hash01(hashStr(`${name}:fishing`)) < 0.18;

  let favorites = [];
  if (Array.isArray(works) && works.length) {
    const scored = works.map((w) => {
      const created = parseTs(w.created_at);
      const ageDays = created === null ? 0 : Math.max(0, (nowMs - created) / 86400000);
      const score = 0.55 * hash01(hashStr(`${name}:fav:${w.id}`))
        + 0.45 * matchOf(resident, parseTags(w))
        + 0.15 * Math.min(1, ageDays / 30); // 古い作品に少し寄せて安定させる
      return { work: w, score };
    }).sort((a, b) => b.score - a.score);
    const n = works.length >= 3 ? 2 : 1;
    favorites = scored.slice(0, n).map((s) => s.work);
  }

  return {
    favorites,
    favoriteIds: favorites.map((w) => w.id),
    favoriteTitles: favorites.map((w) => w.title),
    shyNew,
    lobbyLover,
    fishingLover,
    // 名簿の小さなメモ用。両方に当てはまる人はロビーを優先して1つだけ出す
    place: lobbyLover ? 'ロビー好き' : (fishingLover ? '釣り場好き' : null),
  };
}

// 住人全員分を Map（id → affinity）で返す
function affinityMap(residents, works, nowMs = Date.now()) {
  const m = new Map();
  for (const r of residents || []) m.set(r.id, affinityFor(r, works, nowMs));
  return m;
}

module.exports = { affinityFor, affinityMap, NEW_WORK_DAYS };
