// 作者の一冊（data/book.json）。作者のブクログ本棚から選んだ1冊を、
// 小さなコーナーとして置く。資料室（papers）・今日のニュース（news）と
// 同じく、更新はファイル編集＋pushのみで、DBは使わない。
// ファイルが無い・壊れている場合は「なし」として扱う。
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');

// { title, author, publisher, intro, motif, talk_themes, booklog_url, item_url, updated }
// motif は、住人がこの本の話をしたときに受ける「影響」のラベル
// （本の主題から取った短い言葉だけを入れる）。
// talk_themes は任意: 住人が会話で取り上げる主題の短い言葉の配列。
// 紹介文（intro）の中にある言葉だけから作る。無ければ motif で代用する
// （本が差し替わっても、会話が実在しない内容を語らないための仕組み）。
function bookData() {
  try {
    const obj = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'book.json'), 'utf8'));
    if (!obj || typeof obj !== 'object' || !obj.title) return null;
    return {
      title: String(obj.title),
      author: String(obj.author || ''),
      publisher: String(obj.publisher || ''),
      intro: String(obj.intro || ''),
      motif: String(obj.motif || ''),
      talk_themes: Array.isArray(obj.talk_themes)
        ? obj.talk_themes.map((s) => String(s || '').trim()).filter(Boolean)
        : [],
      booklog_url: String(obj.booklog_url || ''),
      item_url: String(obj.item_url || ''),
      updated: String(obj.updated || ''),
    };
  } catch {
    return null;
  }
}

module.exports = { bookData };
