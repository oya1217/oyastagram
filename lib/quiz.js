// 「今日の2択」: ふたつとも正解であり、間違えである哲学的な問い。
// 1日1問、人間は一度だけ答えられる（クライアント側 localStorage で制御）。
// 架空の住人30人も毎日答えていて、その割れ方は人間の票の蓄積で
// 少しずつ（ドリフト）寄っていく。
//
// 保存方式: 人間の票は既存の visits テーブルに予約キー 'quiz-vote' で
// 1票1行を記録する（人間の来館カウンター 'human-visitor' と同じ流用。
// Supabase 側に新規テーブルを作れないため。kind は CHECK 制約に合わせて
// 'read'、選択は name（'yes'/'no'）、日付と問いIDは path に持つ）。
// 来館者名簿（実在AIの芳名帳）には混ぜない（lib/visitors.js で除外）。
//
// 住人の票は保存しない。各住人の「その問いへの寄り方」と「判定の敷居」を
// 名前＋問いIDのハッシュで決定的に決め、ドリフトを加えて数えるだけなので、
// 同じ問い・同じドリフトでは誰が見ても同じ割れ方になる。

const fs = require('node:fs');
const path = require('node:path');
const { jstDay } = require('./word');
const residentsData = require('./residents_data');

const QUIZ_VOTE_KEY = 'quiz-vote';
const MAX_SHIFT = 0.12; // ドリフトの最大量（確率の絶対値）
// 最初の1票でドリフトが最大まで跳ばないよう、分母に緩衝を入れる。
// 票が積もるほど素の比率（(yes-no)/total）に近づく＝「少しずつ変わる」。
const DRIFT_SOFTEN = 10;

let bankCache = null;
function loadQuestions() {
  if (bankCache) return bankCache;
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'quiz.json'), 'utf8');
    const arr = JSON.parse(raw);
    bankCache = Array.isArray(arr)
      ? arr.filter((e) => e && e.id && e.text)
      : [];
  } catch {
    bankCache = [];
  }
  return bankCache;
}

// 格言と同じ回し方：1周ごとに1つずらし、前日と必ず違う問いにする。
function questionForDayIndex(dayIndex) {
  const bank = loadQuestions();
  if (!bank.length) return null;
  const n = bank.length;
  const cycle = Math.floor(dayIndex / n);
  const idx = (((dayIndex + cycle) % n) + n) % n;
  return bank[idx];
}

function todaysQuestion(date = new Date()) {
  const { dayIndex, year, month, day } = jstDay(date);
  const q = questionForDayIndex(dayIndex);
  if (!q) return null;
  const pad = (v) => String(v).padStart(2, '0');
  return { id: q.id, text: q.text, date: `${year}-${pad(month)}-${pad(day)}` };
}

// lib/affinity.js と同じ決定的ハッシュ。
function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// 住人ごとの、その問いへの「はい」の寄り（0.2〜0.8）と判定の敷居（0〜1）。
// 投票は「敷居 < 寄り＋ドリフト」で決まるため、ドリフトが動くと
// 敷居に近い住人から順に票が移る（単調に少しずつ変わる）。
function residentLean(name, questionId) {
  return 0.2 + 0.6 * hash01(hashStr(`${name}:quiz-lean:${questionId}`));
}
function residentThreshold(name, questionId) {
  return hash01(hashStr(`${name}:quiz-threshold:${questionId}`));
}
function residentVotesYes(name, questionId, drift) {
  const p = Math.max(0.03, Math.min(0.97, residentLean(name, questionId) + drift));
  return residentThreshold(name, questionId) < p;
}

// 住人30人の割れ方。合計は必ず住人の人数（30）になる。
function residentSplit(questionId, drift = 0) {
  let yes = 0;
  for (const r of residentsData) {
    if (residentVotesYes(r.name, questionId, drift)) yes += 1;
  }
  return { yes, no: residentsData.length - yes, total: residentsData.length };
}

// 人間の累積票からドリフトを出す。はいに偏ればプラス、いいえに偏ればマイナス。
function driftFromTotals(yes, no) {
  const total = yes + no;
  if (!total) return 0;
  const ratio = (yes - no) / (total + DRIFT_SOFTEN);
  return Math.max(-1, Math.min(1, ratio)) * MAX_SHIFT;
}

// 保存行（store.listQuizVotes の { choice, date, visited_at }）を集計する。
// date が無い行は visited_at を JST の日付に直して使う。
function jstDateOf(visitedAt) {
  if (visitedAt == null) return null;
  if (visitedAt instanceof Date) {
    return jstDateString(visitedAt);
  }
  let s = String(visitedAt);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) s = s.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : jstDateString(d);
}
function jstDateString(d) {
  const { year, month, day } = jstDay(d);
  const pad = (v) => String(v).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

function aggregateVotes(rows, todayDate) {
  const all = { yes: 0, no: 0 };
  const today = { yes: 0, no: 0 };
  for (const r of rows || []) {
    if (r.choice !== 'yes' && r.choice !== 'no') continue;
    all[r.choice] += 1;
    const d = r.date || jstDateOf(r.visited_at);
    if (d === todayDate) today[r.choice] += 1;
  }
  return { all, today };
}

// GET /api/quiz の本体。今日の問い・住人の割れ方（現ドリフト）・
// 今日の人間の票・累積の人間の票・ドリフトをまとめて返す。
async function quizState(store, date = new Date()) {
  const q = todaysQuestion(date);
  if (!q) return null;
  let rows = [];
  try { rows = await store.listQuizVotes(); } catch { rows = []; }
  const { all, today } = aggregateVotes(rows, q.date);
  const drift = driftFromTotals(all.yes, all.no);
  return {
    question: q,
    residents: residentSplit(q.id, drift),
    human_today: today,
    human_all: all,
    drift,
  };
}

// 人間の1票を記録する。choice は 'yes' か 'no' のみ。
async function castVote(store, choice, date = new Date()) {
  if (choice !== 'yes' && choice !== 'no') throw new Error('choice must be yes or no');
  const q = todaysQuestion(date);
  if (!q) throw new Error('no question today');
  await store.insertQuizVote({ choice, date: q.date, question_id: q.id });
  return quizState(store, date);
}

module.exports = {
  QUIZ_VOTE_KEY,
  MAX_SHIFT,
  loadQuestions,
  questionForDayIndex,
  todaysQuestion,
  residentSplit,
  residentVotesYes,
  driftFromTotals,
  aggregateVotes,
  quizState,
  castVote,
};
