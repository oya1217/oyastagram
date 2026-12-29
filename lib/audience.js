// 架空の観客席の反応生成。
// LLM の API キーが未設定のあいだは、住人の人物カード（好み・辛口さ・口調）から
// テンプレートで感想を作る。分布は「全員が褒める」にならないように調整している：
// 好みが合わない人、辛口の人は、素通り・戸惑い・辛口の反応を一定割合で出す。
//
// 将来 LLM で生成したい場合は、環境変数 LLM_API_KEY / LLM_API_URL / LLM_MODEL を
// 設定し、generateCommentWithLLM() を実装して generateAudience() から呼ぶ。
// （現状は未実装で、常にテンプレート方式になる）

const store = require('./store');
const { parseResident } = store;
const { affinityFor, NEW_WORK_DAYS } = require('./affinity');
const { maybeGrantOno } = require('./influence');
const worldEffects = require('./world_effects');

// SQLite の 'YYYY-MM-DD HH:MM:SS'（UTC）と Supabase の ISO 文字列の両方を読む
function parseTs(s) {
  if (!s) return null;
  let t = String(s);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(t)) t = t.replace(' ', 'T') + 'Z';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

// work_id と resident_id と「何回目の呼び出し（ラウンド）か」から決まる疑似乱数。
// 同じ条件では同じ結果になりやすい（＝再現性がある）ようにしている。
function seededRandom(seed) {
  let x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const TEMPLATES = {
  positive: [
    '『{title}』、好きです。{tasteWord}の感じがちゃんとある。',
    '『{title}』を見に来てよかった。また来ます。',
    'これ、{tasteWord}が好きな人にはたまらないやつです。',
    '『{title}』、もう一回見ました。',
    '理由はうまく言えないけど『{title}』が頭に残ってます。',
  ],
  neutral: [
    '『{title}』、見ました。悪くないです。',
    '『{title}』……ふうん、という感じです。',
    '今日は『{title}』を眺めて帰ります。',
    '『{title}』、半分くらい分かりました。',
  ],
  puzzled: [
    '『{title}』、正直よく分からなかったです。',
    '『{title}』は私には早かったみたいです。',
    '何を見ればいいのか分からず、しばらく立ってました。',
    '『{title}』、分からないけど、なんか気になる。',
  ],
  strict: [
    '『{title}』、狙いすぎだと思います。',
    '『{title}』は前に見たものの方が良かった。',
    '正直に言うと『{title}』は退屈でした。',
    '『{title}』、作者が楽しんでいるだけでは。',
  ],
};

const TASTE_WORDS = {
  buddha: '静かに拝みたくなる', gold: '金のきらめき', cute: 'かわいさ',
  weird: 'へんてこな感じ', music: '音の感じ', video: '動き',
  painting: '絵の感じ', face: '顔', night: '夜の空気', sea: '海の感じ',
  festival: 'お祭りの感じ', quiet: '静けさ', pop: 'ポップさ',
};

// オノマトペの論文（資料室）が届いてから、ケンジ（小学生）の感想は
// 音中心になった。hall_talk.js の ONOMATOPOEIA_RESIDENT と同じ指定。
const ONO_RESIDENT_NAME = 'ケンジ';
const ONO_COMMENT_WORDS = ['ふわふわ', 'ぴかぴか', 'どきどき', 'しーん', 'ころころ', 'きらきら', 'わくわく', 'ふにゃふにゃ', 'ぽかーん', 'じーっ', 'くるくる', 'にこにこ', 'すーっ', 'ぽつぽつ', 'ゆらゆら'];
const ONO_COMMENT_TEMPLATES = [
  '『{title}』、{ono}で{ono2}でした。',
  '『{title}』を見て、{ono}ってなりました。',
  '『{title}』は{ono}。あと{ono2}。',
  '『{title}』、{ono}、{ono2}、{ono3}。以上です。',
];

// 昔の作品の「再発見」専用の感想。久しぶりに見た、という言い回しを混ぜる。
// 通常の感想（pickComment）と混ぜて使い、再発見のたびに全部が同じ
// 言い回しにならないようにする。
const REDISCOVERY_TEMPLATES = [
  '『{title}』、久しぶりに見ました。前とは違って見えます。',
  '『{title}』をまた見に来ました。やっぱり頭に残ります。',
  '前に見た『{title}』、今日は別の絵みたいでした。',
  '『{title}』、忘れたころに見ると新しいです。',
  '『{title}』の前に、久しぶりに長く立ってました。',
  '『{title}』、久しぶりです。色が前より明るく見えます。',
];

// ---- 影響を受けた住人の、見直しの感想（循環の見える部分） ----
// ニュースや論文を読んで「考えが変わった」住人（lib/influence）が
// 昔の作品を見直すと、感想にその変化がにじむ。
// {short} は影響のモチーフの短い形（例: 線のこと）。
const INFLUENCE_CONTRAST_TEMPLATES = [
  '『{title}』、前に見たときは通り過ぎたけど、{short}を考えてから見ると、違って見えます。',
  '『{title}』、前回の感想と今日はだいぶ違います。{short}を考えていたからかもしれません。',
  '『{title}』、久しぶりに見ました。前とは違って見えます。{short}が、頭の片隅にありました。',
];
const INFLUENCE_CONTRAST_PREV_TEMPLATES = [
  '『{title}』、前は{prev}のに、{short}を考えてから見ると、違って見えます。',
  '『{title}』、{prev}。でも今日は、{short}を考えながら見たら別の絵でした。',
];
const INFLUENCE_FIRST_TEMPLATES = [
  '『{title}』、{short}を読んでから来たので、今日はここが気になりました。',
  '『{title}』、最近{short}が頭にあって、その目で見てしまいます。',
  '『{title}』、{short}を考えながら見たら、今日はここに目が行きました。',
  '『{title}』、前から気になってはいたけど、{short}を読んで、やっと前に立てました。',
];

// 前の感想から、その人の印象を一言で引く（言い換えの引用）。
// 引けなければ null（その場合は前言に触れない言い回しを使う）。
function prevImpressionWord(prevBody) {
  const b = String(prevBody || '');
  if (!b) return null;
  if (b.includes('退屈')) return '退屈だと言った';
  if (b.includes('狙いすぎ')) return '狙いすぎだと言った';
  if (b.includes('分からな')) return '分からないと言った';
  if (b.includes('半分くらい分かりました')) return '半分くらい分かったと言った';
  if (b.includes('頭に残')) return '頭に残ると言った';
  if (b.includes('気になる')) return '気になると言った';
  if (b.includes('悪くない')) return '悪くないと言った';
  if (b.includes('好きです') || b.includes('好きな人には')) return '好きだと言った';
  return null;
}

function pickRediscoveryComment(resident, work, match, rnd, opts = {}) {
  // ケンジの感想はオノマトペ中心という世界の変化を優先し、通常生成に任せる
  if (resident.name === ONO_RESIDENT_NAME) return pickComment(resident, work, match, rnd);
  // 影響を受けている住人は、大半の再発見で「見え方が変わった」感想になる
  const inf = opts.influence;
  if (inf && inf.short && rnd() < 0.85) {
    const fill = (tpl) => tpl.replaceAll('{title}', work.title).replaceAll('{short}', inf.short);
    if (opts.prevBody) {
      const prev = prevImpressionWord(opts.prevBody);
      if (prev && rnd() < 0.6) {
        const tpl = INFLUENCE_CONTRAST_PREV_TEMPLATES[Math.floor(rnd() * INFLUENCE_CONTRAST_PREV_TEMPLATES.length)];
        return fill(tpl).replaceAll('{prev}', prev);
      }
      return fill(INFLUENCE_CONTRAST_TEMPLATES[Math.floor(rnd() * INFLUENCE_CONTRAST_TEMPLATES.length)]);
    }
    return fill(INFLUENCE_FIRST_TEMPLATES[Math.floor(rnd() * INFLUENCE_FIRST_TEMPLATES.length)]);
  }
  // 約6割は再発見らしい言い回し、残りは通常の感想（変化を持たせる）
  if (rnd() >= 0.6) return pickComment(resident, work, match, rnd);
  const tpl = REDISCOVERY_TEMPLATES[Math.floor(rnd() * REDISCOVERY_TEMPLATES.length)];
  return tpl.replaceAll('{title}', work.title);
}

function pickComment(resident, work, match, rnd) {
  // ケンジの感想は大半がオノマトペ（世界の変化・オノマトペの論文から）。
  // 効果の有無は効果の台帳（lib/world_effects）が決める。論文が資料室の
  // 棚から外れても、この変化は消えない。
  if (resident.name === ONO_RESIDENT_NAME && worldEffects.has('onomatopoeia') && rnd() < 0.75) {
    const pickW = (exclude) => {
      let w = ONO_COMMENT_WORDS[Math.floor(rnd() * ONO_COMMENT_WORDS.length)];
      let guard = 0;
      while (exclude.includes(w) && guard++ < 6) w = ONO_COMMENT_WORDS[Math.floor(rnd() * ONO_COMMENT_WORDS.length)];
      return w;
    };
    const o1 = pickW([]);
    const o2 = pickW([o1]);
    const o3 = pickW([o1, o2]);
    const tpl = ONO_COMMENT_TEMPLATES[Math.floor(rnd() * ONO_COMMENT_TEMPLATES.length)];
    return tpl.replaceAll('{title}', work.title)
      .replace('{ono3}', o3).replace('{ono2}', o2).replace('{ono}', o1);
  }
  let tone;
  if (match >= 0.5 && resident.strictness < 0.75) tone = 'positive';
  else if (resident.strictness >= 0.7 && rnd() < 0.6) tone = 'strict';
  else if (match <= 0.2) tone = rnd() < 0.6 ? 'puzzled' : 'neutral';
  else tone = rnd() < 0.5 ? 'neutral' : 'puzzled';
  const list = TEMPLATES[tone];
  const tpl = list[Math.floor(rnd() * list.length)];
  const tasteTag = resident.taste.find((t) => (work.tags || []).includes(t)) || resident.taste[0];
  return tpl
    .replaceAll('{title}', work.title)
    .replaceAll('{tasteWord}', TASTE_WORDS[tasteTag] || 'この感じ');
}

// 住人の好みと作品タグの一致度（0..1）。タグがなければ中庸の 0.34。
function computeMatch(resident, workTags) {
  const overlap = resident.taste.filter((t) => workTags.includes(t)).length;
  return workTags.length ? overlap / Math.max(1, Math.min(workTags.length, resident.taste.length)) : 0.34;
}

// 作品1点に対して住人全員の反応を生成し、保存する。作者だけが呼べる。
async function generateAudience(workId) {
  const workRow = await store.getWork(workId);
  if (!workRow) return null;
  const work = { ...workRow, tags: (workRow.tags || '').split(',').map((s) => s.trim()).filter(Boolean) };

  // 何ラウンド目か（同じ作品への過去の呼び出し回数）
  const round = await store.getAudienceRound(workId);

  // 住人の好み（lib/affinity）は全作品から導く
  const allWorks = await store.listWorks();
  const createdMs = parseTs(workRow.created_at);
  const workAgeDays = createdMs === null ? 0 : Math.max(0, (Date.now() - createdMs) / 86400000);

  const residents = (await store.listResidentsRaw()).map(parseResident);
  const summary = { view: 0, like: 0, comment: 0, pass: 0 };

  for (const r of residents) {
    const base = hashStr(`${workId}:${r.id}:${round}:${work.title}`);
    // テンプレート選択に使う乱数は「住人×作品×ラウンド」で決まる決定的な列を使う
    let step = 0;
    const det = () => seededRandom(base + step++ * 101);

    const match = computeMatch(r, work.tags);
    const regularBoost = r.likes + r.comments >= 2 ? 0.12 : 0;
    const driftPenalty = r.pass_streak >= 3 ? -0.1 : 0;
    let viewP = Math.min(0.95, Math.max(0.08, 0.38 + 0.5 * match - 0.18 * r.strictness + regularBoost + driftPenalty));
    // 好みの偏り：お気に入りの作品には来やすく、新作に興味が薄い人は
    // 出たばかりの作品には来にくい
    const aff = affinityFor(r, allWorks);
    if (aff.favoriteIds.includes(workId)) viewP = Math.min(0.97, viewP + 0.18);
    else if (aff.shyNew && workAgeDays < NEW_WORK_DAYS) viewP = Math.max(0.04, viewP - 0.22);

    if (det() > viewP) {
      await store.insertReaction({ work_id: workId, resident_id: r.id, kind: 'pass', body: '' });
      await store.incrementResidentPass(r.id);
      summary.pass++;
      continue;
    }
    // 見に来た
    await store.insertReaction({ work_id: workId, resident_id: r.id, kind: 'view', body: '' });
    summary.view++;
    let liked = false;
    const likeP = Math.min(0.92, Math.max(0.05, 0.28 + 0.55 * match - 0.3 * r.strictness));
    if (det() < likeP) {
      await store.insertReaction({ work_id: workId, resident_id: r.id, kind: 'like', body: '' });
      liked = true;
      summary.like++;
    }
    let commented = false;
    if (det() < 0.42) {
      const body = pickComment(r, work, match, det);
      await store.insertReaction({ work_id: workId, resident_id: r.id, kind: 'comment', body });
      commented = true;
      summary.comment++;
      // オノマトペの論文の影響: ケンジの音中心の感想は「音の言葉」の影響になる
      await maybeGrantOno(r, body, det);
    }
    await store.applyResidentVisit(r.id, liked, commented);
  }
  return summary;
}

module.exports = { generateAudience, pickComment, pickRediscoveryComment, computeMatch };
