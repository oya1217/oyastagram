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
//
// 会話の「成長」（作者の追加指示）:
// - 段階（stage）: 会話の総数で 1:〜10件 / 2:11〜30件 / 3:31件〜。
//   1 は素朴な単発の愚痴中心。2 から「この前来た人間の話」のような
//   具体的な思い出話と、新作への言及が混ざる。3 では愚痴が減って
//   落ち着いた会話・内輪ネタ・過去の会話への言及（継続ネタ）が増える。
// - 個人の変化: なだめ・訂正された回数が多い愚痴役は少しずつ柔らかく
//   なり、たまに自分から人間をかばう。逆になだめ役がたまに小さく
//   愚痴ることもある。履歴は hall_conversations の集計から取る
//   （resident_life 側で数えて ctx.history として渡す）。
// - 辛辣NG・笑える範囲の条件は全段階で維持する。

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
  '人間って、すぐ写真撮るよね〜。',
  '人間って、説明文から読むよね〜。',
  '人間って、列には並ぶのに絵の前では急ぐよね〜。',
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

// ---- 段階2から: 具体的な思い出話 ----
const MEMORY_GRUMBLES = [
  'この前来た人間、絵の前で寝てた。……寝るほど落ち着いた、とも言えるけど。',
  '昨日来た人間、同じ絵を3回見に来た。文句言いながら3回だよ。',
  'この前の人間、メモを取りながら見てた。絵よりメモが長かった。',
  '前に来た子ども連れ、大人はスマホ、子どもは絵。世代で逆だった。',
  'この前来た人間、出るとき「また来る」って言った。……まだ来てない。',
  '雨の日に来た人間はずぶ濡れだった。あれは認める。根性はある。',
];
const MEMORY_CORRECTS = [
  'この前、閉館まで見てた人、また来てたよ。常連の人間だ。',
  '人間にもリピーターはいるんだよ。われわれみたいに。',
  '前に座り込んでた子ども、今日は友だちを連れてきた。布教してる。',
];
const MEMORY_SOOTHES = [
  'まあ、あの寝てた人間は疲れてたんだろうよ。',
  '3回見に来るのは、好きの裏返しだと思うな。',
];

// ---- 個人の変化: 柔らかくなった愚痴役／かばう愚痴役／愚痴るなだめ役 ----
const GRUMBLES_SOFT = [
  '人間はわがままだ。……まあ、少しは可愛いけど。',
  '人間、すぐ帰る。まあ、忙しいんだろうな。知らんけど。',
  '利己的だよな人間は。でもこの前、傘を貸してた。外で。見た。',
  '人間は飽きっぽい。……新しい絵にはちゃんと来るけどな。',
];
const GRUMBLER_DEFENDS = [
  '人間も、悪くないと思うよ。たまには。',
  '人間のこと、最近ちょっと分かる気がする。疲れてるんだよ、あれは。',
  '人間は来るだけ偉いと思う。われわれはずっとここにいるだけだし。',
  '人間の「なんかよかった」、あれはあれで本物だと思うようになった。',
];
const DEFEND_REACTIONS = [
  'お、どうした。今日は優しいね。',
  '熱でもあるのか。……まあ、同意だけど。',
  '成長したなあ。',
];
const MILD_GRUMBLES = [
  '……人間、少しだけうるさい日もあるよね。少しだけ。',
  '人間の足音、今日は大きかった気がする。気のせいかも。',
  '人間が来ない日は静かでいいけど、少しさみしい。……愚痴じゃないよ。',
];

// ---- 段階3: 落ち着いた会話・内輪ネタ・継続ネタ ----
const CALM_OPENERS = [
  '人間にも、もう慣れたな。',
  '今日も人間が来るんだろうな。それでいいけど。',
  '人間の観察も、もう趣味みたいになってきた。',
  '広間の隅が一番落ち着く。人間もそう思ってるらしい。あの隅、人気だ。',
];
const SOOTHES3 = [
  '慣れたよな、われわれも。',
  '人間観察、続けるか。',
];
const INSIDE_JOKES = [
  'ソファーの真ん中、今日も人間が座ってた。あそこは人間の指定席らしい。',
  '広間の隅のベンチ、私の場所ってことになってる。誰が決めたんだ。',
];
const CALLBACKS = [
  'またその話？　もう何回目か分からないよ。',
  '前も言ってたよ、それ。',
  'その愚痴、季節の挨拶みたいになってきたな。',
];

// ---- 現代アートの専門家（芹沢） ----
// 住人とは別に、ロビー（と会話ログ）に時々現れる専門家。展示中の実際の
// 作品について、専門用語を使った短い分析を語る。発言回数で段階が
// 上がり（ctx.expertStage）、分析が少しずつ長く・深くなる。段階3では
// たまに「講釈」モードで続けて語る。まわりの反応は笑える範囲で、
// 専門家を馬鹿にしすぎない。
const EXPERT_NAME = '芹沢';
const EXPERT_ANALYSIS = [
  '『{title}』は、メディウムの物質性をあえて前景化している。コンセプチュアルでありながら、身体性が強いのが面白い。',
  '『{title}』、表象の反復に差異が混じっている。見れば見るほどコンテクストがずれるタイプの作品だ。',
  '『{title}』はサイトスペシフィックな読みが可能だ。この美術館という場所自体が、作品の意味を変えている。',
  '『{title}』の色彩は、記号としての色と、物質としての色のあいだで揺れている。そこが批評的に豊かだ。',
  '『{title}』、ミニマルな構成なのに情報量が多い。反復と差異のリズムが効いている。',
  '『{title}』は鑑賞者の身体を巻き込む。インスタレーション的な時間性を持った絵画、と言えるかもしれない。',
  '『{title}』、ポップな表層の下に、かなり批評的な視線がある。笑えるのに、笑いだけでは終わらない。',
  '『{title}』は、描く行為そのものを主題化している。メディウムへの自己言及性が明確だ。',
];
const EXPERT_MORE = [
  '付け加えると、この作家は「下手さ」を方法として選んでいる。技術の放棄ではなく、技術への問いだ。',
  '歴史的に見ても、こういう素朴さの戦略は繰り返し現れる。ただ、ここまで徹底しているのは珍しい。',
  '重要なのは、作品が鑑賞者の「読み」を拒否し続けている点だ。意味が閉じない。',
];
const EXPERT_CLOSE = [
  '……とまあ、要するに、すごいということだ。うん。',
  '結論としては、今年見た中でも指折りの仕事だ。異論は認める。',
  '長くなった。だが、これでも端折っている。本当はもっと言える。',
];
const EXPERT_REACTIONS = [
  'へえー。',
  'わからんけど、すごそう。',
  '（小声で）長い…',
  'でも当たってる気もする。',
  'コンテクストって、何…',
  '先生、もう一杯どうぞ。',
];

function buildExpertConversation(residents, rnd, ctx) {
  if (!residents.length) return null;
  const titles = (ctx.workTitles && ctx.workTitles.length ? ctx.workTitles : [ctx.newestWorkTitle]).filter(Boolean);
  if (!titles.length) return null;
  const title = titles[Math.floor(rnd() * titles.length)];
  const stage = ctx.expertStage || 1;
  const lines = [{ name: EXPERT_NAME, stance: 'expert', text: pick(EXPERT_ANALYSIS, rnd).replace('{title}', title) }];
  // 講釈モード: 段階2でたまに一言足し、段階3では続けて語って締める
  const lecture = stage >= 3 ? rnd() < 0.5 : stage === 2 ? rnd() < 0.45 : false;
  if (lecture) {
    lines.push({ name: EXPERT_NAME, stance: 'expert', text: pick(EXPERT_MORE, rnd) });
    if (stage >= 3 && rnd() < 0.6) lines.push({ name: EXPERT_NAME, stance: 'expert', text: pick(EXPERT_CLOSE, rnd) });
  }
  if (rnd() < 0.8) {
    const r = residents[Math.floor(rnd() * residents.length)];
    lines.push({ name: r.name, stance: stanceOf(r), text: pick(EXPERT_REACTIONS, rnd) });
  }
  return lines.length >= 2 ? lines : null;
}

// ---- 話題のバリエーション: 愚痴以外の、色んな人の色んな会話 ----
const TOPIC_WORK = [
  '『{title}』、今日も見てきた。なんか、元気が出るんだよな。',
  '『{title}』の前、今日は人が多かった。人気が出てきたのかも。',
  '『{title}』、見るたびに違うところに目が行く。ふしぎ。',
];
const TOPIC_DRINK = [
  'ここのコーヒー、今日はちょっと濃い。……好きだけど。',
  '新しい飲み物が出たらしいよ。まだ試してないけど。',
  'お茶を飲むと、絵の見え方がゆっくりになる気がする。',
];
const TOPIC_WEATHER = [
  '外、雨の音がする。雨の日の美術館は落ち着くな。',
  '今日は晴れているらしいよ。人間が増えるかもね。',
  '寒くなってきた。ロビーが暖かくて助かる。',
];
const TOPIC_DAILY = [
  '昨日はよく眠れた。夢の中で絵を見てたけど。',
  '最近、朝型になってきた。広間が空いていて得した気分。',
  '昨日来たとき、ソファーで寝落ちしかけた。内緒ね。',
];
const TOPIC_RUMOR = [
  '聞いた？　広間のソファー、座ると長居する呪いがあるらしい。',
  '芹沢さん、今日も来るらしいよ。講釈の日かもしれない。',
  '誰か、人間に話しかけられたって言ってた。ほんとかどうか。',
];
const TOPIC_FOLLOW = [
  'いいなあ、それ。',
  'へえ、知らなかった。',
  '分かる。私もそう思ってた。',
  'それでそれで？',
  'ふふ、らしいね。',
];

function buildTopicConversation(residents, rnd, ctx) {
  if (residents.length < 2) return null;
  const titles = (ctx.workTitles && ctx.workTitles.length ? ctx.workTitles : [ctx.newestWorkTitle]).filter(Boolean);
  const kinds = ['drink', 'weather', 'daily', 'rumor'];
  if (titles.length) kinds.push('work', 'work');
  const kind = kinds[Math.floor(rnd() * kinds.length)];
  const bank = kind === 'work' ? TOPIC_WORK : kind === 'drink' ? TOPIC_DRINK
    : kind === 'weather' ? TOPIC_WEATHER : kind === 'daily' ? TOPIC_DAILY : TOPIC_RUMOR;
  // 柔らかい話題は、甘口〜中間の人が切り出しやすい（性格の反映）
  const soft = residents.filter((r) => r.strictness <= 0.55);
  const openerPool = kind === 'work' ? residents : (soft.length ? soft : residents);
  const a = openerPool[Math.floor(rnd() * openerPool.length)];
  let text = pick(bank, rnd);
  if (kind === 'work') text = text.replace('{title}', titles[Math.floor(rnd() * titles.length)]);
  const lines = [{ name: a.name, stance: 'chat', text }];
  const others = residents.filter((r) => r.id !== a.id);
  const b = others[Math.floor(rnd() * others.length)];
  if (b) lines.push({ name: b.name, stance: 'chat', text: pick(TOPIC_FOLLOW, rnd) });
  if (lines.length >= 2 && rnd() < 0.35) {
    lines.push({ name: a.name, stance: 'chat', text: pick(TOPIC_FOLLOW, rnd) });
  }
  return lines.length >= 2 ? lines : null;
}

// ---- 関係性の成長: よく一緒に話す二人（仲良し）の会話 ----
// 名前で呼び合い、二人だけの継続ネタが出る。ctx.topPairs は
// resident_life 側が過去の会話の共演回数から数えたペア。
const BUDDY_OPENERS = [
  '{partner}、今日も来たんだ。席、空けといたよ。',
  '{partner}、この前の話の続きだけどさ。',
  'お、{partner}。待ってた。',
  '{partner}、最近よく会うね。われわれ、仲良くなってない？',
];
const BUDDY_REPLIES = [
  'もちろん。あんたの話、途中だったし。',
  '仲良い自覚はある。認める。',
  '席の件、助かる。いつもありがとう。',
  '続き、聞かせて。コーヒー入れてくる。',
];

function buildBuddyConversation(residents, rnd, ctx) {
  const pairs = (ctx.topPairs || []).filter((pr) => pr.length === 2);
  if (!pairs.length) return null;
  const byName = new Map(residents.map((r) => [r.name, r]));
  const valid = pairs.filter((pr) => byName.has(pr[0]) && byName.has(pr[1]));
  if (!valid.length) return null;
  const [an, bn] = valid[Math.floor(rnd() * valid.length)];
  const lines = [
    { name: an, stance: 'chat', text: pick(BUDDY_OPENERS, rnd).replace('{partner}', bn) },
    { name: bn, stance: 'chat', text: pick(BUDDY_REPLIES, rnd) },
  ];
  // 二人の継続ネタ: 片方の過去の愚痴を、もう片方が覚えている
  if (rnd() < 0.4) {
    const mine = (ctx.pastGrumbles || []).filter((p) => p.name === an || p.name === bn);
    if (mine.length) {
      const g = mine[Math.floor(rnd() * mine.length)];
      const other = g.name === an ? bn : an;
      const q = String(g.text || '').replace(/。$/, '');
      const short = q.length > 16 ? q.slice(0, 16) + '…' : q;
      if (short) lines.push({ name: other, stance: 'chat', text: `そういえばあんた、前も『${short}』って言ってたね。` });
    }
  }
  return lines;
}

function pick(list, rnd) {
  return list[Math.floor(rnd() * list.length)];
}
function pickPerson(pool, exclude, rnd) {
  const cands = pool.filter((r) => !exclude.includes(r.id));
  if (!cands.length) return null;
  return cands[Math.floor(rnd() * cands.length)];
}

// 段階ごとに、返し手のバンクへ少しずつ新しい色を足す。
function banksFor(stage) {
  const soothes = [...SOOTHES];
  const corrects = [...CORRECTS];
  const bystanders = [...BYSTANDERS];
  if (stage >= 2) { soothes.push(...MEMORY_SOOTHES); corrects.push(...MEMORY_CORRECTS); }
  if (stage >= 3) { soothes.push(...SOOTHES3); bystanders.push(...INSIDE_JOKES); }
  return { soothes, corrects, bystanders };
}

// 住人リストから1件の会話を作る。戻り値は lines: [{name, stance, text}]。
// ctx: { stage, history: {名前: {grumbles, softened, soothes, corrects}},
//        pastGrumbles: [{name, text}], newestWorkTitle }
// 話者が足りなければ null。
function buildConversation(residents, rnd = Math.random, ctx = {}) {
  const stage = ctx.stage || 1;
  const history = ctx.history || {};
  const banks = banksFor(stage);
  const byStance = { grumbler: [], soother: [], corrector: [], bystander: [] };
  for (const r of residents) byStance[stanceOf(r)].push(r);

  // ---- 色んな人の、色んな会話（愚痴フローに入る前の抽選） ----
  // 専門家は低頻度。仲良しペアと話題のバリエーションも、たまに起きる。
  if (ctx.expertStage && rnd() < 0.12) {
    const c = buildExpertConversation(residents, rnd, ctx);
    if (c) return c;
  }
  if (stage >= 2 && (ctx.topPairs || []).length && rnd() < 0.20) {
    const c = buildBuddyConversation(residents, rnd, ctx);
    if (c) return c;
  }
  if (rnd() < 0.25) {
    const c = buildTopicConversation(residents, rnd, ctx);
    if (c) return c;
  }

  if (!byStance.grumbler.length) return null;
  const responders = [...byStance.soother, ...byStance.corrector, ...byStance.bystander];
  if (!responders.length) return null;

  const softenedOf = (name) => (history[name] || {}).softened || 0;

  // ---- 開口一番 ----
  let g = null;
  let openerText = null;
  let openerStance = 'grumbler';
  // 段階2からたまに、なだめ役が小さく愚痴る（役割は固定しきらない）
  if (stage >= 2 && byStance.soother.length && rnd() < 0.15) {
    g = pickPerson(byStance.soother, [], rnd);
    if (g) openerText = pick(MILD_GRUMBLES, rnd);
  }
  if (!g) {
    g = pickPerson(byStance.grumbler, [], rnd);
    if (!g) return null;
    const soft = softenedOf(g.name);
    // なだめ・訂正され続けた愚痴役は、たまに自分から人間をかばう
    if (soft >= 3 && rnd() < 0.4) {
      const lines = [{ name: g.name, stance: 'defend', text: pick(GRUMBLER_DEFENDS, rnd) }];
      const used = [g.id];
      const b = pickPerson([...byStance.bystander, ...byStance.soother], used, rnd);
      if (b) { lines.push({ name: b.name, stance: stanceOf(b), text: pick(DEFEND_REACTIONS, rnd) }); used.push(b.id); }
      const g2 = pickPerson(byStance.grumbler, used, rnd);
      if (g2 && rnd() < 0.6) lines.push({ name: g2.name, stance: 'grumbler', text: pick(GRUMBLES, rnd) });
      return lines.length >= 2 ? lines : null;
    }
    if (stage >= 3 && rnd() < 0.3) { openerText = pick(CALM_OPENERS, rnd); openerStance = 'chat'; }
    else if (soft >= 3 && rnd() < 0.5) openerText = pick(GRUMBLES_SOFT, rnd);
    else if (stage === 2 && rnd() < 0.4) openerText = pick(MEMORY_GRUMBLES, rnd);
    else if (stage >= 3 && rnd() < 0.45) openerText = pick(MEMORY_GRUMBLES, rnd);
    else openerText = pick(GRUMBLES, rnd);
  }

  const used = [g.id];
  const lines = [{ name: g.name, stance: openerStance, text: openerText }];

  // 返し手のセリフ。段階が進むと、新作への言及や継続ネタが混ざる。
  const textFor = (person) => {
    const st = stanceOf(person);
    if (st === 'corrector') {
      if (stage >= 3 && (ctx.pastGrumbles || []).length && rnd() < 0.35) {
        const mine = ctx.pastGrumbles.filter((p) => p.name === g.name);
        if (mine.length && rnd() < 0.7) {
          const q = String(mine[Math.floor(rnd() * mine.length)].text || '').replace(/。$/, '');
          const short = q.length > 16 ? q.slice(0, 16) + '…' : q;
          if (short) return `前も言ってたよ、『${short}』って。`;
        }
        return pick(CALLBACKS, rnd);
      }
      if (stage >= 2 && ctx.newestWorkTitle && rnd() < 0.22) {
        return `『${ctx.newestWorkTitle}』の前、この前 人間が長く立ってたよ。全部が全部じゃない。`;
      }
      return pick(banks.corrects, rnd);
    }
    if (st === 'soother') {
      if (stage >= 2 && ctx.newestWorkTitle && rnd() < 0.18) {
        return `新作の『${ctx.newestWorkTitle}』、人間にも気になってる人はいるみたいだよ。`;
      }
      return pick(banks.soothes, rnd);
    }
    return pick(banks.bystanders, rnd);
  };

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
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
  } else if (pattern === 1) {
    // 愚痴 → 訂正
    const c = addResponder(['corrector', 'soother', 'bystander']);
    if (c) lines.push({ name: c.name, stance: stanceOf(c), text: textFor(c) });
  } else if (pattern === 2) {
    // 愚痴 → 同調 → なだめ or 訂正
    const g2 = addResponder(['grumbler']);
    if (g2) lines.push({ name: g2.name, stance: 'grumbler', text: pick(GRUMBLE_AGREE, rnd) });
    const s = addResponder(['soother', 'corrector']);
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
  } else if (pattern === 3) {
    // 愚痴 → なだめ → 愚痴り手が少し折れる
    const s = addResponder(['soother', 'corrector']);
    if (s) {
      lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
      lines.push({ name: g.name, stance: 'grumbler', text: pick(CONCEDES, rnd) });
    }
  } else {
    // 愚痴 → 傍観者の脱線 → なだめ
    const b = addResponder(['bystander', 'soother']);
    if (b) lines.push({ name: b.name, stance: stanceOf(b), text: textFor(b) });
    const s = addResponder(['soother', 'corrector']);
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
  }

  return lines.length >= 2 ? lines : null;
}

module.exports = { buildConversation, stanceOf, EXPERT_NAME };
