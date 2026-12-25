// 小さな物語の出来事 — 「留守中のできごと」を、単なる記録から
// 小さな物語にしていくための、まれにだけ起きる出来事たち。
//
// 扱うのは3種類:
// 1. 常連の不在: よく来る住人が3日以上来ていないことを、実際の
//    来館記録（residents.last_seen_at）から見つけて1回だけ残す。
//    戻ってきたら、既存の「久しぶりの来館」（return）が受け持つ。
// 2. ロビーの忘れ物: たまに（週に1回あるかどうか）小物が1つ現れ、
//    1〜3日後に持ち主が現れて消える。状態は visits の予約キー
//    'moment-mark' に持つ（庭の garden-mark と同じ後勝ち方式）。
// 3. 見たことのない魚: 釣り場が生きている日（最近ラリーがあった日）に、
//    ごくまれに1回だけ跳ねる。起きた日は池に姿も出る。
//
// 大事な決まり:
// - 出来事は実際に起きたときにだけ記録する（過去分の捏造はしない）。
// - 頻度は「たまに」。抽選は1日1回だけ回し、当たっても間隔を空ける。
// - 記録は lib/events.js の出来事として残し、「留守中のできごと」に出る。

const store = require('./store');
const { parseResident } = store;
const { recordEvent } = require('./events');

const DAY_MS = 86400000;
const ABSENT_GAP_MS = 3 * DAY_MS;      // 常連がこれ以上来ていなければ「不在」
const ABSENT_MIN_VISITS = 5;           // 常連格とみなす来館回数の下限
const LOST_ITEMS = ['傘', '手袋', '本', '帽子'];
const LOST_ROLL_CHANCE = 0.18;         // 1日1回の抽選の当選率（週に1回あるかどうか）
const LOST_MIN_GAP_MS = 6 * DAY_MS;    // 前の忘れ物が片付いてから空ける間隔
const FISH_ROLL_CHANCE = 0.10;         // 1日1回の抽選の当選率（当たっても間隔が律速）
const FISH_MIN_GAP_MS = 14 * DAY_MS;   // 見たことのない魚は、最低でも2週間は空ける
const FISH_RALLY_WINDOW_MS = 48 * 3600 * 1000; // 直近にラリーがあった日だけ抽選する

// SQLite の 'YYYY-MM-DD HH:MM:SS'（UTC）と Supabase の ISO 文字列の両方を読む
function parseTs(s) {
  if (!s) return null;
  let t = String(s);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(t)) t = t.replace(' ', 'T') + 'Z';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}
// JST の日付キー（抽選を「1日1回」にするための鍵）
function jstDayKey(ms) {
  const d = new Date(ms + 9 * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

// moment-mark の現在値（キーごとの最新行）を Map で返す
async function marksMap() {
  const map = new Map();
  let rows = [];
  try { rows = await store.listMomentMarks(); } catch { rows = []; }
  for (const r of rows) map.set(r.key, r.mark); // 後勝ち＝最新
  return map;
}
async function setMark(key, mark) {
  try { await store.insertMomentMark({ key, mark: String(mark) }); }
  catch (e) { console.error('moment-mark の保存に失敗しました:', e && e.message || e); }
}

// 1日1回だけ抽選する。当たったら true。抽選した日はマークに残すので、
// 同じ日に何度 evaluate が走っても抽選は1回だけ。
async function dailyRoll(marks, key, chance, nowMs, rnd = Math.random) {
  const today = jstDayKey(nowMs);
  if (marks.get(key) === today) return false;
  await setMark(key, today);
  marks.set(key, today);
  return rnd() < chance;
}

// ---- 1. 常連の不在 ----
// よく来る住人（status が「常連」で来館5回以上）が3日以上来ていないとき、
// その不在につき1回だけ出来事に残す。不在のあいだに何度も残さない判定は、
// マークに「不在を記録した時点での最終来館時刻」を持ち、本人が戻って
// last_seen_at が進んだら、また次の不在を記録できるようにする。
// 1回の評価では最長不在の1人だけ（立ち上げ直後に固まって出ないように）。
async function checkAbsentRegulars(nowMs, marks) {
  let residents = [];
  try { residents = (await store.listResidentsRaw()).map(parseResident); } catch { residents = []; }
  const cands = [];
  for (const r of residents) {
    if (!r.last_seen_at) continue;
    if (r.status !== '常連' || (r.visits || 0) < ABSENT_MIN_VISITS) continue;
    const seenMs = parseTs(r.last_seen_at);
    if (seenMs === null || nowMs - seenMs < ABSENT_GAP_MS) continue;
    const loggedFor = Number(marks.get(`absent:${r.id}`) || 0);
    if (loggedFor >= seenMs) continue; // この不在は記録済み
    cands.push({ r, seenMs });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a.seenMs - b.seenMs); // いちばん長く来ていない人
  const { r, seenMs } = cands[0];
  const days = Math.floor((nowMs - seenMs) / DAY_MS);
  await recordEvent(store, {
    type: 'absent',
    name: r.name,
    text: `${r.name}が${days}日ほど来ていません。`,
  });
  await setMark(`absent:${r.id}`, seenMs);
  return r.name;
}

// ---- 2. ロビーの忘れ物 ----
// 状態（マーク 'lost'）: 'none' か `active|{品目}|{片付く時刻ms}`。
function parseLost(mark) {
  if (!mark || mark === 'none') return null;
  const m = /^active\|([^|]+)\|(\d+)$/.exec(mark);
  if (!m) return null;
  return { item: m[1], untilMs: Number(m[2]) };
}
async function checkLostItem(nowMs, marks, rnd = Math.random) {
  const cur = parseLost(marks.get('lost'));
  if (cur) {
    // 片付く時刻を過ぎたら、持ち主が現れたことにして閉じる
    if (nowMs >= cur.untilMs) {
      await setMark('lost', 'none');
      await setMark('lost-last', nowMs);
      await recordEvent(store, {
        type: 'lost_found',
        text: `忘れ物の${cur.item}、持ち主が現れました。`,
      });
      return { closed: cur.item };
    }
    return { active: cur.item };
  }
  // 新しく現れるかどうか: 前回片付いてから間隔が空いている日だけ、1日1回抽選
  const lastMs = Number(marks.get('lost-last') || 0);
  if (lastMs && nowMs - lastMs < LOST_MIN_GAP_MS) return null;
  if (!(await dailyRoll(marks, 'lost-roll', LOST_ROLL_CHANCE, nowMs, rnd))) return null;
  const item = LOST_ITEMS[Math.floor(rnd() * LOST_ITEMS.length)];
  const untilMs = nowMs + (1 + Math.floor(rnd() * 3)) * DAY_MS; // 1〜3日後に片付く
  await setMark('lost', `active|${item}|${untilMs}`);
  await recordEvent(store, {
    type: 'lost_item',
    text: `ロビーに${item}の忘れ物があります。`,
  });
  return { started: item };
}

// ---- 3. 見たことのない魚 ----
// 釣り場が生きている（直近48時間にラリーがあった）日だけ、1日1回抽選する。
// 当たっても、前回から FISH_MIN_GAP_MS は空ける（ごくまれ、を保つ）。
async function checkUnseenFish(nowMs, marks, rnd = Math.random) {
  const lastMs = Number(marks.get('fish') || 0);
  if (lastMs && nowMs - lastMs < FISH_MIN_GAP_MS) return false;
  let rallyAlive = false;
  try {
    const convs = await store.listConversations(50);
    rallyAlive = (convs || []).some((c) => {
      const isFishing = Array.isArray(c.lines) && c.lines.some((l) => l && l.spot === 'fishing');
      const at = parseTs(c.created_at);
      return isFishing && at !== null && nowMs - at < FISH_RALLY_WINDOW_MS;
    });
  } catch { rallyAlive = false; }
  if (!rallyAlive) return false;
  if (!(await dailyRoll(marks, 'fish-roll', FISH_ROLL_CHANCE, nowMs, rnd))) return false;
  await setMark('fish', nowMs);
  await recordEvent(store, {
    type: 'unseen_fish',
    text: '釣り場に見たことのない魚が跳ねました。',
  });
  return true;
}

// 評価本体。resident_life の poke（lazy シミュレーション）の中で呼ばれる。
// どれかが失敗しても、他と本体は止めない。
async function evaluate(nowMs = Date.now(), rnd = Math.random) {
  const marks = await marksMap();
  const out = {};
  try { out.absent = await checkAbsentRegulars(nowMs, marks); }
  catch (e) { console.error('常連の不在チェックに失敗しました:', e && e.message || e); }
  try { out.lost = await checkLostItem(nowMs, marks, rnd); }
  catch (e) { console.error('忘れ物のチェックに失敗しました:', e && e.message || e); }
  try { out.fish = await checkUnseenFish(nowMs, marks, rnd); }
  catch (e) { console.error('見たことのない魚のチェックに失敗しました:', e && e.message || e); }
  return out;
}

// 画面表示用の現在状態（/api/moments）。忘れ物があれば品目を、
// 見たことのない魚が今日跳ねていればその印を返す。記録はしない。
async function momentsState(nowMs = Date.now()) {
  const marks = await marksMap();
  const lost = parseLost(marks.get('lost'));
  const fishMs = Number(marks.get('fish') || 0);
  return {
    lost_item: lost && nowMs < lost.untilMs ? { item: lost.item } : null,
    unseen_fish_today: fishMs > 0 && jstDayKey(fishMs) === jstDayKey(nowMs),
  };
}

module.exports = {
  evaluate, momentsState,
  // 庭の「初めての花」など、他モジュールからも使う印の読み書き
  marksMap, setMark,
  // 検証用
  _debug: { checkAbsentRegulars, checkLostItem, checkUnseenFish, parseLost, dailyRoll, jstDayKey, LOST_ITEMS },
};
