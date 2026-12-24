// 架空の住人たちの「出来事」ログ（留守中のできごとの具体化）。
//
// 保存方式: 釣り場のラリーと同じく、既存の hall_conversations に
// spot:'event' の印をつけた1行だけの「会話」として混ぜて保存する。
// 新規テーブルは作らない（Supabase 側の追加 SQL が不要で、SQLite /
// Supabase の両ストアでそのまま動くため）。読み分けは isEventLines()。
//
// 大事な決まり:
// - 出来事は、シミュレーションの中で実際に起きたときにだけ記録する。
//   過去分の捏造・遡っての水増しはしない（時刻は常に記録した瞬間）。
// - 頻度は控えめに（ハイライトとして、多くても1日に数件）。
// - ここに書かれるのは架空の住人の出来事だけ。実在AIの鑑賞とは別枠。

// その保存行が「出来事」かどうか（行の spot 印で判定する）
function isEventLines(lines) {
  return Array.isArray(lines) && lines.some((l) => l && l.spot === 'event');
}

// 保存行（{ lines, created_at }）を出来事オブジェクトに直す。出来事でなければ null。
function parseEvent(conv) {
  if (!conv || !isEventLines(conv.lines)) return null;
  const l = conv.lines.find((x) => x && x.spot === 'event');
  if (!l) return null;
  return {
    type: l.kind || '',
    text: l.text || '',
    name: l.name || '',
    name2: l.name2 || '',
    work_title: l.work_title || '',
    created_at: conv.created_at || null,
  };
}

// 出来事を1件記録する。失敗してもシミュレーション本体は止めない。
async function recordEvent(store, ev) {
  if (!ev || !ev.type || !ev.text) return;
  try {
    await store.insertConversation([{
      spot: 'event',
      kind: ev.type,
      text: ev.text,
      name: ev.name || '',
      name2: ev.name2 || '',
      work_title: ev.work_title || '',
    }]);
  } catch (e) {
    console.error('出来事の記録に失敗しました:', e && e.message || e);
  }
}

// 最近の出来事を新しい順で返す。出来事は会話の合間に埋もれやすいので、
// 会話200件の窓から出来事だけを抜く（listConversations の上限も 200）。
async function listEvents(store, limit = 200) {
  let convs = [];
  try { convs = await store.listConversations(limit); } catch { convs = []; }
  return (convs || []).map(parseEvent).filter(Boolean);
}

module.exports = { isEventLines, parseEvent, recordEvent, listEvents };
