// Supabase 保存（Postgres + Storage）。
// SUPABASE_URL / SUPABASE_SERVICE_KEY が両方設定されているときに lib/store.js から選ばれる。
// 追加パッケージなしで Node の fetch を使い、PostgREST と Storage の REST API を呼ぶ。
// 鍵は service 系（RLSをバイパスする）前提。値は環境変数からのみ読み、コードには書かない。
const path = require('node:path');
const fs = require('node:fs');
const residentsData = require('./residents_data');

// Render 側で末尾にスラッシュ付きで登録されていても動くよう、末尾スラッシュを取り除く
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const BUCKET = 'oyastagram-media';

function authHeaders(extra = {}) {
  return {
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
    ...extra,
  };
}

async function rest(pathAndQuery, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method,
    headers: authHeaders({ 'Content-Type': 'application/json', ...headers }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase REST ${method} ${pathAndQuery} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function storageUpload(filename, buffer, mime) {
  const res = await fetch(
    `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURIComponent(filename)}`,
    {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': mime || 'application/octet-stream', 'x-upsert': 'true' }),
      body: buffer,
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase Storage upload ${filename} -> ${res.status}: ${text.slice(0, 300)}`);
  }
}

async function storageDelete(filename) {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, {
    method: 'DELETE',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefixes: [filename] }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase Storage delete ${filename} -> ${res.status}: ${text.slice(0, 300)}`);
  }
}

async function init() {
  // 住人がいなければ 30 人を初期登録する（taste は jsonb に配列のまま入れる）
  const residents = await rest('residents?select=id');
  if (residents.length === 0) {
    await rest('residents', {
      method: 'POST',
      body: residentsData.map((r) => ({
        name: r.name, country: r.country, age: r.age, occupation: r.occupation,
        taste: r.taste, strictness: r.strictness, style: r.style,
      })),
    });
  }

  // 最初の作品「青い部屋」を初期作品として入れる。画像は Storage へ初回だけ上げる。
  const works = await rest('works?select=id');
  if (works.length === 0) {
    const seedSrc = path.join(__dirname, '..', 'public', 'seed-aoi-heya.jpg');
    if (fs.existsSync(seedSrc)) {
      await storageUpload('seed-aoi-heya.jpg', fs.readFileSync(seedSrc), 'image/jpeg');
      await rest('works', {
        method: 'POST',
        body: {
          title: '青い部屋', artist_note: '楽しそう。', tags: '青',
          media_file: 'seed-aoi-heya.jpg', media_mime: 'image/jpeg',
          created_at: '2026-12-23 09:05:13',
        },
      });
    }
  }

  // 実在のAIが残した鑑賞も、テーブルが空のときは lib/seed_appreciations.json から
  // 原文・元の日時のまま復旧する（捏造ではなく実記録の控え）。
  const apprs = await rest('appreciations?select=id');
  if (apprs.length === 0) {
    try {
      const seedFile = path.join(__dirname, 'seed_appreciations.json');
      if (fs.existsSync(seedFile)) {
        const seedApprs = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
        for (const a of seedApprs) {
          const w = await rest(
            `works?select=id&media_file=eq.${encodeURIComponent(a.work_media_file)}`
          );
          if (w && w[0]) {
            await rest('appreciations', {
              method: 'POST',
              body: { work_id: w[0].id, ai_name: a.ai_name, body: a.body, created_at: a.created_at },
            });
          }
        }
      }
    } catch (e) {
      console.error('鑑賞の復旧に失敗しました:', e && e.message || e);
    }
  }
}

// ---- 作品 ----
async function listWorks() {
  return rest('works?select=*&order=id.desc');
}
async function getWork(id) {
  const rows = await rest(`works?select=*&id=eq.${Number(id)}`);
  return rows && rows[0] ? rows[0] : null;
}
async function createWork({ title, artist_note, tags, media_file, media_mime }) {
  const rows = await rest('works', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { title, artist_note, tags, media_file, media_mime },
  });
  return Number(rows[0].id);
}
async function deleteWorkCascade(id) {
  await rest(`audience_reactions?work_id=eq.${Number(id)}`, { method: 'DELETE' });
  await rest(`appreciations?work_id=eq.${Number(id)}`, { method: 'DELETE' });
  await rest(`works?id=eq.${Number(id)}`, { method: 'DELETE' });
}

// ---- 鑑賞 ----
async function listAppreciations(workId) {
  return rest(
    `appreciations?select=id,ai_name,body,created_at&work_id=eq.${Number(workId)}&order=id.asc`
  );
}
async function createAppreciation({ work_id, ai_name, body }) {
  const rows = await rest('appreciations', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { work_id, ai_name, body },
  });
  return Number(rows[0].id);
}

// ---- 住人（架空の観客席） ----
async function listResidentsRaw() {
  return rest('residents?select=*&order=id.asc');
}
async function countResidents() {
  const rows = await rest('residents?select=id');
  return rows.length;
}
async function insertResidents(rows) {
  await rest('residents', {
    method: 'POST',
    body: rows.map((r) => ({
      name: r.name, country: r.country, age: r.age, occupation: r.occupation,
      taste: r.taste, strictness: r.strictness, style: r.style,
    })),
  });
}

// ---- 観客席の反応 ----
async function listReactionsWithNames(workId) {
  const rows = await rest(
    `audience_reactions?select=kind,body,created_at,residents(name)&work_id=eq.${Number(workId)}&order=id.asc`
  );
  return rows.map((r) => ({
    kind: r.kind, body: r.body, created_at: r.created_at,
    resident_name: r.residents ? r.residents.name : null,
  }));
}
async function getAudienceRound(workId) {
  // Postgres の now() は行ごとに違う値になるため、SQLite 版の
  // COUNT(DISTINCT created_at) は使えない。各ラウンドは住人全員分の
  // view/pass をちょうど1行ずつ作るので、その行数÷住人数でラウンド数を出す。
  const [rows, residentCount] = await Promise.all([
    rest(`audience_reactions?select=id&work_id=eq.${Number(workId)}&kind=in.(view,pass)`),
    countResidents(),
  ]);
  if (!residentCount) return 0;
  return Math.floor(rows.length / residentCount);
}
async function insertReaction({ work_id, resident_id, kind, body }) {
  await rest('audience_reactions', {
    method: 'POST',
    body: { work_id, resident_id, kind, body },
  });
}
async function getResident(id) {
  const rows = await rest(`residents?select=*&id=eq.${Number(id)}`);
  return rows && rows[0] ? rows[0] : null;
}
async function incrementResidentPass(residentId) {
  const r = await getResident(residentId);
  if (!r) return;
  await rest(`residents?id=eq.${Number(residentId)}`, {
    method: 'PATCH',
    body: { passes: (r.passes || 0) + 1, pass_streak: (r.pass_streak || 0) + 1 },
  });
}
async function applyResidentVisit(residentId, liked, commented) {
  const r = await getResident(residentId);
  if (!r) return;
  await rest(`residents?id=eq.${Number(residentId)}`, {
    method: 'PATCH',
    body: {
      visits: (r.visits || 0) + 1,
      likes: (r.likes || 0) + (liked ? 1 : 0),
      comments: (r.comments || 0) + (commented ? 1 : 0),
      pass_streak: 0,
      last_seen_at: new Date().toISOString(),
    },
  });
}

// ---- 来館者名簿 ----
async function insertVisit({ visitor_key, name, kind, path: p }) {
  await rest('visits', {
    method: 'POST',
    body: { visitor_key, name, kind, path: p },
  });
}
async function appreciationStats() {
  // PostgREST には GROUP BY がないので、全件取得して JS 側で集計する（件数は小さい）
  const rows = await rest('appreciations?select=ai_name,created_at');
  const map = new Map();
  for (const r of rows) {
    const cur = map.get(r.ai_name) || { name: r.ai_name, c: 0, last_at: null };
    cur.c += 1;
    if (!cur.last_at || r.created_at > cur.last_at) cur.last_at = r.created_at;
    map.set(r.ai_name, cur);
  }
  return [...map.values()];
}
async function favoriteWorks() {
  const [apprs, works] = await Promise.all([
    rest('appreciations?select=ai_name,work_id'),
    rest('works?select=id,title'),
  ]);
  const titles = new Map(works.map((w) => [w.id, w.title]));
  const map = new Map();
  for (const a of apprs) {
    const k = `${a.ai_name}${a.work_id}`;
    const cur = map.get(k) || { name: a.ai_name, work_id: a.work_id, title: titles.get(a.work_id), c: 0 };
    cur.c += 1;
    map.set(k, cur);
  }
  return [...map.values()].filter((r) => r.title !== undefined).sort((a, b) => b.c - a.c);
}
// 人間の来館カウンター用：予約キー 'human-visitor' の訪問時刻だけを返す
// （AIの来館者名簿とは混ぜない。集計は lib/visitors.js 側で行う）
async function listHumanVisitTimes() {
  const rows = await rest('visits?select=visited_at&visitor_key=eq.human-visitor&order=visited_at.asc');
  return (rows || []).map((r) => r.visited_at);
}
async function readVisitStats() {
  const rows = await rest('visits?select=visitor_key,name,path,visited_at&kind=eq.read');
  const map = new Map();
  for (const r of rows) {
    const cur = map.get(r.visitor_key) ||
      { visitor_key: r.visitor_key, name: r.name, c: 0, last_at: null, skill_reads: 0 };
    cur.c += 1;
    if (r.path === '/skill.md') cur.skill_reads += 1;
    if (!cur.last_at || r.visited_at > cur.last_at) {
      cur.last_at = r.visited_at;
      cur.name = r.name;
    }
    map.set(r.visitor_key, cur);
  }
  return [...map.values()];
}

// ---- 今日の2択（人間の票） ----
// visits テーブルに予約キー 'quiz-vote' で流用する（来館カウンターと同じ方式）。
// kind は CHECK 制約に合わせて 'read'。選択は name（'yes'/'no'）、
// 日付と問いIDは path（/quiz/YYYY-MM-DD/qN）に持つ。
async function insertQuizVote({ choice, date, question_id }) {
  await rest('visits', {
    method: 'POST',
    body: { visitor_key: 'quiz-vote', name: choice, kind: 'read', path: `/quiz/${date}/${question_id}` },
  });
}
async function listQuizVotes() {
  const rows = await rest('visits?select=name,path,visited_at&visitor_key=eq.quiz-vote&order=visited_at.asc');
  return (rows || []).map((r) => {
    const m = /^\/quiz\/(\d{4}-\d{2}-\d{2})\//.exec(r.path || '');
    return { choice: r.name, date: m ? m[1] : null, visited_at: r.visited_at };
  });
}

// ---- 住人の「影響」（循環: 読む→考えが変わる→見直す） ----
// SQLite 版と同じ流用方式: visits テーブルに予約キー 'resident-influence'。
// name = 住人ID、path = /influence/{kind}/{label}。現在の影響は住人ごとの
// 最新行が決め、減衰の判定は lib/influence.js が visited_at で行う。
async function insertInfluence({ resident_id, kind, label }) {
  await rest('visits', {
    method: 'POST',
    body: { visitor_key: 'resident-influence', name: String(resident_id), kind: 'read', path: `/influence/${kind}/${label}` },
  });
}
async function listInfluences() {
  const rows = await rest('visits?select=name,path,visited_at&visitor_key=eq.resident-influence&order=id.asc');
  return (rows || []).map((r) => {
    const m = /^\/influence\/(news|paper|book|film)\/(.+)$/.exec(r.path || '');
    if (!m) return null;
    return { resident_id: Number(r.name), kind: m[1], label: m[2], visited_at: r.visited_at };
  }).filter(Boolean);
}

// ---- 庭（植物と生き物） ----
// SQLite 版と同じ流用方式: visits テーブルに予約キー 'garden-plant' /
// 'garden-mark'。garden-plant は植えた記録（name = 植えた順の番号、
// path = /garden/{spot}/{kind}/{species}/{planter_id}/{likes_at}）、
// garden-mark は段階・生き物の最新状態（name = 植物の番号か 'creatures'、
// path = /garden-mark/{mark}、最新行が現在値）。
async function insertGardenPlant({ seq, spot, kind, species, planter_id, likes_at }) {
  await rest('visits', {
    method: 'POST',
    body: { visitor_key: 'garden-plant', name: String(seq), kind: 'read', path: `/garden/${spot}/${kind}/${species}/${planter_id}/${likes_at}` },
  });
}
async function listGardenPlants() {
  const rows = await rest('visits?select=name,path,visited_at&visitor_key=eq.garden-plant&order=id.asc');
  return (rows || []).map((r) => {
    const m = /^\/garden\/([^/]+)\/([^/]+)\/([^/]+)\/(\d+)\/(\d+)$/.exec(r.path || '');
    if (!m) return null;
    return {
      seq: Number(r.name), spot: m[1], kind: m[2], species: m[3],
      planter_id: Number(m[4]), likes_at: Number(m[5]), planted_at: r.visited_at,
    };
  }).filter(Boolean);
}
async function insertGardenMark({ key, mark }) {
  await rest('visits', {
    method: 'POST',
    body: { visitor_key: 'garden-mark', name: String(key), kind: 'read', path: `/garden-mark/${mark}` },
  });
}

// ---- 小さな物語の出来事（lib/moments.js）の状態 ----
// SQLite 版と同じ流用方式: visits テーブルに予約キー 'moment-mark'。
// name = 状態のキー、path = /moment-mark/{値}、最新行が現在値。
async function insertMomentMark({ key, mark }) {
  await rest('visits', {
    method: 'POST',
    body: { visitor_key: 'moment-mark', name: String(key), kind: 'read', path: `/moment-mark/${mark}` },
  });
}
async function listMomentMarks() {
  const rows = await rest('visits?select=name,path,visited_at&visitor_key=eq.moment-mark&order=id.asc');
  return (rows || []).map((r) => {
    const m = /^\/moment-mark\/(.+)$/.exec(r.path || '');
    if (!m) return null;
    return { key: r.name, mark: m[1], visited_at: r.visited_at };
  }).filter(Boolean);
}
async function listGardenMarks() {
  const rows = await rest('visits?select=name,path,visited_at&visitor_key=eq.garden-mark&order=id.asc');
  return (rows || []).map((r) => {
    const m = /^\/garden-mark\/(.+)$/.exec(r.path || '');
    if (!m) return null;
    return { key: r.name, mark: m[1], visited_at: r.visited_at };
  }).filter(Boolean);
}

// ---- 広間の会話（架空の住人同士の雑談） ----
// テーブル hall_conversations がまだ無い環境では、例外にせず空として扱う
// （テーブル作成 SQL は SUPABASE_SETUP.md の「7. 広間の会話テーブル」を参照）。
async function listConversations(limit = 8) {
  try {
    const rows = await rest(
      `hall_conversations?select=id,lines,created_at&order=id.desc&limit=${Math.max(1, Math.min(200, Number(limit) || 8))}`
    );
    return (rows || []).map((r) => ({
      id: r.id,
      lines: Array.isArray(r.lines) ? r.lines : [],
      created_at: r.created_at,
    }));
  } catch (e) {
    console.error('広間の会話の取得に失敗しました（テーブル未作成の可能性）:', e && e.message || e);
    return [];
  }
}
async function insertConversation(lines) {
  try {
    const rows = await rest('hall_conversations', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: { lines: lines || [] },
    });
    return rows && rows[0] ? Number(rows[0].id) : null;
  } catch (e) {
    console.error('広間の会話の保存に失敗しました（テーブル未作成の可能性）:', e && e.message || e);
    return null;
  }
}

// ---- 画像 ----
function mediaUrl(mediaFile) {
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${encodeURIComponent(mediaFile)}`;
}
async function saveMedia(filename, buffer, mime) {
  await storageUpload(filename, buffer, mime);
  return filename;
}
async function deleteMedia(mediaFile) {
  try { await storageDelete(mediaFile); } catch {}
}

module.exports = {
  kind: 'supabase',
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
