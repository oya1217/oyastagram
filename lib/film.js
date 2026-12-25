// 作者の最近の一本（data/film.json）。作者の Filmarks の記録から選んだ
// 最近観た映画1本を、小さなコーナーとして置く。作者の一冊（book）・
// 資料室（papers）・今日のニュース（news）と同じく、更新はファイル
// 編集＋pushのみで、DBは使わない。
// ファイルが無い・壊れている場合は「なし」として扱う。
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');

// { title, year, director, rating, watched, intro, motif, filmarks_url, item_url, updated }
// rating は本人が Filmarks で付けた星評価（付けていなければ null）。
// watched は Filmarks に記録した日付（分からなければ null）。
// motif は、住人がこの映画の話をしたときに受ける「影響」のラベル
// （映画の主題から取った短い言葉だけを入れる）。
function filmData() {
  try {
    const obj = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'film.json'), 'utf8'));
    if (!obj || typeof obj !== 'object' || !obj.title) return null;
    const rating = (obj.rating === null || obj.rating === undefined || obj.rating === '')
      ? null
      : Number(obj.rating);
    return {
      title: String(obj.title),
      year: obj.year ? Number(obj.year) : null,
      director: String(obj.director || ''),
      rating: Number.isFinite(rating) ? rating : null,
      watched: obj.watched ? String(obj.watched) : null,
      intro: String(obj.intro || ''),
      motif: String(obj.motif || ''),
      filmarks_url: String(obj.filmarks_url || ''),
      item_url: String(obj.item_url || ''),
      updated: String(obj.updated || ''),
    };
  } catch {
    return null;
  }
}

module.exports = { filmData };
