// 保存先の切り替え役。
// SUPABASE_URL と SUPABASE_SERVICE_KEY の両方が設定されていれば Supabase
// （lib/store_supabase.js）、どちらか未設定なら従来どおりローカル SQLite
// （lib/store_sqlite.js）を使う。環境変数を外せばいつでも従来動作に戻せる。
//
// どちらの実装も同じ非同期メソッドを持つ：
//   init / listWorks / getWork / createWork / deleteWorkCascade
//   listAppreciations / createAppreciation
//   listResidentsRaw / countResidents / insertResidents
//   listReactionsWithNames / getAudienceRound / insertReaction
//   incrementResidentPass / applyResidentVisit
//   insertVisit / appreciationStats / favoriteWorks / readVisitStats / listHumanVisitTimes
//   insertQuizVote / listQuizVotes
//   insertInfluence / listInfluences（住人の「影響」は visits の予約キーで保持）
//   insertGardenPlant / listGardenPlants / insertGardenMark / listGardenMarks
//     （庭の植物と生き物も visits の予約キー 'garden-plant' / 'garden-mark' で保持）
//   insertMomentMark / listMomentMarks
//     （小さな物語の出来事の状態も visits の予約キー 'moment-mark' で保持）
//   listConversations / insertConversation
//   mediaUrl / saveMedia / deleteMedia

// 住人の状態（常連／ふつう／離れ気味）を訪問履歴から決める
function residentStatus(r) {
  if (r.pass_streak >= 3) return '離れ気味';
  if (r.visits >= 3 && r.likes + r.comments >= 2) return '常連';
  if (r.visits === 0 && r.passes === 0) return 'まだ来ていない';
  return 'ふつう';
}

function parseResident(r) {
  // taste は SQLite では JSON 文字列、Supabase（jsonb）では配列で返る。両対応にする。
  let taste = r.taste;
  if (typeof taste === 'string') {
    try { taste = JSON.parse(taste || '[]'); } catch { taste = []; }
  }
  if (!Array.isArray(taste)) taste = [];
  return { ...r, taste, status: residentStatus(r) };
}

const useSupabase = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);
const impl = useSupabase ? require('./store_supabase') : require('./store_sqlite');

module.exports = { ...impl, parseResident, residentStatus };
