// 庭 — 人間の来館といいねの蓄積で、サイト全体に植物が生え、
// 生き物が来るようになる、小さな生態系。
//
// 大事な決まり:
// - 駆動力は実データだけ。人間の来館（visits の 'human-visitor'）と
//   住人のいいね（audience_reactions の kind='like'）の実数から導く。
//   成長のための数字を捏造しない。
// - 植える力（エネルギー）= いいね累計 + 人間の来館累計。
//   マイルストーンを越えるたびに、空き場所があれば住人が1つ植える。
// - 水 = その植物が植えられてから増えたいいねの数（全植物に等しく注がれる）。
//   段階は「水の量」と「植えてからの日数」の両方で決まる（1日1段階が上限の
//   目安になる時間ゲート付き）。だから草は速く、花は数日、木は数か月かかる。
// - 花と草は枯れる（開花から数週間、遅くとも季節が変わったら）。
//   枯れた姿を少し見せてから場所が空く。木は枯れず、ゆっくり育ち続ける。
// - 保存は visits テーブルの予約キー 'garden-plant'（植えた記録・不変）と
//   'garden-mark'（段階・生き物の最新状態）に流用する。新規テーブルなし。
// - 植えた・咲いた・枯れた・生き物が来た、は lib/events.js の出来事として
//   実際に起きたときにだけ記録する（「留守中のできごと」に出る）。
// - 評価は resident_life の poke（lazy シミュレーション）の中で行う。
//   新しい cron は作らない。

const store = require('./store');
const { recordEvent, listEvents } = require('./events');
const moments = require('./moments');

const DAY_MS = 86400000;
const MAX_ALIVE = 10; // 同時に育っている植物の上限

// ---- 植える場所（サイトの各所の隅。作品や文章を隠さない位置だけ） ----
// anchor はクライアント側で探す要素の id（footer だけはクラス指定）。
const SPOTS = [
  { id: 'hall-l', anchor: 'hall', label: '広間', tree: false },
  { id: 'hall-r', anchor: 'hall', label: '広間', tree: true },
  { id: 'lobby-l', anchor: 'lobby', label: 'ロビー', tree: false },
  { id: 'lobby-r', anchor: 'lobby', label: 'ロビー', tree: false },
  { id: 'pond-l', anchor: 'pond', label: '釣り場の岸', tree: false },
  { id: 'pond-r', anchor: 'pond', label: '釣り場の岸', tree: true },
  { id: 'library-tr', anchor: 'library-section', label: '資料室', tree: false },
  { id: 'feed-tr', anchor: 'feed', label: '作品のそば', tree: false },
  { id: 'walking-tr', anchor: 'walking-section', label: 'ウォーキングのそば', tree: false },
  { id: 'invitation-tr', anchor: 'invitation', label: '案内状のそば', tree: false },
  { id: 'residents-tr', anchor: 'residents-section', label: '観客席のそば', tree: false },
  { id: 'footer-l', anchor: '.site-footer', label: '入口', tree: true },
];

// ---- 種類と季節の花 ----
// 段階ごとの累計の水しきい値（その段階に「なる」ために必要な水）。
const KIND = {
  grass: { thresholds: [0, 5, 12, 25], stages: ['種', '芽', '草', '茂み'] },
  flower: { thresholds: [0, 40, 80, 120], stages: ['種', '芽', '成長', '開花'] },
  tree: { thresholds: [0, 400, 800, 1300, 2000], stages: ['種', '芽', '若木', '成木', '大木'] },
};
const SEASON_FLOWERS = {
  spring: ['チューリップ', 'パンジー', 'さくら'],
  summer: ['ひまわり', 'あさがお', 'あじさい'],
  autumn: ['コスモス', 'きんもくせい'],
  winter: ['水仙', '福寿草'],
};
// 木の仲間。椿と梅は花木（木）であって季節の草花ではないので、木として扱う。
// 枯れず、ゆっくり育ち、若木以上になると開花期に花を付ける。
const TREE_SPECIES = ['くすのき', '椿', '梅'];
// 花を付ける木: 開花する月（JST）と花の色。くすのきは花を付けない。
const BLOOM_TREES = {
  '椿': { months: [12, 1, 2, 3], color: '#e5443c' },
  '梅': { months: [1, 2, 3], color: '#f7d3e0' },
};
// 椿・梅は当初「冬の花」として記録されてしまった株がある。植物の記録
// （植えた場所・植えた人・植えた日）はそのままに、読み取り時に木へ
// 分類し直す。新しく植える木は従来どおり木の場所だけに植える。
const RECLASSIFY_AS_TREE = new Set(['椿', '梅']);
function effectiveKind(plant) {
  return RECLASSIFY_AS_TREE.has(plant.species) ? 'tree' : plant.kind;
}
// 木が花を付けているかどうか（若木＝段階2以上、かつ開花期のあいだだけ）。
function treeBloom(plant, st, nowMs) {
  if (plant.kind !== 'tree' || st.state !== 'growing' || st.stage < 2) return null;
  const b = BLOOM_TREES[plant.species];
  if (!b) return null;
  return b.months.includes(jstParts(nowMs).m) ? b : null;
}

// ---- 生き物の表（解禁条件を足せば増やせる） ----
// 並び順がそのまま「画面に出す優先順位」（同時に最大3匹まで）。
// present の判定は30分窓ごとに決定的に行い、誰が見ても同じ顔ぶれになる。
const CREATURES = [
  { id: 'cat', name: 'ねこ', chance: 0.18, unlock: (s) => s.trees >= 2, eventText: 'ねこが隅で昼寝を始めました。' },
  { id: 'sparrow', name: 'すずめ', chance: 0.40, unlock: (s) => s.maxTreeStage >= 2, eventText: 'すずめが木にとまりました。' },
  { id: 'butterfly', name: 'ちょうちょ', chance: 0.45, unlock: (s, c) => s.blooms >= 2 && c.daytime, eventText: 'ちょうちょが花のあいだを飛んでいます。' },
  { id: 'dragonfly', name: 'とんぼ', chance: 0.35, unlock: (s, c) => c.season === 'summer', eventText: 'とんぼが池の上を飛んでいます。' },
  { id: 'ladybug', name: 'てんとう虫', chance: 0.40, unlock: (s) => s.blooms >= 4 || s.trees >= 1, eventText: 'てんとう虫が葉っぱの上にいます。' },
  { id: 'bee', name: '蜂', chance: 0.50, unlock: (s) => s.blooms >= 1, eventText: '蜂が花のまわりを飛んでいます。' },
  { id: 'swallow', name: 'つばめ', chance: 0.10, unlock: (s, c) => c.season === 'spring' || c.season === 'summer', eventText: 'つばめが空を横切っていきました。' },
];
const MAX_CREATURES_ON_SCREEN = 3;

// ---- 小さな道具 ----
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
function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
// JST の年月日・時刻（日本は UTC+9 で夏時間なし）
function jstParts(ms) {
  const d = new Date(ms + 9 * 3600000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours() };
}
function seasonOf(ms) {
  const { m } = jstParts(ms);
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  if (m >= 9 && m <= 11) return 'autumn';
  return 'winter';
}
// 現在の季節が始まった日の 00:00 JST（epoch ms）
function seasonStartMs(ms) {
  const { y, m } = jstParts(ms);
  let sy = y; let sm;
  if (m >= 3 && m <= 5) sm = 3;
  else if (m >= 6 && m <= 8) sm = 6;
  else if (m >= 9 && m <= 11) sm = 9;
  else { sm = 12; if (m <= 2) sy = y - 1; }
  return Date.UTC(sy, sm - 1, 1) - 9 * 3600000;
}
function ctxOf(nowMs) {
  const { hour } = jstParts(nowMs);
  return { season: seasonOf(nowMs), daytime: hour >= 5 && hour < 19 };
}

// n 本目（1始まり）を植えるのに必要な累計エネルギー。
// 序盤は軽く、だんだん重くなる: 15, 35, 60, 90, 125, 165, 210, ...
function milestone(n) {
  return 15 + 20 * (n - 1) + (5 * (n - 1) * (n - 2)) / 2;
}

// ---- 実データの合計（いいね＝水とエネルギーの源、人間の来館＝エネルギーの源） ----
async function totals() {
  let likes = 0;
  try {
    const works = await store.listWorks();
    const perWork = await Promise.all(works.map((w) => store.listReactionsWithNames(w.id)));
    for (const reactions of perWork) {
      for (const r of reactions) if (r.kind === 'like') likes += 1;
    }
  } catch { /* 取れなければ 0 として扱い、成長は止まる（捏造はしない） */ }
  let visits = 0;
  try { visits = (await store.listHumanVisitTimes()).length; } catch { visits = 0; }
  return { likes, visits };
}

// ---- 段階の計算（純粋関数: 記録された植えた時刻といいね総数だけから導く） ----
function timeCap(kind, ageDays) {
  if (kind === 'grass') return ageDays >= 1 ? 3 : ageDays >= 0.25 ? 2 : 1;
  if (kind === 'flower') return Math.min(3, Math.floor(ageDays) + 1);
  // tree: 芽までは2日、それ以降は30日に1段階ずつ
  if (ageDays < 2) return 0;
  return Math.min(4, 1 + Math.floor((ageDays - 2) / 30));
}
function witherWindow(plant, plantedMs, nowMs) {
  if (plant.kind === 'grass') {
    return { witherMs: plantedMs + 12 * DAY_MS, goneMs: plantedMs + 14 * DAY_MS };
  }
  if (plant.kind === 'flower') {
    let w = { witherMs: plantedMs + 21 * DAY_MS, goneMs: plantedMs + 24 * DAY_MS };
    // 季節が変わったら、植えて1週間以上たった花はその季節の初めに枯れ始める
    if (seasonOf(plantedMs) !== seasonOf(nowMs)) {
      const ss = seasonStartMs(nowMs);
      if (plantedMs <= ss - 7 * DAY_MS && ss < w.witherMs) {
        w = { witherMs: ss, goneMs: ss + 3 * DAY_MS };
      }
    }
    return w;
  }
  return null; // 木は枯れない
}
function computeState(plant, nowMs, likesTotal) {
  const plantedMs = parseTs(plant.planted_at);
  const base = plantedMs === null ? nowMs : plantedMs;
  const ageDays = Math.max(0, (nowMs - base) / DAY_MS);
  const water = Math.max(0, likesTotal - (plant.likes_at || 0));
  const K = KIND[plant.kind] || KIND.grass;
  let ws = 0;
  for (let s = 0; s < K.thresholds.length; s++) if (water >= K.thresholds[s]) ws = s;
  const stage = Math.min(ws, timeCap(plant.kind, ageDays), K.thresholds.length - 1);
  const w = witherWindow(plant, base, nowMs);
  if (w) {
    if (nowMs >= w.goneMs) return { stage, state: 'gone', water, ageDays };
    if (nowMs >= w.witherMs) return { stage, state: 'withered', water, ageDays };
  }
  return { stage, state: 'growing', water, ageDays };
}
function stageName(plant, st) {
  if (st.state === 'withered') return '枯れた';
  const K = KIND[plant.kind] || KIND.grass;
  return K.stages[st.stage] || '';
}

// ---- 生き物の解禁と顔ぶれ ----
function summaryOf(plantsWithState) {
  let blooms = 0; let trees = 0; let maxTreeStage = 0;
  for (const { plant, st } of plantsWithState) {
    if (st.state === 'gone') continue;
    if (plant.kind === 'flower' && st.state === 'growing' && st.stage >= 3) blooms += 1;
    if (plant.kind === 'tree') { trees += 1; if (st.stage > maxTreeStage) maxTreeStage = st.stage; }
  }
  return { blooms, trees, maxTreeStage };
}
function unlockedCreatures(summary, ctx) {
  return CREATURES.filter((c) => {
    try { return c.unlock(summary, ctx); } catch { return false; }
  });
}
function presentCreatures(summary, ctx, nowMs) {
  const windowKey = Math.floor(nowMs / (30 * 60 * 1000));
  const out = [];
  for (const c of unlockedCreatures(summary, ctx)) {
    if (hash01(hashStr(`${c.id}:${windowKey}`)) < c.chance) out.push(c);
    if (out.length >= MAX_CREATURES_ON_SCREEN) break;
  }
  return out;
}

// ---- 植える相手・場所・種類の選択 ----
function pickKind(seq) {
  if (seq % 5 === 0) return 'tree'; // 5本に1本は木（森への遠い一歩）
  return Math.random() < 0.55 ? 'flower' : 'grass';
}
function pickSpecies(kind, nowMs) {
  if (kind === 'tree') return TREE_SPECIES[Math.floor(Math.random() * TREE_SPECIES.length)];
  if (kind === 'flower') {
    const list = SEASON_FLOWERS[seasonOf(nowMs)];
    return list[Math.floor(Math.random() * list.length)];
  }
  return '草';
}
function pickSpot(kind, aliveStates) {
  const used = new Set(aliveStates.map((s) => s.plant.spot));
  const cands = SPOTS.filter((s) => !used.has(s.id) && (kind !== 'tree' || s.tree));
  if (!cands.length) return null;
  return cands[Math.floor(Math.random() * cands.length)];
}
function pickPlanter(residents) {
  const pool = (residents || []).filter((r) => r && r.id);
  if (!pool.length) return null;
  let total = 0;
  const weights = pool.map((r) => { const w = (r.visits || 0) + 1; total += w; return w; });
  let x = Math.random() * total;
  for (let i = 0; i < pool.length; i++) { x -= weights[i]; if (x <= 0) return pool[i]; }
  return pool[0];
}

async function latestMarks() {
  const map = new Map();
  let rows = [];
  try { rows = await store.listGardenMarks(); } catch { rows = []; }
  for (const r of rows) map.set(r.key, r.mark); // 後勝ち＝最新
  return map;
}

// ---- 評価（植える・段階の変化・生き物の出入り）。poke の中で呼ばれる ----
// 戻り値は gardenState と同じ形。
async function evaluate(nowMs = Date.now()) {
  const { likes, visits } = await totals();
  const energy = likes + visits;
  const plantsRaw = (await store.listGardenPlants()).map((p) => ({ ...p, kind: effectiveKind(p) }));
  const residentsRaw = await store.listResidentsRaw().catch(() => []);
  const residents = residentsRaw.map(store.parseResident);
  const nameById = new Map(residentsRaw.map((r) => [r.id, r.name]));

  const states = plantsRaw.map((p) => ({ plant: p, st: computeState(p, nowMs, likes) }));
  const alive = () => states.filter((s) => s.st.state !== 'gone');

  // 植える: マイルストーンを越えていて、空きがあれば植える（複数本まとめてもよい）
  let seq = plantsRaw.length;
  while (energy >= milestone(seq + 1) && alive().length < MAX_ALIVE) {
    const kind = pickKind(seq + 1);
    const spot = pickSpot(kind, alive());
    if (!spot) break;
    seq += 1;
    const species = pickSpecies(kind, nowMs);
    const planter = pickPlanter(residents);
    await store.insertGardenPlant({
      seq, spot: spot.id, kind, species,
      planter_id: planter ? planter.id : 0, likes_at: likes,
    });
    const rec = {
      seq, spot: spot.id, kind, species,
      planter_id: planter ? planter.id : 0, likes_at: likes,
      planted_at: new Date(nowMs).toISOString(),
    };
    states.push({ plant: rec, st: computeState(rec, nowMs, likes) });
    await store.insertGardenMark({ key: String(seq), mark: 'stage0' });
    await recordEvent(store, {
      type: 'planting',
      name: planter ? planter.name : '',
      text: `${planter ? planter.name : '住人'}が${spot.label}に${species}の種を植えました。`,
    });
  }

  // 段階の変化（開花・枯れは出来事に残す。小さな段階変化は印だけ）
  const marks = await latestMarks();
  for (const { plant, st } of states) {
    const key = String(plant.seq);
    const last = marks.get(key);
    const cur = st.state === 'gone' ? 'gone' : st.state === 'withered' ? 'withered' : `stage${st.stage}`;
    if (last === cur) continue;
    const planterName = nameById.get(plant.planter_id) || '';
    if (cur === 'withered') {
      await recordEvent(store, {
        type: 'wither', name: planterName,
        text: `${plant.species}が枯れました。`,
      });
    } else if (plant.kind === 'flower' && st.state === 'growing' && st.stage >= 3 &&
               !(last && last.startsWith('stage') && Number(last.slice(5)) >= 3)) {
      // 庭で初めての開花は、特別な言い方で残す（生涯に1回だけ）。
      // 判定は出来事ログの窓ではなく moment-mark で持つ（古い出来事が
      // 窓の外に出ても、2回目を「初めて」と誤らないため）。
      let firstBloom = false;
      try {
        const mm = await moments.marksMap();
        firstBloom = !mm.get('first-bloom');
        if (firstBloom) await moments.setMark('first-bloom', nowMs);
      } catch { firstBloom = false; }
      await recordEvent(store, {
        type: 'bloom', name: planterName,
        text: firstBloom
          ? `${plant.species}の花が咲きました。庭で初めての花です。`
          : `${plant.species}が咲きました。`,
      });
    }
    await store.insertGardenMark({ key, mark: cur });
    marks.set(key, cur);
  }

  // 生き物の出入り（新しく来た生き物がいたら、1日1件まで出来事に残す）
  const summary = summaryOf(states.map((s) => ({ plant: s.plant, st: s.st })));
  const ctx = ctxOf(nowMs);
  const present = presentCreatures(summary, ctx, nowMs);
  const presentIds = present.map((c) => c.id);
  const rawPresent = marks.get('creatures');
  const lastPresent = (!rawPresent || rawPresent === 'none') ? [] : rawPresent.split(',').filter(Boolean);
  if (presentIds.join(',') !== lastPresent.join(',')) {
    const newly = present.filter((c) => !lastPresent.includes(c.id));
    if (newly.length) {
      let loggedToday = false;
      try {
        const todayKey = (() => { const p = jstParts(nowMs); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; })();
        for (const e of await listEvents(store)) {
          if (e.type !== 'creature') continue;
          const at = parseTs(e.created_at);
          if (at === null) continue;
          const p = jstParts(at);
          if (`${p.y}-${String(p.m).padStart(2, '0')}-${String(p.day).padStart(2, '0')}` === todayKey) { loggedToday = true; break; }
        }
      } catch { /* 数えられなければ記録しない側に倒す */ loggedToday = true; }
      if (!loggedToday && Math.random() < 0.6) {
        await recordEvent(store, { type: 'creature', name: '', text: newly[0].eventText });
      }
    }
    await store.insertGardenMark({ key: 'creatures', mark: presentIds.join(',') || 'none' });
  }

  return buildState(states, nameById, nowMs);
}

function buildState(states, nameById, nowMs) {
  const spotLabelById = new Map(SPOTS.map((s) => [s.id, s.label]));
  const plants = [];
  for (const { plant, st } of states) {
    if (st.state === 'gone') continue;
    const bloom = treeBloom(plant, st, nowMs);
    // 次の段階までの水の進み具合（0..1）。最終段階・枯れた株は null。
    // 数字そのものではなく割合だけを渡し、表示側はゲージで見せる。
    const K = KIND[plant.kind] || KIND.grass;
    let stageProgress = null;
    let nextStageName = null;
    if (st.state === 'growing' && st.stage < K.thresholds.length - 1) {
      const lo = K.thresholds[st.stage];
      const hi = K.thresholds[st.stage + 1];
      stageProgress = Math.max(0, Math.min(1, (st.water - lo) / (hi - lo)));
      nextStageName = K.stages[st.stage + 1] || null;
    }
    plants.push({
      seq: plant.seq, spot: plant.spot, spot_label: spotLabelById.get(plant.spot) || '',
      kind: plant.kind, species: plant.species,
      stage: st.stage, stage_name: stageName(plant, st), state: st.state,
      water: st.water, stage_progress: stageProgress, next_stage_name: nextStageName,
      planted_by: nameById.get(plant.planter_id) || '',
      planted_at: plant.planted_at,
      blooming: Boolean(bloom), bloom_color: bloom ? bloom.color : null,
    });
  }
  const summary = summaryOf(states);
  const ctx = ctxOf(nowMs);
  const present = presentCreatures(summary, ctx, nowMs);
  return {
    plants,
    spots: SPOTS.map((s) => ({ id: s.id, anchor: s.anchor })),
    creatures: present.map((c) => ({ id: c.id, name: c.name })),
    unlocked: unlockedCreatures(summary, ctx).map((c) => c.id),
    blooms: summary.blooms,
    trees: summary.trees,
  };
}

// ---- 読み取り専用の現在状態（/api/garden 用。植えたりはしない） ----
async function gardenState(nowMs = Date.now()) {
  const { likes } = await totals();
  const plantsRaw = (await store.listGardenPlants()).map((p) => ({ ...p, kind: effectiveKind(p) }));
  const residentsRaw = await store.listResidentsRaw().catch(() => []);
  const nameById = new Map(residentsRaw.map((r) => [r.id, r.name]));
  const states = plantsRaw.map((p) => ({ plant: p, st: computeState(p, nowMs, likes) }));
  const state = buildState(states, nameById, nowMs);
  // 庭の出来事（植えた・咲いた・枯れた）も一緒に渡す。「庭の記録」用。
  // 出来事ログに実際に記録されたものだけを使う（新しい順、最大5件）。
  try {
    const evs = await listEvents(store);
    state.events = evs
      .filter((e) => e.type === 'planting' || e.type === 'bloom' || e.type === 'wither')
      .slice(0, 5)
      .map((e) => ({ type: e.type, text: e.text, created_at: e.created_at }));
  } catch { state.events = []; }
  return state;
}

module.exports = {
  evaluate, gardenState, totals,
  // 検証用
  SPOTS, CREATURES, KIND, SEASON_FLOWERS, TREE_SPECIES, BLOOM_TREES,
  effectiveKind, treeBloom, milestone, computeState,
  seasonOf, presentCreatures, unlockedCreatures, summaryOf,
};
