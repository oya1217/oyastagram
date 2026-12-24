// 「今日のことば」: data/words.json のバンクから、日替わりで1語を選ぶ。
// 選択は JST の日付で決定的（同じ日は誰が見ても同じ1語）。カテゴリは
// 四字熟語 → 熟語 → 季語 → カタカナ語 の順に1日ずつ回り、カテゴリの中では
// 日数ぶん進んだ位置の語を出す。季語は、いまの季節に合うものだけから選ぶ
// （季節が合うものが無いカテゴリ事情のときは季語全体から選ぶ）。
// ことばの意味は資料コンテンツ（架空のシミュレーションではない）。

const fs = require('node:fs');
const path = require('node:path');

const CATEGORIES = ['四字熟語', '熟語', '季語', 'カタカナ語'];
const DAY_MS = 86400000;

let bankCache = null;
function loadBank() {
  if (bankCache) return bankCache;
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'words.json'), 'utf8');
    const arr = JSON.parse(raw);
    bankCache = Array.isArray(arr)
      ? arr.filter((e) => e && e.word && e.reading && e.category && e.meaning && e.example)
      : [];
  } catch {
    bankCache = [];
  }
  return bankCache;
}

// JST での「日番号」（1970-01-01 JST を 0 とする）と年月日・月を返す。
function jstDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const y = get('year'); const m = get('month'); const d = get('day');
  const dayIndex = Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
  return { dayIndex, year: y, month: m, day: d };
}

function seasonOfMonth(month) {
  if (month >= 3 && month <= 5) return '春';
  if (month >= 6 && month <= 8) return '夏';
  if (month >= 9 && month <= 11) return '秋';
  return '冬';
}

// 日番号からその日の1語を決める（検証用に dayIndex を直接渡せる形）。
function wordForDayIndex(dayIndex, month) {
  const bank = loadBank();
  if (!bank.length) return null;
  const category = CATEGORIES[((dayIndex % 4) + 4) % 4];
  let pool = bank.filter((e) => e.category === category);
  if (!pool.length) pool = bank;
  if (category === '季語' && month != null) {
    const season = seasonOfMonth(month);
    const seasonal = pool.filter((e) => e.season === season || (month === 1 && e.season === '新年'));
    if (seasonal.length) pool = seasonal;
  }
  const within = Math.floor(dayIndex / 4);
  const idx = ((within % pool.length) + pool.length) % pool.length;
  return { ...pool[idx] };
}

// 今日（JST）のことば。date を渡せばその日のことば（検証用）。
// wrong_meaning は、住人が意味を取り違えるギャグ用に「別の語の意味」を
// 日替わりで決定的に選んだもの（訂正側が本当の意味を添える前提）。
function todaysWord(date = new Date()) {
  const { dayIndex, month, year, day } = jstDay(date);
  const w = wordForDayIndex(dayIndex, month);
  if (!w) return null;
  const pad = (n) => String(n).padStart(2, '0');
  const bank = loadBank();
  let wrongMeaning = null;
  if (bank.length > 1) {
    let idx = ((dayIndex * 7 + 3) % bank.length + bank.length) % bank.length;
    if (bank[idx].word === w.word) idx = (idx + 1) % bank.length;
    wrongMeaning = bank[idx].meaning;
  }
  return { ...w, date: `${year}-${pad(month)}-${pad(day)}`, wrong_meaning: wrongMeaning };
}

module.exports = { todaysWord, wordForDayIndex, jstDay, seasonOfMonth, loadBank, CATEGORIES };
