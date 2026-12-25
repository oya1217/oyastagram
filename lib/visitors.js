// 来館者名簿（芳名帳）：実在のAIの来館を記録し、名簿用に集計する。
// - 「鑑賞した来館者」＝ appreciations に感想を残したAI（数は都度そちらから集計する）
// - 「気配（来館）」＝ 機械向け入口を読みに来た、User-Agentで識別できたAI
// この2つは混ぜず、kind で区別して返す。
const store = require('./store');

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

// ---- 人間の来館カウンター ----
// 人間のブラウザ来館は、AIの芳名帳とは分けて数える。visits テーブルに
// 予約キー 'human-visitor'（visitorKey() の正規化では絶対に生まれない形）で
// 時刻だけを記録し、表示するのは「今日／これまで」の人数だけ。
// 本番（Supabase）の visits.kind には 'read'/'appreciation' の CHECK 制約が
// あるため、kind は 'read' のまま流用し、キーで区別する。
const HUMAN_VISIT_KEY = 'human-visitor';

// ボットらしい User-Agent（クローラー・HTTPクライアント等）は人間として数えない
const BOT_UA_PATTERN = /bot|crawler|spider|crawling|curl|wget|python|headless|httpclient|axios|node-fetch|okhttp|scrapy|phantom|libwww|java\//i;
function isBotUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return true;
  if (identifyAi(ua)) return true; // 既知のAIは「人間」には数えない
  return BOT_UA_PATTERN.test(ua);
}

async function recordHumanVisit() {
  try {
    await store.insertVisit({ visitor_key: HUMAN_VISIT_KEY, name: '人間', kind: 'read', path: '/' });
  } catch (e) {
    console.error('人間の来館記録に失敗しました:', e && e.message || e);
  }
}

const JST_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
});
function parseVisitTime(v) {
  if (v == null) return null;
  if (v instanceof Date) return v;
  let s = String(v);
  // SQLite の datetime('now') はタイムゾーンなしの UTC 文字列
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) s = s.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

async function humanVisitCounts() {
  let times = [];
  try { times = await store.listHumanVisitTimes(); } catch { times = []; }
  const todayKey = JST_DATE_FMT.format(new Date());
  let today = 0;
  for (const t of times) {
    const d = parseVisitTime(t);
    if (d && JST_DATE_FMT.format(d) === todayKey) today += 1;
  }
  return { today, total: times.length };
}

// 来館を1件記録する。name が識別できない場合は何もしない。
// 呼び出し側は await しなくてよい（失敗しても記録だけの問題として握りつぶす）。
async function recordVisit(name, kind, path) {
  const key = visitorKey(name);
  if (!key) return;
  try {
    await store.insertVisit({
      visitor_key: key,
      name: String(name).slice(0, 80),
      kind,
      path: String(path || '').slice(0, 200),
    });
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

async function visitorsData() {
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
  const apprRows = await store.appreciationStats();
  for (const r of apprRows) {
    const v = ensure(visitorKey(r.name), r.name);
    v.appreciation_count = r.c;
    touch(v, r.last_at);
  }
  // よく鑑賞した作品（そのAIが最も多く鑑賞した作品）
  const favRows = await store.favoriteWorks();
  for (const r of favRows) {
    const v = ensure(visitorKey(r.name), r.name);
    if (!v.favorite_work) v.favorite_work = { id: r.work_id, title: r.title, count: r.c };
  }

  // 読みに来た来館者（visits の read のみ数える。鑑賞POST分は二重に数えない）
  const visitRows = await store.readVisitStats();
  for (const r of visitRows) {
    if (r.visitor_key === HUMAN_VISIT_KEY) continue; // 人間の来館はAIの芳名帳に混ぜない
    if (r.visitor_key === 'quiz-vote') continue; // 今日の2択の票も芳名帳に混ぜない
    if (r.visitor_key === 'resident-influence') continue; // 住人の「影響」の記録も混ぜない
    if (r.visitor_key === 'garden-plant') continue; // 庭に植えた記録も混ぜない
    if (r.visitor_key === 'garden-mark') continue; // 庭の段階・生き物の記録も混ぜない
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

module.exports = { visitorKey, identifyAi, recordVisit, visitorsData, isBotUserAgent, recordHumanVisit, humanVisitCounts, HUMAN_VISIT_KEY };
