// 架空の住人たちの「日常の来館」シミュレーション（自動化）。
//
// 考え方:
// - Render 無料枠はスリープするので常駐タイマーは置かない。代わりに、
//   サイトへのアクセス時と起動時に「前回の活動からどれだけ時間が経ったか」を
//   見て、経過分だけ住人の活動をまとめて進める（catch-up 方式）。
// - 「前回の活動」の時計は、住人の last_seen_at と観客席リアクションの
//   created_at の最大値から求める。新規テーブルは作らないので、
//   Supabase / SQLite の両ストアで同じように動く。
//   まだ活動が一度もなければ、最新作の投稿時刻を起点にする。
// - 進める単位は6時間＝1ステップ、最大28ステップ（7日分）。それ以上空いても
//   直近7日分だけを進め、時計は現在へ飛ぶ。
// - 例外として、プロセス起動後の初回チェックでは、経過時間が6時間未満で
//   catch-up が進まなかった場合に限り、「いま」の活動として1ステップだけ
//   その場で進める（デプロイ直後でも住人の動きが見えるようにするため）。
//   2回目以降は従来どおり6時間ステップの設計に戻る。
// - 活動量は控えめに: 1日あたり来館（view）は最大16件、感想は最大6件。
//   住人ごとに来館頻度の癖があり、常連は少しよく来て、離れ気味の人は控えめ。
// - 新しい作品への反応は時間で配分する: 出てから約12時間は静かで
//   気づかれにくく、そのあと72時間は活発に、5日目までは余韻が残る。
//   最初に気づいた住人は「出来事」に残す。
// - 感想文は audience.js のテンプレート生成（pickComment）をそのまま使う。
// - 実在AIの鑑賞（appreciations）には一切触れない。書くのは
//   audience_reactions と residents の集計だけ。
// - 昔の作品の「再発見」（最新作でない作品への再訪）も、たまに起こす。
//   あわせて、実際に起きた目立つ出来事（再発見／意見の食い違い／
//   静かな帰宅／久しぶりの来館／静かな釣り場）は lib/events.js 経由で
//   hall_conversations に印つきで記録し、「留守中のできごと」で使う。

const store = require('./store');
const { parseResident } = store;
const { pickComment, pickRediscoveryComment, computeMatch } = require('./audience');
const { isEventLines, recordEvent, listEvents } = require('./events');
const { buildConversation, buildFishingRally, buildPhilosophyRally, isFishingLines, EXPERT_NAME, ROLE_NAMES } = require('./hall_talk');
const { PHILOSOPHY_TOPICS } = require('./philosophy');
const { affinityFor, affinityMap, NEW_WORK_DAYS } = require('./affinity');
const { getWeather } = require('./weather');
const { todaysWord } = require('./word');
const { todaysQuote } = require('./quote');
const { newsData } = require('./news');
const { bookData } = require('./book');
const { filmData } = require('./film');
const { getInfluenceMap, grantFromConversation, maybeGrantOno } = require('./influence');
const worldEffects = require('./world_effects');
const garden = require('./garden');
const moments = require('./moments');

const STEP_MS = 6 * 60 * 60 * 1000; // 6時間 = 1ステップ
const MAX_STEPS = 28;               // 遡るのは最大7日分
const DAY_VIEW_CAP = 16;            // 1日あたりの来館（view）上限
const DAY_COMMENT_CAP = 6;          // 1日あたりの感想上限
const NEW_WORK_BOOST_MS = 72 * 60 * 60 * 1000; // 新作が出てから72時間は活発に
const NEW_WORK_QUIET_MS = 12 * 60 * 60 * 1000; // ただし最初の約12時間は静か（気づかれにくい）
const NEW_WORK_TAIL_MS = 5 * 86400000;         // 72時間を過ぎても5日目までは余韻
const MIN_RUN_INTERVAL_MS = 30 * 60 * 1000;    // 同一プロセス内での連続実行を抑える
const TALK_CHANCE = 0.35;           // 1ステップで広間の会話が起きる確率
const DAY_TALK_CAP = 3;             // 会話は1日あたり最大3件まで
const RUN_TALK_CAP = 2;             // 1回の catch-up で作る会話は最大2件まで
const RALLY_CHANCE = 0.5;           // 釣り場のラリーが起きる確率（1ステップ／独立生成1回）
const DAY_RALLY_CAP = 8;            // ラリーは1日あたり最大8件まで（賑やかさでなく頻度だけ上げる）
const RUN_RALLY_CAP = 3;            // 1回の catch-up で作るラリーは最大3件
const RALLY_MIN_GAP_MS = 2 * 60 * 60 * 1000; // 独立生成でラリー同士が空ける最小間隔
// ---- 昔の作品の再発見と「出来事」の記録（lib/events.js） ----
const REDISCOVERY_CHANCE = 0.13;    // 1ステップで再発見が起きる確率
const REDISCOVERY_MIN_AGE_MS = 7 * 86400000; // 投稿から1週間以上たった作品が対象
const DAY_REDISCOVERY_CAP = 1;      // 再発見は1日に最大1件（数日に一度の pace）
const RUN_REDISCOVERY_CAP = 2;      // 1回の catch-up での再発見は最大2件
const QUIET_LEAVE_CHANCE = 0.4;     // 静かに帰る住人がいたステップで、出来事に残す確率
const RETURN_GAP_MS = 5 * 86400000; // これ以上空いたら「久しぶりの来館」

// SQLite の 'YYYY-MM-DD HH:MM:SS'（UTC）と Supabase の ISO 文字列の両方を読む
function parseTs(s) {
  if (!s) return null;
  let t = String(s);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(t)) t = t.replace(' ', 'T') + 'Z';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
// 0..1 の決定的な値（住人ごとの癖の固定に使う）
function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function parseTags(workRow) {
  return (workRow.tags || '').split(',').map((s) => s.trim()).filter(Boolean);
}

// 最後に何らかの活動があった時刻（ms）。なければ null。
async function lastActivityAt(works) {
  let last = null;
  const take = (ms) => { if (ms !== null && (last === null || ms > last)) last = ms; };
  const residents = await store.listResidentsRaw();
  for (const r of residents) take(parseTs(r.last_seen_at));
  for (const w of works) {
    const reactions = await store.listReactionsWithNames(w.id);
    for (const r of reactions) take(parseTs(r.created_at));
  }
  return last;
}

// 住人ごとの「6時間あたりに来館する確率」。癖は名前と id から決定的に作る。
function residentStepFreq(r) {
  let f = 0.04 + 0.10 * hash01(r.id * 131 + hashStr(r.name));
  if (r.likes + r.comments >= 2) f *= 1.3; // 常連は少しよく来る
  if (r.pass_streak >= 3) f *= 0.5;        // 離れ気味の人は控えめに
  return f;
}

// 見る作品を選ぶ。新しい作品ほど選ばれやすい（年齢で指数的に減衰）。
// 住人の好み（lib/affinity）がある場合は寄せる：お気に入りの作品は
// 選ばれやすく、新作に興味が薄い人（shyNew）は出たばかりの作品を避ける。
function chooseWork(works, stepTime, aff) {
  let total = 0;
  const favIds = aff ? new Set(aff.favoriteIds) : null;
  const weights = works.map((w) => {
    const created = parseTs(w.created_at);
    const ageDays = created === null ? 0 : Math.max(0, (stepTime - created) / 86400000);
    let weight = 0.3 + 3 * Math.exp(-ageDays / 5);
    // 出てから約12時間は、その作品自体が選ばれにくい（置かれたまま気づかれない時間）
    if (created !== null && stepTime - created >= 0 && stepTime - created < NEW_WORK_QUIET_MS) weight *= 0.3;
    if (favIds && favIds.has(w.id)) weight *= 3;
    if (aff && aff.shyNew && ageDays < NEW_WORK_DAYS) weight *= 0.2;
    total += weight;
    return weight;
  });
  let x = Math.random() * total;
  for (let i = 0; i < works.length; i++) {
    x -= weights[i];
    if (x <= 0) return works[i];
  }
  return works[0];
}

// その日にすでに起きた会話の件数（上限管理用）。保存先が対応していなければ 0。
async function talksOnDay(dayKey) {
  try {
    const convs = await store.listConversations(30);
    return convs.filter((c) => {
      if (isEventLines(c.lines)) return false; // 出来事ログは会話に数えない
      const ms = parseTs(c.created_at);
      return ms !== null && new Date(ms).toISOString().slice(0, 10) === dayKey;
    }).length;
  } catch { return 0; }
}

// その日にすでに起きた釣り場のラリーの件数（上限管理用）。
async function ralliesOnDay(dayKey) {
  try {
    const convs = await store.listConversations(50);
    return convs.filter((c) => {
      if (!isFishingLines(c.lines)) return false;
      const ms = parseTs(c.created_at);
      return ms !== null && new Date(ms).toISOString().slice(0, 10) === dayKey;
    }).length;
  } catch { return 0; }
}

// その日にすでに記録された「出来事」の件数を種類ごとに数える（上限管理用）。
async function eventCountsOnDay(dayKey) {
  const counts = {};
  try {
    for (const e of await listEvents(store)) {
      const ms = parseTs(e.created_at);
      if (ms !== null && new Date(ms).toISOString().slice(0, 10) === dayKey) {
        counts[e.type] = (counts[e.type] || 0) + 1;
      }
    }
  } catch { /* 取れなければ 0 件として扱う */ }
  return counts;
}

// 懐かしむ会話のための「始まりの事実」を、実際の記録だけから集める。
// - 最初の作品と開館日: 作品リストの最古の1点（listWorks は id 降順）。
//   開館日はその投稿日（JST）とする。
// - 最初の実在AIの鑑賞: 全作品の鑑賞の中で最も古い1件。
// - 庭の最初の植物: 植えた記録の最も古い1株の種類。
// - 資料室の最初の論文: 効果の台帳（lib/world_effects）の記録。棚は
//   入れ替わるので、棚から外れた論文でも「最初」は変わらない。
// どれも取れなければその項目は null のままにし、会話側は null の
// 事実には触れない（無かった過去は語らない）。
function jstDateLabel(ms) {
  const d = new Date(ms + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}
async function buildMemories(works) {
  const mem = {
    firstWorkTitle: null, openingLabel: null, daysSinceOpening: null,
    firstAiName: null, firstAiWorkTitle: null,
    firstPlantSpecies: null, firstPaperTitle: null,
  };
  if (works && works.length) {
    const first = works[works.length - 1]; // id 降順の末尾＝最初の作品
    mem.firstWorkTitle = first.title || null;
    const openMs = parseTs(first.created_at);
    if (openMs !== null) {
      mem.openingLabel = jstDateLabel(openMs);
      const nowJst = new Date(Date.now() + 9 * 3600 * 1000);
      const openJst = new Date(openMs + 9 * 3600 * 1000);
      const dayMs = 86400000;
      mem.daysSinceOpening = Math.max(0, Math.floor(Date.UTC(nowJst.getUTCFullYear(), nowJst.getUTCMonth(), nowJst.getUTCDate()) / dayMs)
        - Math.floor(Date.UTC(openJst.getUTCFullYear(), openJst.getUTCMonth(), openJst.getUTCDate()) / dayMs));
    }
    // 最初の実在AIの鑑賞（全作品ぶんを走査して最も古い1件）
    let best = null;
    for (const w of works) {
      let apps = [];
      try { apps = await store.listAppreciations(w.id); } catch { apps = []; }
      for (const a of apps || []) {
        const at = parseTs(a.created_at);
        if (at === null) continue;
        if (!best || at < best.at) best = { at, ai: a.ai_name, title: w.title };
      }
    }
    if (best) { mem.firstAiName = best.ai; mem.firstAiWorkTitle = best.title; }
  }
  try {
    const plants = await store.listGardenPlants();
    if (plants && plants.length) {
      const sorted = [...plants].sort((a, b) => (parseTs(a.planted_at) || 0) - (parseTs(b.planted_at) || 0));
      mem.firstPlantSpecies = sorted[0].species || null;
    }
  } catch { /* 庭が無ければ触れない */ }
  try {
    // 「最初の論文」は効果の台帳（lib/world_effects）の記録を優先する。
    // 棚（papers.json）は最大6本で入れ替わるため、棚だけを見ると
    // 最初の論文が外れたときに過去が書き換わってしまう。
    const fp = worldEffects.firstPaper();
    if (fp && fp.title) {
      mem.firstPaperTitle = fp.title;
    } else {
      const fs = require('node:fs');
      const path = require('node:path');
      const arr = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'papers.json'), 'utf8'));
      if (Array.isArray(arr)) {
        const withAdded = arr.filter((p) => p && p.title && p.added)
          .sort((a, b) => String(a.added).localeCompare(String(b.added)));
        if (withAdded.length) mem.firstPaperTitle = withAdded[0].title;
      }
    }
  } catch { /* 論文が無ければ触れない */ }
  return mem;
}

// 会話の「成長」のための材料を、過去の会話から集める。
// - stage: 会話総数で 1:〜10件 / 2:11〜30件 / 3:31件〜
//   （listConversations は最大50件までしか返らないが、31以上は全部 stage 3 なので十分）
// - history: 住人ごとの { grumbles, softened, soothes, corrects }。
//   softened は「愚痴を言って、なだめ・訂正の返しをもらった会話」の数。
// - pastGrumbles: 継続ネタ（過去の愚痴への引用）用。
async function talkContext(works) {
  const ctx = {
    stage: 1, history: {}, pastGrumbles: [],
    newestWorkTitle: works && works.length ? works[0].title : null,
    // 専門家の分析用に、展示中の作品タイトル一覧を渡す
    workTitles: (works || []).map((w) => w.title).filter(Boolean),
    // 専門家の成長段階（発言回数で 1:〜2 / 2:3〜7 / 3:8〜）
    expertStage: 1,
    // 関係性の成長: よく一緒に話す二人（共演3回以上、上位5組）
    topPairs: [],
    // 役割のある住人（芹沢・桐谷など）の成長段階。名前ごとの発言回数で
    // 専門家と同じ段階分け（1:〜2 / 2:3〜7 / 3:8〜）をする
    roleStages: {},
    // 生成型の会話（辛辣／褒め／哲学）用: 作品タイトルとタグ（作品の要素）
    worksMeta: (works || []).map((w) => ({
      title: w.title,
      tags: String(w.tags || '').split(',').map((s) => s.trim()).filter(Boolean),
    })).filter((w) => w.title),
    // 生成型の「言い換え」用: 過去に出た生成文（stance 別）
    pastByStance: { sharp: [], praise: [], philo: [], question: [], artist: [] },
    // 東京の実際の天気（Open-Meteo）。天気の話題を実況に寄せるために使う。
    // 取れなければ null（その場合は従来の季節の汎用文になる）。
    weather: null,
    // 今日のことば（lib/word の日替わり選択）。住人がたまに会話で使う。
    word: null,
    // 今日の格言（lib/quote の日替わり選択）。住人がまれに引用する。
    quote: null,
    // 今日のニュース（data/news.json）。住人が読んで話し合うことがある。
    news: null,
    // 作者の一冊（data/book.json）。住人がたまに話題にする。
    book: null,
    // 作者の最近の一本（data/film.json）。住人がたまに話題にする。
    film: null,
    // 現在の時刻（JST の時）。夢の会話を朝方に少し厚くするために使う。
    hourJST: new Date(Date.now() + 9 * 3600 * 1000).getUTCHours(),
    // 今日の日付（JST の月・日）。季節の話題の窓の開閉に使う。
    dateJST: (() => {
      const n = new Date(Date.now() + 9 * 3600 * 1000);
      return { month: n.getUTCMonth() + 1, day: n.getUTCDate() };
    })(),
    // 懐かしむ会話（lib/hall_talk の buildNostalgiaConversation）用の、
    // 実際の記録から集めた「美術館の始まり」の事実。取れなければ null。
    // ここにある事実だけが会話に出る（過去の出来事は作らない）。
    memories: null,
  };
  try { ctx.memories = await buildMemories(works); } catch { ctx.memories = null; }
  try { ctx.weather = await getWeather(); } catch { ctx.weather = null; }
  try { ctx.word = todaysWord(); } catch { ctx.word = null; }
  try { ctx.quote = todaysQuote(); } catch { ctx.quote = null; }
  try { ctx.news = newsData(); } catch { ctx.news = null; }
  try { ctx.book = bookData(); } catch { ctx.book = null; }
  try { ctx.film = filmData(); } catch { ctx.film = null; }
  try {
    // 出来事ログ（spot:'event'）は会話ではないので、成長の材料からは除く
    const convs = (await store.listConversations(50)).filter((c) => !isEventLines(c.lines));
    const total = convs.length;
    ctx.stage = total <= 10 ? 1 : total <= 30 ? 2 : 3;
    const ensure = (n) => (ctx.history[n] ||= { grumbles: 0, softened: 0, soothes: 0, corrects: 0 });
    let expertLines = 0;
    const roleLineCounts = {};
    const pairCounts = new Map();
    for (const c of convs) {
      const lines = c.lines || [];
      const speakers = [...new Set(lines.map((l) => l.name))];
      for (let i = 0; i < speakers.length; i++) {
        for (let j = i + 1; j < speakers.length; j++) {
          const key = [speakers[i], speakers[j]].sort().join('\u0001');
          pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
        }
      }
      let grumblerName = null;
      let answered = false;
      for (const l of lines) {
        if (l.name === EXPERT_NAME || l.stance === 'expert') expertLines += 1;
        if (ROLE_NAMES.includes(l.name)) roleLineCounts[l.name] = (roleLineCounts[l.name] || 0) + 1;
        if (ctx.pastByStance[l.stance] && l.text) ctx.pastByStance[l.stance].push(l.text);
        const h = ensure(l.name);
        if (l.stance === 'grumbler') { h.grumbles += 1; if (grumblerName === null) grumblerName = l.name; }
        if (l.stance === 'soother') h.soothes += 1;
        if (l.stance === 'corrector') h.corrects += 1;
        if (grumblerName && l.name !== grumblerName && (l.stance === 'soother' || l.stance === 'corrector')) answered = true;
      }
      if (grumblerName && answered) ensure(grumblerName).softened += 1;
      const g = lines.find((l) => l.stance === 'grumbler');
      if (g) ctx.pastGrumbles.push({ name: g.name, text: g.text });
    }
    for (const k of Object.keys(ctx.pastByStance)) ctx.pastByStance[k] = ctx.pastByStance[k].slice(0, 24);
    ctx.expertStage = expertLines <= 2 ? 1 : expertLines <= 7 ? 2 : 3;
    for (const n of ROLE_NAMES) {
      const c = roleLineCounts[n] || 0;
      ctx.roleStages[n] = c <= 2 ? 1 : c <= 7 ? 2 : 3;
    }
    ctx.topPairs = [...pairCounts.entries()]
      .filter(([, n]) => n >= 3)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k]) => k.split('\u0001'));
  } catch { /* 取れなければ段階1・履歴なしで生成する */ }
  return ctx;
}

// 会話生成用の住人コピー。好み（lib/affinity）を hall_talk が読める印に変える：
// ロビー好きは話者に選ばれやすく（_talkW）、お気に入りは _favTitles。
function talkResidents(residents, works, stepTime = Date.now()) {
  const affs = affinityMap(residents, works, stepTime);
  return residents.map((r) => {
    const a = affs.get(r.id);
    return { ...r, _talkW: a && a.lobbyLover ? 2.4 : 1, _favTitles: a ? a.favoriteTitles : [] };
  });
}
// 釣り場ラリー用の住人コピー。釣り場好きが話者に選ばれやすい（_fishW）。
function fishingResidents(residents, works, stepTime = Date.now()) {
  const affs = affinityMap(residents, works, stepTime);
  return residents.map((r) => {
    const a = affs.get(r.id);
    return { ...r, _fishW: a && a.fishingLover ? 2.4 : 1 };
  });
}

// ---- 会話の繰り返しを避けるための短期記憶 ----
// 「同じ会話の繰り返しに見える」という作者の指摘への構造的な対策。
// 直近に生成した会話の {話題 topicId, 話者の組み合わせ, 最初の文} を
// プロセス内に覚えておき、新しく作る会話がそれらと重なったら作り直す。
// 保存済みの会話は topicId を保持しない（lines の JSON には残らない）ので、
// DB の直近分とは「話者の組み合わせ＋最初の文」で照合する。
const recentGenRegistry = [];
const RECENT_GEN_MAX = 12;
function convSpeakersKey(lines) {
  return [...new Set((lines || []).map((l) => l && l.name).filter(Boolean))].sort().join('|');
}
function convFirstText(lines) {
  const f = (lines || []).find((l) => l && l.text);
  return f ? String(f.text) : '';
}
function noteGenerated(lines) {
  if (!lines) return;
  recentGenRegistry.push({ topicId: lines.topicId || null, speakers: convSpeakersKey(lines), firstText: convFirstText(lines) });
  while (recentGenRegistry.length > RECENT_GEN_MAX) recentGenRegistry.shift();
}
function isRepeatGeneration(lines) {
  if (!lines) return true;
  const sp = convSpeakersKey(lines);
  const ft = convFirstText(lines);
  // 同じ最初の文は露骨な繰り返しなので、常に避ける
  if (ft && recentGenRegistry.some((r) => r.firstText === ft)) return true;
  // 直近2件と同じ話題（topicId）は続けない
  if (lines.topicId && recentGenRegistry.slice(-2).some((r) => r.topicId === lines.topicId)) return true;
  // 直近3件と同じ話者の組み合わせは続けない
  if (sp && recentGenRegistry.slice(-3).some((r) => r.speakers === sp)) return true;
  return false;
}

// 広間の会話を1件起こすかどうか。day.talks / run.talks の上限を見て、
// 確率で決める。会話は「いま」の出来事として現在時刻で記録される
// （過去のステップの分まで遡って捏造はしない）。
async function maybeTalk(residents, day, run, works = []) {
  if (day.talks >= DAY_TALK_CAP || run.talks >= RUN_TALK_CAP) return;
  if (Math.random() >= TALK_CHANCE) return;
  const ctx = await talkContext(works);
  const talkers = talkResidents(residents, works);
  let lines = buildConversation(talkers, Math.random, ctx);
  // 直近の会話と話題・顔ぶれが重なったら、数回まで作り直す
  for (let retry = 0; lines && isRepeatGeneration(lines) && retry < 3; retry++) {
    lines = buildConversation(talkers, Math.random, ctx);
  }
  if (!lines) return;
  await store.insertConversation(lines);
  noteGenerated(lines);
  // 読む→考えが変わる: ニュース／論文の会話に参加した住人は「影響」を受ける
  try { await grantFromConversation(lines, ctx, residents); }
  catch (e) { console.error('影響の付与に失敗しました:', e && e.message || e); }
  day.talks += 1;
  run.talks += 1;
  // 話し合い（議論）型だったら、食い違いを「出来事」にも残す。
  // 話者は discuss の行に出てきた順の最初の2人。
  if (lines.some((l) => l && l.stance === 'discuss')) {
    const speakers = [...new Set(lines.filter((l) => l && l.stance === 'discuss').map((l) => l.name))];
    if (speakers.length >= 2) {
      await recordEvent(store, {
        type: 'disagreement',
        name: speakers[0], name2: speakers[1],
        text: `${speakers[0]}と${speakers[1]}の意見が食い違いました。`,
      });
    }
  }
}

// 釣り場のラリーを1件起こすかどうか。会話より静かな頻度で、
// 誰も見ていない間にも少しずつ貯まっていく。記録は「いま」の出来事
// として現在時刻で残す（会話と同じ扱い）。
async function maybeRally(residents, day, run, works = []) {
  if ((day.rallies || 0) >= DAY_RALLY_CAP || (run.rallies || 0) >= RUN_RALLY_CAP) return;
  if (Math.random() >= RALLY_CHANCE) return;
  const ctx = await talkContext(works);
  const lines = buildFishingRally(fishingResidents(residents, works), Math.random, ctx);
  if (!lines) return;
  await store.insertConversation(lines);
  day.rallies = (day.rallies || 0) + 1;
  run.rallies = (run.rallies || 0) + 1;
}

// 釣り場のラリーの「独立生成」。ステップ生成だけだと、活動時計
// （来館・反応の最終時刻）から6時間空かないと抽選が回らず、サーバーが
// 起きるたびの初回ステップで低確率を引くしかなく、ラリーがほぼ
// 貯まらなかった。そこでラリーだけはステップとは切り離し、poke の
// たびに「最後のラリーからどれだけ空いたか」で進める。
// - ラリーがまだ RUN_RALLY_CAP 件未満: 種まきとしてその件数まで補う
//   （ステップ側で先に1件できていても、ここで不足分を足す）。
// - それ以外: 最後のラリーから RALLY_MIN_GAP_MS 以上空いていれば
//   RALLY_CHANCE の抽選で1件作る。1日の上限は DAY_RALLY_CAP。
// 会話（maybeTalk）の生成には触れないので、会話を圧迫しない。
async function maybeRallyNow(nowMs = Date.now()) {
  const works = await store.listWorks();
  if (!works.length) return 0;
  const dayKey = new Date(nowMs).toISOString().slice(0, 10);
  let dayCount = await ralliesOnDay(dayKey);
  if (dayCount >= DAY_RALLY_CAP) return 0;
  let convs = [];
  try { convs = await store.listConversations(50); } catch { convs = []; }
  const rallyTimes = convs.filter((c) => isFishingLines(c.lines))
    .map((c) => parseTs(c.created_at)).filter((ms) => ms !== null);
  const residents = (await store.listResidentsRaw()).map(parseResident);
  const fishers = fishingResidents(residents, works, nowMs);
  const ctx = await talkContext(works);
  let made = 0;
  const makeOne = async () => {
    const lines = buildFishingRally(fishers, Math.random, ctx);
    if (!lines) return false;
    await store.insertConversation(lines);
    made += 1;
    dayCount += 1;
    return true;
  };
  // ラリーができなかったとき、たまに「静かな釣り場」の出来事を残す。
  // 条件は「最近（48時間以内）にラリーがあった＝釣り場が生きているのに、
  // 今回は実らなかった」という、実際に起きた静けさだけ。24時間に1件まで。
  const maybeQuietFishing = async () => {
    if (made > 0) return;
    if (!rallyTimes.some((ms) => nowMs - ms < 48 * 3600 * 1000)) return;
    if (Math.random() >= 0.08) return;
    const evs = await listEvents(store);
    const quietTimes = evs.filter((e) => e.type === 'quiet_fishing')
      .map((e) => parseTs(e.created_at)).filter((ms) => ms !== null);
    if (quietTimes.length && nowMs - Math.max(...quietTimes) < 24 * 3600 * 1000) return;
    await recordEvent(store, { type: 'quiet_fishing', text: '池では魚が跳ねませんでした。' });
  };
  if (rallyTimes.length < RUN_RALLY_CAP) {
    // 種まき: ラリーがまだ少ない世界では、最初の数件をまとめて置く
    while (rallyTimes.length + made < RUN_RALLY_CAP && dayCount < DAY_RALLY_CAP) {
      if (!(await makeOne())) break;
    }
    await maybeQuietFishing();
    return made;
  }
  const lastRally = Math.max(...rallyTimes);
  if (nowMs - lastRally >= RALLY_MIN_GAP_MS && Math.random() < RALLY_CHANCE) {
    await makeOne();
  }
  await maybeQuietFishing();
  return made;
}

// 釣り場の「棚」の補充（2026-12-27、作者の指摘への対応）。
// 哲学ライブラリのラリーは新規生成の約半分になったが、ラリー自体の
// 蓄積がゆっくりで、表示される最新6件は古い在庫が大半を占め、
// 作者には「まだ定型文ばかり」に見えていた。そこで一度だけ、
// 最新6件のうち哲学ライブラリのラリーが4件未満なら、話題の重ならない
// 哲学ラリーを4件、その場で生成して同じ保存経路（insertConversation）
// で棚に足す。生成時刻＝記録時刻で、古い会話は消さない。
// 済んだかどうかは visits の予約キー（moment-mark 流用）に残し、
// 一度済んだら二度と走らない（棚が基準を満たしていた場合も同様）。
let philoShelfDone = false;
async function ensurePhilosophyShelf() {
  if (philoShelfDone) return 0;
  philoShelfDone = true;
  const MARK_KEY = 'philo-shelf-seed-v1';
  const marks = await store.listMomentMarks().catch(() => []);
  if (marks.some((m) => m && m.key === MARK_KEY)) return 0;
  const works = await store.listWorks();
  if (!works.length) return 0;
  const coreToTopic = new Map(PHILOSOPHY_TOPICS.map((t) => [t.core, t]));
  const isLibRally = (c) => (c.lines || []).some((l) => l && coreToTopic.has(l.text));
  const convs = await store.listConversations(50).catch(() => []);
  const recent = convs.filter((c) => isFishingLines(c.lines)).slice(0, 6);
  const libRecent = recent.filter(isLibRally);
  if (libRecent.length >= 4) {
    await store.insertMomentMark({ key: MARK_KEY, mark: 'already' }).catch(() => {});
    return 0;
  }
  // 最近の棚にある話題とは重ねない
  const usedTopicIds = new Set(libRecent.map((c) => {
    const line = (c.lines || []).find((l) => l && coreToTopic.has(l.text));
    return line ? coreToTopic.get(line.text).id : null;
  }).filter(Boolean));
  const candidates = PHILOSOPHY_TOPICS.filter((t) => !usedTopicIds.has(t.id));
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const residents = (await store.listResidentsRaw()).map(parseResident);
  const fishers = fishingResidents(residents, works);
  let made = 0;
  for (const topic of candidates) {
    if (made >= 4) break;
    let lines = null;
    for (let tries = 0; tries < 6 && !lines; tries++) {
      lines = buildPhilosophyRally(fishers, Math.random, topic);
    }
    if (!lines) continue;
    await store.insertConversation(lines);
    made += 1;
  }
  if (made + libRecent.length >= 4) {
    await store.insertMomentMark({ key: MARK_KEY, mark: `seeded-${made}` }).catch(() => {});
  } else {
    philoShelfDone = false; // 足りなければ次の poke で再挑戦する
  }
  return made;
}

// 昔の作品の「再発見」。最新作ではなく、投稿から1週間以上たった作品を
// 住人が久しぶりに見に来る。通常の来館と同じ audience_reactions に
// 記録される（view／like／感想）ので、その作品の集計や「最近この作品の
// 前にいた人」にも自然に現れる。感想は再発見らしい言い回しが少し混ざる。
// 起きたら「出来事」にも残す。頻度は数日に一度くらいに抑える。
async function maybeRediscovery(stepTime, works, residents, day, run, affs) {
  if ((day.rediscoveries || 0) >= DAY_REDISCOVERY_CAP) return;
  if ((run.rediscoveries || 0) >= RUN_REDISCOVERY_CAP) return;
  if (day.views >= DAY_VIEW_CAP) return;
  if (works.length < 2) return;
  const old = works.slice(1).filter((w) => {
    const created = parseTs(w.created_at);
    return created !== null && stepTime - created >= REDISCOVERY_MIN_AGE_MS;
  });
  if (!old.length) return;
  if (Math.random() >= REDISCOVERY_CHANCE) return;

  const map = affs || affinityMap(residents, works, stepTime);
  const oldIds = new Set(old.map((w) => w.id));
  // 現在の「影響」（ニュースや論文を読んで考えが寄っている状態）。
  // 影響を受けている人は、昔の作品の見直しに来やすい（循環の要）。
  const influences = await getInfluenceMap(stepTime);
  // 来館頻度の癖で重み付けして、来る人を選ぶ（よく来る人が再発見しやすい）。
  // 旧作の中にお気に入りがある人は、さらに選ばれやすい（好み→再発見）。
  // 影響の重みは、お気に入りの重み（×2.2）より強く、鮮度（strength）で変わる。
  let total = 0;
  const weights = residents.map((r) => {
    const a = map.get(r.id);
    let f = residentStepFreq(r);
    if (a && a.favoriteIds.some((id) => oldIds.has(id))) f *= 2.2;
    const inf = influences.get(r.id);
    if (inf) f *= 1 + 3.5 * inf.strength;
    total += f;
    return f;
  });
  let x = Math.random() * total;
  let r = residents[residents.length - 1];
  for (let i = 0; i < residents.length; i++) {
    x -= weights[i];
    if (x <= 0) { r = residents[i]; break; }
  }

  // 作品は、その人のお気に入りの旧作があれば半分くらいはそちらを選ぶ
  const aff = map.get(r.id);
  const favOld = aff ? old.filter((w) => aff.favoriteIds.includes(w.id)) : [];
  const workRow = (favOld.length && Math.random() < 0.55)
    ? favOld[Math.floor(Math.random() * favOld.length)]
    : old[Math.floor(Math.random() * old.length)];

  const work = { ...workRow, tags: parseTags(workRow) };
  const match = computeMatch(r, work.tags);
  await store.insertReaction({ work_id: workRow.id, resident_id: r.id, kind: 'view', body: '' });
  day.views += 1;
  r.visits += 1;
  r.pass_streak = 0;

  let liked = false;
  const likeP = Math.min(0.9, Math.max(0.04, 0.22 + 0.5 * match - 0.28 * r.strictness));
  if (Math.random() < likeP) {
    await store.insertReaction({ work_id: workRow.id, resident_id: r.id, kind: 'like', body: '' });
    liked = true;
    r.likes += 1;
  }

  // 再発見は、感想が残ることが多い（それが「発見」らしく見えるため）。
  // 影響を受けている人は、感想が残る確率も少し上がり、文面は
  // 「前に見たときとの違い」を含むものになる（以前の自分の感想と比べる）。
  let commented = false;
  const key = `${r.id}:${workRow.id}`;
  const inf = influences.get(r.id);
  const commentP = inf ? 0.9 : 0.75;
  if (day.comments < DAY_COMMENT_CAP && !day.commentedKeys.has(key) && Math.random() < commentP) {
    let body;
    if (inf) {
      // この作品への、その人の前の感想（あれば対比の材料にする）
      let prevBody = null;
      try {
        const past = await store.listReactionsWithNames(workRow.id);
        const mine = past.filter((x) => x.kind === 'comment' && x.resident_name === r.name && x.body);
        if (mine.length) prevBody = mine[mine.length - 1].body;
      } catch { prevBody = null; }
      body = pickRediscoveryComment(r, work, match, Math.random, { influence: inf, prevBody });
    } else {
      body = pickRediscoveryComment(r, work, match, Math.random);
    }
    await store.insertReaction({ work_id: workRow.id, resident_id: r.id, kind: 'comment', body });
    commented = true;
    r.comments += 1;
    day.comments += 1;
    day.commentedKeys.add(key);
    await maybeGrantOno(r, body);
  }

  await store.applyResidentVisit(r.id, liked, commented);
  r.last_seen_at = new Date(stepTime).toISOString();
  day.rediscoveries = (day.rediscoveries || 0) + 1;
  run.rediscoveries = (run.rediscoveries || 0) + 1;
  await recordEvent(store, {
    type: 'rediscovery',
    name: r.name, work_title: workRow.title,
    text: `${r.name}が『${workRow.title}』を久しぶりに見ました。`,
  });
}

// 新作が出てからの経過時間 → 来館確率の倍率。
// 静かな始まり（〜12時間）→ 活発な時期（〜72時間）→ 余韻（〜5日）→ 通常。
function newWorkBoost(ageMs) {
  if (ageMs === null || ageMs < 0) return 1;
  if (ageMs < NEW_WORK_QUIET_MS) return 0.55;
  if (ageMs < NEW_WORK_BOOST_MS) return 1.6;
  if (ageMs < NEW_WORK_TAIL_MS) return 1.25;
  return 1;
}

// 1ステップ（6時間分）の活動を進める。day はそのステップが属する日の集計。
async function simulateStep(stepTime, works, residents, day, run = { talks: 0, rallies: 0, rediscoveries: 0, returnedNames: new Set() }) {
  if (!works.length) return;
  run.rediscoveries = run.rediscoveries || 0;
  if (!run.returnedNames) run.returnedNames = new Set();
  if (run.noticeDone === undefined) run.noticeDone = false;
  const affs = affinityMap(residents, works, stepTime);
  await maybeTalk(residents, day, run, works);
  await maybeRally(residents, day, run, works);
  await maybeRediscovery(stepTime, works, residents, day, run, affs);
  if (day.views >= DAY_VIEW_CAP) return;
  const newest = works[0]; // listWorks は id 降順
  const newestCreated = parseTs(newest.created_at);
  // 新作への反応の時間配分（総量ではなく配分を変える）:
  // 最初の約12時間は全体も静かめ、そのあと72時間は活発に、
  // 5日目までは余韻として少しだけ厚く残す。
  const boost = newWorkBoost(newestCreated === null ? null : stepTime - newestCreated);

  const quietVisitors = []; // 見て、いいねも感想もなく帰った人（このステップ分）
  for (const r of residents) {
    if (day.views >= DAY_VIEW_CAP) break;
    const aff = affs.get(r.id);
    // ロビー好きは、作品を見に来る動き自体が控えめになる（時間はロビー側へ）
    const freq = residentStepFreq(r) * boost * (aff && aff.lobbyLover ? 0.55 : 1);
    if (Math.random() >= freq) {
      // 来なかった人: たまに「離れていく」動きも入れる（既存の pass_streak の仕組み）
      if (r.visits > 0 && r.pass_streak < 3 && Math.random() < 0.02) {
        await store.incrementResidentPass(r.id);
        r.passes += 1;
        r.pass_streak += 1;
      }
      continue;
    }
    // 来館した
    const prevSeenMs = parseTs(r.last_seen_at); // 前回の来館（久しぶり判定用）
    const workRow = chooseWork(works, stepTime, aff);
    const work = { ...workRow, tags: parseTags(workRow) };
    const match = computeMatch(r, work.tags);
    // 新作への「最初の気づき」は出来事に残す。その作品への反応がまだ
    // 1件も無いときの最初の来館だけ（確認は1回の実行につき1度まで）。
    if (workRow.id === newest.id && !run.noticeDone) {
      run.noticeDone = true;
      try {
        const existing = await store.listReactionsWithNames(newest.id);
        if (!existing.length) {
          await recordEvent(store, {
            type: 'first_notice',
            name: r.name, work_title: newest.title,
            text: `『${newest.title}』に、最初の住人が気づきました。`,
          });
        }
      } catch { /* 反応を数えられなければ、出来事は残さない */ }
    }
    await store.insertReaction({ work_id: workRow.id, resident_id: r.id, kind: 'view', body: '' });
    day.views += 1;
    r.visits += 1;
    r.pass_streak = 0;

    let liked = false;
    const likeP = Math.min(0.9, Math.max(0.04, 0.22 + 0.5 * match - 0.28 * r.strictness));
    if (Math.random() < likeP) {
      await store.insertReaction({ work_id: workRow.id, resident_id: r.id, kind: 'like', body: '' });
      liked = true;
      r.likes += 1;
    }

    let commented = false;
    const key = `${r.id}:${workRow.id}`;
    if (day.comments < DAY_COMMENT_CAP && !day.commentedKeys.has(key) && Math.random() < 0.3) {
      const body = pickComment(r, work, match, Math.random);
      await store.insertReaction({ work_id: workRow.id, resident_id: r.id, kind: 'comment', body });
      commented = true;
      r.comments += 1;
      day.comments += 1;
      day.commentedKeys.add(key);
      // オノマトペの論文の影響: ケンジの音中心の感想は「音の言葉」の影響になる
      await maybeGrantOno(r, body);
    }

    await store.applyResidentVisit(r.id, liked, commented);
    r.last_seen_at = new Date(stepTime).toISOString();

    // 久しぶりの来館（前回から5日以上あいた人の再訪）を出来事に残す。
    // 1日に1件まで、同じ人は1回の実行で1回だけ。
    if (prevSeenMs !== null && stepTime - prevSeenMs >= RETURN_GAP_MS &&
        (day.returns || 0) < 1 && !run.returnedNames.has(r.id)) {
      run.returnedNames.add(r.id);
      day.returns = (day.returns || 0) + 1;
      await recordEvent(store, {
        type: 'return',
        name: r.name,
        text: `${r.name}が久しぶりに来ました。`,
      });
    }

    if (!liked && !commented) quietVisitors.push(r);
  }

  // 静かな帰宅: 見て、いいねも感想も残さず帰った人がいたら、
  // たまに1人だけ出来事に残す（1日に1件まで）。
  if (quietVisitors.length && (day.quietLeaves || 0) < 1 && Math.random() < QUIET_LEAVE_CHANCE) {
    const r = quietVisitors[Math.floor(Math.random() * quietVisitors.length)];
    day.quietLeaves = (day.quietLeaves || 0) + 1;
    await recordEvent(store, {
      type: 'quiet_leave',
      name: r.name,
      text: `${r.name}が誰とも話さずに帰りました。`,
    });
  }
}

// 経過時間分だけ活動を進める本体。戻り値は { steps, views }。
async function runCatchUp(nowMs = Date.now()) {
  const works = await store.listWorks();
  if (!works.length) return { steps: 0, views: 0 };

  let last = await lastActivityAt(works);
  if (last === null) {
    // まだ活動が一度もない: 最新作の投稿時刻を起点にする
    last = parseTs(works[0].created_at);
    if (last === null) return { steps: 0, views: 0 };
  }
  const elapsed = nowMs - last;
  if (elapsed < STEP_MS) return { steps: 0, views: 0 };

  const steps = Math.min(MAX_STEPS, Math.floor(elapsed / STEP_MS));
  const residents = (await store.listResidentsRaw()).map(parseResident);
  const days = new Map();
  const run = { talks: 0, rallies: 0, rediscoveries: 0, returnedNames: new Set() };
  let views = 0;
  const startTime = nowMs - steps * STEP_MS;
  for (let i = 0; i < steps; i++) {
    const stepTime = startTime + (i + 1) * STEP_MS;
    const dayKey = new Date(stepTime).toISOString().slice(0, 10);
    if (!days.has(dayKey)) {
      // 会話の上限は「その日に実際に起きた件数」から数える
      const isToday = dayKey === new Date(nowMs).toISOString().slice(0, 10);
      const talks = isToday ? await talksOnDay(dayKey) : 0;
      const rallies = isToday ? await ralliesOnDay(dayKey) : 0;
      // 出来事の上限も、今日分はすでに記録された件数から数える
      const ev = isToday ? await eventCountsOnDay(dayKey) : {};
      days.set(dayKey, {
        views: 0, comments: 0, commentedKeys: new Set(), talks, rallies,
        rediscoveries: ev.rediscovery || 0,
        quietLeaves: ev.quiet_leave || 0,
        returns: ev.return || 0,
      });
    }
    const day = days.get(dayKey);
    const before = day.views;
    await simulateStep(stepTime, works, residents, day, run);
    views += day.views - before;
  }
  return { steps, views };
}

// 起動直後の初回専用: 経過時間が足りなくても「いま」の活動として1ステップ進める。
// 活動はすべて現在時刻で記録される（過去の活動のふりはしない）。
async function runInitialStep(nowMs = Date.now()) {
  const works = await store.listWorks();
  if (!works.length) return { steps: 0, views: 0 };
  const residents = (await store.listResidentsRaw()).map(parseResident);
  const dayKey = new Date(nowMs).toISOString().slice(0, 10);
  const ev = await eventCountsOnDay(dayKey);
  const day = {
    views: 0, comments: 0, commentedKeys: new Set(),
    talks: await talksOnDay(dayKey), rallies: await ralliesOnDay(dayKey),
    rediscoveries: ev.rediscovery || 0,
    quietLeaves: ev.quiet_leave || 0,
    returns: ev.return || 0,
  };
  await simulateStep(nowMs, works, residents, day, { talks: 0, rallies: 0, rediscoveries: 0, returnedNames: new Set() });
  return { steps: 1, views: day.views };
}

// 呼び出し側は待たなくてよい入口。二重実行と連続実行を防ぐ。
// 初回だけは、catch-up で進まなかった場合に初回ステップをその場で進める。
let running = false;
let lastRunAt = 0;
let firstPokeDone = false;
function pokeResidentLife() {
  if (running) return;
  if (Date.now() - lastRunAt < MIN_RUN_INTERVAL_MS) return;
  running = true;
  const isFirst = !firstPokeDone;
  firstPokeDone = true;
  (async () => {
    const r = await runCatchUp();
    const out = r.steps > 0 ? r : (isFirst ? await runInitialStep() : r);
    // 釣り場のラリーはステップ時計とは別に進める（貯まりにくさの対策）
    let rallies = 0;
    try { rallies = await maybeRallyNow(); }
    catch (e) { console.error('釣り場のラリー生成に失敗しました:', e && e.message || e); }
    // 釣り場の棚の補充（一度だけ。哲学ライブラリのラリーが最新6件の
    // 大半を占めるようにする。済んだら二度と走らない）
    try {
      const seeded = await ensurePhilosophyShelf();
      if (seeded > 0) console.log(`釣り場の棚を補充しました: 哲学ラリー ${seeded} 件`);
    } catch (e) { console.error('釣り場の棚の補充に失敗しました:', e && e.message || e); }
    // 庭の評価（植える・段階の変化・生き物の出入り）も同じ lazy の流れで進める。
    // 実データ（いいね・人間の来館）の蓄積だけが駆動力で、失敗しても本体は止めない。
    try { await garden.evaluate(); }
    catch (e) { console.error('庭の評価に失敗しました:', e && e.message || e); }
    // 小さな物語の出来事（常連の不在・ロビーの忘れ物・見たことのない魚）も
    // 同じ流れで、まれにだけ進める。失敗しても本体は止めない。
    try { await moments.evaluate(); }
    catch (e) { console.error('小さな出来事の評価に失敗しました:', e && e.message || e); }
    return { ...out, rallies };
  })()
    .then(({ steps, views, rallies }) => {
      if (steps > 0) console.log(`住人の自動来館: ${steps} ステップ分を進めました（来館 ${views} 件）`);
      if (rallies > 0) console.log(`釣り場のラリー: ${rallies} 件できました`);
    })
    .catch((e) => console.error('住人の自動来館に失敗しました:', e && e.message || e))
    .finally(() => {
      running = false;
      lastRunAt = Date.now();
    });
}

// 閲覧時の「その場生成」。保存済みプールの再生だけでは同じ会話の
// 積み重ねに見える（作者の指摘:「自律してない」）ため、サイトが開かれた
// タイミングで新しい会話をその場で作って返す。作った会話は保存もする
// ので、アーカイブ自体は今まで通り育つ。生成は ctx.fresh = true で、
// 前の言葉を受けて続く話し合い・応答型を厚めにする（hall_talk 側）。
// 呼び出し頻度の制限は server.js 側の共有キャッシュが担う。
async function generateFreshConversations(count = 3) {
  const works = await store.listWorks();
  const residents = (await store.listResidentsRaw()).map(parseResident);
  if (!works.length || residents.length < 2) return [];
  const ctx = await talkContext(works);
  ctx.fresh = true;
  const talkers = talkResidents(residents, works);
  // 直近の保存済み会話（新しい順）とも照合して、バッチ内・直近バッチと
  // 話題（topicId）・話者の組み合わせ・最初の文が重なる会話は作り直す。
  let storedSigs = [];
  try {
    const stored = await store.listConversations(8);
    storedSigs = stored
      .filter((c) => !isFishingLines(c.lines) && !isEventLines(c.lines))
      .map((c) => ({ speakers: convSpeakersKey(c.lines), firstText: convFirstText(c.lines) }));
  } catch { storedSigs = []; }
  const batchSigs = [];
  const isBatchRepeat = (lines) => {
    const sp = convSpeakersKey(lines);
    const ft = convFirstText(lines);
    if (ft && storedSigs.some((s) => s.firstText === ft)) return true;
    if (ft && batchSigs.some((s) => s.firstText === ft)) return true;
    if (lines.topicId && batchSigs.some((s) => s.topicId === lines.topicId)) return true;
    // 話者の組み合わせは、保存済みの新しい3件とバッチ内では続けない
    if (sp && storedSigs.slice(0, 3).some((s) => s.speakers === sp)) return true;
    if (sp && batchSigs.some((s) => s.speakers === sp)) return true;
    return isRepeatGeneration(lines);
  };
  const out = [];
  let guard = 0;
  let fallback = null;
  while (out.length < count && guard < count * 10) {
    guard += 1;
    const lines = buildConversation(talkers, Math.random, ctx);
    if (!lines || !lines.length || isFishingLines(lines)) continue;
    if (isBatchRepeat(lines)) { fallback = fallback || lines; continue; }
    batchSigs.push({ topicId: lines.topicId || null, speakers: convSpeakersKey(lines), firstText: convFirstText(lines) });
    const id = await store.insertConversation(lines);
    noteGenerated(lines);
    // その場生成の会話でも、ニュース／論文の会話なら影響が付く
    try { await grantFromConversation(lines, ctx, residents); }
    catch (e) { console.error('影響の付与に失敗しました:', e && e.message || e); }
    out.push({ id, lines, created_at: new Date().toISOString() });
  }
  // 作り直しを重ねても揃わなかった場合は、重なり品を1件だけ補う
  // （何も返らないよりは、会話があったほうが開いたときの体験が良い）
  if (!out.length && fallback) {
    const id = await store.insertConversation(fallback);
    noteGenerated(fallback);
    try { await grantFromConversation(fallback, ctx, residents); }
    catch (e) { console.error('影響の付与に失敗しました:', e && e.message || e); }
    out.push({ id, lines: fallback, created_at: new Date().toISOString() });
  }
  return out;
}

module.exports = {
  pokeResidentLife, runCatchUp, runInitialStep, maybeRallyNow, generateFreshConversations, ensurePhilosophyShelf,
  // 試行・検証用（本番の生成経路は pokeResidentLife のみ）
  _debug: { simulateStep, maybeRediscovery, eventCountsOnDay, chooseWork, affinityFor, talkResidents, fishingResidents, newWorkBoost, buildMemories },
};
