// 今日のニュース（data/news.json）と機械の改善メモ（data/improvements.json）。
// 資料室（papers）と同じく、更新はファイル編集＋pushのみで、DBは使わない。
// ファイルが無い・壊れている場合は「なし」として扱う。
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');

function readJsonArray(name) {
  try {
    const arr = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// 今日のニュース: { date, items: [{category, title, note, url, source}] }。
// 形が崩れている項目は読み捨てる。
function newsData() {
  try {
    const obj = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'news.json'), 'utf8'));
    if (!obj || typeof obj !== 'object') return null;
    const items = (Array.isArray(obj.items) ? obj.items : [])
      .filter((it) => it && it.title && it.url)
      .map((it) => ({
        category: String(it.category || ''),
        title: String(it.title),
        note: String(it.note || ''),
        url: String(it.url),
        source: String(it.source || ''),
      }));
    if (!items.length) return null;
    return { date: String(obj.date || ''), items };
  } catch {
    return null;
  }
}

// 機械の改善メモ: [{date, text, status}]。新しい順に返す。
// status は「採用」「保留」「やめた」。採用されなかった案も残すための印で、
// 無い項目はクライアント側で「採用」として扱う（後方互換）。
function improvementsData() {
  return readJsonArray('improvements.json')
    .filter((m) => m && m.text)
    .map((m) => ({ date: String(m.date || ''), text: String(m.text), status: String(m.status || '') }))
    .reverse();
}

module.exports = { newsData, improvementsData };
