// SQLite（Node 標準の node:sqlite）でデータを保存する。
// データベースファイルは data/oyastagram.db（git には入れない）。
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const residentsData = require('./residents_data');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'oyastagram.db');

const db = new DatabaseSync(DB_PATH);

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
CREATE INDEX IF NOT EXISTS idx_visits_key ON visits(visitor_key);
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
  const uploadDir = path.join(__dirname, '..', 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  if (fs.existsSync(seedSrc)) {
    fs.copyFileSync(seedSrc, path.join(uploadDir, 'seed-aoi-heya.jpg'));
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

// 住人の状態（常連／ふつう／離れ気味）を訪問履歴から決める
function residentStatus(r) {
  if (r.pass_streak >= 3) return '離れ気味';
  if (r.visits >= 3 && r.likes + r.comments >= 2) return '常連';
  if (r.visits === 0 && r.passes === 0) return 'まだ来ていない';
  return 'ふつう';
}

function parseResident(r) {
  return { ...r, taste: JSON.parse(r.taste || '[]'), status: residentStatus(r) };
}

module.exports = { db, parseResident, residentStatus, DB_PATH };
