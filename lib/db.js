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
