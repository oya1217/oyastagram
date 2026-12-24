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
// - 新しい作品が出てから72時間は、来館確率を少し上げ、選ばれやすくする。
// - 感想文は audience.js のテンプレート生成（pickComment）をそのまま使う。
// - 実在AIの鑑賞（appreciations）には一切触れない。書くのは
//   audience_reactions と residents の集計だけ。

const store = require('./store');
const { parseResident } = store;
const { pickComment, computeMatch } = require('./audience');
const { buildConversation, buildFishingRally, isFishingLines, EXPERT_NAME, ROLE_NAMES } = require('./hall_talk');
const { getWeather } = require('./weather');
const { todaysWord } = require('./word');
const { todaysQuote } = require('./quote');

const STEP_MS = 6 * 60 * 60 * 1000; // 6時間 = 1ステップ
const MAX_STEPS = 28;               // 遡るのは最大7日分
const DAY_VIEW_CAP = 16;            // 1日あたりの来館（view）上限
const DAY_COMMENT_CAP = 6;          // 1日あたりの感想上限
const NEW_WORK_BOOST_MS = 72 * 60 * 60 * 1000; // 新作が出てから72時間は活発に
const MIN_RUN_INTERVAL_MS = 30 * 60 * 1000;    // 同一プロセス内での連続実行を抑える
const TALK_CHANCE = 0.35;           // 1ステップで広間の会話が起きる確率
const DAY_TALK_CAP = 3;             // 会話は1日あたり最大3件まで
const RUN_TALK_CAP = 2;             // 1回の catch-up で作る会話は最大2件まで
const RALLY_CHANCE = 0.5;           // 釣り場のラリーが起きる確率（1ステップ／独立生成1回）
const DAY_RALLY_CAP = 8;            // ラリーは1日あたり最大8件まで（賑やかさでなく頻度だけ上げる）
const RUN_RALLY_CAP = 3;            // 1回の catch-up で作るラリーは最大3件
const RALLY_MIN_GAP_MS = 2 * 60 * 60 * 1000; // 独立生成でラリー同士が空ける最小間隔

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
function chooseWork(works, stepTime) {
  let total = 0;
  const weights = works.map((w) => {
    const created = parseTs(w.created_at);
    const ageDays = created === null ? 0 : Math.max(0, (stepTime - created) / 86400000);
    const weight = 0.3 + 3 * Math.exp(-ageDays / 5);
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
    // 現在の時刻（JST の時）。夢の会話を朝方に少し厚くするために使う。
    hourJST: new Date(Date.now() + 9 * 3600 * 1000).getUTCHours(),
  };
  try { ctx.weather = await getWeather(); } catch { ctx.weather = null; }
  try { ctx.word = todaysWord(); } catch { ctx.word = null; }
  try { ctx.quote = todaysQuote(); } catch { ctx.quote = null; }
  try {
    const convs = await store.listConversations(50);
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

// 広間の会話を1件起こすかどうか。day.talks / run.talks の上限を見て、
// 確率で決める。会話は「いま」の出来事として現在時刻で記録される
// （過去のステップの分まで遡って捏造はしない）。
async function maybeTalk(residents, day, run, works = []) {
  if (day.talks >= DAY_TALK_CAP || run.talks >= RUN_TALK_CAP) return;
  if (Math.random() >= TALK_CHANCE) return;
  const ctx = await talkContext(works);
  const lines = buildConversation(residents, Math.random, ctx);
  if (!lines) return;
  await store.insertConversation(lines);
  day.talks += 1;
  run.talks += 1;
}

// 釣り場のラリーを1件起こすかどうか。会話より静かな頻度で、
// 誰も見ていない間にも少しずつ貯まっていく。記録は「いま」の出来事
// として現在時刻で残す（会話と同じ扱い）。
async function maybeRally(residents, day, run, works = []) {
  if ((day.rallies || 0) >= DAY_RALLY_CAP || (run.rallies || 0) >= RUN_RALLY_CAP) return;
  if (Math.random() >= RALLY_CHANCE) return;
  const ctx = await talkContext(works);
  const lines = buildFishingRally(residents, Math.random, ctx);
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
  const ctx = await talkContext(works);
  let made = 0;
  const makeOne = async () => {
    const lines = buildFishingRally(residents, Math.random, ctx);
    if (!lines) return false;
    await store.insertConversation(lines);
    made += 1;
    dayCount += 1;
    return true;
  };
  if (rallyTimes.length < RUN_RALLY_CAP) {
    // 種まき: ラリーがまだ少ない世界では、最初の数件をまとめて置く
    while (rallyTimes.length + made < RUN_RALLY_CAP && dayCount < DAY_RALLY_CAP) {
      if (!(await makeOne())) break;
    }
    return made;
  }
  const lastRally = Math.max(...rallyTimes);
  if (nowMs - lastRally >= RALLY_MIN_GAP_MS && Math.random() < RALLY_CHANCE) {
    await makeOne();
  }
  return made;
}

// 1ステップ（6時間分）の活動を進める。day はそのステップが属する日の集計。
async function simulateStep(stepTime, works, residents, day, run = { talks: 0, rallies: 0 }) {
  if (!works.length) return;
  await maybeTalk(residents, day, run, works);
  await maybeRally(residents, day, run, works);
  if (day.views >= DAY_VIEW_CAP) return;
  const newest = works[0]; // listWorks は id 降順
  const newestCreated = parseTs(newest.created_at);
  const boost = newestCreated !== null && stepTime - newestCreated >= 0 &&
    stepTime - newestCreated < NEW_WORK_BOOST_MS ? 1.6 : 1;

  for (const r of residents) {
    if (day.views >= DAY_VIEW_CAP) break;
    if (Math.random() >= residentStepFreq(r) * boost) {
      // 来なかった人: たまに「離れていく」動きも入れる（既存の pass_streak の仕組み）
      if (r.visits > 0 && r.pass_streak < 3 && Math.random() < 0.02) {
        await store.incrementResidentPass(r.id);
        r.passes += 1;
        r.pass_streak += 1;
      }
      continue;
    }
    // 来館した
    const workRow = chooseWork(works, stepTime);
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

    let commented = false;
    const key = `${r.id}:${workRow.id}`;
    if (day.comments < DAY_COMMENT_CAP && !day.commentedKeys.has(key) && Math.random() < 0.3) {
      const body = pickComment(r, work, match, Math.random);
      await store.insertReaction({ work_id: workRow.id, resident_id: r.id, kind: 'comment', body });
      commented = true;
      r.comments += 1;
      day.comments += 1;
      day.commentedKeys.add(key);
    }

    await store.applyResidentVisit(r.id, liked, commented);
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
  const run = { talks: 0, rallies: 0 };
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
      days.set(dayKey, { views: 0, comments: 0, commentedKeys: new Set(), talks, rallies });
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
  const day = { views: 0, comments: 0, commentedKeys: new Set(), talks: await talksOnDay(dayKey), rallies: await ralliesOnDay(dayKey) };
  await simulateStep(nowMs, works, residents, day, { talks: 0, rallies: 0 });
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
  const out = [];
  let guard = 0;
  while (out.length < count && guard < count * 8) {
    guard += 1;
    const lines = buildConversation(residents, Math.random, ctx);
    if (!lines || !lines.length || isFishingLines(lines)) continue;
    const id = await store.insertConversation(lines);
    out.push({ id, lines, created_at: new Date().toISOString() });
  }
  return out;
}

module.exports = { pokeResidentLife, runCatchUp, runInitialStep, maybeRallyNow, generateFreshConversations };
