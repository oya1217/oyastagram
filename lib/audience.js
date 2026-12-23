// 架空の観客席の反応生成。
// LLM の API キーが未設定のあいだは、住人の人物カード（好み・辛口さ・口調）から
// テンプレートで感想を作る。分布は「全員が褒める」にならないように調整している：
// 好みが合わない人、辛口の人は、素通り・戸惑い・辛口の反応を一定割合で出す。
//
// 将来 LLM で生成したい場合は、環境変数 LLM_API_KEY / LLM_API_URL / LLM_MODEL を
// 設定し、generateCommentWithLLM() を実装して generateAudience() から呼ぶ。
// （現状は未実装で、常にテンプレート方式になる）

const { db, parseResident } = require('./db');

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

function pickComment(resident, work, match, rnd) {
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

// 作品1点に対して住人全員の反応を生成し、DBに保存する。作者だけが呼べる。
function generateAudience(workId) {
  const workRow = db.prepare('SELECT * FROM works WHERE id = ?').get(workId);
  if (!workRow) return null;
  const work = { ...workRow, tags: (workRow.tags || '').split(',').map((s) => s.trim()).filter(Boolean) };

  // 何ラウンド目か（同じ作品への過去の呼び出し回数）
  const round = db.prepare(
    "SELECT COUNT(DISTINCT created_at) AS c FROM audience_reactions WHERE work_id = ?"
  ).get(workId).c;

  const residents = db.prepare('SELECT * FROM residents ORDER BY id').all().map(parseResident);
  const insReaction = db.prepare(
    'INSERT INTO audience_reactions (work_id, resident_id, kind, body) VALUES (?, ?, ?, ?)'
  );
  const summary = { view: 0, like: 0, comment: 0, pass: 0 };

  for (const r of residents) {
    const base = hashStr(`${workId}:${r.id}:${round}:${work.title}`);
    // テンプレート選択に使う乱数は「住人×作品×ラウンド」で決まる決定的な列を使う
    let step = 0;
    const det = () => seededRandom(base + step++ * 101);

    const overlap = r.taste.filter((t) => work.tags.includes(t)).length;
    const match = work.tags.length ? overlap / Math.max(1, Math.min(work.tags.length, r.taste.length)) : 0.34;
    const regularBoost = r.likes + r.comments >= 2 ? 0.12 : 0;
    const driftPenalty = r.pass_streak >= 3 ? -0.1 : 0;
    const viewP = Math.min(0.95, Math.max(0.08, 0.38 + 0.5 * match - 0.18 * r.strictness + regularBoost + driftPenalty));

    if (det() > viewP) {
      insReaction.run(workId, r.id, 'pass', '');
      db.prepare('UPDATE residents SET passes = passes + 1, pass_streak = pass_streak + 1 WHERE id = ?').run(r.id);
      summary.pass++;
      continue;
    }
    // 見に来た
    insReaction.run(workId, r.id, 'view', '');
    summary.view++;
    let liked = false;
    const likeP = Math.min(0.92, Math.max(0.05, 0.28 + 0.55 * match - 0.3 * r.strictness));
    if (det() < likeP) {
      insReaction.run(workId, r.id, 'like', '');
      liked = true;
      summary.like++;
    }
    let commented = false;
    if (det() < 0.42) {
      const body = pickComment(r, work, match, det);
      insReaction.run(workId, r.id, 'comment', body);
      commented = true;
      summary.comment++;
    }
    db.prepare(
      `UPDATE residents SET visits = visits + 1, likes = likes + ?, comments = comments + ?,
       pass_streak = 0, last_seen_at = datetime('now') WHERE id = ?`
    ).run(liked ? 1 : 0, commented ? 1 : 0, r.id);
  }
  return summary;
}

module.exports = { generateAudience };
