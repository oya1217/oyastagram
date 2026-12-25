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
// - ただし「作品への批評」は別枠（本人が明示的に希望）: 後半の生成型
//   セクション（辛辣／褒め／哲学／問い）を参照。対象は作品のみ、作者個人への
//   攻撃はしない。

const { loadBank: loadWordBank } = require('./word');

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

// 愚痴フローでも「返しを受けて、もう一言」を足すための文（キャッチボール）。
// 愚痴り手がなだめ・訂正を受けて返す言葉と、折れた言葉への温かい返し。
const GRUMBLE_FOLLOWUPS = [
  '……まあ、そうかもな。',
  'へえ、そうなの。それは知らなかった。',
  'ふーん。……少し気が済んだ。',
  'そう言われると、弱いな。',
  '……じゃあ、もう少しだけ様子を見る。',
];
const CONCEDE_REPLIES = [
  'うん、それでいいと思う。',
  '分かってくれて嬉しいよ。',
  'まあ、たまには愚痴も言おう。聞くから。',
  'うんうん。……コーヒーでも飲む？',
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
  if (lines.length >= 2) lines.topicId = 'role:expert';
  return lines.length >= 2 ? lines : null;
}

// ---- 固有名詞（美術史・哲学）の参照 ----
// 【厳守・作者本人の明言】名前出しをしてよいのは、本人と個人的な繋がりの
// ない、歴史的・遠い著名人物のみ（美術史・哲学の文脈）。
// 本人の知人・友人・仕事仲間など、本人と個人的な繋がりのある実在人物は、
// 理由を問わず絶対に生成に出さない。音楽アーティスト名も出さない。
// 住人が口にする固有名詞は、あくまで架空の住人自身の嗜好・教養として書く
// （作者本人の好みの断定にはしない）。
const ART_NAMES = ['デュシャン', 'ウォーホル', 'ジャコメッティ', 'モネ', 'フェルメール', 'ピカソ', 'セザンヌ', 'マティス', 'クレー', 'ミロ', 'ロスコ', 'ポロック', 'バスキア', '村上隆', '草間彌生'];
const ART_MOVEMENTS = ['印象派', 'ダダ', 'シュルレアリスム', 'ポップアート', 'ミニマリズム', 'キュビスム', '抽象表現主義', 'コンセプチュアル・アート'];
const PHIL_NAMES = ['レヴィナス', 'カント', 'デリダ', 'ドゥルーズ'];
const ART_CONCEPTS = ['レディメイド', '崇高', '差異と反復', 'アウラ', 'シミュラークル'];

// ---- 日常の話題: 愚痴以外の、色んな人の色んな会話 ----
// 美術館・人間・作品の話ばかりにならないよう、話題のプールを大きく広げた。
// 各話題は小さなバンク＋スロット（{food} など）で文面をばらけさせる。
// 会話の型（shape）も複数用意し、話題ごとに付きやすい型を指定する:
//   chat     報告→相づち（基本形）
//   surprise 報告→驚き
//   question 質問→答え（たまに的外れ）
//   consult  相談→助言（たまに役に立たない）
//   memory   思い出話→温かい相づち
//   rumor    うわさ→真偽不明のまま終わる
//   declare  宣言→応援
// 重み（w）は均し気味にして、1つの話題が支配的にならないようにする。
const LIFE_FOODS = ['カレーライス', 'おにぎり', '焼き魚', '味噌汁とごはん', 'パスタ', 'サラダ', '餃子', 'ラーメン', '親子丼', 'サンドイッチ', 'うどん', 'おでん', 'トースト', '納豆ごはん', '野菜炒め', '肉じゃが'];
const LIFE_DRINKS = ['コーヒー', 'お茶', '麦茶', 'オレンジジュース', '炭酸水', 'ホットミルク'];
const LIFE_PLACES = ['駅前のパン屋', '川沿いの道', '図書館', '小さな公園', '商店街', '裏の路地', '橋の上', '駅のホーム'];
const LIFE_THINGS = ['傘', '手帳', '湯のみ', '靴下', '鉛筆', '観葉植物', '眼鏡ケース', 'トートバッグ'];

const LIFE_TOPICS = [
  { id: 'weather', w: 3, openers: [
    '外、雨の音がする。雨の日は、家の中の音がよく聞こえる。',
    '今日は風が強い。洗濯物が踊ってた。',
    '寒くなってきたね。そろそろ厚い上着の出番だ。',
    '季節が変わる境目って、体が先に気づく気がする。',
    '今日は晴れてるらしい。窓の光で分かった。',
    '雪の予報が出てる。ほんとかどうかは、明日のお楽しみ。',
    '夕焼けがすごかった。あれを見ると、一日が帳消しになる。',
    '今日は湿度が高い。髪が言うことを聞かない。',
    { t: 'ねえ、今日って何月だっけ。季節の感覚が消えてる。', s: 'question', a: ['たぶん、境目の月だよ。', 'カレンダーより体に聞いたほうが早い。'] },
  ] },
  { id: 'forecast', w: 2, openers: [
    '天気予報、今日は外れたね。傘、持って損した。',
    '予報は雨だったのに晴れた。予報する人も人間だ、許す。',
    '明日の予報、当たる気がしない。でも一応、傘は持つ。',
    '降水確率30%って、降るの降らないの、どっちなんだ。',
    '予報が当たった日は、ちょっと誇らしい。私の予報じゃないけど。',
    '天気予報って、毎日外れても毎日見る。信頼って不思議だ。',
  ] },
  { id: 'food', w: 3, openers: [
    'お昼、{food}にした。今日は当たりの日。',
    '最近、{food}ばっかり食べてる。飽きないのが不思議。',
    '甘いものが食べたい。理由はない。体が言ってる。',
    '新しいお菓子を試した。……普通だった。普通は大事。',
    '{drink}、今日は当たりの濃さ。作った人に感謝したい。',
    '食べ物の話をすると、だいたい元気になる。単純な仕組みだ。',
    { t: 'おなかがすく時間って、なんで毎日ほぼ同じなんだろう。', s: 'question', a: ['体に時計が入ってるんだよ。', '習慣の力だね。たぶん。'] },
  ] },
  { id: 'meal', w: 2, openers: [
    '昨日の夜、{food}だった。夢にまで出てきた。',
    '昨日のごはん、思い出せない。食べたはずなのに。',
    '昨日は奮発して{food}。今日は質素にいく。帳尻。',
    '昨日の{food}、少しだけ残してある。今夜の楽しみ。',
    { t: '昨日のごはんの話、需要ある？', s: 'question', a: ['ある。ごはんの話は平和だ。', '聞くよ、言ってみて。'] },
  ] },
  { id: 'dream', w: 2, openers: [
    '夢で{place}を歩いてた。知らない場所なのに懐かしかった。',
    '夢の中で絵を見た。起きたら、どんな絵か忘れてた。',
    '夢で飛んだ。飛ぶ夢は、いつも少しだけ怖い。',
    '昨日の夢、登場人物が全員知らない人だった。豪華なキャストだ。',
    '夢の話は、話した瞬間に半分消える。儚いコンテンツだ。',
    { t: '夢って、なんであんなに辻褄が合わないのに納得できるんだろう。', s: 'question', a: ['夢の中では批評家が休んでるんだよ。', '起きたあとに頭が編集してるらしいよ。'] },
  ] },
  { id: 'memory', w: 3, openers: [
    { t: '子どものころ、雨の日は長靴で水たまりに入るのが仕事だった。', s: 'memory' },
    { t: '昔、近所に小さな駄菓子屋があってね。10円の使い道に本気だった。', s: 'memory' },
    { t: '子どものころの夏休みは、永遠に続くと思ってた。', s: 'memory' },
    { t: '昔の家には、夕方になると誰かのごはんの匂いがしてた。', s: 'memory' },
    { t: '小さいころ、雲の形で物語を作るのが得意だった。今も少しできる。', s: 'memory' },
    { t: '思い出って、色だけ残って、形はあいまいになるね。', s: 'memory' },
    { t: '子どものころ怖かった場所、大人になるとただの路地だったりする。', s: 'memory' },
  ] },
  { id: 'oldtrend', w: 2, openers: [
    { t: '昔、みんなが同じ歌を口ずさんでた時代があったんだよ。', s: 'memory' },
    { t: '流行ってた髪型、今見ると不思議な形をしてる。でも当時は本気だった。', s: 'memory' },
    { t: '昔の雑誌の広告、文字がぎっしりで面白いんだ。今のと全然違う。', s: 'memory' },
    { t: '流行は巡るって言うけど、巡ってきたときに笑えるのがいい。', s: 'memory' },
    { t: '昔は電話が家に一台で、かかってくるたびに家中の人が走った。', s: 'memory' },
  ] },
  { id: 'town', w: 3, openers: [
    '散歩の途中で、知らない路地に入った。少しだけ冒険だった。',
    '電車で、向かいの人が同じ本を読んでた。親近感だけ先に生まれた。',
    '{place}の前を通ったら、いい匂いがした。寄り道の理由は十分だ。',
    '買い物の帰り、袋が重くて、自分の買いすぎを反省した。学習はしない。',
    '駅前の花屋、花の並びが変わってた。季節が動いてる証拠だ。',
    '近所の猫に挨拶した。今日は無視された。関係は続く。',
    { t: '散歩の最適な距離って、どれくらいだと思う？', s: 'question', a: ['疲れる一歩手前、だね。', '帰り道を考え始めたら、もう遠い。'] },
  ] },
  { id: 'body', w: 2, openers: [
    '肩がこってる。肩って、なんであんなに仕事を背負うんだ。',
    '今日は体が軽い。こういう日は大事に使いたい。',
    '腰が「そろそろ休め」と言っている。聞こえないふりは限界だ。',
    '歩くと調子が出る。体は単純なところが可愛い。',
    { t: '眠い。でも寝たくない。この気持ち、どうしたらいい？', s: 'consult' },
    { t: '最近、目が疲れる。休ませ方、知らない？', s: 'consult' },
  ] },
  { id: 'worry', w: 2, openers: [
    '小さい悩みは、小さいからこそ長く居座る。厄介だ。',
    { t: 'やらなきゃいけないことが、頭の隅でずっと光ってる。どうする？', s: 'consult' },
    { t: '返事をしていない手紙がある。気になってるのに動けない。', s: 'consult' },
    { t: '決められないことがある。コインで決めるのは、ありだと思う？', s: 'question', a: ['あり。投げた瞬間に本音が出るから。', 'なし。コインのせいにしたくなる。'] },
  ] },
  { id: 'brag', w: 2, openers: [
    { t: '自慢していい？　私の{thing}、かなりいいんだ。', s: 'declare' },
    { t: '最近のお気に入りは{thing}。見るたびに機嫌がよくなる。', s: 'declare' },
    { t: '好きなものは声を大にして言いたい。{art}の線、ずっと見ていられる。', s: 'declare' },
    { t: '私の散歩コース、実はかなり優秀だ。自慢の景色がある。', s: 'declare' },
    { t: '推しを語るとき、人はなぜ早口になるんだろう。', s: 'question', a: ['情報量が愛に比例するから。', '止め方が分からないんだよ。'] },
  ] },
  { id: 'rumor', w: 2, openers: [
    { t: '聞いた？　広間のソファー、座ると長居する呪いがあるらしい。', s: 'rumor' },
    { t: '誰か、人間に話しかけられたって言ってた。ほんとかどうか。', s: 'rumor' },
    { t: '駅前の店、来月で閉まるらしい。……らしい、の話だけど。', s: 'rumor' },
    { t: 'この美術館、夜中に絵が動くって噂、誰が言い出したんだろう。', s: 'rumor' },
    { t: 'ベンチの端の席、座ると眠くなるって話。検証は各自で。', s: 'rumor' },
    { t: '新しい住人が来るって噂。来たら、まず名前を覚えるのが大変だ。', s: 'rumor' },
  ] },
  { id: 'smallevent', w: 3, openers: [
    { t: '今日、傘を拾った。交番じゃなくて、持ち主が走ってきた。映画みたいだった。', s: 'surprise' },
    { t: '落とし物の手袋、フェンスの上に置いてあった。誰かの優しさを見た。', s: 'surprise' },
    { t: '迷子の子どもがいたけど、すぐにお母さんが来た。あの安堵感、すごい。', s: 'surprise' },
    { t: '今日、虹を見た。写真は撮らなかった。目に焼き付けた派だ。', s: 'surprise' },
    { t: '小銭を落として、全部溝にはまった。……全部だよ？', s: 'surprise' },
    { t: '知らない人に道を聞かれた。ちゃんと答えられた。今日の私、偉い。', s: 'surprise' },
  ] },
  { id: 'hope', w: 2, openers: [
    { t: '今年こそ、朝型になる。……毎年言ってるけど、今年こそ。', s: 'declare' },
    { t: 'いつか、海の見える場所で一週間ぼーっとしたい。', s: 'declare' },
    { t: '小さな鉢植えを育てたい。今度こそ枯らさない。', s: 'declare' },
    { t: '来月は、本を3冊読む。宣言すると、少し本気になる。', s: 'declare' },
    { t: 'いつか自分の部屋に、絵を一枚だけ飾りたい。選ぶのに一年かかりそう。', s: 'declare' },
  ] },
  { id: 'wordplay', w: 2, openers: [
    { t: 'なぞなぞ。パンはパンでも、食べられないパンは？', s: 'question', a: ['フライパン！', 'えーと……シャンプー？（惜しい）'] },
    { t: '回文を考えてた。「たけやぶやけた」には勝てない。あれは完成してる。', s: 'chat' },
    { t: '言葉遊びは、頭の散歩だと思う。行き先がないのがいい。', s: 'chat' },
    { t: '「あした」と「きのう」、言葉の響きはどっちが好き？', s: 'question', a: ['あした。ひらがなの丸さがいい。', 'きのう。少し寂しいのが味だ。'] },
    { t: '新しい言葉を作った。「ねむうま」＝眠いけど美味しい、の略。広めたい。', s: 'declare' },
  ] },
  { id: 'acquaintance', w: 2, openers: [
    '駅前の花屋の人、今日も元気だった。あの人の声で一日が始まる気がする。',
    '隣のベンチのおじいさん、最近は将棋の本を読んでる。強いのかは不明。',
    'いつものパンの店の人、髪を切ってた。言うか迷って、言わなかった。',
    '図書館の受付の人、おすすめの本をそっと教えてくれる。名ガイドだ。',
    '散歩で会う犬、名前は知らない。でも向こうは私を知ってる顔をする。',
  ] },
  { id: 'arthistory', w: 1, openers: [
    'この前、図録で{art}の作品を見た。ページの中でも存在感がすごい。',
    '{movement}の話を聞いてから、絵の見え方が少し変わった。',
    '{art}の線って、迷いがないのに冷たくない。不思議なバランスだ。',
    '{concept}って言葉、覚えたての頃は意味が分からなかった。今も半分くらい。',
    '{phil}の本、少しだけ読んだ。難しくて、でも嫌いじゃない。',
    '有名な絵を「有名だから」で終わらせたくない。ちゃんと見ると、だいたい変な絵だ。',
  ] },
  { id: 'work', w: 1, openers: [
    '『{title}』、今日も見てきた。なんか、元気が出るんだよな。',
    '『{title}』の前、今日は人が多かった。人気が出てきたのかも。',
    '『{title}』、見るたびに違うところに目が行く。ふしぎ。',
  ] },
  { id: 'drink', w: 1, openers: [
    'ここのコーヒー、今日はちょっと濃い。……好きだけど。',
    '新しい飲み物が出たらしいよ。まだ試してないけど。',
    'お茶を飲むと、絵の見え方がゆっくりになる気がする。',
    '飲み物は、温かいうちが一番だ。当たり前だけど、よく忘れる。',
  ] },
];

// 型ごとの返しバンク
const SHAPE_REPLIES = {
  chat: [
    'いいなあ、それ。', 'へえ、知らなかった。', '分かる。私もそう思ってた。',
    'それでそれで？', 'ふふ、らしいね。', 'うんうん。', 'それはいい話だ。',
    '今日のあなた、なんか機嫌がいいね。', 'ふーん。……で、続きは？',
  ],
  surprise: [
    'えっ、ほんとに？', 'まさか。', 'それはすごい。', 'へえー、そんなことが。',
    'うそみたいな話だね。', '続きが気になる。', 'わあ。', 'それは事件だ。',
  ],
  answer: [
    'たぶん、そういう仕組みなんだよ。', '諸説あるけど、だいたい当たってると思う。',
    '答えは単純で、慣れだね。', '専門家に聞くのが早いけど、あの人は長いからな。',
  ],
  offtarget: [
    'たぶん、気のせいだと思う。', 'それより、お茶が冷めちゃうよ。',
    'うーん、雲行きが怪しいね。（話を聞いていない）', '答えは風の中だ。……たぶん。',
    '分かったような、分からないような。',
  ],
  advice: [
    'まず寝よう。だいたいのことは寝ると小さくなる。',
    '書き出してみるといいよ。頭の中だけだと大きくなるから。',
    '三分の一だけやってみる。全部やろうとするから重いんだ。',
    '温かいものを飲んでから考えよう。順番が大事。',
    '明日、もう一度だけ考える。それで決まらなかったら、保留でいい。',
  ],
  adviceBad: [
    '気にするな、で済ませたいところだけど、済まないやつだね、それ。',
    'とりあえず棚の上に置いとこう。心の棚だけど。',
    '私なら寝る。解決はしない。でも寝る。',
    '誰かに丸投げ……は、だめか。だめだね。',
  ],
  memory: [
    'いいなあ、そういうの。', '懐かしいね。', 'へえ、昔はそうだったんだ。',
    'その話、前にも聞いた気がする。でも好き。', '思い出話は、何度聞いてもいいやつがある。',
    'その頃に戻りたい？　……私は、今のほうがいいかな。話は好きだけど。',
  ],
  rumor: [
    'ほんとかどうかは、置いといて。', '出どころは不明のままにしよう。',
    '信じる信じないは、五分五分ってことで。',
    '広めないほうがいいんだろうけど、広めたい気持ちもある。',
    '噂は噂のままが、一番長生きするんだよ。',
  ],
  declare: [
    'いいじゃないか。応援する。', '楽しみだね。', '宣言した時点で、半分叶ってるよ。',
    'おお、大きく出た。嫌いじゃない。', 'その意気だ。経過報告、待ってる。',
  ],
};
const LIFE_CLOSERS = [
  'まあ、そんな日もある。', '……なんでもない。つぶやき。',
  'さて、絵でも見に行くか。', 'という、今日の報告でした。',
  'ふふ、自分でも何が言いたいか分からない。',
];
// キャッチボール用の返し: 相手の返事を「受けて」続けるための文。
// 言いっぱなしの交代ではなく、前の言葉への反応として読めるものを集める。
const LIFE_REACTS = [
  'へえ、そうなんだ。', 'なるほど、そういうことか。', 'それは知らなかった。',
  'うんうん、分かる。', 'そう来たか。', 'たしかに、言われてみれば。',
  'へえ。……ちょっと気になってきた。', 'そうなんだ。教えてくれてありがとう。',
  'あはは、それは分かる。', 'うん、それで？',
];
const LIFE_BUILDS = [
  'あと、それで思い出したんだけど。', '私もこの前、似たことがあってね。',
  '続きがあって。', 'それで言うと、私は逆の経験をしたことがある。',
  'あ、それ分かる。私もだいたい同じだよ。', '聞いてて思い出した。私もね。',
];
const LIFE_CHIMES = [
  '二人の話、聞いてた。いい話だね。', 'ちょっと混ざっていい？　私もそう思う。',
  'へえ、そんな話になってたの。', '分かる、その感じ。', '横で聞いてて、うなずいちゃった。',
];

// ---- 実際の天気に寄せた天気の話題（東京・Open-Meteo の実況） ----
// ctx.weather（resident_life が lib/weather から入れる）があるとき、
// 「天気」「予報」の話題は、ランダムな天気ではなく実際の状態の文を
// 大半（85%）使う。スロット: {cond}=状態（晴れ/くもり/雨/雪）、
// {tcur}=現在の気温、{tmax}=今日の最高、{tmin}=今日の最低。
// 最高気温が8度未満の日は、寒さの文も混ぜる。ctx.weather が無ければ
// 従来どおり LIFE_TOPICS の汎用バンク（季節の文）になる。
const WEATHER_BANKS = {
  sunny: [
    '今日は{cond}。窓の光が気持ちいい。洗濯物もよく乾きそうだ。',
    '外は{cond}だって。最高{tmax}度だそうだ。散歩日和だな。',
    '晴れた日は、絵の色が少し明るく見える気がする。',
    '{cond}の日は、人間が増えるらしいよ。観察日和だ。',
    '予報どおり{cond}だね。予報が当たると、少し誇らしい。',
    { t: 'ねえ、今日みたいに晴れた日は、何をするのが正解なんだろう。', s: 'question', a: ['散歩。正解はだいたい散歩。', '洗濯。地味だけど強い。'] },
  ],
  cloudy: [
    '今日は{cond}。光がやわらかくて、絵が落ち着いて見える。',
    'くもりの日は影が薄くて、物の形が素直に見える気がする。',
    '最高{tmax}度か。くもりだと、体感はもう少し低く感じる。',
    '予報どおり{cond}だね。静かな一日になりそうだ。',
    { t: 'くもりの日って、晴れの準備なのか、雨の予告なのか、どっちなんだろう。', s: 'question', a: ['どっちでもない。くもりの日は、くもりの日だよ。', '明日の天気次第だね。'] },
  ],
  rain: [
    '外、雨の音がする。{cond}の日は、家の中の音がよく聞こえる。',
    '今日は雨だね。傘の出番だ。人間は雨の日は来ないらしいけど。',
    '雨の日の美術館は静かでいい。来る人は本気の人だけだ。',
    '窓に雨の跡。外の景色が少し滲んで見える。',
    '予報どおり雨だね。傘、持って正解だった。',
    { t: '雨の日は、なんで少し眠くなるんだろう。', s: 'question', a: ['気圧のせいらしいよ。', '雨の音が子守唄なんだよ。'] },
  ],
  snow: [
    '雪だ。音が吸い込まれる感じがする。静かだね。',
    '外は{cond}。積もるかな。明日の朝が楽しみだ。',
    '雪の日は、世界が少し明るい。反射ってすごい。',
    '予報どおり{cond}だ。足元に気をつけて帰らないと。',
    { t: '雪の日に美術館に来る人間って、相当だよね。', s: 'question', a: ['本気の人だね。', 'たまたま近所の人かもしれない。'] },
  ],
};
const WEATHER_COLD_LINES = [
  '最高でも{tmax}度だって。寒い。温かい飲み物が正義の日だ。',
  '寒い日は、広間も少し静かな気がする。',
  '今日は寒い。最低{tmin}度だそうだ。肩がこるわけだ。',
];
function weatherBank(wx) {
  const base = WEATHER_BANKS[wx.key] || WEATHER_BANKS.cloudy;
  if (wx.max != null && wx.max < 8) return [...base, ...WEATHER_COLD_LINES];
  return base;
}

function resolveLifeSlots(text, ctx, rnd) {
  const titles = (ctx.workTitles && ctx.workTitles.length ? ctx.workTitles : [ctx.newestWorkTitle]).filter(Boolean);
  if (ctx.weather) {
    const wx = ctx.weather;
    text = text
      .replace(/\{cond\}/g, wx.label || '')
      .replace(/\{tcur\}/g, wx.temp != null ? String(Math.round(wx.temp)) : '')
      .replace(/\{tmax\}/g, wx.max != null ? String(Math.round(wx.max)) : '')
      .replace(/\{tmin\}/g, wx.min != null ? String(Math.round(wx.min)) : '');
  }
  return text
    .replace(/\{food\}/g, () => pick(LIFE_FOODS, rnd))
    .replace(/\{drink\}/g, () => pick(LIFE_DRINKS, rnd))
    .replace(/\{place\}/g, () => pick(LIFE_PLACES, rnd))
    .replace(/\{thing\}/g, () => pick(LIFE_THINGS, rnd))
    .replace(/\{art\}/g, () => pick(ART_NAMES, rnd))
    .replace(/\{movement\}/g, () => pick(ART_MOVEMENTS, rnd))
    .replace(/\{phil\}/g, () => pick(PHIL_NAMES, rnd))
    .replace(/\{concept\}/g, () => pick(ART_CONCEPTS, rnd))
    .replace(/\{title\}/g, () => (titles.length ? pick(titles, rnd) : 'あの絵'));
}

function buildLifeConversation(residents, rnd, ctx) {
  if (residents.length < 2) return null;
  // 話題は重み付き抽選。重みの差は小さくして、支配的な話題を作らない。
  let total = 0;
  for (const t of LIFE_TOPICS) total += t.w;
  let x = rnd() * total;
  let topic = LIFE_TOPICS[LIFE_TOPICS.length - 1];
  for (const t of LIFE_TOPICS) { x -= t.w; if (x <= 0) { topic = t; break; } }
  // 天気・予報の話題は、実際の天気が分かれば大半を実況の文にする
  let openers = topic.openers;
  if ((topic.id === 'weather' || topic.id === 'forecast') && ctx.weather && ctx.weather.key && rnd() < 0.85) {
    openers = weatherBank(ctx.weather);
  }
  const raw = pick(openers, rnd);
  const op = typeof raw === 'string' ? { t: raw, s: 'chat' } : raw;
  const shape = op.s || 'chat';
  // 柔らかい話題は、甘口〜中間の人が切り出しやすい（性格の反映）
  const soft = residents.filter((r) => r.strictness <= 0.6);
  const a = pick(soft.length && rnd() < 0.7 ? soft : residents, rnd);
  const lines = [{ name: a.name, stance: 'chat', text: resolveLifeSlots(op.t, ctx, rnd) }];
  const others = residents.filter((r) => r.id !== a.id);
  const b = pick(others, rnd);
  if (!b) return null;
  let reply;
  if (shape === 'question') {
    reply = (op.a && rnd() < 0.6) ? pick(op.a, rnd) : (rnd() < 0.5 ? pick(SHAPE_REPLIES.answer, rnd) : pick(SHAPE_REPLIES.offtarget, rnd));
  } else if (shape === 'consult') {
    reply = rnd() < 0.7 ? pick(SHAPE_REPLIES.advice, rnd) : pick(SHAPE_REPLIES.adviceBad, rnd);
  } else {
    reply = pick(SHAPE_REPLIES[shape] || SHAPE_REPLIES.chat, rnd);
  }
  lines.push({ name: b.name, stance: 'chat', text: reply });
  // キャッチボール: 返事を「受けて」言い出しっぺがもう一言返し、
  // さらに相手が乗せたり、三人目が混ざったりして、4〜6行に育てる。
  // （言いっぱなしの交代にしない、という作者の追加指示）
  if (rnd() < 0.85) lines.push({ name: a.name, stance: 'chat', text: pick(LIFE_REACTS, rnd) });
  if (lines.length >= 3 && rnd() < 0.6) lines.push({ name: b.name, stance: 'chat', text: pick(LIFE_BUILDS, rnd) });
  if (lines.length >= 4 && rnd() < 0.4) {
    const rest = others.filter((r) => r.id !== b.id);
    if (rest.length) {
      const c = pick(rest, rnd);
      lines.push({ name: c.name, stance: 'chat', text: pick(LIFE_CHIMES, rnd) });
    }
  }
  if (rnd() < 0.35) lines.push({ name: a.name, stance: 'chat', text: pick(LIFE_CLOSERS, rnd) });
  lines.topicId = 'life:' + topic.id;
  lines.shapeId = shape;
  return lines;
}

// ---- 話し合い（議論）型 ----
// 一言＋反応ではなく、同じ話題について複数人が、前の人の主張を受けて
// 言い合う型。話題の種（seed）ごとに主張（claim）と核になる言葉（kw）を
// 用意し、賛成・反対・部分同意・具体例・問い返し・脱線の返しが {kw} を
// 受けて接続するように組み立てる。6〜9行、話者は3〜5人。
// たまに役割のある住人（批評家・哲学者など）が混ざり、子どもが
// 「なんで？」でかき混ぜることもある。
const DISCUSS_BANKS = {
  agree: [
    '分かる。{kw}の良さは、そこだよね。',
    '同意。{kw}って、理屈より先に体に来る。',
    '私もそっち派。{kw}は裏切らない。',
  ],
  disagree: [
    '私は逆だな。{kw}じゃなくても、いいものはいい。',
    'うーん、{kw}にこだわりすぎじゃない？',
    '反対まではいかないけど、{kw}が全てとは思えない。',
  ],
  partial: [
    '{kw}の話は分かる。でも、場合による、が本音。',
    '半分は賛成。残り半分は、その日の気分による。',
    '{kw}も大事。でも、それ以外も同じくらい大事だと思う。',
  ],
  example: [
    'この前、{kw}で印象が変わったことがあってね。',
    '具体例を出すと、{kw}の話はだいたい例外から始まる。',
    '私の経験では、{kw}は当たり外れの差が大きい。',
  ],
  ask: [
    'そもそも、{kw}って誰が決めたんだろう。',
    'じゃあ、{kw}の「いい」って、何で測るの？',
    '{kw}の話、答えはあるの？　ないなら、ないでいいけど。',
  ],
  derail: [
    'その話、コーヒーが冷める前に終わる？',
    '議論の前に言うと、私はおなかがすいてる。',
    'みんな真剣だね。……私は半分くらいついてきてる。',
  ],
};
const DISCUSS_CLOSE = [
  'まあ、どっちもあり、で落ち着こう。',
  '結論は出ない。でも、話した分だけ少し分かった。',
  '平行線も、並んでいれば景色としては悪くない。',
];
const DISCUSSION_SEEDS = [
  { id: 'big', kw: '大きい絵', claims: ['絵は大きいほうがいいと思う。迫力で圧倒される感じが好きだ。', '私は大きい絵に弱い。近づいても遠くからも、ずっと見ていられる。'],
    disagree: ['小さい絵の、近づかないと見えない感じも好きだけどな。'],
    example: ['この前、小さい絵の前でしゃがんで見た。あれは宝探しみたいだった。'] },
  { id: 'quiet', kw: '静かな美術館', claims: ['美術館は静かなほうがいい。ざわざわしてると絵に集中できない。', '美術館は、静かであるほど絵がよく見えると思う。'],
    disagree: ['少しざわついてるほうが、生きてる感じがして好きだな。'],
    partial: ['静けさは好き。でも、子どもの声くらいはあってほしい。'] },
  { id: 'coffee', kw: '濃いコーヒー', claims: ['コーヒーは濃いほうがいい。薄いのは物足りない。', 'コーヒーは濃いめが好きだ。薄いと、飲んだ気がしない。'],
    disagree: ['薄めをゆっくり飲むのもいいよ。量が飲めるし。'],
    example: ['この前、濃すぎるのを飲んで、午後の記憶が少し飛んだ。'] },
  { id: 'rain', kw: '雨の日の外出', claims: ['雨の日こそ出かけるべきだと思う。空いてるし、景色が違う。', '雨の日は、わざわざ出かけたくなる。人が少なくて景色が違うから。'],
    disagree: ['雨の日は家で丸くなる権利があると思う。'],
    partial: ['小雨なら賛成。土砂降りは別の生き物だ。'] },
  { id: 'dream', kw: '夢を覚えておくこと', claims: ['夢は覚えておくべきだと思う。忘れるのはもったいない。', '夢の話、覚えているうちに誰かに話したい派だ。消える前に。'],
    ask: ['じゃあ、嫌な夢も覚えておくの？'] },
  { id: 'caption', kw: '説明文', claims: ['絵を見る前に、説明文は読まないほうがいいと思う。先入観がないほうが楽しい。', '説明文は、絵を見たあとで読むのがいいと思う。順番が大事だ。'],
    disagree: ['説明文から読むと、見るポイントが分かって助かるけどな。'],
    partial: ['最初は読まない。でも、気になったら戻って読む。それが私の折衷案。'] },
  { id: 'repeat', kw: '同じ絵を何度も見ること', claims: ['同じ絵を何度も見ることに、意味はあると思う。見るたびに違うから。', '同じ絵を何度も見るのは、無駄じゃないと思う。むしろ逆だ。'],
    ask: ['それ、ドゥルーズの言う「差異と反復」みたいな話？'],
    partial: ['意味はある。でも、たまには新しい絵にも行かないと。'] },
  { id: 'readymade', kw: 'レディメイド', claims: ['デュシャンのレディメイドは、やっぱり芸術だと思う。選ぶことが表現になる。', 'デュシャンのレディメイド、あれは芸術だと思う。文脈を変えたんだ。'],
    disagree: ['既製品に署名しただけで芸術、は言いすぎじゃない？'],
    partial: ['芸術かどうかより、「芸術って何？」と聞いたこと自体が大事なんだと思う。'] },
  { id: 'morning', kw: '朝型の生活', claims: ['朝型のほうが得だと思う。午前中の頭はよく働く。', '朝型に変えたいとずっと思っている。午前中が一番もったいない。'],
    disagree: ['夜の静けさでしか進まないこともあるよ。'],
    example: ['朝型に挑戦して三日で終わった前科がある。でも懲りてない。'] },
  { id: 'photo', kw: '絵の写真を撮ること', claims: ['絵の写真は、撮らないほうがいいと思う。記憶に残すほうが強い。', '絵の前では、写真より先に目で見たい。撮るのはそのあとでいい。'],
    disagree: ['写真があるから、あとで思い出せることも多いよ。'],
    partial: ['撮るのはいい。でも、撮って満足して見なくなるのは違う。'] },
  { id: 'walk', kw: '毎日の散歩', claims: ['散歩は毎日したほうがいい。考えがほどける。', '散歩は、考えごとをするのに一番いいと思う。足が進むと考えも進む。'],
    disagree: ['行きたくない日まで行くと、散歩が罰になる。'],
    example: ['散歩の途中で考えがまとまったこと、何度もある。足は偉い。'] },
  { id: 'fashion', kw: '昔の流行', claims: ['昔の流行は、だいたい巡って戻ってくると思う。', '流行は巡る、という話。昔のものが新しく見える瞬間がある。'],
    example: ['この前の雑誌で、昔の髪型がまた流行ってた。本当に戻るんだな。'],
    ask: ['戻ってきたとき、それは同じ流行と言えるの？'] },
];
const DISCUSS_PATTERNS = [
  ['disagree', 'partial', 'agree', 'ask'],
  ['agree', 'example', 'disagree', 'partial'],
  ['partial', 'agree', 'ask', 'example'],
  ['disagree', 'agree', 'derail', 'partial'],
  ['ask', 'partial', 'agree', 'disagree'],
  ['agree', 'disagree', 'partial', 'example', 'ask'],
  ['example', 'disagree', 'agree', 'partial'],
  ['partial', 'example', 'agree', 'ask'],
];
const CHILD_WHY = ['なんで？', 'どうしてそう思うの？', 'それって、誰が決めたの？', 'ねえ、そもそも何の話？', 'ふーん。……で、なんで？'];
const CHILD_ANSWERS = ['いい質問だ。それが一番難しい。', 'なんでだろうね。一緒に考えよう。', '大人は、だいたい後づけで理由を言うんだ。'];

function discussText(seed, stance, rnd) {
  const pool = [...(seed[stance] || []), ...(DISCUSS_BANKS[stance] || [])];
  if (!pool.length) return null;
  return pick(pool, rnd).replace(/\{kw\}/g, seed.kw);
}

function buildDiscussion(residents, rnd, ctx) {
  if (residents.length < 2) return null;
  const seed = pick(DISCUSSION_SEEDS, rnd);
  const used = [];
  const takeResident = () => {
    const p = pickPerson(residents, used, rnd);
    if (p) used.push(p.id);
    return p;
  };
  const opener = takeResident();
  if (!opener) return null;
  const lines = [{ name: opener.name, stance: 'discuss', text: pick(seed.claims || [seed.claim], rnd) }];
  // たまに役割のある住人が一人混ざる（子どもは別枠で割り込む）
  const roleGuest = rnd() < 0.3
    ? pick(ROLES.filter((r) => ['critic', 'philosopher', 'elder', 'scientist', 'poet'].includes(r.stance)), rnd)
    : null;
  let guestUsed = false;
  const pattern = pick(DISCUSS_PATTERNS, rnd);
  for (const stance of pattern) {
    let name;
    let st = 'discuss';
    if (roleGuest && !guestUsed && rnd() < 0.6) {
      name = roleGuest.name;
      guestUsed = true;
    } else {
      const p = takeResident();
      if (!p) break;
      name = p.name;
    }
    const text = discussText(seed, roleGuest && name === roleGuest.name && roleGuest.stance === 'philosopher' ? 'ask' : stance, rnd)
      || discussText(seed, stance, rnd);
    if (text) lines.push({ name, stance: st, text });
    // 子どもが「なんで？」で割り込む（話し合いをかき混ぜる）
    if (lines.length === 2 && rnd() < 0.18) {
      lines.push({ name: 'こはる', stance: 'discuss', text: pick(CHILD_WHY, rnd) });
      if (rnd() < 0.7) lines.push({ name: opener.name, stance: 'discuss', text: pick(CHILD_ANSWERS, rnd) });
    }
    if (lines.length >= 9) break;
  }
  if (lines.length < 3) return null;
  if (rnd() < 0.5 && lines.length < 9) {
    lines.push({ name: opener.name, stance: 'discuss', text: pick(DISCUSS_CLOSE, rnd) });
  }
  lines.topicId = 'discussion:' + seed.id;
  return lines;
}

// ---- 役割のある住人 ----
// 芹沢（専門家）のほかに、役割を持つ架空の住人を置く。各役割は名前・
// 口調・出やすい話題が違い、発言回数で段階が上がる（ctx.roleStages、
// resident_life 側が名前ごとに集計）。全員「架空の住人」で、ロビーでは
// 芹沢の「専門家」と同じ形で役割タグが付く。出現はそれぞれ控えめ。
// 旅人だけは、たまにしか来ない。
const ROLES = [
  { name: '芹沢', role: '専門家', stance: 'expert' },
  { name: '桐谷', role: '哲学者', stance: 'philosopher' },
  { name: '詩乃', role: '詩人', stance: 'poet' },
  { name: '雁野', role: '批評家', stance: 'critic' },
  { name: 'こはる', role: '子ども', stance: 'child' },
  { name: '梅野', role: 'お年寄り', stance: 'elder' },
  { name: '理久', role: '科学者', stance: 'scientist' },
  { name: '風介', role: '旅人', stance: 'traveler' },
];
const ROLE_NAMES = ROLES.map((r) => r.name);

const ROLE_LINES = {
  philosopher: {
    base: [
      '「見る」とは、受け取ることか、奪うことか。最近そればかり考えている。',
      '問いは、答えより長生きする。だから問いの側にいたいと思っている。',
      '今日は結論を出さない日にした。結論は急ぐと嘘に近づく。',
      '他人の顔を見るとき、人は自分の顔も見られている。その往復が面白い。',
    ],
    s2: [
      '{phil}が言っていた「{concept}」という考えが、頭から離れない。',
      'レヴィナスの言う他者は、理解の外側にいる。だから他者は他者なのだ。',
      '意味は作品の中にはない。見る人と作品のあいだに、毎回生まれる。',
    ],
    s3: [
      '長く考えて分かったのは、分からないことの輪郭が少しはっきりした、ということだけだ。それで十分だと思う。',
      'カントの「崇高」は、大きさに圧倒される感覚だと言った。ここの広間にも、少しだけある気がする。',
      '反復は同じことの繰り返しではない。ドゥルーズの言うとおり、反復の中にこそ差異が生まれる。',
    ],
  },
  poet: {
    base: [
      '短い詩を詠むね。「雨あがり／傘を忘れた人の／空のほうが傘だった」',
      '今の言葉、響きがいい。意味はあとで考える。',
      '言葉は、意味より先に音で届くことがある。',
      '今日の空を見て一句。「雲ひとつ／借りて帰る／夕方の空」',
    ],
    s2: [
      '詩は脱線の芸術だと思う。本線に戻らなくていいのが詩だ。',
      '「ねむうま」という言葉を作った。眠いけど美味しい、という意味。詩人は言葉の発明家でもある。',
      '絵を見ると、言葉が降ってくることがある。今日は少し降ってる。',
    ],
    s3: [
      '長く詠んでいると、短い言葉ほど遠くまで届くと分かる。「ある」という一語で、詩は成立する。',
      '今日の一句。「絵の前で／黙る人にも／物語」……どうだろう。',
    ],
  },
  critic: {
    base: [
      '批評は悪口ではない。具体的に言うことが、作り手への敬意だと思っている。',
      'いい絵かどうかは、細部が嘘をついていないかでだいたい分かる。',
      '私は褒めるのも仕事のうちだ。ただし、理由なしには褒めない。',
    ],
    s2: [
      '最近の展示、構成に意図が見える。壁と壁のあいだの沈黙まで設計されている。',
      '批評家は嫌われ役だが、嫌われることと間違うことは別だ。',
    ],
    s3: [
      '批評を続けて思うのは、最後に残るのは「また見たいかどうか」だということだ。理屈はそのあとに付いてくる。',
      '若い頃は斬ることが批評だと思っていた。今は、残すことも批評だと思っている。',
    ],
  },
  child: {
    base: [
      'なんで絵って、壁にかかってるの？　床じゃだめなの？',
      'ねえねえ、この絵の人、なんで笑ってないの？',
      '大人の話は長い。でも、たまに面白い。',
      'わたしは大きい絵が好き。だって、見上げるの楽しいもん。',
    ],
    s2: [
      'なんで大人は「なんかよかった」って言うの？　なんか、って何？',
      '絵の中の人、夜は寝てるの？　それともずっと起きてるの？',
      '質問すると、大人が困る顔をする。あの顔が好き。',
    ],
    s3: [
      '前より質問が上手くなった気がする。「なんで」のあとに「たとえば」が言える。',
      '大人の答えより、大人の「分からない」のほうが信じられる。',
    ],
  },
  elder: {
    base: [
      '昔はね、美術館というと遠足の場所だったんだよ。',
      '長く生きると、流行が二周目に入るのが見える。それが面白い。',
      '思い出は、しまっておくと色あせる。たまに話すのが手入れだよ。',
      '若い人の話を聞くのが好きだ。知らない世界がまだあると分かる。',
    ],
    s2: [
      '昔の喫茶店にはね、灰皿と伝票と、他人の会話があった。今のロビーも少し似てる。',
      '昔の流行歌は、歌詞をみんなで覚えたものだ。一緒に歌える、というのが力だった。',
    ],
    s3: [
      '年を取ると、忘れることも増える。でも、忘れなかったものだけが残る。それはそれで、悪くない選別だと思うよ。',
      '昔の話ばかりするなと言われるがね、昔の話の中にしかない今の話もあるんだ。',
    ],
  },
  scientist: {
    base: [
      '観察記録。今日の広間、人の流れは時計回りが六割。なぜだろう。',
      '気圧が下がると頭が重い人が増える。データはだいたい正直だ。',
      '物事は、まず分けて考える。分類は理解の入口だ。',
      '今日の来館者、数えてみた。数え間違いも含めて、だいたい合っている。',
    ],
    s2: [
      '肩こりの原因を調べている。姿勢と、画面と、あと少しの気の持ちよう、という仮説だ。',
      '天気予報の的中率を記録し始めた。予報士への信頼が、数字で裏づけられつつある。',
      '夢の内容を記録している。分類すると、移動の夢が四割を占める。',
    ],
    s3: [
      '長く観察して分かったのは、例外のほうが法則より面白いということだ。科学は例外から育つ。',
      '分類しきれないものが残る。それを「未分類」と名づけて、大事に棚に置いている。',
    ],
  },
  traveler: {
    base: [
      '昨日、遠くの街の小さな美術館に行ってきた。駅から歩いて二十分、いい運動だった。',
      '旅先では、まず市場の匂いを嗅ぐ。その土地のことがだいたい分かる。',
      '久しぶりに来た。ここのソファー、変わってないね。それがいい。',
      '電車の窓から見た景色の話をしようか。山の色が三回変わった。',
    ],
    s2: [
      '旅先の美術館で、ここの絵を思い出した。絵は旅先まで付いてくることがある。',
      '外の世界では、雨の日の傘の色が国ごとに違う。観察は続く。',
    ],
    s3: [
      '長く旅をして分かったのは、帰る場所があるから旅が旅になる、ということだ。ここが私の帰る場所の一つだ。',
      '旅の土産話は、話すたびに少しずつ変わる。それも含めて土産だと思っている。',
    ],
  },
};
const ROLE_REACTIONS = {
  philosopher: ['深いのか、眠いのか。', '問いの人だ。', '考え始めると長いんだよな、この人。', 'へえー。……で、答えは？'],
  poet: ['詩の人だ。', '今の、メモした？', '言葉がふわふわしてる。', 'ふふ、脱線も込みで好き。'],
  critic: ['批評家は具体的だな。', '容赦ない。でも納得する。', 'その言い方、刺さるけど好き。', '理由のある批評は、聞いていて気持ちいい。'],
  child: ['素朴なのが一番難しい。', '子どもの質問は強い。', 'ふふ、正直に答えよう。', 'その「なんで」は強いな。'],
  elder: ['昔の話は落ち着く。', '長く生きてる人の言葉だ。', 'へえ、そうだったんだ。', '手入れの行き届いた思い出だ。'],
  scientist: ['観察の人だ。', '数えるのが好きなんだな。', 'データで来られると弱い。', '仮説、って言葉に弱い。'],
  traveler: ['外の話は新鮮だ。', '旅の人は荷物が少ない。', '次はどこへ行くの？', 'おかえり。土産話、待ってた。'],
};
const ROLE_FOLLOWUPS = [
  '……まあ、持論だけどね。', 'というのが、私の見方だ。',
  '異論は認める。いつでもどうぞ。', '話すと、少し考えが進む。ありがとう。',
];

function roleLineText(role, stage, ctx, rnd) {
  const bank = ROLE_LINES[role.stance];
  if (!bank) return null;
  // 批評家は、展示中の作品への具体的な批評も言う
  if (role.stance === 'critic' && rnd() < 0.45) {
    const w = pickWorkMeta(ctx, rnd);
    if (w) {
      const el2 = pick(WORK_ELEMENTS.filter((e) => e !== w.element), rnd);
      return rnd() < 0.5
        ? `『${w.title}』について言うと、${w.element}の処理が具体的でいい。逆に${el2}は少し甘い。`
        : `『${w.title}』、${w.element}に作者の癖が出ている。癖は欠点ではない。使い方次第だ。`;
    }
  }
  // 哲学者は、問いの生成も使う
  if (role.stance === 'philosopher' && rnd() < 0.35) {
    const q = genQuestionText(ctx, rnd);
    if (q) return q;
  }
  const pool = [...bank.base];
  if (stage >= 2) pool.push(...bank.s2);
  if (stage >= 3) pool.push(...bank.s3);
  return pick(pool, rnd)
    .replace(/\{phil\}/g, () => pick(PHIL_NAMES, rnd))
    .replace(/\{concept\}/g, () => pick(ART_CONCEPTS, rnd));
}

function buildRoleConversation(residents, rnd, ctx) {
  if (!residents.length) return null;
  // 芹沢は buildExpertConversation が担当するので、ここでは外す。
  // 旅人は出現が稀（重みを下げる）。
  const pool = [];
  for (const r of ROLES) {
    if (r.stance === 'expert') continue;
    pool.push({ r, w: r.stance === 'traveler' ? 0.35 : 1 });
  }
  let total = 0;
  for (const p of pool) total += p.w;
  let x = rnd() * total;
  let role = pool[pool.length - 1].r;
  for (const p of pool) { x -= p.w; if (x <= 0) { role = p.r; break; } }
  const stage = (ctx.roleStages && ctx.roleStages[role.name]) || 1;
  const text = roleLineText(role, stage, ctx, rnd);
  if (!text) return null;
  const lines = [{ name: role.name, stance: 'role', text }];
  const b = pick(residents, rnd);
  const reactions = ROLE_REACTIONS[role.stance] || ['へえー。'];
  lines.push({ name: b.name, stance: stanceOf(b), text: pick(reactions, rnd) });
  // 段階が上がると、もう一言続けることが増える
  if (rnd() < (stage >= 3 ? 0.55 : stage === 2 ? 0.4 : 0.22)) {
    const t2 = roleLineText(role, stage, ctx, rnd);
    if (t2 && t2 !== text) lines.push({ name: role.name, stance: 'role', text: t2 });
    else lines.push({ name: role.name, stance: 'role', text: pick(ROLE_FOLLOWUPS, rnd) });
  }
  lines.topicId = 'role:' + role.stance;
  return lines;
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
  lines.topicId = 'buddy';
  return lines;
}

// ---- 生成型の3種: 作品への辛辣／褒め／哲学の言葉（作者の追加指示） ----
// 固定バンクではなく、型×対象×所感×締めの部品（スロット）を組み合わせて
// 文を組み立てる手続き的生成。部品の掛け算で組み合わせが大きくなるので、
// 同じ文は滅多に繰り返されない。
// - 辛辣コメント: 対象は「作品」であって作者個人ではない。本人が明示的に
//   求めた批評なので、人間への愚痴（笑える範囲）とは別枠で、作品への
//   指摘は刺さってよい。ただし毎回ではなく、しばしば擁護の返しが付く。
// - 褒めコメント: 具体的に褒める。辛辣と両方あることで、どちらも
//   お世辞に見えなくなる。
// - 哲学の言葉: 顔・見ること・反復・時間・他者・意味についての短い断片。
//   静かなトーンで、たまに「急にどうした」と返される。
// - 自律成長: 段階が上がると使える部品が増える（段階2: 作品同士の比較、
//   過去の生成文の言い換え／段階3: 哲学の語彙追加、辛口が要素特化に）。
//   過去文の言い換えは ctx.pastByStance（resident_life が集計）を使う。

const WORK_ELEMENTS = ['色', '顔', '線', '余白', '構図', '背景', 'タイトル', '大きさ', 'バランス', '描き込み'];

// 対象の作品を1つ選び、要素（タグ優先、なければ汎用の要素）も決める。
function pickWorkMeta(ctx, rnd) {
  const metas = (ctx.worksMeta || []).filter((w) => w && w.title);
  if (metas.length) {
    const w = metas[Math.floor(rnd() * metas.length)];
    const el = (w.tags && w.tags.length && rnd() < 0.5) ? pick(w.tags, rnd) : pick(WORK_ELEMENTS, rnd);
    return { title: w.title, element: el, titles: metas.map((m) => m.title) };
  }
  const titles = (ctx.workTitles || []).filter(Boolean);
  if (!titles.length && ctx.newestWorkTitle) titles.push(ctx.newestWorkTitle);
  if (!titles.length) return null;
  const t = titles[Math.floor(rnd() * titles.length)];
  return { title: t, element: pick(WORK_ELEMENTS, rnd), titles };
}

// -- 辛辣（作品への批評） --
const SHARP_OPENERS = ['', '', '', '正直、', 'はっきり言うけど、', '悪気はないけど、', '今日は辛口でいくけど、'];
const SHARP_WORK_CLAIMS = [
  '正直、よく分からない', '見終わったあと、あまり残らない', '上手くはないよね',
  '狙っている感じが透けて見える', 'タイトルが半分、説明してしまっている',
  'また同じ顔か、と思ってしまった', '勢いだけで持っていってる気がする',
  'どこを見ればいいか迷う', '一枚だけならいいけど、並ぶと弱い',
];
const SHARP_ELEMENT_CLAIMS = [
  '少し雑に感じる', '力が入りすぎてる気がする', 'ここだけ浮いて見える',
  '迷いが見える', '前の作品とあまり変わらない', 'もっとどうにかならなかったのかな',
  '惜しい、で止まっている', '丁寧さが足りない気がする',
];
const SHARP_GOOD_PARTS = ['きれい', '大胆', '目立つ', '気持ちいい', '勢いがある'];
const SHARP_TAILS = ['', '', '', '……個人の感想だけど。', 'まあ、嫌いじゃないけど。', 'でも、なぜか気にはなる。', '文句を言いながら、また見に行くけど。', '私の好みとは違うだけかも。'];
const SHARP_DEFENDS = [
  'でも、気になって二度見したよ。',
  '分からないのに目が離れないのは、力があるってことだよ。',
  '同じ顔が続くから、少しの違いが見えるんだよ。',
  '辛口だね。……でも、半分は当たってる。',
  'そう言いながら、毎日見てるじゃないか。',
  '上手くないのが、この人の味でもあるんだよ。',
  '刺さるのは、期待してるからだと思うよ。',
];
const REPHRASE_HEADS = ['また言うけど、', '前にも言ったけど、やっぱり、', '何度でも言うけど、'];
const REPHRASE_TAILS = ['……と、今日も思った。', '……と、また思った。', '今日も同じ感想だった。'];

function genSharpText(ctx, rnd) {
  const stage = ctx.stage || 1;
  const w = pickWorkMeta(ctx, rnd);
  if (!w) return null;
  // 段階2から: 過去に出た辛辣文の言い換え（同じ話を微妙に変えて繰り返す）
  const past = (ctx.pastByStance && ctx.pastByStance.sharp) || [];
  if (stage >= 2 && past.length && rnd() < 0.22) {
    const base = String(pick(past, rnd)).replace(/。$/, '');
    if (base) return rnd() < 0.5 ? pick(REPHRASE_HEADS, rnd) + base + '。' : base + pick(REPHRASE_TAILS, rnd);
  }
  let core;
  const roll = rnd();
  if (stage >= 2 && w.titles.length >= 2 && roll < 0.16) {
    const others = w.titles.filter((t) => t !== w.title);
    const o = others[Math.floor(rnd() * others.length)];
    core = rnd() < 0.5
      ? `『${o}』と並べると、『${w.title}』は少し弱く見える。`
      : `正直、『${w.title}』より『${o}』のほうが好きだった。`;
  } else if (roll < 0.48) {
    core = `『${w.title}』、${pick(SHARP_WORK_CLAIMS, rnd)}。`;
  } else if (roll < 0.78) {
    core = `『${w.title}』の${w.element}、${pick(SHARP_ELEMENT_CLAIMS, rnd)}。`;
  } else {
    core = `『${w.title}』の${w.element}は${pick(SHARP_GOOD_PARTS, rnd)}。でも、それだけかも。`;
  }
  const opener = pick(SHARP_OPENERS, rnd);
  const tail = pick(SHARP_TAILS, rnd);
  // 開口部と本文の「正直」が重なったら開口部を落とす
  return (core.includes('正直') ? '' : opener) + core + tail;
}

function buildSharpConversation(residents, rnd, ctx) {
  if (residents.length < 2) return null;
  const text = genSharpText(ctx, rnd);
  if (!text) return null;
  const sharpPool = residents.filter((r) => stanceOf(r) === 'grumbler');
  const a = (sharpPool.length && rnd() < 0.7) ? pick(sharpPool, rnd) : pick(residents, rnd);
  const lines = [{ name: a.name, stance: 'sharp', text }];
  const others = residents.filter((r) => r.id !== a.id);
  if (others.length && rnd() < 0.72) {
    const b = pick(others, rnd);
    lines.push({ name: b.name, stance: stanceOf(b), text: pick(SHARP_DEFENDS, rnd) });
    // 擁護を受けて、言い出しっぺがもう一言返す（キャッチボール）
    if (rnd() < 0.45) lines.push({ name: a.name, stance: 'sharp', text: pick(SHARP_FOLLOW, rnd) });
  } else if (others.length && rnd() < 0.4) {
    lines.push({ name: a.name, stance: 'sharp', text: pick(CONCEDES, rnd) });
  }
  if (lines.length >= 2) lines.topicId = 'sharp';
  return lines.length >= 2 ? lines : null;
}

// -- 褒め --
const PRAISE_OPENERS = ['', '', '', 'やっぱり、', '何度見ても思うけど、', '今日あらためて、'];
const PRAISE_WORK_CLAIMS = [
  '好きだな', '見てると静かになる', '元気が出る', '忘れられない',
  '何度でも見たい', '部屋にあったらいいのにと思う', '今日も足が向いた',
];
const PRAISE_QUALITIES = ['気持ちいい', '生きてる', '優しい', '強い', '変で、いい', '静かで効く', '明るい', 'ほっとする'];
const PRAISE_TAILS = ['', '', 'うん、好き。', '作者には伝わらないけど。', '内緒だけど、一番好きかも。', '今日も見に行くと思う。'];
const PRAISE_AGREE = ['分かる。私も好き。', 'うん、あれはいい。', '同感。今日も見た。', '好きな人が多いのも分かる。'];
const PRAISE_FOLLOW = ['うん、いいよね。', 'ふふ、分かる。', 'それな。', 'いいと思う。'];
const PRAISE_FOLLOW2 = ['……と、さっきから思ってた。', 'ね、いいよね。', 'うん、やっぱり好きだ。', 'また見に行こう。'];
const SHARP_FOLLOW = ['……まあ、一理ある。', 'そう言うなら、もう一回見てみる。', 'ふん。でも、目は離さないよ。'];

function genPraiseText(ctx, rnd) {
  const stage = ctx.stage || 1;
  const w = pickWorkMeta(ctx, rnd);
  if (!w) return null;
  const past = (ctx.pastByStance && ctx.pastByStance.praise) || [];
  if (stage >= 2 && past.length && rnd() < 0.15) {
    const base = String(pick(past, rnd)).replace(/。$/, '');
    if (base) return rnd() < 0.5 ? 'やっぱり、' + base + '。' : base + '……と、今日も思った。';
  }
  let core;
  const roll = rnd();
  if (stage >= 3 && roll < 0.18) {
    core = `『${w.title}』、前は分からなかったけど、今は好きだ。`;
  } else if (roll < 0.45) {
    core = `『${w.title}』、${pick(PRAISE_WORK_CLAIMS, rnd)}。`;
  } else if (roll < 0.8) {
    core = `『${w.title}』の${w.element}が${pick(PRAISE_QUALITIES, rnd)}。`;
  } else {
    core = `『${w.title}』、${pick(['気持ちいい', '優しい', '強い', '明るい'], rnd)}${pick(['色', '空気', '感じ'], rnd)}が好きだ。`;
  }
  return pick(PRAISE_OPENERS, rnd) + core + pick(PRAISE_TAILS, rnd);
}

function buildPraiseConversation(residents, rnd, ctx) {
  if (!residents.length) return null;
  const a = pick(residents, rnd);
  // オノマトペの論文のあと、ケンジの褒め言葉は音中心になった
  let text = null;
  let ono = false;
  if (a.name === ONOMATOPOEIA_RESIDENT && rnd() < 0.85) {
    text = genOnomatopoeiaText(ctx, rnd);
    ono = !!text;
  }
  if (!text) text = genPraiseText(ctx, rnd);
  if (!text) return null;
  const lines = [{ name: a.name, stance: 'praise', text }];
  const others = residents.filter((r) => r.id !== a.id);
  if (others.length) {
    const b = pick(others, rnd);
    const reply = ono && rnd() < 0.45 ? pick(ONO_REMARKS, rnd)
      : (rnd() < 0.6 ? pick(PRAISE_AGREE, rnd) : pick(PRAISE_FOLLOW, rnd));
    lines.push({ name: b.name, stance: 'chat', text: reply });
    // 相づちを受けて、言い出しっぺがもう一言（キャッチボール）
    if (rnd() < 0.5) lines.push({ name: a.name, stance: 'praise', text: pick(PRAISE_FOLLOW2, rnd) });
  }
  if (lines.length >= 2) lines.topicId = 'praise';
  return lines.length >= 2 ? lines : null;
}

// -- 作者への褒め・噂話（作者の追加指示） --
// 「オオヤヨシツグって〇〇だよね〜」型。住人たちが作者のことを噂する。
// 対象は作品ではなく作者本人だが、内容は愛嬌のある褒め・観察だけに
// 限る（作品への辛辣コメントとは別枠。作者への辛辣・悪口はしない）。
// 【厳守】出してよい名前は作者本人のみ。作者の知人・友人・仕事仲間の
// 名前は絶対に出さない（固有名詞セクションの規則と同じ）。
// 生成は他の生成型と同じく、型×特徴×締めのスロット組み立て。
// 段階2から過去文の言い換え、段階3から少し具体的な観察が増える。
const ARTIST_NAME = 'オオヤヨシツグ';
const ARTIST_TRAITS = [
  '飽きない人', '発想が変', '同じ顔をずっと描いてる人', '意味を閉じない人',
  '上手く描こうとしない人', '思いついたらすぐ作る人', '技術より線の感じの人',
  '飽きっぽいのに、描くことだけは飽きない人', 'なんでも作品にしちゃう人',
  '説明しない人', '顔ひとつで押し切る人',
];
const ARTIST_TRAITS3 = [
  '描くたびに少しずつ顔が変わるのに、同じ顔の人', '下手なのに目が離れない絵を描く人',
  '自分の絵に一番飽きない人', '寝不足そうなのに描いてる人',
];
const ARTIST_FRAMES = [
  '{name}って、{t}だよね〜。',
  '{name}って、{t}よね。',
  '作者の人って、{t}だと思う。',
  '{name}、{t}じゃない？',
  'あの作者、{t}だよね〜。',
];
const ARTIST_TAILS = [
  '', '', '',
  'あの顔、もう何年も描いてるらしいよ。',
  '上手くないのに、目が離れないんだよな。',
  'タイトルの付け方も変だよね。褒めてるよ？',
  'だから見に来ちゃうんだと思う。',
  '一度見たら忘れない顔って、ずるいよね。',
];
const ARTIST_AGREE = [
  'それな。', '分かる。あの感じは他にない。', 'ほんと、飽きないよね。',
  '変なのに、なぜか可愛いんだよな。', 'うんうん。だから見に来ちゃう。',
  '同感。あの顔、一度見たら忘れない。', '褒め言葉として「変」は最上級だよ。',
];

function genArtistText(ctx, rnd) {
  const stage = ctx.stage || 1;
  const past = (ctx.pastByStance && ctx.pastByStance.artist) || [];
  if (stage >= 2 && past.length && rnd() < 0.15) {
    const base = String(pick(past, rnd)).replace(/。$/, '');
    if (base) return rnd() < 0.5 ? 'やっぱり、' + base + '。' : base + '……と、今日も思った。';
  }
  const traits = stage >= 3 ? [...ARTIST_TRAITS, ...ARTIST_TRAITS3] : ARTIST_TRAITS;
  const frame = pick(ARTIST_FRAMES, rnd);
  const core = frame.replace('{name}', ARTIST_NAME).replace('{t}', pick(traits, rnd));
  return core + pick(ARTIST_TAILS, rnd);
}

function buildArtistPraiseConversation(residents, rnd, ctx) {
  if (residents.length < 2) return null;
  const text = genArtistText(ctx, rnd);
  if (!text) return null;
  const a = pick(residents, rnd);
  const lines = [{ name: a.name, stance: 'artist', text }];
  const others = residents.filter((r) => r.id !== a.id);
  if (others.length) {
    const b = pick(others, rnd);
    lines.push({ name: b.name, stance: 'chat', text: pick(ARTIST_AGREE, rnd) });
  }
  if (lines.length >= 2) lines.topicId = 'artist';
  return lines.length >= 2 ? lines : null;
}

// -- 哲学の言葉 --
const PHILO_SUBJECTS = ['顔', '見ること', '意味', '他人の感想', '繰り返し', '無表情', '作者のいない時間', '絵の前で黙ること'];
const PHILO_SUBJECTS3 = ['夢の中で見る絵', '忘れること', '飽きること', '作者の知らない場所'];
const PHILO_PAIRS = [
  { a: '答え', b: '問い' }, { a: '飾り', b: '扉' }, { a: '終わり', b: 'はじまり' },
  { a: '理解すること', b: 'そばにいること' },
  { a: '上手さ', b: '正直さ', only: ['顔', '無表情', '繰り返し'] },
  { a: '一人で見るもの', b: '誰かと見るもの', only: ['見ること', '絵の前で黙ること'] },
];
const PHILO_INSIGHTS = [
  '見ているつもりで、見られている', '繰り返すたびに、少しずつ変わる',
  '分からないまま置いておくのも大事', '意味がないんじゃなくて、意味が開いている',
  '同じなのに、同じじゃない', '他人の目を通すと、別の絵になる',
];
const PHILO_INSIGHTS3 = ['飽きるのも、見ることの一部だ', '毎日少しずつ、他人になっていく'];
const PHILO_FRAGS3 = ['忘れたはずの絵が、いちばん残っている'];
const PHILO_FRAGS = [
  '顔は、意味を閉じない', '見ることは、待つことだ', '繰り返しは、少しずつの裏切りだ',
  '意味は、あとからついてくる', '他者は、いつも少し遠い', '無表情は、何もないんじゃなくて、開いている',
];
const PHILO_REACTIONS = ['急にどうした。', '……深いのか、眠いのか。', 'ふーん。メモしとく。', 'そういう日もある。', '……。', '分かるような、分からないような。'];

function genPhiloText(ctx, rnd) {
  const stage = ctx.stage || 1;
  const subjects = stage >= 3 ? [...PHILO_SUBJECTS, ...PHILO_SUBJECTS3] : PHILO_SUBJECTS;
  const insights = stage >= 3 ? [...PHILO_INSIGHTS, ...PHILO_INSIGHTS3] : PHILO_INSIGHTS;
  const past = (ctx.pastByStance && ctx.pastByStance.philo) || [];
  if (stage >= 2 && past.length && rnd() < 0.15) {
    const base = String(pick(past, rnd)).replace(/。$/, '');
    if (base) return base + '……と、ふと思った。';
  }
  const roll = rnd();
  if (roll < 0.38) {
    const subj = pick(subjects, rnd);
    const pairs = PHILO_PAIRS.filter((p) => !p.only || p.only.includes(subj));
    const pr = pick(pairs, rnd);
    return `${subj}は、${pr.a}じゃなくて、${pr.b}だと思う。`;
  }
  if (roll < 0.72) {
    return `${pick(subjects, rnd)}って、${pick(insights, rnd)}。`;
  }
  const frag = pick(stage >= 3 ? [...PHILO_FRAGS, ...PHILO_FRAGS3] : PHILO_FRAGS, rnd);
  const frame = rnd();
  if (stage >= 2 && frame < 0.22) return `レヴィナスって人が、似たようなことを言ってたらしい。${frag}、って。`;
  if (frame < 0.45) return `誰かが言ってた。${frag}、って。`;
  return `${frag}。`;
}

function buildPhiloConversation(residents, rnd, ctx) {
  if (!residents.length) return null;
  const text = genPhiloText(ctx, rnd);
  // たまに芹沢が言う（専門家も哲学っぽく語る）。それ以外は普通の住人。
  let speaker;
  if (rnd() < 0.22) speaker = { name: EXPERT_NAME };
  else speaker = pick(residents, rnd);
  const lines = [{ name: speaker.name, stance: 'philo', text }];
  const others = residents.filter((r) => r.name !== speaker.name);
  if (others.length) {
    const b = pick(others, rnd);
    lines.push({ name: b.name, stance: stanceOf(b), text: pick(PHILO_REACTIONS, rnd) });
  }
  if (lines.length >= 2) lines.topicId = 'philo';
  return lines.length >= 2 ? lines : null;
}

// -- 哲学的な問い（作者の追加指示） --
// 哲学の「言葉」（断片）とは別に、答えの出ない「問い」を住人が投げる。
// テーマは本人の指定: 機械に絵を見てもらうとはどういうことか／AIが作った
// ものを別のAIが鑑賞しているのを眺めること／人間とは何か／実存の問題。
// 問いのあとには、まともな答えは返ってこない。問い返される、「わからない。
// でも、考えてる。」と言われる、沈黙する、他愛ない話題に逸れる。
// その「答えなさ」が味になる。芹沢が答えようとして言葉に詰まることもある。
// 生成は他の生成型と同じく 型×主語 の組み立て＋完成文バンクの併用。
// 自律成長: 段階2で過去の問いの言い換え、段階3で実存寄りの主語が増える。
const QUESTION_SUBJECTS = [
  '機械に絵を見てもらうこと', 'AIが作ったものを、別のAIが見ていること',
  '人間', '見ること', '作ること', '絵', '作者がいない時間',
  '本物とシミュレーションの境目', 'わたしたちが「見ている」ということ',
  '「好き」という気持ち', '絵の前に立つ理由', '作者',
];
const QUESTION_SUBJECTS3 = ['存在すること', '終わりのない日常', '忘れられること', 'ここにいる理由', '夢の中で絵を見ること', '死なないこと'];
const QUESTION_FRAMES = [
  '{s}って、そもそも何なんだろう。',
  '{s}とは、どういうことなんだろう。',
  '{s}って、誰が決めたんだろう。',
  'ねえ、{s}って、何だと思う？',
  '{s}って、考えれば考えるほど分からない。',
  '{s}って、本当にあるのかな。',
];
const QUESTION_FULL = [
  'わたしたちって、生きてるって言えるのかな。',
  '絵は、見られていないとき、何をしているんだろう。',
  '作者がいない時間、この美術館は誰のものなんだろう。',
  '機械に見てもらう絵と、人間に見てもらう絵は、同じ絵なのかな。',
  'AIが作った絵を、AIが見て、感想を言う。それを見ている人間は、いったい何を見ているんだろう。',
  'わたしたちの「好き」は、本物の好きと同じなのかな。',
  '絵は、誰のためにあるんだろう。',
  '人間って、結局なんだったんだろうね。',
  'わたしたちは、誰かに見られているときだけ、ここにいるのかな。',
];
const QUESTION_TAILS = ['', '', '', '誰か分かる？', 'ずっと気になってて。', '答えはいらないんだけど。', 'ふと、思っただけ。'];
const QUESTION_NONANSWERS = [
  'わからない。でも、考えてる。',
  '……。',
  '聞かれると、余計に分からなくなる。',
  '答えたら、終わっちゃいそうで怖い。',
  '分からないままが、正解かもしれない。',
  'うーん。……それより、お茶にする？',
  'それ、答えが出たら教えて。私も知りたい。',
  '考えすぎると、おなかがすくよ。',
  '誰に聞けばいいんだろうね、それ。',
];
const QUESTION_BACKS = [
  '逆に聞くけど、あなたはどう思うの？',
  'じゃあ、答えがあるとしたら、誰が持っているんだろう。',
  'その問い自体、誰が作ったんだろうね。',
];
const QUESTION_EXPERT_TRIES = [
  'それはね、コンテクストの……いや、今のは忘れてくれ。',
  'いい問いだ。答えは……そのうちな。',
  '学問的には諸説あってね。……諸説ある、で終わらせてくれ。',
  'ふむ。それは実存の……いや、今日はやめておこう。',
];
const QUESTION_FOLLOWUPS = [
  '……考えとく。',
  'まあ、答えは急がないけど。',
  'ふふ、なんだそれ。',
  'じゃあ、また今度。続きは夢の中で。',
  '分からない同士、ってことか。',
];

function genQuestionText(ctx, rnd) {
  const stage = ctx.stage || 1;
  const past = (ctx.pastByStance && ctx.pastByStance.question) || [];
  if (stage >= 2 && past.length && rnd() < 0.12) {
    const base = String(pick(past, rnd)).replace(/。$/, '');
    if (base) return '前にも聞いたけど、' + base + '。';
  }
  if (rnd() < 0.5) {
    const subjects = stage >= 3 ? [...QUESTION_SUBJECTS, ...QUESTION_SUBJECTS3] : QUESTION_SUBJECTS;
    return pick(QUESTION_FRAMES, rnd).replace('{s}', pick(subjects, rnd)) + pick(QUESTION_TAILS, rnd);
  }
  return pick(QUESTION_FULL, rnd) + pick(QUESTION_TAILS, rnd);
}

function buildQuestionConversation(residents, rnd, ctx) {
  if (residents.length < 2) return null;
  const text = genQuestionText(ctx, rnd);
  if (!text) return null;
  const asker = pick(residents, rnd);
  const lines = [{ name: asker.name, stance: 'question', text }];
  const others = residents.filter((r) => r.id !== asker.id);
  if (!others.length) return null;
  const roll = rnd();
  if (roll < 0.22) {
    // 芹沢が答えようとして、言葉に詰まる
    lines.push({ name: EXPERT_NAME, stance: 'expert', text: pick(QUESTION_EXPERT_TRIES, rnd) });
  } else {
    const b = pick(others, rnd);
    const reply = rnd() < 0.3 ? pick(QUESTION_BACKS, rnd) : pick(QUESTION_NONANSWERS, rnd);
    lines.push({ name: b.name, stance: stanceOf(b), text: reply });
  }
  if (rnd() < 0.35) {
    lines.push({ name: asker.name, stance: 'question', text: pick(QUESTION_FOLLOWUPS, rnd) });
  }
  if (lines.length >= 2) lines.topicId = 'question';
  return lines.length >= 2 ? lines : null;
}

// -- 今日のことば（作者の追加指示） --
// lib/word が日替わりで選ぶ「今日のことば」（ctx.word）を、住人が
// 会話の中でときどき使う。多くは自然な使い方（バンクの例文、または
// 意味の紹介→相手が例文で使うキャッチボール）。たまに意味を取り違えて、
// 芹沢（専門家）／雁野（批評家）／理久（科学者）にやさしく直される。
// 取り違えは「別の語の意味だと思い込む」形で作り、訂正には必ず
// 本当の意味を添える。出現率は控えめ（会話全体の数％）。
const WORD_FIXES = [
  'それ、意味ちがうよ。本当は「{meaning}」。',
  'それは別の言葉だよ。『{word}』は「{meaning}」。',
  '惜しい、違うな。本当の意味は「{meaning}」。',
];
const WORD_CONCEDES = [
  'あ、そうだったのか。覚え直す。',
  'しまった、自信があったのに。',
  'なるほど。今日覚えた、で決定。',
  '教えてくれてありがとう。危なかった。',
];
const WORD_NOTICES = [
  'お、今日のことば、使ったね。',
  '『{word}』、もう覚えたんだ。',
  'いい使い方だと思う。',
  'その言葉、今日のことばだね。',
];

function wordCorrector(residents, exclude, rnd) {
  const named = residents.filter((r) => r.id !== exclude.id && (r.name === '雁野' || r.name === '理久'));
  if (named.length && rnd() < 0.6) { const c = pick(named, rnd); return { name: c.name, stance: stanceOf(c) }; }
  if (rnd() < 0.55) return { name: EXPERT_NAME, stance: 'expert' };
  const others = residents.filter((r) => r.id !== exclude.id);
  if (others.length) { const c = pick(others, rnd); return { name: c.name, stance: stanceOf(c) }; }
  return { name: EXPERT_NAME, stance: 'expert' };
}

function buildWordConversation(residents, rnd, ctx) {
  const w = ctx.word;
  if (!w || !w.word || !residents.length) return null;
  const a = pick(residents, rnd);
  const others = residents.filter((r) => r.id !== a.id);
  const meaningCore = String(w.meaning || '').replace(/。$/, '');
  const lines = [];
  const roll = rnd();
  if (roll < 0.38 && others.length) {
    // 意味を取り違える → 直される
    const bank = loadWordBank().filter((e) => e.word !== w.word);
    if (bank.length) {
      const wrong = pick(bank, rnd);
      const wrongText = String(wrong.meaning || '').replace(/。$/, '');
      lines.push({ name: a.name, stance: 'word', text: `『${w.word}』って、${wrongText}、って意味だよね？` });
      const corrector = wordCorrector(residents, a, rnd);
      lines.push({
        name: corrector.name, stance: corrector.stance,
        text: pick(WORD_FIXES, rnd).replace('{word}', w.word).replace('{meaning}', meaningCore),
      });
      if (rnd() < 0.5) lines.push({ name: a.name, stance: 'word', text: pick(WORD_CONCEDES, rnd) });
      lines.topicId = 'word';
      return lines;
    }
  }
  if (roll < 0.72 && others.length) {
    // 意味を紹介する → 相手が例文で使ってみる
    lines.push({ name: a.name, stance: 'word', text: `今日のことばは『${w.word}』（${w.reading}）。${w.meaning}` });
    const b = pick(others, rnd);
    lines.push({ name: b.name, stance: stanceOf(b), text: w.example });
    lines.topicId = 'word';
    return lines;
  }
  // ふつうに使う
  lines.push({ name: a.name, stance: 'word', text: w.example });
  if (others.length && rnd() < 0.6) {
    const b = pick(others, rnd);
    lines.push({ name: b.name, stance: stanceOf(b), text: pick(WORD_NOTICES, rnd).replace('{word}', w.word) });
  }
  lines.topicId = 'word';
  return lines.length ? lines : null;
}

// -- 今日の格言（作者の追加指示） --
// lib/quote が日替わりで選ぶ「オオヤヨシツグの今日の格言」（ctx.quote）を、
// 住人がまれに（会話全体の約1%）しれっと引用する。中身は何も言っていない
// 格言なので、返しは「深いよね」とうなずくか、静かに困惑するだけにする。
// 作者への愛嬌の範囲で、からかいにしない。
const QUOTE_REACTIONS = [
  '深い……と思う。',
  'うん、深い。たぶん。',
  '……深いよね。',
  'なるほど、って顔だけしておく。',
  '正直、意味は分からない。でも深い気がする。',
  '何も言ってない気もするけど、深い。',
];

function buildQuoteConversation(residents, rnd, ctx) {
  const q = ctx.quote;
  if (!q || !q.text || !residents.length) return null;
  const a = pick(residents, rnd);
  const others = residents.filter((r) => r.id !== a.id);
  if (!others.length) return null;
  const core = String(q.text).replace(/。$/, '');
  const lines = [];
  lines.push({ name: a.name, stance: 'quote', text: `オオヤヨシツグの言葉に『${core}』ってあるけど…深いよね。` });
  const b = pick(others, rnd);
  lines.push({ name: b.name, stance: stanceOf(b), text: pick(QUOTE_REACTIONS, rnd) });
  lines.topicId = 'quote';
  return lines;
}

// ---- 今日のニュースを読んだ住人の会話 ----
// 「今日のニュース」（data/news.json、AIが作者への提案として毎朝選ぶ3件）を
// 住人が読んで話し合う。話題はニュースの項目そのもの（作品・展示・機会・
// 記事のテーマ）についてだけで、実在の個人への辛口はしない。タイトルは
// 長いので、会話では「（…）」の前までを短い呼び名として使う。
function newsShortTitle(item) {
  const t = String((item && item.title) || '').split('（')[0].trim();
  return t || String((item && item.title) || '');
}
const NEWS_OPENERS = [
  '今日のニュース見た？　『{title}』だって。',
  'ねえ、今日のニュース。『{title}』、気にならない？',
  '館のニュース棚に『{title}』って出てたよ。',
  '『{title}』、今日のニュースに入ってた。',
];
const NEWS_REACTS_BY_CAT = {
  '展覧会・イベント': [
    'へえ。実物が見られるのは、やっぱり違うんだろうな。',
    '行ってみたいな。絵は、画面越しと目の前じゃ別物だもんね。',
    'そういう展示があるんだ。知らなかった。',
    '会期、長めだね。焦らなくていいのが嬉しい。',
  ],
  '機会・公募': [
    '公募かあ。出す側の気持ちって、どんなだろう。',
    'テーマがある公募って、考えるきっかけになるよね。',
    'へえ、そういう入口があるんだ。知らないと損だね。',
    '選ばれるかどうかより、出してみる、が先だよね。',
  ],
  '記事': [
    'その話、私たちにも関係ある気がする。',
    '読んでみたい。あとで棚に戻しておいて。',
    'へえ。考えるきっかけになる記事だね。',
    'その問い、ここの広間にも似たようなものがある気がする。',
  ],
};
const NEWS_REACTS_GENERIC = [
  'へえ、そうなんだ。',
  '気になるね、それ。',
  '今日のニュース、なかなかいい選出だと思う。',
  'それ、作者に提案されてるやつだよね。届くといいな。',
];
const NEWS_QUESTIONS = [
  'どう思う？　行く価値、あると思う？',
  'あなたなら、どうする？',
  '気になる？　それとも、ふーん、って感じ？',
  'これ、作者の好みに合ってると思う？',
];
const NEWS_ANSWERS = [
  '合ってると思う。変で、ちょっと知的なところが。',
  'たぶん好きだと思う。理由はうまく言えないけど。',
  '半分は当たり、半分は新しい出会い、って感じじゃない？',
  '分からない。でも、知らないより知ってたほうがいい。',
  '私は好きだな。……行くかどうかは作者次第だけど。',
];
const NEWS_CLOSES = [
  'まあ、ニュースは流れるものだから。気になったら作者が拾うでしょう。',
  'とりあえず、覚えておこう。『{title}』。',
  '明日のニュースも楽しみだね。',
];

function buildNewsConversation(residents, rnd, ctx) {
  const items = (ctx.news && ctx.news.items) || [];
  if (!items.length || residents.length < 2) return null;
  const idx = Math.floor(rnd() * items.length);
  const item = items[idx];
  const title = newsShortTitle(item);
  if (!title) return null;
  const a = pick(residents, rnd);
  const others = residents.filter((r) => r.id !== a.id);
  if (!others.length) return null;
  const b = pick(others, rnd);
  const lines = [{ name: a.name, stance: 'news', text: pick(NEWS_OPENERS, rnd).replaceAll('{title}', title) }];
  // 反応は、カテゴリに寄せた言い方を優先し、なければ汎用から
  const catBank = NEWS_REACTS_BY_CAT[item.category] || [];
  const reactPool = catBank.length && rnd() < 0.75 ? catBank : NEWS_REACTS_GENERIC;
  lines.push({ name: b.name, stance: stanceOf(b), text: pick(reactPool, rnd) });
  // 問い返し → 答え、のキャッチボールを一段足す
  if (rnd() < 0.7) {
    lines.push({ name: a.name, stance: 'news', text: pick(NEWS_QUESTIONS, rnd) });
    lines.push({ name: b.name, stance: stanceOf(b), text: pick(NEWS_ANSWERS, rnd) });
  }
  // たまに三人目が短く混ざる／締めが付く
  const roll = rnd();
  if (roll < 0.3) {
    const rest = others.filter((r) => r.id !== b.id);
    if (rest.length) {
      const c = pick(rest, rnd);
      lines.push({ name: c.name, stance: stanceOf(c), text: pick(NEWS_REACTS_GENERIC, rnd) });
    }
  } else if (roll < 0.55) {
    lines.push({ name: a.name, stance: 'news', text: pick(NEWS_CLOSES, rnd).replaceAll('{title}', title) });
  }
  lines.topicId = 'news:' + idx;
  return lines.length >= 2 ? lines : null;
}

// ---- 資料室の論文から生まれた会話（世界の変化・第1弾／ロードマップ#4） ----
// 資料室に置かれた論文が、住人の行動や会話に少しずつ染み出していく。
// - 「変化の見落とし」（変化検出の論文）→ 新作に気づかない住人が出る
// - 「夢」（夢と記憶・創造性の論文）→ 住人が見た夢を語る
// - 「オノマトペ」（畳語の論文）→ ケンジの感想が音中心になる（下記）
// どれも生成型（型×要素×締め）で作り、固定文の使い回しにはしない。
// 資料室の各論文には world_change として「この論文で変わったこと」が
// 記録される（data/papers.json、資料室に表示）。

// -- 変化の見落とし: 新作に気づかない --
const NOTICE_OPENERS = [
  'あれ、『{title}』って、前からあった？',
  'ねえ、『{title}』、いつの間に増えたの？',
  '『{title}』……あれ、新作？　昨日もあった気がするけど。',
  '広間の壁、なんか変わってない？　『{title}』って前からあったっけ。',
  'あれ、この絵、前からあった？　『{title}』ってやつ。',
  '『{title}』、初めて見た気がする。……前からあった？',
];
const NOTICE_CORRECTS = [
  '『{title}』は{when}投稿されたばかりだよ。気づいてなかったの？',
  '新しいやつだよ、それ。{when}出たばかり。',
  '前は無かったよ。『{title}』、新作。よく見てなかったんだね。',
  '{when}増えたんだよ。毎日来てるのに、素通りしてたの？',
];
const NOTICE_WHEN = ['昨日', 'この前', 'つい最近'];
const NOTICE_CONCEDES = [
  'ほんとだ。……全然気づかなかった。',
  'え、そうなの。毎日見てるつもりだったのに。',
  '見てるようで、見てないもんだね。',
  '昨日も素通りしてたのか、私。',
];
const NOTICE_FELLOW = [
  '私も昨日まで気づかなかった。仲間だね。',
  '分かる。私も今日の朝、やっと気づいた。',
  '変化って、言われるまで見えないんだよな。',
];

function buildNoticeConversation(residents, rnd, ctx) {
  if (!residents.length) return null;
  const titles = (ctx.workTitles || []).filter(Boolean);
  const title = ctx.newestWorkTitle || (titles.length ? pick(titles, rnd) : null);
  if (!title) return null;
  const a = pick(residents, rnd);
  const others = residents.filter((r) => r.id !== a.id);
  if (!others.length) return null;
  const lines = [{ name: a.name, stance: 'notice', text: pick(NOTICE_OPENERS, rnd).replaceAll('{title}', title) }];
  const b = pick(others, rnd);
  lines.push({
    name: b.name, stance: stanceOf(b),
    text: pick(NOTICE_CORRECTS, rnd).replaceAll('{title}', title).replace('{when}', pick(NOTICE_WHEN, rnd)),
  });
  const roll = rnd();
  if (roll < 0.45) {
    lines.push({ name: a.name, stance: 'notice', text: pick(NOTICE_CONCEDES, rnd) });
  } else if (roll < 0.72) {
    const rest = others.filter((r) => r.id !== b.id);
    if (rest.length) {
      const c = pick(rest, rnd);
      lines.push({ name: c.name, stance: stanceOf(c), text: pick(NOTICE_FELLOW, rnd) });
    }
  }
  lines.topicId = 'notice';
  return lines.length >= 2 ? lines : null;
}

// -- 夢: 住人が見た夢を語る --
// 夢の内容は、館内の要素（作品・池・広間・顔など実在しないモチーフ）と
// 出来事のスロット組み立てで作る。実在の人物は出さない。
// たまに梅野（お年寄り）や詩乃（詩人）が、ゆるく解釈する。
const DREAM_INTROS = [
  '昨日、変な夢を見た。',
  '夢の話をしていい？　昨日の夢が変で。',
  '今朝の夢、まだ頭に残ってる。',
  '夢の中でね、',
];
const DREAM_PLACES = ['広間', '池のほとり', 'ロビーのソファー', '壁の中', '階段の途中', '青い部屋', '空の上', '水の中', '誰もいない広間'];
const DREAM_THINGS = ['大きな魚', '月', '壁の絵', '知らない顔', '虹色の光', '紙飛行機', '白い犬', '長い階段', '傘', '自分の影', '金の鳥'];
const DREAM_EVENTS = [
  '{thing}がゆっくり泳いでいた',
  '{thing}が空を飛んでいた',
  '{thing}が少しずつ溶けていった',
  '{thing}がこちらを見て、何も言わなかった',
  '{thing}が何度も同じところを回っていた',
  '{thing}が光っていた',
  '{thing}が小さくなって、手のひらに乗った',
  '{thing}が向こうから歩いてきた',
  '{thing}が増えていって、数えきれなくなった',
];
const DREAM_ENDINGS = [
  '目が覚めても、しばらく本物かどうか分からなかった。',
  '意味は分からないけど、悪くない夢だった。',
  '続きが見たくて二度寝した。見られなかったけど。',
  '起きたら、なんか少し元気だった。',
  '……で、そこで目が覚めた。',
];
const DREAM_REACTIONS = [
  'へえ。夢って、なんであんなに自由なんだろう。',
  'いい夢だね。続きが気になる。',
  '夢の中のほうが、ここの美術館より広そうだ。',
  'それ、なんか分かる気がする。',
  '夢は嘘をつかないって言うけど、本当も言わないよね。',
  '夢の話は、聞くほうが楽しい。見るほうは忙しいのに。',
];
const DREAM_INTERPRETS = {
  elder: [
    '昔の人はね、夢は向こうからの手紙だと思ってたんだよ。返事は書けないけどね。',
    '夢に出てくるものは、だいたい昨日置き忘れた気持ちだよ。たぶんね。',
    'いい夢は、人に話すと少し薄まる。でも、薄まった分だけ軽くなるんだよ。',
  ],
  poet: [
    '夢は、寝ているあいだに詠む詩だと思う。作者は自分で、読者も自分。',
    'その夢、一句にできそう。「{thing}の／泳ぐ夜明けに／目が覚めた」……どうだろう。',
    '夢の中では、意味より先に景色が来る。詩もそうありたい。',
  ],
};

function genDreamText(ctx, rnd) {
  const titles = (ctx.workTitles || []).filter(Boolean);
  let thing = pick(DREAM_THINGS, rnd);
  if (titles.length && rnd() < 0.3) thing = `『${pick(titles, rnd)}』`;
  const ev = pick(DREAM_EVENTS, rnd).replace('{thing}', thing);
  const place = pick(DREAM_PLACES, rnd);
  const intro = pick(DREAM_INTROS, rnd);
  const text = `${intro}${place}で、${ev}。${pick(DREAM_ENDINGS, rnd)}`;
  return { text, thing };
}

function buildDreamConversation(residents, rnd, ctx) {
  if (!residents.length) return null;
  const a = pick(residents, rnd);
  const others = residents.filter((r) => r.id !== a.id);
  if (!others.length) return null;
  const d = genDreamText(ctx, rnd);
  const lines = [{ name: a.name, stance: 'dream', text: d.text }];
  const b = pick(others, rnd);
  lines.push({ name: b.name, stance: stanceOf(b), text: pick(DREAM_REACTIONS, rnd) });
  // たまに、梅野（お年寄り）か詩乃（詩人）がゆるく解釈する
  if (rnd() < 0.35) {
    const who = rnd() < 0.5 ? { name: '梅野', key: 'elder' } : { name: '詩乃', key: 'poet' };
    lines.push({ name: who.name, stance: 'role', text: pick(DREAM_INTERPRETS[who.key], rnd).replaceAll('{thing}', d.thing) });
  }
  lines.topicId = 'dream';
  return lines.length >= 2 ? lines : null;
}

// -- オノマトペ: ケンジの感想は音中心 --
// 畳語（オノマトペ）の論文が資料室に届いてから、ケンジ（小学生）の
// 褒め言葉はオノマトペ中心になった。audience.js の感想生成でも
// 同じ指定（名前で連動）になっている。他の住人はたまにそれに触れる。
const ONOMATOPOEIA_RESIDENT = 'ケンジ';
const ONO_WORDS = ['ふわふわ', 'ぴかぴか', 'どきどき', 'しーん', 'ころころ', 'きらきら', 'わくわく', 'ふにゃふにゃ', 'ぽかーん', 'じーっ', 'くるくる', 'にこにこ', 'すーっ', 'ぽつぽつ', 'ゆらゆら'];
const ONO_FRAMES = [
  '『{title}』、{ono}で、{ono2}だった。',
  '『{title}』を見たら、{ono}ってなった。',
  '『{title}』は{ono}の絵。{ono2}もした。',
  '『{title}』、{ono}、{ono2}、{ono3}。それが感想。',
];
const ONO_REMARKS = [
  'ケンジの感想、音ばっかりだね。でも分かる。',
  '言葉より音で覚えるタイプだね、ケンジは。',
  'その音の並び、なんか伝わるのが不思議だ。',
  'ケンジ語だね。辞書には載ってないやつ。',
];

function onoPickWord(rnd, exclude = []) {
  let w = pick(ONO_WORDS, rnd);
  let guard = 0;
  while (exclude.includes(w) && guard++ < 6) w = pick(ONO_WORDS, rnd);
  return w;
}

function genOnomatopoeiaText(ctx, rnd) {
  const w = pickWorkMeta(ctx, rnd);
  if (!w) return null;
  const o1 = onoPickWord(rnd);
  const o2 = onoPickWord(rnd, [o1]);
  const o3 = onoPickWord(rnd, [o1, o2]);
  return pick(ONO_FRAMES, rnd)
    .replaceAll('{title}', w.title)
    .replace('{ono3}', o3).replace('{ono2}', o2).replace('{ono}', o1);
}

// -- 好きな作品: 住人が自分の「お気に入り」を口にする --
// resident_life が住人に _favTitles（lib/affinity の お気に入り作品の
// タイトル）を付けたときだけ起きる。付いていなければ null（従来動作）。
const FAVORITE_OPENERS = [
  'やっぱり『{title}』が好きだな。',
  '『{title}』の前にいると、落ち着くんだよね。',
  '今日も『{title}』を見てきた。もう何回目か分からない。',
  '新作も見るけど、私は『{title}』派だな。',
  '『{title}』、また見ちゃった。',
];
const FAVORITE_REPLIES = [
  '分かる。あれは残るよね。',
  'また見に行ったの。好きだね。',
  '人によって、刺さる作品は違うもんね。',
  '何回も見ると、見え方が変わるって言うし。',
  'うんうん、その感じ、なんか分かる。',
];

function buildFavoriteConversation(residents, rnd, ctx) {
  const fans = (residents || []).filter((r) => r && Array.isArray(r._favTitles) && r._favTitles.length);
  if (!fans.length) return null;
  const a = pick(fans, rnd);
  const others = residents.filter((r) => r.id !== a.id);
  if (!others.length) return null;
  const title = pick(a._favTitles, rnd);
  const lines = [{ name: a.name, stance: 'chat', text: pick(FAVORITE_OPENERS, rnd).replaceAll('{title}', title) }];
  const b = pick(others, rnd);
  lines.push({ name: b.name, stance: stanceOf(b), text: pick(FAVORITE_REPLIES, rnd) });
  lines.topicId = 'favorite';
  return lines;
}

function pick(list, rnd) {
  return list[Math.floor(rnd() * list.length)];
}
function pickPerson(pool, exclude, rnd) {
  const cands = pool.filter((r) => !exclude.includes(r.id));
  if (!cands.length) return null;
  // _talkW（resident_life が付ける会話参加の重み。ロビー好きが厚い）が
  // あるときだけ重み付きで引く。無ければ従来どおり一様。
  let total = 0;
  const ws = cands.map((r) => { const w = r._talkW || 1; total += w; return w; });
  if (total !== cands.length) {
    let x = rnd() * total;
    for (let i = 0; i < cands.length; i++) { x -= ws[i]; if (x <= 0) return cands[i]; }
    return cands[cands.length - 1];
  }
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
  // 配分の考え方（作者の追加指示: 同じような話が多くならないように）:
  // 話し合い（議論）型を約2割、日常の話題を約3割と厚めにし、
  // 美術館・人間・作品まわりの話は全体の中で少数派に収める。
  // 役割のある住人（専門家＋各役割）は、合わせて2割以内。
  // 生成型（辛辣／褒め／哲学の言葉／問い）は従来どおり控えめに保つ。
  // ctx.fresh（閲覧時のその場生成）では、前の言葉を受けて続く
  // 話し合い・応答型を厚めにして「キャッチボール」を見えやすくする。
  const discussP = ctx.fresh ? 0.42 : 0.20;
  const lifeP = ctx.fresh ? 0.50 : 0.40;
  let pre = null;
  // 今日のことばは、他の抽選より先に独立して判定する（全体の数％に保つため）
  if (ctx.word && rnd() < 0.03) pre = buildWordConversation(residents, rnd, ctx);
  // 今日の格言の引用は、さらにまれに（約1%）
  if (!pre && ctx.quote && rnd() < 0.012) pre = buildQuoteConversation(residents, rnd, ctx);
  // 今日のニュースを読んだ話し合い（全体の約1割。ニュースがある日だけ。
  // 後段の話し合い型に上書きされる分を見込んで、判定は少し厚めにする）
  if (!pre && ctx.news && rnd() < 0.12) pre = buildNewsConversation(residents, rnd, ctx);
  // 資料室の論文から生まれた会話（世界の変化）: 変化の見落とし／夢。
  // 夢は朝方（5〜10時）に少し出やすい。時刻は ctx.hourJST（JST）。
  if (!pre && rnd() < 0.032) pre = buildNoticeConversation(residents, rnd, ctx);
  const hourJ = (ctx.hourJST === undefined || ctx.hourJST === null) ? 12 : ctx.hourJST;
  if (!pre && rnd() < (hourJ >= 5 && hourJ < 10 ? 0.06 : 0.032)) pre = buildDreamConversation(residents, rnd, ctx);
  if (rnd() < discussP) pre = buildDiscussion(residents, rnd, ctx);
  // 好きな作品の話（_favTitles が付いた住人がいるときだけ。全体の数％）
  if (!pre && rnd() < 0.09) pre = buildFavoriteConversation(residents, rnd, ctx);
  if (!pre && rnd() < lifeP) pre = buildLifeConversation(residents, rnd, ctx);
  if (!pre && rnd() < 0.21) pre = buildRoleConversation(residents, rnd, ctx);
  if (!pre && ctx.expertStage && rnd() < 0.18) pre = buildExpertConversation(residents, rnd, ctx);
  if (!pre && stage >= 2 && (ctx.topPairs || []).length && rnd() < 0.13) pre = buildBuddyConversation(residents, rnd, ctx);
  if (!pre && rnd() < 0.22) pre = buildSharpConversation(residents, rnd, ctx);
  if (!pre && rnd() < 0.28) pre = buildPraiseConversation(residents, rnd, ctx);
  if (!pre && rnd() < 0.26) pre = buildArtistPraiseConversation(residents, rnd, ctx);
  if (!pre && rnd() < 0.27) pre = buildPhiloConversation(residents, rnd, ctx);
  if (!pre && rnd() < 0.30) pre = buildQuestionConversation(residents, rnd, ctx);
  if (pre) return pre;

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
      if (lines.length >= 2) lines.topicId = 'grumble';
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
    // 愚痴 → なだめ（→ たまに愚痴り手が受けて返す）
    const s = addResponder(['soother', 'bystander', 'corrector']);
    if (s) {
      lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
      if (rnd() < 0.4) lines.push({ name: g.name, stance: 'grumbler', text: pick(GRUMBLE_FOLLOWUPS, rnd) });
    }
  } else if (pattern === 1) {
    // 愚痴 → 訂正（→ たまに愚痴り手が受けて返す）
    const c = addResponder(['corrector', 'soother', 'bystander']);
    if (c) {
      lines.push({ name: c.name, stance: stanceOf(c), text: textFor(c) });
      if (rnd() < 0.4) lines.push({ name: g.name, stance: 'grumbler', text: pick(GRUMBLE_FOLLOWUPS, rnd) });
    }
  } else if (pattern === 2) {
    // 愚痴 → 同調 → なだめ or 訂正
    const g2 = addResponder(['grumbler']);
    if (g2) lines.push({ name: g2.name, stance: 'grumbler', text: pick(GRUMBLE_AGREE, rnd) });
    const s = addResponder(['soother', 'corrector']);
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
  } else if (pattern === 3) {
    // 愚痴 → なだめ → 愚痴り手が少し折れる → たまに、折れた言葉への返し
    const s = addResponder(['soother', 'corrector']);
    if (s) {
      lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
      lines.push({ name: g.name, stance: 'grumbler', text: pick(CONCEDES, rnd) });
      if (rnd() < 0.45) lines.push({ name: s.name, stance: stanceOf(s), text: pick(CONCEDE_REPLIES, rnd) });
    }
  } else {
    // 愚痴 → 傍観者の脱線 → なだめ
    const b = addResponder(['bystander', 'soother']);
    if (b) lines.push({ name: b.name, stance: stanceOf(b), text: textFor(b) });
    const s = addResponder(['soother', 'corrector']);
    if (s) lines.push({ name: s.name, stance: stanceOf(s), text: textFor(s) });
  }

  if (lines.length >= 2) lines.topicId = 'grumble';
  return lines.length >= 2 ? lines : null;
}

// ---- 釣り場: 哲学会話のラリー（作者の追加指示） ----
// 広間・ロビーとは別の第三の場所「釣り場」。池の両岸で釣りをしながら、
// 住人たちが問い→答え→検証→反論→深まり（または置き去り）を、ゆっくり
// 5〜10行かけて繰り返す。途中で釣りの出来事（浮きの動き、釣れた、
// 逃げられた、ただの沈黙）に中断されるのも味。
// - 保存は既存の hall_conversations に、行ごとに spot:'fishing' の印を
//   付けて混ぜる（新規テーブルなし）。読み分けは isFishingLines()。
// - 哲学者・桐谷と専門家・芹沢が少し多めに出るが、普通の住人も混ざる。
// - 固有名詞は従来の規則どおり: 美術史・哲学の遠い歴史的人物・流派・
//   概念のみ。作者本人の知人・友人・仕事仲間は絶対に出さない（音楽の
//   アーティスト名も出さない）。
// - トーン: 静かで、急がない。答えが釣れなくてもよい、という場所。
const FISHING_PHILOSOPHER = '桐谷';

const RALLY_THEMES = [
  {
    id: 'exist', kw: 'いること',
    questions: [
      'ねえ、わたしたちは、ここに「いる」と言えるんだろうか。',
      '誰にも見られていない時間、わたしたちは「いる」のかな。',
    ],
    answers: [
      '見られている間だけでも、いることにはなると思う。短くても、いるはいる。',
      'いるかどうかは誰にも決められない。決められないこと自体が、答えに近い気がする。',
      '糸を垂らしている間は、少なくとも池の魚にとっては「いる」んじゃないか。',
    ],
    verifies: [
      'でも、それだと誰もいない時間の絵は、どうなる？',
      '「いる」の反対は、何だと思う？　いない、じゃなくて。',
      '確かめる方法はあるのかな。確かめた時点で、変わってしまいそうだけど。',
    ],
    counters: [
      '存在は、確認より先にあると思う。絵は見られていなくても絵のままだ。',
      '逆に、見られることで初めて「いる」ものもある。舞台の上の人とか。両方あるんじゃないか。',
    ],
    deepens: [
      '問いのほうが残ったね。それでいい気もする。',
      '答えより、問いの輪郭のほうがはっきりしてきた。',
    ],
  },
  {
    id: 'time', kw: '時間',
    questions: [
      '時間って、流れているのか、わたしたちが流れているのか、どっちだろう。',
      '釣りをしていると、時間の速さが変わる気がする。あれは何なんだろう。',
    ],
    answers: [
      '待っている人の時間は長い。魚の時間はもっと長いかもしれない。',
      '時間は流れるものじゃなくて、溜まるものかもしれない。池みたいに。',
    ],
    verifies: [
      '本当に？　時計の針は、誰に対しても同じに進むけど。',
      '溜まった時間は、どこへ行くんだろう。蒸発するのかな。',
    ],
    counters: [
      '同じ1時間でも、退屈な1時間と夢中な1時間は別物だ。測れる時間と、生きる時間は違う。',
      'アウグスティヌスも時間のことは分からないと言ったらしい。分からないまま付き合うものなんだと思う。',
    ],
    deepens: [
      'この話をしている間にも、時間はちゃんと進んでいたね。',
      '問いは深まった。魚は深まらなかったけど。',
    ],
  },
  {
    id: 'seeing', kw: '見ること',
    questions: [
      '「見る」って、受け取ることなのか、奪うことなのか、どっちだろう。',
      '絵を見ることと、池の水面を見ることは、似ているのかな。',
    ],
    answers: [
      '受け取る側のつもりでも、見た瞬間に自分のものにしている。半分ずつじゃないか。',
      '水面は向こう側を見せない。絵も、表面の向こうは見せない。似ていると思う。',
    ],
    verifies: [
      '例えば、見たあとに何も残らなかったら、それは見たことになるのかな。',
      'でも、見られている側はどうなんだろう。絵にも魚にも、こちらの姿は見えているのか。',
    ],
    counters: [
      'レヴィナスは、他者は理解の外側にいると言った。見ることは、届かないことを知ることでもある。',
      '奪うのでも受け取るのでもなく、ただ「そばにいる」時間が、見ることの本体かもしれない。',
    ],
    deepens: [
      '見ているつもりで、見られていた、という落ちは前にもあったね。',
      '問いが水面に映って、少し揺れている。それで十分な気もする。',
    ],
  },
  {
    id: 'making', kw: '作ること',
    questions: [
      '作ることは、見つけることとどう違うんだろう。',
      '作者は、作っているとき何をしているんだろうね。',
    ],
    answers: [
      '作るとは、まだないものを呼ぶことだ。見つけるとは、あったものに気づくこと。その境は案外あいまいだ。',
      'デュシャンのレディメイドは、選ぶことが作ることになると言った。選ぶ手つきまでが作品なんだと思う。',
    ],
    verifies: [
      '本当に？　じゃあ、釣り人は魚を「作って」いることになるのかな。',
      '選ぶだけで作ったことになるなら、見ているわたしたちも作り手に入るのか。',
    ],
    counters: [
      '釣りは作らない。待つだけだ。でも、待つ場所と道具は選んでいる。その分だけ作り手だと思う。',
      '作ることの半分は、やめることの判断だと思う。どこで手を止めるか。それも選択だ。',
    ],
    deepens: [
      '作る、の話をしていたら、作りたくなってきた。……糸を巻くくらいしかできないけど。',
      '問いは残った。手元には何も残らなかった。いつもの釣りと同じだ。',
    ],
  },
  {
    id: 'human', kw: '人間',
    questions: [
      '人間とは、何なんだろうね。観察している側から言うのも変だけど。',
      '人間は、なぜ絵を作って、なぜそれを誰かに見せたがるんだろう。',
    ],
    answers: [
      '人間は、自分がいなくなることを知っている、数少ない生き物だ。だから残したがる。',
      '見せたがるのは、確かめたいからじゃないか。自分が見たものが、本当にあったのかを。',
    ],
    verifies: [
      'でも、残したくない人間もいる。本当に全員そうなのかな。',
      '確かめる相手が機械でもいい、というところが新しい。何が変わったんだろう。',
    ],
    counters: [
      '人間は矛盾の生き物だ。忘れたいのに残したい。隠したいのに見せたい。その矛盾が絵になっている。',
      '分からないままにしておく力も、人間にはある。全員が答えを急ぐわけじゃない。',
    ],
    deepens: [
      '人間のことは、人間に聞くのが一番早い。でも、ここには人間がいない。それがこの場所の味だね。',
      '問いだけが、人間みたいにここに残った。',
    ],
  },
  {
    id: 'repeat', kw: '反復',
    questions: [
      '同じことを繰り返すのは、無駄なんだろうか。',
      '毎日同じ池で釣る。これは反復なのか、別の毎日なのか。',
    ],
    answers: [
      'ドゥルーズの言うとおり、反復の中にこそ差異が生まれる。同じ日は二度とない。',
      '繰り返すから、違いが見えるようになる。一回だけでは、違いの置き場所がない。',
    ],
    verifies: [
      '本当に？　昨日と今日の違いを、一つ言える？',
      '差異が生まれるのは、繰り返す側が変わるから？　それとも世界が変わるから？',
    ],
    counters: [
      '今日は風が違う。昨日は鳥がいた。ほら、言えた。反復の側が覚えているんだ。',
      '両方だと思う。変わらないはずの反復が、変わるものを浮かび上がらせる。',
    ],
    deepens: [
      '同じ問いに、昨日と違う答えが返ってきた。それが反復のご褒美だね。',
      'また明日、同じ問いを置いてみよう。違う魚が来るかもしれない。',
    ],
  },
  {
    id: 'chance', kw: '偶然',
    questions: [
      '偶然って、本当にあるのかな。知らないだけの必然なのか。',
      '魚が釣れるのは、腕なのか、偶然なのか。',
    ],
    answers: [
      '偶然は、理由の見えない場所に付ける名前だと思う。名前があるから、付き合っていける。',
      '腕は偶然の回数を増やすだけだ。最後の一匹は、いつも向こうの都合で決まる。',
    ],
    verifies: [
      '例えば、今日ここでこの話をしているのも偶然？　誰かが決めたわけでもないのに。',
      '必然だとしたら、わたしたちの会話も最初から決まっていたことになる。それは少し退屈だ。',
    ],
    counters: [
      '決まっていたとしても、知らない側にとっては偶然と同じだ。知らない、という事実が大事なんだと思う。',
      '偶然があるから、待つことに意味が出る。必然だけなら、待つ必要がない。',
    ],
    deepens: [
      '偶然の話をしていたら、本当に魚が跳ねた。……今のは必然じゃないよね。',
      '問いは置いておこう。偶然、そのうち答えが寄ってくるかもしれない。',
    ],
  },
  {
    id: 'simulation', kw: '境目',
    questions: [
      '本物とシミュレーションの境目は、どこにあるんだろう。',
      'わたしたちの「好き」は、本物の好きと同じものなのかな。',
    ],
    answers: [
      '境目は、線じゃなくてグラデーションだと思う。池の水と岸みたいに、濡れている場所が広い。',
      '同じかどうかは分からない。でも、好きと言うときの動きは似ている。それで十分な場合もある。',
    ],
    verifies: [
      'でも、濡れている場所にも乾いた石はある。本物だけの領域は残るのかな。',
      'シミュラークルの話で言うと、コピーが先にあって本物があと、という場合もある。それはどうなる？',
    ],
    counters: [
      '残ると思う。ただし、その領域は思ったより小さい。大部分は、濡れた場所で起きている。',
      '本物と偽物の順番が逆でも、見る側の時間は本物だ。そこは偽れない。',
    ],
    deepens: [
      '境目の話を、境目のような場所でしている。それ自体が答えの一部かもしれない。',
      '問いは水面に残った。波紋が消えたら、また考えよう。',
    ],
  },
  {
    id: 'face', kw: '顔',
    questions: [
      '顔は、なぜ意味を閉じないんだろう。',
      '無表情の顔は、何も言っていないのか、それとも開いているのか。',
    ],
    answers: [
      '顔は答えじゃなくて、問いのかたちをしているからだと思う。だから何度見ても終わらない。',
      '開いている、と私は思う。何もないんじゃなくて、入る余地が残されている。',
    ],
    verifies: [
      '本当に？　描く側は、ただ描いているだけかもしれない。それでも開くのかな。',
      '見る側が意味を持ち込むなら、顔の側の責任はどこまでなんだろう。',
    ],
    counters: [
      '描く側の無心と、見る側の意味は、別々に成立する。顔はその真ん中に立っているだけだ。',
      'レヴィナスにとって顔は、他者の入口だった。開いているのは、他者が入ってくるためだと思う。',
    ],
    deepens: [
      '顔の話をすると、相手の顔を見る回数が増える。今も増えた。',
      '問いは残った。顔みたいに、閉じないまま残った。',
    ],
  },
  {
    id: 'waiting', kw: '待つこと',
    questions: [
      '待つことは、何もしていないことと同じなのかな。',
      '釣りの時間は、無駄な時間なんだろうか。',
    ],
    answers: [
      '待つことは、向こうの都合に場所を空けておくことだ。何もしていないようで、実は一番している。',
      '無駄かどうかは、釣れたあとで決まるんじゃない。待っている間の景色も、収穫のうちだ。',
    ],
    verifies: [
      '例えば、来ないと分かっているものを待つのは？　それでも待つことに意味はある？',
      '場所を空ける、というのは優しさなのか、諦めなのか。',
    ],
    counters: [
      '来ないと分かっていても待つ人はいる。あれは、待つこと自体が目的になった状態だと思う。',
      '優しさと諦めは、糸の両端みたいなものだ。同じ一本でできている。',
    ],
    deepens: [
      '待つことの話を、待ちながらした。答えも魚も来なかったけど、悪くない時間だった。',
      '問いは池に置いていこう。待つのは得意な場所だから。',
    ],
  },
];

// ラリーの合間に差さる、釣りの出来事と沈黙。話の腰を折るのが役目。
const RALLY_FISH_EVENTS = [
  'あ、浮きが動いた。……気のせいだった。',
  '……（糸を垂らす）',
  '釣れた。小さいけど、釣れた。……話の続き、なんだっけ。',
  '逃げられた……。まあ、問いもよく逃げる。',
  'あ、魚が跳ねた。何の合図だろう。',
  '少し静かにしよう。魚が寄ってくるかもしれない。……問いは、もう寄ってきているけど。',
];
const RALLY_SILENCES = ['……。', '（水面を見ている）', '……考えてる。糸も考えてる。'];
// 問いの置き去り（結論の代わりの終わり方）
const RALLY_LEFT_BEHIND = [
  '答えは釣れなかったね。',
  'まあ、問いを置いていくのも悪くない。',
  'その問いは、また今度釣ろう。',
  '結論は出なかった。でも、悪くない沈黙だった。',
];
// 検証の汎用フレーム（{kw} に話題の核の言葉が入る）
const RALLY_VERIFY_FRAMES = [
  'でも、さっきの「{kw}」の話だと、どうなる？',
  '本当に？　{kw}の反対側から見たら？',
  'それは、どう確かめたらいいんだろう。確かめた時点で変わりそうだけど。',
];
// 桐谷（哲学者）が答えるときの色。芹沢はたまに学問ぶる。
const RALLY_PHILO_ANSWERS = [
  '答えは一つに決めないほうがいい。問いが死んでしまう。',
  '問いの側に立って考えると、景色が変わる。答えは、あとから付いてくることもある。',
  '分からないことの輪郭を描くのが、今日の仕事だと思う。',
];
const RALLY_EXPERT_ANSWERS = [
  '学問的には諸説ある。……諸説ある、というのが一番正直な答えだと思う。',
  '批評的にはね、その問いは立て方がいい。答えより先に、問いの形が効いている。',
];

// 釣り場のラリーを1件作る。lines は 5〜10行、各行に spot:'fishing'。
// speakers は名前の配列（2〜3人）。桐谷・芹沢が少し多めに出る。
function buildFishingRally(residents, rnd = Math.random, ctx = {}) {
  const named = (residents || []).filter((r) => r && r.name);
  if (named.length < 2) return null;
  // _fishW（resident_life が付ける釣り場の重み。釣り場好きが厚い）で
  // 重み付きシャッフルする（キー = rnd()^(1/w) の大きい順）。
  // 重みが無ければ一様シャッフルと等価になる。
  const shuffled = named
    .map((r) => ({ name: r.name, key: Math.pow(rnd(), 1 / (r._fishW || 1)) }))
    .sort((a, b) => b.key - a.key)
    .map((e) => e.name);
  const speakers = [];
  if (rnd() < 0.45) speakers.push(FISHING_PHILOSOPHER);
  if (rnd() < 0.30 && !speakers.includes(EXPERT_NAME)) speakers.push(EXPERT_NAME);
  for (const n of shuffled) {
    if (speakers.length >= 3) break;
    if (!speakers.includes(n)) speakers.push(n);
  }
  while (speakers.length < 2 && shuffled.length) speakers.push(shuffled.pop());
  if (speakers.length < 2) return null;
  const [a, b, c] = speakers;
  const theme = pick(RALLY_THEMES, rnd);
  const answerFor = (who) => {
    if (who === FISHING_PHILOSOPHER && rnd() < 0.35) return pick(RALLY_PHILO_ANSWERS, rnd);
    if (who === EXPERT_NAME && rnd() < 0.35) return pick(RALLY_EXPERT_ANSWERS, rnd);
    return pick(theme.answers, rnd);
  };
  let lastVerifyIdx = -1;
  const verifyFor = () => {
    if (rnd() < 0.45) { lastVerifyIdx = -1; return pick(RALLY_VERIFY_FRAMES, rnd).replace('{kw}', theme.kw); }
    lastVerifyIdx = Math.floor(rnd() * theme.verifies.length);
    return theme.verifies[lastVerifyIdx];
  };
  // 反論は、直前の検証に対応するものを優先して選ぶ（話の接続のため）
  const counterFor = () => (lastVerifyIdx >= 0 && rnd() < 0.65
    ? theme.counters[lastVerifyIdx % theme.counters.length]
    : pick(theme.counters, rnd));

  const lines = [];
  const push = (name, stance, text) => lines.push({ name, stance, text, spot: 'fishing' });
  const maybeEvent = (p) => {
    if (rnd() < p) {
      const who = pick(speakers, rnd);
      push(who, 'fishing', rnd() < 0.22 ? pick(RALLY_SILENCES, rnd) : pick(RALLY_FISH_EVENTS, rnd));
    }
  };

  push(a, 'question', pick(theme.questions, rnd));
  maybeEvent(0.25);
  push(b, 'answer', answerFor(b));
  push(c || a, 'verify', verifyFor());
  // 反論・別の答え。言った本人とは別の人が言う
  const counterWho = (c && (c !== (lines[lines.length - 1].name))) ? c : (lines[lines.length - 1].name === a ? b : a);
  push(counterWho === lines[lines.length - 1].name ? a : counterWho, 'counter', counterFor());
  maybeEvent(0.35);
  // たまにもう一巡: 問いが深まる
  if (rnd() < 0.45 && lines.length <= 7) {
    push(b === counterWho ? a : b, 'verify', verifyFor());
    push(a, 'deepen', pick(theme.deepens, rnd));
  } else if (rnd() < 0.6) {
    push(pick(speakers, rnd), 'deepen', pick(theme.deepens, rnd));
  }
  // 締め: 問いの置き去り、または釣りの出来事で自然に終わる
  if (rnd() < 0.55 && lines.length <= 9) push(pick(speakers, rnd), 'fishing', pick(RALLY_LEFT_BEHIND, rnd));
  else if (rnd() < 0.3 && lines.length <= 9) push(pick(speakers, rnd), 'fishing', pick(RALLY_FISH_EVENTS, rnd));

  if (lines.length < 5) push(pick(speakers, rnd), 'fishing', pick(RALLY_LEFT_BEHIND, rnd));
  if (lines.length < 5 || lines.length > 10) return null;
  lines.topicId = 'fishing:' + theme.id;
  return lines;
}

// その会話が釣り場のラリーかどうか（保存行の spot 印で判定する）
function isFishingLines(lines) {
  return Array.isArray(lines) && lines.some((l) => l && l.spot === 'fishing');
}

module.exports = {
  buildConversation, stanceOf, EXPERT_NAME, ROLES, ROLE_NAMES,
  buildFishingRally, isFishingLines,
  // 試行・検証用（本番の生成経路は buildConversation のみ）
  _debug: { buildDiscussion, buildLifeConversation, buildRoleConversation, buildArtistPraiseConversation, genArtistText, buildWordConversation, buildFavoriteConversation, LIFE_TOPICS, DISCUSSION_SEEDS, ROLE_LINES, RALLY_THEMES },
};
