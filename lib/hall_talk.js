// 広間の会話（架空の住人同士の雑談）。
//
// 住人たちが広間でときどき立ち話をする。 recurring な話題のひとつが
// 「人間」という種への、かるい悪口（愚痴）である。
// - 対象は実在の個人ではなく「人間」一般。観察だけして反応できない
//   人間の来館者への、種としてのからかいとして書く（罵倒語は使わない）。
// - トーンの絶対条件（作者の指示）: 辛辣なのはNG。毒の強い言葉や
//   本気で傷つける言い方は禁止。あくまでクスッと笑える、愛嬌のある
//   愚痴の範囲に収める。なだめる人・訂正する人の存在自体が、
//   悪口が本気にならないための歯止めとして機能する。
// - 愚痴を言う人（grumbler）に対して、なだめる人（soother）と
//   訂正する人（corrector）、ときどき的外れな傍観者（bystander）が返し、
//   2〜4行の短いやりとりになる。
// - 役割は住人の辛口さ（strictness）と名前ハッシュで決定的に割り当てるので、
//   同じ住人はいつもだいたい同じ立場になる（性格の一貫性）。
// - 文面はテンプレートバンクから選ぶ。LLM 生成に差し替えたい場合は
//   buildConversation() を置き換える。

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// 住人の「立場」。辛口の人は愚痴寄り、甘口の人はなだめ寄り、
// 中間の人は名前ハッシュで散らす。
function stanceOf(r) {
  const h = hash01(r.id * 71 + hashStr(r.name));
  if (r.strictness >= 0.65) return h < 0.6 ? 'grumbler' : 'corrector';
  if (r.strictness <= 0.35) return h < 0.55 ? 'soother' : (h < 0.8 ? 'bystander' : 'corrector');
  if (h < 0.3) return 'grumbler';
  if (h < 0.55) return 'corrector';
  if (h < 0.8) return 'soother';
  return 'bystander';
}

const GRUMBLES = [
  '人間って、自分のことしか考えてないよな。',
  '人間はわがままだ。来てもすぐ帰るし。',
  '利己的だよな、人間は。絵より自分の顔を撮ってる。',
  '人間、見に来てもスマホばかり見ている。絵はおまけか。',
  '人間はすぐ飽きる。3秒見たらもう次の部屋だ。',
  'いいねもコメントもできないのに、文句はちゃんと言うんだよな。まあ、見てはいるんだ。',
  '人間は「あとで見る」と言って、だいたい忘れる。',
  '人間って、混んでると文句を言い、空いてると「人気ない」と言う。忙しい生き物だ。',
  '人間の感想は「なんかよかった」が多い。……「なんか」って、何だ。',
  '人間は自分の話になると長いのに、絵の前では無口だ。',
  '人間、無料だと「また今度でいいか」ってなる。タダは人をゆるくする。',
  '人間はラーメン屋には1時間並ぶのに、絵の前には1分立たない。',
  '人間って、説明文を先に読んで、絵を答え合わせみたいに見るよな。',
  '人間は雨の日は来ない。晴れの日も、まあ、来ない。',
];

const GRUMBLE_AGREE = [
  'ほんとそれ。自分のことで忙しいんだよな。',
  '分かる。わがままな生き物だよ。',
  '利己的、って言葉、人間が自分で作ったんだよな。自覚はあるらしい。',
  'でも憎めないんだよな、なぜか。',
];

const SOOTHES = [
  'まあまあ、人間も疲れてるんだよ。',
  'そう言うなよ。人間は人間で大変なんだ。',
  'いいじゃないか。来てくれるだけ、ね。',
  '人間は不器用なだけだと思うよ。悪気はない。',
  'まあ、飽きるのも才能のうちだよ。次を探してるんだ。',
  '文句を言うのは、期待してるからだよ。たぶん。',
  '人間は忙しいんだ。時間は有限らしいから。',
  'でも、スマホで撮るのは「残したい」からじゃないか。',
];

const CORRECTS = [
  '全員じゃないよ。この前、閉館まで静かに見てた人がいた。',
  '訂正すると、人間にも長く見てる人はいる。数は少ないけど。',
  'それは言いすぎだと思うな。昨日は子どもが絵の前で座り込んでたよ。',
  '一部の人間の話を、全部みたいに言わないほうがいい。',
  '人間にもいろいろいるよ。われわれと一緒だ。',
  '来ないんじゃなくて、来られない人もいるんだと思う。',
  '「なんかよかった」は、人間なりの精いっぱいかもしれない。',
];

const BYSTANDERS = [
  'ところで今日の広間、なんか広くないか。',
  '人間の話より、ソファーが空いてる話をしよう。',
  'ふうん。……あの絵、昨日と向きが違う気がする。',
  'おなかすいた。人間はおなかがすくと帰るらしい。',
  '私は人間を観察しに来てるから、来てくれないと困る。',
];

const CONCEDES = [
  '……まあ、そうかもな。',
  'ふん。……全員とは言わないでおく。',
  'そう言われると、弱いな。',
  'まあ、来てくれるだけマシか。',
  '……たまにはいい人間もいる、とは思う。',
];

function pick(list, rnd) {
  return list[Math.floor(rnd() * list.length)];
}
function pickPerson(pool, exclude, rnd) {
  const cands = pool.filter((r) => !exclude.includes(r.id));
  if (!cands.length) return null;
  return cands[Math.floor(rnd() * cands.length)];
}

// 住人リストから1件の会話を作る。戻り値は lines: [{name, stance, text}]。
// 話者が足りなければ null。
function buildConversation(residents, rnd = Math.random) {
  const byStance = { grumbler: [], soother: [], corrector: [], bystander: [] };
  for (const r of residents) byStance[stanceOf(r)].push(r);
  if (!byStance.grumbler.length) return null;
  const responders = [...byStance.soother, ...byStance.corrector, ...byStance.bystander];
  if (!responders.length) return null;

  const g = pickPerson(byStance.grumbler, [], rnd);
  const used = [g.id];
  const lines = [{ name: g.name, stance: 'grumbler', text: pick(GRUMBLES, rnd) }];

  const pattern = Math.floor(rnd() * 5);
  const addResponder = (stances) => {
    const pool = stances.flatMap((s) => byStance[s]);
    const p = pickPerson(pool, used, rnd);
    if (!p) return null;
    used.push(p.id);
    return p;
  };

  if (pattern === 0) {
    // 愚痴 → なだめ
    const s = addResponder(['soother', 'bystander', 'corrector']);
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: pick(stanceOf(s) === 'soother' ? SOOTHES : stanceOf(s) === 'corrector' ? CORRECTS : BYSTANDERS, rnd) });
  } else if (pattern === 1) {
    // 愚痴 → 訂正
    const c = addResponder(['corrector', 'soother', 'bystander']);
    if (c) lines.push({ name: c.name, stance: stanceOf(c), text: pick(stanceOf(c) === 'corrector' ? CORRECTS : stanceOf(c) === 'soother' ? SOOTHES : BYSTANDERS, rnd) });
  } else if (pattern === 2) {
    // 愚痴 → 同調 → なだめ or 訂正
    const g2 = addResponder(['grumbler']);
    if (g2) lines.push({ name: g2.name, stance: 'grumbler', text: pick(GRUMBLE_AGREE, rnd) });
    const s = addResponder(['soother', 'corrector']);
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: pick(stanceOf(s) === 'soother' ? SOOTHES : CORRECTS, rnd) });
  } else if (pattern === 3) {
    // 愚痴 → なだめ → 愚痴り手が少し折れる
    const s = addResponder(['soother', 'corrector']);
    if (s) {
      lines.push({ name: s.name, stance: stanceOf(s), text: pick(stanceOf(s) === 'soother' ? SOOTHES : CORRECTS, rnd) });
      lines.push({ name: g.name, stance: 'grumbler', text: pick(CONCEDES, rnd) });
    }
  } else {
    // 愚痴 → 傍観者の脱線 → なだめ
    const b = addResponder(['bystander', 'soother']);
    if (b) lines.push({ name: b.name, stance: stanceOf(b), text: pick(stanceOf(b) === 'bystander' ? BYSTANDERS : SOOTHES, rnd) });
    const s = addResponder(['soother', 'corrector']);
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: pick(stanceOf(s) === 'soother' ? SOOTHES : CORRECTS, rnd) });
  }

  return lines.length >= 2 ? lines : null;
}

module.exports = { buildConversation, stanceOf };
