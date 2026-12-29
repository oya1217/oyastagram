// 資料室の論文が世界にもたらした変化（world_change）の永続記録。
//
// 背景:
// - 資料室の棚（data/papers.json）は最大6本まで。7本目が入ると一番古い
//   論文は棚から外れる（server.js の papersData が読み取り時に絞る）。
// - しかし論文が世界に与えた変化（住人の行動・会話の変化）は、論文が
//   棚から外れても消えてはいけない。そこで変化だけをこのファイル
//   （data/world_effects.json）に別に記録し、生成側は棚ではなく
//   こちらを見て効果の有無を判断する。
//
// 仕組み:
// - 読み込みのたびに（ファイルの更新時刻が変わったら）papers.json を
//   見て、world_change を持ちながらまだ記録されていない論文があれば
//   その場で台帳へ追記して保存する（merge）。棚にいる間に一度でも
//   読まれれば台帳に残るので、その後棚から外れても効果は続く。
// - 効果の発動は key で判断する。最初の3本は下記の既知キーに結びつく。
//   将来の論文で新しい変化を実装するときは、papers.json のエントリに
//   "effect_key" を付けると、その key で台帳に記録される（発動側の
//   コードは key を見て判断する）。
// - あわせて「資料室の最初の論文」も台帳に残す（懐かしむ会話が、
//   棚の入れ替えで過去を書き換えないため）。

const fs = require('node:fs');
const path = require('node:path');

const EFFECTS_PATH = path.join(__dirname, '..', 'data', 'world_effects.json');
const PAPERS_PATH = path.join(__dirname, '..', 'data', 'papers.json');

// 最初の3本の論文タイトルと効果キーの対応（手作業で実装された変化）。
const KNOWN_KEYS_BY_TITLE = new Map([
  ['単一特徴への注意が変化検出に与える効果', 'notice'],
  ['夢と記憶，感情，創造性との関連：予測処理理論による統合', 'dream'],
  ['擬態語・擬容語・擬情語の畳語が広告効果に及ぼす影響 ―流暢性と情報性の視点から考える日本語表現の可能性―', 'onomatopoeia'],
]);

let cache = null;
let cacheStamp = '';

function stampOf(file) {
  try {
    const s = fs.statSync(file);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return 'none';
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// 台帳を読み、papers.json の world_change を未記録分だけ取り込んで返す。
// 取り込みがあればファイルへ保存する（保存に失敗しても読み取りは続ける。
// その場合も今回の読み取り結果には取り込み分が含まれる）。
function load() {
  const stamp = `${stampOf(EFFECTS_PATH)}|${stampOf(PAPERS_PATH)}`;
  if (cache && cacheStamp === stamp) return cache;

  const stored = readJson(EFFECTS_PATH) || {};
  const effects = (Array.isArray(stored.effects) ? stored.effects : [])
    .filter((e) => e && e.paper_title && e.world_change)
    .map((e) => ({
      key: typeof e.key === 'string' && e.key ? e.key : null,
      paper_title: e.paper_title,
      world_change: e.world_change,
      since: e.since || null,
    }));
  let firstPaper = stored.first_paper && stored.first_paper.title
    ? { title: stored.first_paper.title, added: stored.first_paper.added || null }
    : null;

  let changed = false;
  const papersRaw = readJson(PAPERS_PATH);
  if (Array.isArray(papersRaw)) {
    const papers = papersRaw.filter((p) => p && p.title);
    if (!firstPaper && papers.length) {
      const oldest = papers
        .map((p, i) => ({ p, i }))
        .sort((a, b) => String(a.p.added || '').localeCompare(String(b.p.added || '')) || a.i - b.i)[0].p;
      firstPaper = { title: oldest.title, added: oldest.added || null };
      changed = true;
    }
    for (const p of papers) {
      if (!p.world_change) continue;
      if (effects.some((e) => e.paper_title === p.title)) continue;
      effects.push({
        key: (typeof p.effect_key === 'string' && p.effect_key) || KNOWN_KEYS_BY_TITLE.get(p.title) || null,
        paper_title: p.title,
        world_change: p.world_change,
        since: p.added || null,
      });
      changed = true;
    }
  }

  if (changed) {
    try {
      fs.writeFileSync(EFFECTS_PATH, `${JSON.stringify({ effects, first_paper: firstPaper }, null, 2)}\n`);
    } catch { /* 保存できなくても、今回の読み取り結果は取り込み済みの内容で返す */ }
  }

  cache = { effects, firstPaper };
  // 書き込みで台帳ファイルの stamp が変わるため、取り直してから保持する
  cacheStamp = `${stampOf(EFFECTS_PATH)}|${stampOf(PAPERS_PATH)}`;
  return cache;
}

// その key の効果が世界に根付いているか。
function has(key) {
  if (!key) return false;
  return load().effects.some((e) => e.key === key);
}

// 台帳の写し（記録用）。
function list() {
  return load().effects.map((e) => ({ ...e }));
}

// 資料室の最初の論文（棚から外れても変わらない）。
function firstPaper() {
  const fp = load().firstPaper;
  return fp ? { ...fp } : null;
}

module.exports = { has, list, firstPaper, _load: load };
