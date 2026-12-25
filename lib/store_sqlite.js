// ローカル SQLite 保存（従来方式）。
// SUPABASE_URL / SUPABASE_SERVICE_KEY が未設定のときに lib/store.js から選ばれる。
// データベースファイルは data/oyastagram.db、画像は uploads/ に置く。
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const residentsData = require('./residents_data');

const DATA_DIR = path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
const DB_PATH = path.join(DATA_DIR, 'oyastagram.db');

let db = null;

async function init() {
  if (db) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);

  db.exec(`
CREATE TABLE IF NOT EXISTS works (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  artist_note TEXT DEFAULT '',
  tags TEXT DEFAULT '',
  media_file TEXT NOT NULL,
  media_mime TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS appreciations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  ai_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS residents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  country TEXT DEFAULT '',
  age INTEGER,
  occupation TEXT DEFAULT '',
  taste TEXT DEFAULT '[]',
  strictness REAL DEFAULT 0.5,
  style TEXT DEFAULT '',
  visits INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  passes INTEGER NOT NULL DEFAULT 0,
  pass_streak INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS audience_reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id INTEGER NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  resident_id INTEGER NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('view','like','comment','pass')),
  body TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_key TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'read' CHECK (kind IN ('read','appreciation')),
  path TEXT DEFAULT '',
  visited_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS hall_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lines TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_visits_key ON visits(visitor_key);
CREATE INDEX IF NOT EXISTS idx_appreciations_work ON appreciations(work_id);
CREATE INDEX IF NOT EXISTS idx_reactions_work ON audience_reactions(work_id);
`);

  // 住人がいなければ 30 人を初期登録する（名簿は永続化される）
  const count = db.prepare('SELECT COUNT(*) AS c FROM residents').get().c;
  if (count === 0) {
    const ins = db.prepare(
      'INSERT INTO residents (name, country, age, occupation, taste, strictness, style) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const r of residentsData) {
      ins.run(r.name, r.country, r.age, r.occupation, JSON.stringify(r.taste), r.strictness, r.style);
    }
  }

  // 最初の作品「青い部屋」は、無料サーバーの再起動で消えても戻るよう初期作品として入れる。
  // 画像は作者から届いた原画写真（public/seed-aoi-heya.jpg）。
  const workCount = db.prepare('SELECT COUNT(*) AS c FROM works').get().c;
  if (workCount === 0) {
    const seedSrc = path.join(__dirname, '..', 'public', 'seed-aoi-heya.jpg');
    if (fs.existsSync(seedSrc)) {
      fs.copyFileSync(seedSrc, path.join(UPLOAD_DIR, 'seed-aoi-heya.jpg'));
      db.prepare(
        "INSERT INTO works (title, artist_note, tags, media_file, media_mime, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run('青い部屋', '楽しそう。', '青', 'seed-aoi-heya.jpg', 'image/jpeg', '2026-12-23 09:05:13');
    }
  }

  // 実在のAIが残した鑑賞も、DBが空に戻ったときは lib/seed_appreciations.json から
  // 原文・元の日時のまま復旧する（作品の初期登録と同じ考え方。捏造ではなく実記録の控え）。
  const apprCount = db.prepare('SELECT COUNT(*) AS c FROM appreciations').get().c;
  if (apprCount === 0) {
    try {
      const seedFile = path.join(__dirname, 'seed_appreciations.json');
      if (fs.existsSync(seedFile)) {
        const seedApprs = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
        const insAppr = db.prepare(
          'INSERT INTO appreciations (work_id, ai_name, body, created_at) VALUES (?, ?, ?, ?)'
        );
        for (const a of seedApprs) {
          const w = db.prepare('SELECT id FROM works WHERE media_file = ?').get(a.work_media_file);
          if (w) insAppr.run(w.id, a.ai_name, a.body, a.created_at);
        }
      }
    } catch (e) {
      console.error('鑑賞の復旧に失敗しました:', e && e.message || e);
    }
  }
}

// ---- 作品 ----
async function listWorks() {
  return db.prepare('SELECT * FROM works ORDER BY id DESC').all();
}
async function getWork(id) {
  return db.prepare('SELECT * FROM works WHERE id = ?').get(id) || null;
}
async function createWork({ title, artist_note, tags, media_file, media_mime }) {
  const info = db.prepare(
    'INSERT INTO works (title, artist_note, tags, media_file, media_mime) VALUES (?, ?, ?, ?, ?)'
  ).run(title, artist_note, tags, media_file, media_mime);
  return Number(info.lastInsertRowid);
}
async function deleteWorkCascade(id) {
  db.prepare('DELETE FROM audience_reactions WHERE work_id = ?').run(id);
  db.prepare('DELETE FROM appreciations WHERE work_id = ?').run(id);
  db.prepare('DELETE FROM works WHERE id = ?').run(id);
}

// ---- 鑑賞 ----
async function listAppreciations(workId) {
  return db.prepare(
    'SELECT id, ai_name, body, created_at FROM appreciations WHERE work_id = ? ORDER BY id'
  ).all(workId);
}
async function createAppreciation({ work_id, ai_name, body }) {
  const info = db.prepare('INSERT INTO appreciations (work_id, ai_name, body) VALUES (?, ?, ?)')
    .run(work_id, ai_name, body);
  return Number(info.lastInsertRowid);
}

// ---- 住人（架空の観客席） ----
async function listResidentsRaw() {
  return db.prepare('SELECT * FROM residents ORDER BY id').all();
}
async function countResidents() {
  return db.prepare('SELECT COUNT(*) AS c FROM residents').get().c;
}
async function insertResidents(rows) {
  const ins = db.prepare(
    'INSERT INTO residents (name, country, age, occupation, taste, strictness, style) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  for (const r of rows) {
    ins.run(r.name, r.country, r.age, r.occupation, JSON.stringify(r.taste), r.strictness, r.style);
  }
}

// ---- 観客席の反応 ----
async function listReactionsWithNames(workId) {
  return db.prepare(
    `SELECT ar.kind, ar.body, ar.created_at, r.name AS resident_name
     FROM audience_reactions ar JOIN residents r ON r.id = ar.resident_id
     WHERE ar.work_id = ? ORDER BY ar.id`
  ).all(workId);
}
async function getAudienceRound(workId) {
  return db.prepare(
    "SELECT COUNT(DISTINCT created_at) AS c FROM audience_reactions WHERE work_id = ?"
  ).get(workId).c;
}
async function insertReaction({ work_id, resident_id, kind, body }) {
  db.prepare(
    'INSERT INTO audience_reactions (work_id, resident_id, kind, body) VALUES (?, ?, ?, ?)'
  ).run(work_id, resident_id, kind, body);
}
async function incrementResidentPass(residentId) {
  db.prepare('UPDATE residents SET passes = passes + 1, pass_streak = pass_streak + 1 WHERE id = ?')
    .run(residentId);
}
async function applyResidentVisit(residentId, liked, commented) {
  db.prepare(
    `UPDATE residents SET visits = visits + 1, likes = likes + ?, comments = comments + ?,
     pass_streak = 0, last_seen_at = datetime('now') WHERE id = ?`
  ).run(liked ? 1 : 0, commented ? 1 : 0, residentId);
}

// ---- 来館者名簿 ----
async function insertVisit({ visitor_key, name, kind, path: p }) {
  db.prepare('INSERT INTO visits (visitor_key, name, kind, path) VALUES (?, ?, ?, ?)')
    .run(visitor_key, name, kind, p);
}
async function appreciationStats() {
  return db.prepare(
    'SELECT ai_name AS name, COUNT(*) AS c, MAX(created_at) AS last_at FROM appreciations GROUP BY ai_name'
  ).all();
}
async function favoriteWorks() {
  return db.prepare(
    `SELECT a.ai_name AS name, a.work_id, w.title AS title, COUNT(*) AS c
     FROM appreciations a JOIN works w ON w.id = a.work_id
     GROUP BY a.ai_name, a.work_id ORDER BY c DESC`
  ).all();
}
async function readVisitStats() {
  return db.prepare(
    `SELECT visitor_key, name, COUNT(*) AS c, MAX(visited_at) AS last_at,
            SUM(CASE WHEN path = '/skill.md' THEN 1 ELSE 0 END) AS skill_reads
     FROM visits WHERE kind = 'read' GROUP BY visitor_key`
  ).all();
}
// 人間の来館カウンター用：予約キー 'human-visitor' の訪問時刻だけを返す
// （AIの来館者名簿とは混ぜない。集計は lib/visitors.js 側で行う）
async function listHumanVisitTimes() {
  return db.prepare(
    "SELECT visited_at FROM visits WHERE visitor_key = 'human-visitor' ORDER BY visited_at"
  ).all().map((r) => r.visited_at);
}

// ---- 今日の2択（人間の票） ----
// visits テーブルに予約キー 'quiz-vote' で流用する（来館カウンターと同じ方式）。
// kind は CHECK 制約に合わせて 'read'。選択は name（'yes'/'no'）、
// 日付と問いIDは path（/quiz/YYYY-MM-DD/qN）に持つ。
async function insertQuizVote({ choice, date, question_id }) {
  db.prepare('INSERT INTO visits (visitor_key, name, kind, path) VALUES (?, ?, ?, ?)')
    .run('quiz-vote', choice, 'read', `/quiz/${date}/${question_id}`);
}
async function listQuizVotes() {
  return db.prepare(
    "SELECT name AS choice, path, visited_at FROM visits WHERE visitor_key = 'quiz-vote' ORDER BY id"
  ).all().map((r) => {
    const m = /^\/quiz\/(\d{4}-\d{2}-\d{2})\//.exec(r.path || '');
    return { choice: r.choice, date: m ? m[1] : null, visited_at: r.visited_at };
  });
}

// ---- 住人の「影響」（循環: 読む→考えが変わる→見直す） ----
// 住人ごとの移ろいやすい状態なので、residents テーブルには列を足さず、
// 今日の2択の票と同じく visits テーブルに予約キー 'resident-influence' で
// 流用する。name = 住人ID、path = /influence/{kind}/{label}。
// 「現在の影響」は住人ごとの最新行が決め、古い行は履歴として残るだけ。
// 減衰（約5日で消える）の判定は lib/influence.js が visited_at で行う。
async function insertInfluence({ resident_id, kind, label }) {
  db.prepare('INSERT INTO visits (visitor_key, name, kind, path) VALUES (?, ?, ?, ?)')
    .run('resident-influence', String(resident_id), 'read', `/influence/${kind}/${label}`);
}
async function listInfluences() {
  return db.prepare(
    "SELECT name, path, visited_at FROM visits WHERE visitor_key = 'resident-influence' ORDER BY id"
  ).all().map((r) => {
    const m = /^\/influence\/(news|paper|book|film)\/(.+)$/.exec(r.path || '');
    if (!m) return null;
    return { resident_id: Number(r.name), kind: m[1], label: m[2], visited_at: r.visited_at };
  }).filter(Boolean);
}

// ---- 庭（植物と生き物） ----
// 影響と同じく visits テーブルに予約キーで流用する（新規テーブルなし）。
// 'garden-plant': 植えた記録（不変の1件）。name = 植えた順の番号、
//   path = /garden/{spot}/{kind}/{species}/{planter_id}/{likes_at}。
//   植えた時刻は行の visited_at。水の量は「現在のいいね総数 − likes_at」で
//   常に実データから導くので、植物ごとの可変状態は持たない。
// 'garden-mark': 段階の変化・生き物の出入りの最新状態。name = 植物の番号
//   （生き物の顔ぶれは 'creatures'）、path = /garden-mark/{mark}。
//   住人ごとの最新行が現在値（影響と同じ後勝ち方式）。
async function insertGardenPlant({ seq, spot, kind, species, planter_id, likes_at }) {
  db.prepare('INSERT INTO visits (visitor_key, name, kind, path) VALUES (?, ?, ?, ?)')
    .run('garden-plant', String(seq), 'read', `/garden/${spot}/${kind}/${species}/${planter_id}/${likes_at}`);
}
async function listGardenPlants() {
  return db.prepare(
    "SELECT name, path, visited_at FROM visits WHERE visitor_key = 'garden-plant' ORDER BY id"
  ).all().map((r) => {
    const m = /^\/garden\/([^/]+)\/([^/]+)\/([^/]+)\/(\d+)\/(\d+)$/.exec(r.path || '');
    if (!m) return null;
    return {
      seq: Number(r.name), spot: m[1], kind: m[2], species: m[3],
      planter_id: Number(m[4]), likes_at: Number(m[5]), planted_at: r.visited_at,
    };
  }).filter(Boolean);
}
async function insertGardenMark({ key, mark }) {
  db.prepare('INSERT INTO visits (visitor_key, name, kind, path) VALUES (?, ?, ?, ?)')
    .run('garden-mark', String(key), 'read', `/garden-mark/${mark}`);
}

// ---- 小さな物語の出来事（lib/moments.js）の状態 ----
// 庭と同じ流用方式: visits テーブルに予約キー 'moment-mark'。
// name = 状態のキー（'lost' / 'absent:{住人ID}' など）、
// path = /moment-mark/{値}。キーごとの最新行が現在値（後勝ち）。
async function insertMomentMark({ key, mark }) {
  db.prepare('INSERT INTO visits (visitor_key, name, kind, path) VALUES (?, ?, ?, ?)')
    .run('moment-mark', String(key), 'read', `/moment-mark/${mark}`);
}
async function listMomentMarks() {
  return db.prepare(
    "SELECT name, path, visited_at FROM visits WHERE visitor_key = 'moment-mark' ORDER BY id"
  ).all().map((r) => {
    const m = /^\/moment-mark\/(.+)$/.exec(r.path || '');
    if (!m) return null;
    return { key: r.name, mark: m[1], visited_at: r.visited_at };
  }).filter(Boolean);
}
async function listGardenMarks() {
  return db.prepare(
    "SELECT name, path, visited_at FROM visits WHERE visitor_key = 'garden-mark' ORDER BY id"
  ).all().map((r) => {
    const m = /^\/garden-mark\/(.+)$/.exec(r.path || '');
    if (!m) return null;
    return { key: r.name, mark: m[1], visited_at: r.visited_at };
  }).filter(Boolean);
}

// ---- 広間の会話（架空の住人同士の雑談） ----
async function listConversations(limit = 8) {
  const rows = db.prepare('SELECT id, lines, created_at FROM hall_conversations ORDER BY id DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, Number(limit) || 8)));
  return rows.map((r) => {
    let lines = [];
    try { lines = JSON.parse(r.lines || '[]'); } catch { lines = []; }
    return { id: r.id, lines: Array.isArray(lines) ? lines : [], created_at: r.created_at };
  });
}
async function insertConversation(lines) {
  const info = db.prepare('INSERT INTO hall_conversations (lines) VALUES (?)')
    .run(JSON.stringify(lines || []));
  return Number(info.lastInsertRowid);
}

// ---- 画像 ----
function mediaUrl(mediaFile) {
  return '/uploads/' + mediaFile;
}
async function saveMedia(filename, buffer) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buffer);
  return filename;
}
async function deleteMedia(mediaFile) {
  try { fs.unlinkSync(path.join(UPLOAD_DIR, mediaFile)); } catch {}
}

module.exports = {
  kind: 'sqlite',
  init,
  listWorks, getWork, createWork, deleteWorkCascade,
  listAppreciations, createAppreciation,
  listResidentsRaw, countResidents, insertResidents,
  listReactionsWithNames, getAudienceRound, insertReaction,
  incrementResidentPass, applyResidentVisit,
  insertVisit, appreciationStats, favoriteWorks, readVisitStats, listHumanVisitTimes,
  insertQuizVote, listQuizVotes,
  insertInfluence, listInfluences,
  insertGardenPlant, listGardenPlants, insertGardenMark, listGardenMarks,
  insertMomentMark, listMomentMarks,
  listConversations, insertConversation,
  mediaUrl, saveMedia, deleteMedia,
};
