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
let lastError = null;  // 最後に取得に失敗した理由（診断用に /api/weather が返す）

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

const https = require('node:https');

// IPv4 の https で直接取る経路（標準 fetch がホスト側の経路事情で
// 失敗する環境向けの保険）。
function fetchViaHttps() {
  return new Promise((resolve, reject) => {
    const req = https.get(URL, { family: 4, timeout: FETCH_TIMEOUT_MS, headers: { 'User-Agent': 'Oyastagram/1.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('open-meteo HTTP ' + res.statusCode)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('open-meteo timeout')));
    req.on('error', reject);
  });
}

async function fetchJson() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(URL, { signal: ctl.signal, headers: { 'User-Agent': 'Oyastagram/1.0' } });
      if (!res.ok) throw new Error('open-meteo HTTP ' + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return fetchViaHttps();
  }
}

// 予備の天気ソース（wttr.in）。Open-Meteo に届かない環境向け。
// 返り値を Open-Meteo と同じ形にそろえる。
function wttrToCondition(code) {
  const c = Number(code);
  if (c === 113) return { key: 'sunny', label: '晴れ' };
  if ([116, 119, 122].includes(c)) return { key: 'cloudy', label: 'くもり' };
  if ([143, 248, 260].includes(c)) return { key: 'cloudy', label: '霧' };
  if ([179, 227, 230, 323, 326, 329, 332, 335, 338, 350, 368, 371, 374, 377, 395].includes(c)) return { key: 'snow', label: '雪' };
  if ([200, 386, 389, 392].includes(c)) return { key: 'rain', label: '雷雨' };
  return { key: 'rain', label: '雨' };
}
function fetchWttr() {
  return new Promise((resolve, reject) => {
    const req = https.get('https://wttr.in/Nerima?format=j1', { family: 4, timeout: 12000, headers: { 'User-Agent': 'Oyastagram/1.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('wttr.in HTTP ' + res.statusCode)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const cur = (j.current_condition || [])[0] || {};
          const day = (j.weather || [])[0] || {};
          const cond = wttrToCondition(cur.weatherCode);
          resolve({
            key: cond.key, label: cond.label,
            temp: cur.temp_C != null ? Number(cur.temp_C) : null,
            max: day.maxtempC != null ? Number(day.maxtempC) : null,
            min: day.mintempC != null ? Number(day.mintempC) : null,
            code: null,
            fetched_at: new Date().toISOString(),
          });
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('wttr.in timeout')));
    req.on('error', reject);
  });
}

async function fetchNow() {
  let j;
  try {
    j = await fetchJson();
  } catch (e1) {
    // Open-Meteo に届かない場合は予備ソースで賄う
    const alt = await fetchWttr().catch((e2) => {
      throw new Error('open-meteo: ' + (e1 && e1.message || e1) + ' / wttr: ' + (e2 && e2.message || e2));
    });
    cache = alt;
    cacheAt = Date.now();
    return alt;
  }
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
        const cause = e && e.cause && e.cause.message ? ' / ' + e.cause.message : '';
        lastError = String((e && e.message || e) + cause);
        console.error('天気の取得に失敗しました:', lastError);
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

function getLastError() {
  return lastError;
}

module.exports = { getWeather, getCached, getLastError, codeToCondition };
