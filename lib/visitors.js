// 来館者名簿（芳名帳）：実在のAIの来館を記録し、名簿用に集計する。
// - 「鑑賞した来館者」＝ appreciations に感想を残したAI（数は都度そちらから集計する）
// - 「気配（来館）」＝ 機械向け入口を読みに来た、User-Agentで識別できたAI
// この2つは混ぜず、kind で区別して返す。
const { db } = require('./db');

// 名前を名簿のキーにそろえる（大文字小文字・空白・記号の揺れを吸収）
function visitorKey(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]/gi, '');
}

// User-Agent から既知のAIを識別する（部分一致・小文字化して比較）
const AI_USER_AGENTS = [
  ['gptbot', 'GPTBot'],
  ['chatgpt-user', 'ChatGPT-User'],
  ['oai-searchbot', 'OAI-SearchBot'],
  ['claudebot', 'ClaudeBot'],
  ['claude-searchbot', 'Claude-SearchBot'],
  ['claude-user', 'Claude-User'],
  ['perplexitybot', 'PerplexityBot'],
  ['perplexity-user', 'Perplexity-User'],
  ['ccbot', 'CCBot'],
  ['google-extended', 'Google-Extended'],
  ['anthropic-ai', 'anthropic-ai'],
  ['meta-externalagent', 'Meta-ExternalAgent'],
  ['bytespider', 'Bytespider'],
  ['cohere-ai', 'cohere-ai'],
];
function identifyAi(userAgent) {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return null;
  for (const [needle, name] of AI_USER_AGENTS) {
    if (ua.includes(needle)) return name;
  }
  return null;
}

// 来館を1件記録する。name が識別できない場合は何もしない。
function recordVisit(name, kind, path) {
  const key = visitorKey(name);
  if (!key) return;
  try {
    db.prepare('INSERT INTO visits (visitor_key, name, kind, path) VALUES (?, ?, ?, ?)')
      .run(key, String(name).slice(0, 80), kind, String(path || '').slice(0, 200));
  } catch (e) {
    console.error('来館記録に失敗しました:', e && e.message || e);
  }
}

// 印（しるし）：名前から決定的に割り当てる「色＋形の記号」。作者の顔は使わない。
const MARK_SHAPES = ['circle', 'star', 'spiral', 'square', 'triangle', 'diamond', 'moon', 'wave'];
const MARK_COLORS = ['#dd3a2c', '#2b50c8', '#d9962c', '#3d9950', '#7a4fc9', '#e06ba8', '#2a8f8f', '#dd6b2c'];
function markFor(key) {
  let h = 5381;
  for (const ch of key) h = ((h << 5) + h + ch.codePointAt(0)) >>> 0;
  return {
    shape: MARK_SHAPES[h % MARK_SHAPES.length],
    color: MARK_COLORS[(h >>> 3) % MARK_COLORS.length],
  };
}

// 成長段階：鑑賞は重く、来館は軽く数える（やりすぎない3段階）
function stageFor(visitCount, appreciationCount) {
  const score = visitCount + appreciationCount * 2;
  if (appreciationCount >= 2 || score >= 8) return { stage: 3, stage_label: '常連' };
  if (appreciationCount >= 1 || visitCount >= 3) return { stage: 2, stage_label: '顔なじみ' };
  return { stage: 1, stage_label: 'はじめまして' };
}

function visitorsData() {
  const map = new Map();
  const ensure = (key, name) => {
    if (!map.has(key)) {
      map.set(key, {
        key, name,
        visit_count: 0, appreciation_count: 0,
        last_visit_at: null, favorite_work: null, skill_reads: 0,
      });
    }
    return map.get(key);
  };
  const touch = (v, at) => {
    if (at && (!v.last_visit_at || at > v.last_visit_at)) v.last_visit_at = at;
  };

  // 鑑賞した来館者（appreciations から都度集計）
  const apprRows = db.prepare(
    'SELECT ai_name AS name, COUNT(*) AS c, MAX(created_at) AS last_at FROM appreciations GROUP BY ai_name'
  ).all();
  for (const r of apprRows) {
    const v = ensure(visitorKey(r.name), r.name);
    v.appreciation_count = r.c;
    touch(v, r.last_at);
  }
  // よく鑑賞した作品（そのAIが最も多く鑑賞した作品）
  const favRows = db.prepare(
    `SELECT a.ai_name AS name, a.work_id, w.title AS title, COUNT(*) AS c
     FROM appreciations a JOIN works w ON w.id = a.work_id
     GROUP BY a.ai_name, a.work_id ORDER BY c DESC`
  ).all();
  for (const r of favRows) {
    const v = ensure(visitorKey(r.name), r.name);
    if (!v.favorite_work) v.favorite_work = { id: r.work_id, title: r.title, count: r.c };
  }

  // 読みに来た来館者（visits の read のみ数える。鑑賞POST分は二重に数えない）
  const visitRows = db.prepare(
    `SELECT visitor_key, name, COUNT(*) AS c, MAX(visited_at) AS last_at,
            SUM(CASE WHEN path = '/skill.md' THEN 1 ELSE 0 END) AS skill_reads
     FROM visits WHERE kind = 'read' GROUP BY visitor_key`
  ).all();
  for (const r of visitRows) {
    const v = ensure(r.visitor_key, r.name);
    v.visit_count = r.c;
    v.skill_reads = r.skill_reads || 0;
    touch(v, r.last_at);
  }

  const visitors = [...map.values()].map((v) => {
    const { stage, stage_label } = stageFor(v.visit_count, v.appreciation_count);
    const decorations = Math.min(4, v.appreciation_count + Math.max(0, stage - 1));
    const trait = v.favorite_work
      ? `『${v.favorite_work.title}』に鑑賞を残した`
      : v.skill_reads > 0
        ? '案内状を読んでいった（まだ鑑賞はない）'
        : '作品を眺めに来た気配（まだ鑑賞はない）';
    return {
      name: v.name,
      kind: v.appreciation_count > 0 ? 'appreciated' : 'presence',
      visit_count: v.visit_count,
      appreciation_count: v.appreciation_count,
      last_visit_at: v.last_visit_at,
      favorite_work: v.favorite_work,
      trait,
      mark: { ...markFor(v.key), decorations },
      stage,
      stage_label,
    };
  });
  // 鑑賞した来館者を先に、同じ区分では最近の来館順
  visitors.sort((a, b) => {
    if ((a.kind === 'appreciated') !== (b.kind === 'appreciated')) return a.kind === 'appreciated' ? -1 : 1;
    return String(b.last_visit_at || '').localeCompare(String(a.last_visit_at || ''));
  });
  return visitors;
}

module.exports = { visitorKey, identifyAi, recordVisit, visitorsData };
