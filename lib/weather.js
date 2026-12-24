// 東京（練馬区あたり）の実際の天気。Open-Meteo（キー不要・無料）から取得し、
// サーバー内でキャッシュする（再取得は約60分に1回まで）。
// 取得に失敗したら「最後に分かった値」を返し、それも無ければ null。
// 館内の表示と、住人の天気の会話を実際の天気に寄せるために使う。
// 天気そのものは実データ（架空のシミュレーションではない）。

const LAT = 35.74; // 練馬区あたり
const LON = 139.65;
const URL = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}` +
  '&current=temperature_2m,weather_code' +
  '&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FTokyo&forecast_days=1';
const TTL_MS = 60 * 60 * 1000; // 約60分キャッシュ
const FETCH_TIMEOUT_MS = 8000;

let cache = null;      // 最後に取得できた天気 { key, label, temp, max, min, code, fetched_at }
let cacheAt = 0;       // cache を取得した時刻（ms）
let fetching = null;   // 進行中の取得 Promise（二重取得防止）

// WMO weather_code → 状態キーと日本語ラベル
function codeToCondition(code) {
  if (code === 0 || code === 1) return { key: 'sunny', label: '晴れ' };
  if (code === 2 || code === 3) return { key: 'cloudy', label: 'くもり' };
  if (code === 45 || code === 48) return { key: 'cloudy', label: '霧' };
  if (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) {
    return { key: 'snow', label: '雪' };
  }
  if (code === 95 || code === 96 || code === 99) return { key: 'rain', label: '雷雨' };
  if (code != null && code >= 51 && code <= 82) return { key: 'rain', label: '雨' };
  return { key: 'cloudy', label: 'くもり' };
}

async function fetchNow() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(URL, { signal: ctl.signal, headers: { 'User-Agent': 'Oyastagram/1.0' } });
    if (!res.ok) throw new Error('open-meteo HTTP ' + res.status);
    const j = await res.json();
    const code = j && j.current ? j.current.weather_code : null;
    if (code == null) throw new Error('open-meteo: weather_code なし');
    const cond = codeToCondition(code);
    const daily = j.daily || {};
    const out = {
      key: cond.key,
      label: cond.label,
      temp: j.current.temperature_2m != null ? Math.round(j.current.temperature_2m * 10) / 10 : null,
      max: daily.temperature_2m_max && daily.temperature_2m_max[0] != null ? Math.round(daily.temperature_2m_max[0] * 10) / 10 : null,
      min: daily.temperature_2m_min && daily.temperature_2m_min[0] != null ? Math.round(daily.temperature_2m_min[0] * 10) / 10 : null,
      code,
      fetched_at: new Date().toISOString(),
    };
    cache = out;
    cacheAt = Date.now();
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// 天気を返す。キャッシュが新しければそれを即返す。古ければ、値がある間は
// 古い値を返しつつ裏で更新する（stale-while-revalidate）。値がまだ無い
// ときだけ取得を待つ。失敗時は最後の値（無ければ null）。
async function getWeather() {
  const now = Date.now();
  if (cache && now - cacheAt < TTL_MS) return cache;
  if (!fetching) {
    fetching = fetchNow()
      .catch((e) => {
        console.error('天気の取得に失敗しました:', e && e.message || e);
        return null;
      })
      .finally(() => { fetching = null; });
  }
  if (cache) return cache; // 古い値で先に返す（裏で更新中）
  const fresh = await fetching;
  return fresh || cache;
}

function getCached() {
  return cache;
}

module.exports = { getWeather, getCached, codeToCondition };
