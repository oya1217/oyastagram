// 住人の「影響」— 機能同士が影響し合う循環（読む → 考えが変わる →
// 作品を見直す → 感想が変わる）を支える、小さな永続状態。
//
// - 住人は同時に1つだけ「いま考えていること（影響）」を持つ。
//   { kind: 'news' | 'paper' | 'book' | 'film', label: モチーフの短い言葉, since, strength }
// - 保存先は residents テーブルではなく、visits テーブルの予約キー
//   'resident-influence'（store 側の insertInfluence / listInfluences）。
//   住人ごとの最新行が現在の影響で、新しい影響が来たら置き換わる。
// - 減衰: 受けてから約5日で strength が 1 → 0 に線形に下がり、
//   0 になったら「影響なし」として扱う（読み取り時に判定するので、
//   行を消す処理は要らない）。
// - 同時に影響を受けている住人は最大 MAX_ACTIVE 人まで。新しい影響の
//   付与は控えめな確率で行い、館全体が一色に染まらないようにする。
// - label は一般的なモチーフの言葉だけ。本人の知人・友人の名前などは
//   絶対に入れない。

const store = require('./store');

const DECAY_MS = 5 * 86400000;   // 影響が消えるまでの目安（約5日）
const MAX_ACTIVE = 8;            // 同時に影響を受けている住人の上限
const NEWS_GRANT_P = 0.5;        // ニュース会話の参加者が影響を受ける確率
const BOOK_GRANT_P = 0.5;        // 作者の一冊の会話の参加者が影響を受ける確率
const FILM_GRANT_P = 0.5;        // 作者の最近の一本（映画）の会話の参加者が影響を受ける確率
const PAPER_GRANT_P = 0.6;       // 論文の会話（見落とし／夢）の当事者が受ける確率
const ONO_GRANT_P = 0.5;         // ケンジのオノマトペ感想で影響を受ける確率

// 論文 → モチーフの対応（資料室の3本と、その会話の topicId から）
const PAPER_LABELS = {
  notice: '見落とすこと', // 変化検出の論文 → 新作に気づかない会話
  dream: '夢のこと',      // 夢と記憶・創造性の論文 → 夢を語る会話
  ono: '音の言葉',        // オノマトペの論文 → ケンジの音中心の感想
};

// SQLite の 'YYYY-MM-DD HH:MM:SS'（UTC）と Supabase の ISO 文字列の両方を読む
function parseTs(s) {
  if (!s) return null;
  let t = String(s);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(t)) t = t.replace(' ', 'T') + 'Z';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

// ニュースの項目 → モチーフのラベル。
// 記事は、タイトルと提案文からテーマらしい言葉が拾えればそれを使い、
// 拾えなければ「AIと作品のこと」にする。
function labelForNewsItem(item) {
  if (!item) return 'AIと作品のこと';
  const cat = String(item.category || '');
  if (cat.includes('展覧会') || cat.includes('イベント')) return '描くこと・線のこと';
  if (cat.includes('公募') || cat.includes('機会')) return '作品を出すこと';
  if (cat.includes('記事')) {
    const text = `${item.title || ''} ${item.note || ''}`;
    if (text.includes('夢')) return '夢のこと';
    if (text.includes('音楽') || text.includes('音の')) return '音のこと';
    if (text.includes('写真')) return '写真のこと';
    if (text.includes('映画') || text.includes('アニメ') || text.includes('映像')) return '映像のこと';
    if (text.includes('本') || text.includes('読')) return '読むこと';
    return 'AIと作品のこと';
  }
  return 'AIと作品のこと';
}

// 文章の中で使う短い形。「描くこと・線のこと」→「線のこと」。
function shortLabel(label) {
  const parts = String(label || '').split('・').map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(label || '');
}

// 名簿の小さなメモ。「最近、線のことを考えている」の形。
function noteFor(label) {
  return `最近、${shortLabel(label)}を考えている`;
}

// 現在の影響を住人ID → { kind, label, short, since, strength } の Map で返す。
// 住人ごとの最新行だけを見て、減衰しきったものは含めない。
async function getInfluenceMap(nowMs = Date.now()) {
  const map = new Map();
  let rows = [];
  try { rows = await store.listInfluences(); } catch { rows = []; }
  const latest = new Map();
  for (const r of rows) latest.set(r.resident_id, r); // 後勝ち＝最新行
  for (const [id, r] of latest) {
    const since = parseTs(r.visited_at);
    if (since === null) continue;
    const age = Math.max(0, nowMs - since);
    const strength = 1 - age / DECAY_MS;
    if (strength <= 0) continue;
    map.set(id, { kind: r.kind, label: r.label, short: shortLabel(r.label), since: r.visited_at, strength });
  }
  return map;
}

// 影響を1件与える（新しい行を足す＝現在の影響を置き換える）。
// すでに影響を受けている人の置き換えは上限に数えず、初めての人が
// 上限（MAX_ACTIVE）に達していたら与えない。付与できたら true。
async function grantInfluence(residentId, kind, label, nowMs = Date.now()) {
  if (!residentId || !label) return false;
  const map = await getInfluenceMap(nowMs);
  if (!map.has(residentId) && map.size >= MAX_ACTIVE) return false;
  await store.insertInfluence({ resident_id: residentId, kind, label });
  return true;
}

// 会話が保存されたあとに呼ぶ。その会話が「読む」体験だったら、
// 参加した住人に影響を与える。
// - ニュース会話（topicId 'news:{idx}'）: 参加者全員が、その項目の
//   モチーフの影響を確率で受ける。
// - 変化の見落とし（topicId 'notice'）: 気づかなかった当事者（stance
//   'notice' の発言者）が「見落とすこと」の影響を受ける。
// - 夢（topicId 'dream'）: 夢を語った当事者（stance 'dream'）が
//   「夢のこと」の影響を受ける。
// 戻り値は、実際に与えた人数（検証用）。
async function grantFromConversation(lines, ctx, residents, rnd = Math.random) {
  if (!lines || !lines.length) return 0;
  const topicId = lines.topicId || null;
  if (!topicId) return 0;
  const byName = new Map((residents || []).map((r) => [r.name, r]));
  let granted = 0;
  const grantTo = async (name, kind, label, p) => {
    const r = byName.get(name);
    if (!r) return;
    if (rnd() >= p) return;
    if (await grantInfluence(r.id, kind, label)) granted += 1;
  };
  if (topicId.startsWith('news:')) {
    const idx = Number(topicId.slice('news:'.length));
    const items = (ctx && ctx.news && ctx.news.items) || [];
    const item = items[idx];
    if (!item) return 0;
    const label = labelForNewsItem(item);
    const speakers = [...new Set(lines.map((l) => l && l.name).filter(Boolean))];
    for (const name of speakers) await grantTo(name, 'news', label, NEWS_GRANT_P);
    return granted;
  }
  if (topicId === 'book') {
    // 作者の一冊の話をした住人は、本の主題のモチーフ（data/book.json の
    // motif）の影響を受ける。ラベルは本の主題から取った一般的な言葉だけ。
    const motif = ctx && ctx.book && ctx.book.motif;
    if (!motif) return 0;
    const speakers = [...new Set(lines.map((l) => l && l.name).filter(Boolean))];
    for (const name of speakers) await grantTo(name, 'book', motif, BOOK_GRANT_P);
    return granted;
  }
  if (topicId === 'film') {
    // 作者の最近の一本（映画）の話をした住人は、映画の主題のモチーフ
    // （data/film.json の motif）の影響を受ける。ラベルは映画の主題から
    // 取った一般的な言葉だけ。
    const motif = ctx && ctx.film && ctx.film.motif;
    if (!motif) return 0;
    const speakers = [...new Set(lines.map((l) => l && l.name).filter(Boolean))];
    for (const name of speakers) await grantTo(name, 'film', motif, FILM_GRANT_P);
    return granted;
  }
  if (topicId === 'notice' || topicId === 'dream') {
    const stance = topicId; // 'notice' / 'dream' の発言者が当事者
    const speaker = lines.find((l) => l && l.stance === stance);
    if (speaker) await grantTo(speaker.name, 'paper', PAPER_LABELS[topicId], PAPER_GRANT_P);
    return granted;
  }
  return 0;
}

// オノマトペの論文の影響: ケンジの感想が音中心になったときに受ける。
// audience.js の ONO_COMMENT_WORDS と同じ語で判定する（重複は既存の流儀）。
const ONO_WORDS = ['ふわふわ', 'ぴかぴか', 'どきどき', 'しーん', 'ころころ', 'きらきら', 'わくわく', 'ふにゃふにゃ', 'ぽかーん', 'じーっ', 'くるくる', 'にこにこ', 'すーっ', 'ぽつぽつ', 'ゆらゆら'];
function isOnoComment(resident, body) {
  if (!resident || resident.name !== 'ケンジ' || !body) return false;
  return ONO_WORDS.some((w) => String(body).includes(w));
}
async function maybeGrantOno(resident, body, rnd = Math.random) {
  if (!isOnoComment(resident, body)) return false;
  if (rnd() >= ONO_GRANT_P) return false;
  return grantInfluence(resident.id, 'paper', PAPER_LABELS.ono);
}

module.exports = {
  DECAY_MS, MAX_ACTIVE,
  PAPER_LABELS,
  labelForNewsItem, shortLabel, noteFor,
  getInfluenceMap, grantInfluence, grantFromConversation,
  isOnoComment, maybeGrantOno,
};
