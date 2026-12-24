// 「オオヤヨシツグの今日の格言」: data/quotes.json のバンクから、日替わりで
// 1本を選ぶ。何かいいことを言っていそうで、何も言っていない格言の棚。
// 選択は JST の日付で決定的（同じ日は誰が見ても同じ1本）。
// 回し方: 日番号をそのまま使うと周期の境目で前日と重なる恐れがあるため、
// 1周ごとに1つずらす（前日と必ず違う1本になる）。これは資料コンテンツ
// であり、架空のシミュレーションではない。

const fs = require('node:fs');
const path = require('node:path');
const { jstDay } = require('./word');

let bankCache = null;
function loadQuotes() {
  if (bankCache) return bankCache;
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'quotes.json'), 'utf8');
    const arr = JSON.parse(raw);
    bankCache = Array.isArray(arr)
      ? arr.filter((e) => typeof e === 'string' && e.trim())
      : [];
  } catch {
    bankCache = [];
  }
  return bankCache;
}

// 日番号からその日の1本を決める（検証用に dayIndex を直接渡せる形）。
function quoteForDayIndex(dayIndex) {
  const bank = loadQuotes();
  if (!bank.length) return null;
  const n = bank.length;
  const cycle = Math.floor(dayIndex / n);
  const idx = (((dayIndex + cycle) % n) + n) % n;
  return bank[idx];
}

// 今日（JST）の格言。date を渡せばその日の格言（検証用）。
function todaysQuote(date = new Date()) {
  const { dayIndex, year, month, day } = jstDay(date);
  const text = quoteForDayIndex(dayIndex);
  if (!text) return null;
  const pad = (v) => String(v).padStart(2, '0');
  return { text, date: `${year}-${pad(month)}-${pad(day)}` };
}

module.exports = { todaysQuote, quoteForDayIndex, loadQuotes };
