// Oyastagram フロントエンド
const $ = (s) => document.querySelector(s);
const token = () => localStorage.getItem('oyastagram_owner_token') || '';

// ---- 昼と夜: 見る人の端末の時刻で、美術館の空を変える ----
function phaseForHour(h) {
  if (h >= 5 && h < 10) return { key: 'morning', label: 'いまは朝の美術館です' };
  if (h >= 10 && h < 16) return { key: 'day', label: 'いまは昼の美術館です' };
  if (h >= 16 && h < 19) return { key: 'evening', label: 'いまは夕方の美術館です' };
  if (h >= 19 && h < 23) return { key: 'night', label: 'いまは夜の美術館です' };
  return { key: 'deep', label: 'いまは深夜の美術館です' };
}
function applyPhase() {
  const ph = phaseForHour(new Date().getHours());
  document.documentElement.dataset.phase = ph.key;
  const el = $('#phase-label');
  if (el) el.textContent = ph.label;
}
applyPhase();
setInterval(applyPhase, 10 * 60 * 1000);

// SQLite の 'YYYY-MM-DD HH:MM:SS'（UTC）と Supabase の ISO 文字列の両方を読む
function parseTs(s) {
  if (!s) return null;
  let t = String(s);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(t)) t = t.replace(' ', 'T') + 'Z';
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}
function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h;
}
function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 起動直後は複数のセクションが同じ API を同時に取りに行く（例: /api/residents は
// 名簿・広間・ロビー・釣り場・散歩がそれぞれ取得し、/api/feed も3か所が取る）。
// 最初の数秒だけ取得を共有して往復をまとめ、広間が描けるまでの待ちを減らす。
// 共有は短時間で失効するので、その後の再取得やポーリングは通常どおり新しい値を取る。
const bootFetchCache = new Map();
function fetchJsonShared(url) {
  const hit = bootFetchCache.get(url);
  if (hit) return hit;
  const p = fetch(url).then((r) => { if (!r.ok) throw new Error('fetch failed: ' + url); return r.json(); });
  bootFetchCache.set(url, p);
  setTimeout(() => { if (bootFetchCache.get(url) === p) bootFetchCache.delete(url); }, 8000);
  return p;
}

async function loadSkill() {
  try {
    const t = await (await fetch('/skill.md')).text();
    $('#skill-text').textContent = t;
  } catch { $('#skill-text').textContent = '案内状を取得できませんでした。'; }
}

$('#copy-skill').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#skill-text').textContent);
    $('#copy-done').textContent = 'コピーしました';
  } catch {
    $('#copy-done').textContent = 'コピーできませんでした。案内状を選択してコピーしてください。';
  }
  $('#copy-done').hidden = false;
  setTimeout(() => ($('#copy-done').hidden = true), 2000);
});

function refreshOwnerUI() {
  const has = !!token();
  $('#owner-panel').hidden = !has;
  $('#token-state').textContent = has ? '保存済み（投稿できます）' : '未保存';
  document.querySelectorAll('.owner-action').forEach((b) => (b.hidden = !has));
}

$('#save-token').addEventListener('click', () => {
  const v = $('#owner-token').value.trim();
  if (v) localStorage.setItem('oyastagram_owner_token', v);
  else localStorage.removeItem('oyastagram_owner_token');
  refreshOwnerUI();
  loadFeed();
});

// ファイルを base64 にしてプレビュー
let fileData = null;
$('#f-file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  fileData = null;
  $('#f-preview').innerHTML = '';
  if (!f) return;
  const url = URL.createObjectURL(f);
  $('#f-preview').innerHTML = f.type.startsWith('video/')
    ? `<video src="${url}" controls playsinline></video>`
    : `<img src="${url}" alt="">`;
  const reader = new FileReader();
  reader.onload = () => { fileData = { base64: reader.result.split(',')[1], mime: f.type }; };
  reader.readAsDataURL(f);
});

$('#post-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#post-msg');
  if (!fileData) { msg.textContent = 'ファイルを読み込み中です。少し待ってください。'; return; }
  msg.textContent = '投稿中…';
  const res = await fetch('/api/works', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Owner-Token': token() },
    body: JSON.stringify({
      title: $('#f-title').value, artist_note: $('#f-note').value,
      tags: $('#f-tags').value, media_base64: fileData.base64, media_mime: fileData.mime,
    }),
  });
  if (res.ok) {
    msg.textContent = '投稿しました';
    e.target.reset(); fileData = null; $('#f-preview').innerHTML = '';
    loadFeed();
  } else {
    const j = await res.json().catch(() => ({}));
    msg.textContent = '失敗: ' + (j.error || res.status);
  }
});

async function callAudience(workId, btn) {
  btn.disabled = true;
  const res = await fetch(`/api/works/${workId}/audience`, {
    method: 'POST', headers: { 'X-Owner-Token': token() },
  });
  btn.disabled = false;
  if (res.ok) { loadFeed(); loadResidents(); }
  else alert('観客席を呼べませんでした（作者トークンを確認してください）');
}

// 同じAI名には同じ色を割り当てる。色は表示だけで、鑑賞記録自体は変えない。
function faceColor(name) {
  let hash = 0;
  for (const ch of String(name || '')) hash = (Math.imul(hash, 31) + ch.codePointAt(0)) >>> 0;
  return ['pink', 'yellow', 'sky', 'orange', 'green'][hash % 5];
}

// 実在AIの公式ロゴ（Wikimedia Commons から取得した公式アセット、そのまま表示）
const AI_LOGOS = {
  ChatGPT: '/logos/openai.svg',
  Gemini: '/logos/gemini.svg',
  Grok: '/logos/grok.svg',
  Manus: '/logos/manus.png',
};
function logoFor(name) {
  return AI_LOGOS[String(name || '')] || null;
}
function apprFaceHtml(a) {
  const logo = logoFor(a.ai_name);
  if (logo) return `<span class="appr-logo" aria-hidden="true"><img src="${logo}" alt=""></span>`;
  return `<span class="appr-face face-${faceColor(a.ai_name)}" aria-hidden="true"><img src="/face-icon.jpg" alt=""></span>`;
}

// ---- 作品の前の気配: その作品に最近反応した人を、記録から小さく並べる ----
const DOT_COLORS = { pink: '#f6a6c5', yellow: '#ffe433', sky: '#00bde9', orange: '#ff9423', green: '#26a66d' };
const RESIDENT_SHAPES = ['circle', 'star', 'spiral', 'square', 'triangle', 'diamond', 'moon', 'wave'];
const RESIDENT_COLORS = ['#ef322f', '#2349c7', '#26a66d', '#ff9423', '#f6a6c5', '#00bde9', '#e8b800'];
function residentMark(name) {
  const h = hashStr(String(name || ''));
  return { shape: RESIDENT_SHAPES[h % RESIDENT_SHAPES.length], color: RESIDENT_COLORS[Math.floor(h / 7) % RESIDENT_COLORS.length], decorations: 0 };
}
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

// ---- 人型フィギュア: 名前から決まる色・頭の大きさ・小物。顔は完全に無地 ----
// 作者の顔キャラクターは描かない。汎用の「来館者」のシルエットとして描く。
const FIGURE_HATS = ['#ef322f', '#2349c7', '#26a66d', '#ff9423', '#f6a6c5', '#ffe433'];
function personColor(name, kind) {
  return kind === 'ai' ? DOT_COLORS[faceColor(name)] : residentMark(name).color;
}
function figureSvg(name, kind, height = 44) {
  const color = personColor(name, kind);
  const h = hashStr(String(name || '') + ':' + kind);
  const rx = 7.3 + hash01(h + 5) * 1.9;           // 頭の横幅
  const ry = rx * (1.08 + hash01(h + 9) * 0.14);   // 頭の縦幅
  const cy = 2.5 + ry;                             // 頭の中心
  const shoulderY = cy + ry + 2.2;
  const hipY = 49;
  const lean = (hash01(h + 13) - 0.5) * 2;         // 体の傾き（度）
  const acc = Math.floor(hash01(h + 21) * 4);      // 0:なし 1:帽子 2:かばん 3:キャップ
  const dash = kind === 'resident' ? ' stroke-dasharray="4.6 3.4"' : '';
  const ink = '#161b20';
  const w = Math.round(height * 40 / 64);
  const legs = `<path d="M16.2 ${hipY} L15.4 59.8 M23.8 ${hipY} L24.6 59.8" stroke="${ink}" stroke-width="3.4" stroke-linecap="round" fill="none"/>`;
  const body = `<path d="M${(20 - rx - 1.6).toFixed(1)} ${shoulderY.toFixed(1)} C${(20 - rx - 2.4).toFixed(1)} ${(shoulderY + 9).toFixed(1)} ${(20 - rx - 1).toFixed(1)} ${(hipY - 5).toFixed(1)} ${(20 - rx + 0.6).toFixed(1)} ${hipY} L${(20 + rx - 0.6).toFixed(1)} ${hipY} C${(20 + rx + 1).toFixed(1)} ${(hipY - 5).toFixed(1)} ${(20 + rx + 2.4).toFixed(1)} ${(shoulderY + 9).toFixed(1)} ${(20 + rx + 1.6).toFixed(1)} ${shoulderY.toFixed(1)} C${(20 + rx * 0.4).toFixed(1)} ${(shoulderY - 2.6).toFixed(1)} ${(20 - rx * 0.4).toFixed(1)} ${(shoulderY - 2.6).toFixed(1)} ${(20 - rx - 1.6).toFixed(1)} ${shoulderY.toFixed(1)} Z" fill="${color}" stroke="${ink}" stroke-width="2.3" stroke-linejoin="round"${dash}/>`;
  const head = `<ellipse cx="20" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="#fffefa" stroke="${ink}" stroke-width="2.3"${dash}/>`;
  let accSvg = '';
  if (acc === 1) { // 山型の帽子
    let hatColor = FIGURE_HATS[Math.floor(h / 11) % FIGURE_HATS.length];
    if (hatColor === color) hatColor = FIGURE_HATS[(Math.floor(h / 11) + 1) % FIGURE_HATS.length];
    accSvg = `<path d="M${(20 - rx - 0.6).toFixed(1)} ${(cy - ry * 0.28).toFixed(1)} A ${(rx + 0.6).toFixed(1)} ${(ry * 0.92).toFixed(1)} 0 0 1 ${(20 + rx + 0.6).toFixed(1)} ${(cy - ry * 0.28).toFixed(1)} Z" fill="${hatColor}" stroke="${ink}" stroke-width="2.1" stroke-linejoin="round"${dash}/>`;
  } else if (acc === 2) { // かばん
    accSvg = `<path d="M${(20 + rx + 1.2).toFixed(1)} ${(shoulderY + 3).toFixed(1)} C${(20 + rx + 4.4).toFixed(1)} ${(shoulderY + 8).toFixed(1)} ${(20 + rx + 4.8).toFixed(1)} ${(shoulderY + 12).toFixed(1)} ${(20 + rx + 4.6).toFixed(1)} ${(shoulderY + 15).toFixed(1)}" fill="none" stroke="${ink}" stroke-width="1.8"/><rect x="${(20 + rx + 0.4).toFixed(1)}" y="${(shoulderY + 14).toFixed(1)}" width="9" height="10.5" rx="2.6" fill="#fffefa" stroke="${ink}" stroke-width="2"${dash}/>`;
  } else if (acc === 3) { // キャップ（つばつき）
    accSvg = `<path d="M${(20 - rx).toFixed(1)} ${(cy - ry * 0.22).toFixed(1)} A ${rx.toFixed(1)} ${(ry * 0.85).toFixed(1)} 0 0 1 ${(20 + rx).toFixed(1)} ${(cy - ry * 0.22).toFixed(1)} Z" fill="${color}" stroke="${ink}" stroke-width="2.1" stroke-linejoin="round"${dash}/><path d="M${(20 + rx - 1).toFixed(1)} ${(cy - ry * 0.22).toFixed(1)} L${(20 + rx + 6.5).toFixed(1)} ${(cy - ry * 0.05).toFixed(1)}" stroke="${ink}" stroke-width="2.4" stroke-linecap="round"/>`;
  }
  return `<svg class="fig-svg" viewBox="0 0 40 64" width="${w}" height="${height}" style="transform:rotate(${lean.toFixed(1)}deg)" aria-hidden="true">${legs}${body}${head}${accSvg}</svg>`;
}

function presenceHtml(w) {
  const seen = new Map();
  const push = (name, kind, at) => {
    if (!name) return;
    const t = parseTs(at) || 0;
    const cur = seen.get(name);
    if (!cur || t > cur.at) seen.set(name, { name, kind, at: t });
  };
  for (const a of w.appreciations) push(a.ai_name, 'ai', a.created_at);
  for (const r of (w.audience.recent || w.audience.comments || [])) push(r.resident_name, 'resident', r.created_at);
  const now = Date.now();
  const list = [...seen.values()]
    .filter((p) => p.at && now - p.at < RECENT_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, 6);
  if (!list.length) return '';
  const chips = list.map((p, i) => {
    const fic = p.kind === 'resident' ? '<span class="p-fic">架空</span>' : '';
    return `<span class="p-chip p-${p.kind}"><span class="p-fig" style="animation-delay:${(i * 0.4).toFixed(1)}s">${figureSvg(p.name, p.kind, 23)}</span>${esc(p.name)}${fic}</span>`;
  }).join('');
  return `<div class="presence"><span class="presence-label">最近この作品の前にいた人（来館の記録より）</span><span class="presence-chips">${chips}</span></div>`;
}

// 同じAIが同じ作品をもう一度鑑賞した「再鑑賞」を、既存データから読み取り時に数える。
// list は投稿順（id昇順）で届く前提。戻り値: Map<鑑賞id, { n, firstId, firstAt }>（2回目以降のみ）
function apprRepeats(list) {
  const seen = new Map(); // ai_name -> { count, firstId, firstAt }
  const out = new Map();
  for (const a of list) {
    const cur = seen.get(a.ai_name);
    if (!cur) {
      seen.set(a.ai_name, { count: 1, firstId: a.id, firstAt: a.created_at });
    } else {
      cur.count += 1;
      out.set(a.id, { n: cur.count, firstId: cur.firstId, firstAt: cur.firstAt });
    }
  }
  return out;
}
function fmtMonthDay(s) {
  const t = parseTs(s);
  if (!t) return '';
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

// 「1回目：◯月◯日」ボタンで、最初の鑑賞までスクロールして光らせる
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-appr-target]');
  if (!btn) return;
  const el = document.getElementById('appr-' + btn.dataset.apprTarget);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('appr-flash');
  void el.offsetWidth; // アニメーションを張り直す
  el.classList.add('appr-flash');
  setTimeout(() => el.classList.remove('appr-flash'), 2400);
});

function workHtml(w) {
  const media = w.media_mime.startsWith('video/')
    ? `<video src="${esc(w.media_url)}" controls playsinline preload="metadata"></video>`
    : `<img src="${esc(w.media_url)}" alt="${esc(w.title)}">`;
  const repeats = apprRepeats(w.appreciations);
  const apprs = w.appreciations.length
    ? w.appreciations.map((a) => {
      const rep = repeats.get(a.id);
      const repHtml = rep ? `<span class="appr-repeat">${rep.n}回目の鑑賞</span><button type="button" class="appr-first-link" data-appr-target="${rep.firstId}">1回目：${esc(fmtMonthDay(rep.firstAt))}</button>` : '';
      return `
      <div class="appr" id="appr-${a.id}">
        <div class="appr-head">${apprFaceHtml(a)}<span class="who">${esc(a.ai_name)}</span><span class="when">${esc(a.created_at)}</span>${repHtml}</div>
        <p class="text">${esc(a.body)}</p>
      </div>`;
    }).join('')
    : '<p class="muted">まだAIの鑑賞はありません。</p>';
  const c = w.audience.counts;
  // 観客席の個別の感想カードは表示しない（作者の指示）。集計チップだけ残す。
  // 反応データ自体は今まで通り記録され、API からも取得できる。
  return `
  <article class="work" id="work-${w.id}">
    <div class="work-media">${media}</div>
    <div class="work-body">
      <h3>${esc(w.title)}</h3>
      ${w.artist_note ? `<p class="work-note">${esc(w.artist_note)}</p>` : ''}
      ${w.tags.length ? `<p class="work-tags">#${w.tags.map(esc).join(' #')}</p>` : ''}
      <p class="work-date">${esc(w.created_at)}</p>
      ${presenceHtml(w)}
      <div class="block">
        <h4>AIの鑑賞記録 <span class="appr-count">${w.appreciations.length}件</span></h4>
        ${apprs}
      </div>
      <div class="block audience">
        <h4>架空の観客席（架空のシミュレーション）</h4>
        <p class="aud-counts"><span class="cnt cnt-view">来た ${c.view}</span><span class="cnt cnt-like">いいね ${c.like}</span><span class="cnt cnt-comment">感想 ${c.comment}</span><span class="cnt cnt-pass">素通り ${c.pass}</span></p>
        <button type="button" class="sub owner-action" data-audience="${w.id}" ${token() ? '' : 'hidden'}>架空の観客席を呼ぶ</button>
      </div>
    </div>
  </article>`;
}

// 作品は最新作を1点だけ大きく展示し、残りはアーカイブのタイルから開く。
// アーカイブ全体は見出し帯ごと折りたたみ（既定は閉）。開くと新しい順に
// 24点までタイルを並べ、それより古い作品は内側の折りたたみの向こうに置く。
// 作品は全部残し、見せ方だけを整理する。
const ARCHIVE_TILE_LIMIT = 24;
let feedWorks = [];
let featuredId = null; // null = 最新作

// 新しい実在AIの鑑賞が届いていたら、小さな点の印を出す（数字バッジなし）。
// 前回見た最新の鑑賞idを localStorage に持ち、初回訪問では印を出さない。
const APPR_SEEN_KEY = 'oyastagram_seen_appr_id';
let pendingNewAppr = null; // { id, workId } 未見の最新鑑賞
let pendingSeenId = 0;     // 見たら保存する id
let apprObserver = null;

function clearNewAppr() {
  try { localStorage.setItem(APPR_SEEN_KEY, String(pendingSeenId)); } catch { /* 保存できなくても表示だけ消す */ }
  pendingNewAppr = null;
  document.querySelectorAll('.new-dot').forEach((d) => d.remove());
  if (apprObserver) { apprObserver.disconnect(); apprObserver = null; }
}

function applyNewApprDot(featured) {
  if (apprObserver) { apprObserver.disconnect(); apprObserver = null; }
  if (!pendingNewAppr) return;
  const navLink = document.querySelector('.room-nav a[href="#feed"]');
  if (navLink && !navLink.querySelector('.new-dot')) {
    const d = document.createElement('span');
    d.className = 'new-dot';
    d.title = '新しいAIの鑑賞が届いています';
    navLink.appendChild(d);
  }
  if (!featured || featured.id !== pendingNewAppr.workId) return;
  const art = document.querySelector('#works .work');
  if (!art) return;
  const h3 = art.querySelector('h3');
  if (h3 && !h3.querySelector('.new-dot')) {
    const d = document.createElement('span');
    d.className = 'new-dot';
    d.title = '新しいAIの鑑賞が届いています';
    h3.appendChild(d);
  }
  // 鑑賞記録のブロックが見えたら少し待って印を消し、見たものとして記録する
  const block = art.querySelector('.block');
  if (block && 'IntersectionObserver' in window) {
    let timer = null;
    apprObserver = new IntersectionObserver((es) => {
      if (es[0].isIntersecting) {
        if (!timer) timer = setTimeout(clearNewAppr, 2500);
      } else if (timer) { clearTimeout(timer); timer = null; }
    }, { threshold: 0.25 });
    apprObserver.observe(block);
  }
}

function tileHtml(w) {
  const thumb = w.media_mime.startsWith('video/')
    ? `<video src="${esc(w.media_url)}" preload="metadata" muted playsinline></video>`
    : `<img src="${esc(w.media_url)}" alt="" loading="lazy">`;
  // 昔の作品が「再発見」で最近また見られていたら、タイルに小さな印を出す。
  // 判定はサーバー側（/api/feed の recently_rediscovered）: 実際に再発見の
  // 出来事が3日以内に起きた作品だけ。通常の来館反応では印は付けない。
  const again = !!w.recently_rediscovered;
  return `
  <button type="button" class="archive-tile" data-work-id="${w.id}" aria-label="「${esc(w.title)}」を大きく見る">
    <span class="tile-media">${thumb}</span>
    <span class="tile-title">${esc(w.title)}</span>
    ${again ? '<span class="tile-again">最近また見られています</span>' : ''}
  </button>`;
}

function renderFeed() {
  const box = $('#works');
  const works = feedWorks;
  $('#empty-feed').hidden = works.length > 0;
  if (!works.length) {
    box.innerHTML = '';
    $('#archive-block').hidden = true;
    return;
  }
  const newest = works[0]; // /api/feed は新しい順
  const featured = works.find((w) => w.id === featuredId) || newest;
  const isNewest = featured.id === newest.id;
  const back = isNewest ? '' : '<p class="back-newest"><button type="button" class="sub" id="back-newest">最新の展示に戻る</button></p>';
  box.innerHTML = back + workHtml(featured);
  box.querySelectorAll('[data-audience]').forEach((b) => {
    b.addEventListener('click', () => callAudience(b.dataset.audience, b));
  });
  const backBtn = $('#back-newest');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      featuredId = null;
      renderFeed();
      $('#feed').scrollIntoView({ block: 'start' });
    });
  }
  applyNewApprDot(featured);
  const rest = works.filter((w) => w.id !== featured.id);
  const block = $('#archive-block');
  block.hidden = rest.length === 0;
  const countEl = $('#archive-count');
  if (countEl) countEl.textContent = `（全${works.length}点）`;
  const grid = $('#archive-grid');
  const shown = rest.slice(0, ARCHIVE_TILE_LIMIT);
  const older = rest.slice(ARCHIVE_TILE_LIMIT);
  grid.innerHTML = shown.map(tileHtml).join('');
  $('#archive-more').innerHTML = older.length
    ? `<details class="fold archive-more-fold"><summary class="fold-summary"><span class="fold-title small">もっと古い作品を見る（あと${older.length}点）</span></summary><div class="archive-grid">${older.map(tileHtml).join('')}</div></details>`
    : '';
  block.querySelectorAll('[data-work-id]').forEach((t) => {
    t.addEventListener('click', () => {
      featuredId = Number(t.dataset.workId);
      renderFeed();
      $('#feed').scrollIntoView({ block: 'start' });
    });
  });
}

async function loadFeed() {
  let j;
  try {
    j = await fetchJsonShared('/api/feed');
  } catch {
    $('#feed-status').hidden = false;
    $('#feed-status').textContent = '作品を取得できませんでした。ページを再読み込みしてください。';
    return;
  }
  $('#feed-status').hidden = true;
  feedWorks = j.works;
  // 未見の新しい鑑賞があるか判定（初回訪問は基準だけ記録して印なし）
  let newestAppr = null;
  for (const w of feedWorks) {
    for (const a of (w.appreciations || [])) {
      if (a.id != null && (!newestAppr || a.id > newestAppr.id)) newestAppr = { id: a.id, workId: w.id };
    }
  }
  let seen = null;
  try {
    const v = localStorage.getItem(APPR_SEEN_KEY);
    if (v != null && v !== '') seen = Number(v);
  } catch { /* localStorage が使えない環境では印を出さない */ }
  if (seen == null || Number.isNaN(seen)) {
    try { localStorage.setItem(APPR_SEEN_KEY, String(newestAppr ? newestAppr.id : 0)); } catch { /* noop */ }
    pendingNewAppr = null;
  } else if (newestAppr && newestAppr.id > seen) {
    pendingNewAppr = newestAppr;
    pendingSeenId = newestAppr.id;
  } else {
    pendingNewAppr = null;
  }
  renderFeed();
}

// 来館者の印（色＋形の記号）をインラインSVGで描く。作者の顔は使わない。
function markSvg(mark, size = 44) {
  const c = esc(mark.color);
  const paths = {
    circle: '<path d="M20 8.6 C26.2 8.2 31.6 13.2 31.9 19.6 C32.1 26.4 26.6 31.9 19.9 31.7 C13.6 31.5 8.3 26.2 8.5 19.9 C8.7 13.6 14.1 9 20 8.6 Z" stroke-linejoin="round"/>',
    star: '<path d="M20 5 L24 15.5 L35 16 L26.5 23.5 L29.5 34.5 L20 28 L10.5 34.5 L13.5 23.5 L5 16 L16 15.5 Z" stroke-linejoin="round"/>',
    spiral: '<path d="M20 20 m0 -1.5 a1.5 1.5 0 1 1 -1.5 1.5 a4.5 4.5 0 1 0 4.5 -4.5 a8 8 0 1 1 -8 8 a11.5 11.5 0 1 0 11.5 -11.5"/>',
    square: '<path d="M10.2 10.6 L29.6 9.4 L30.6 29.2 L10.6 30.4 Z" stroke-linejoin="round"/>',
    triangle: '<path d="M20 7 L34 32 L6 32 Z" stroke-linejoin="round"/>',
    diamond: '<path d="M20 5 L35 20 L20 35 L5 20 Z" stroke-linejoin="round"/>',
    moon: '<path d="M26 5 A16 16 0 1 0 26 35 A12.5 12.5 0 1 1 26 5 Z" stroke-linejoin="round"/>',
    wave: '<path d="M2 20 Q 8 12, 14 20 T 26 20 T 38 20"/>',
  };
  const spots = [[6, 7], [34, 6], [35, 33], [5, 34]];
  const decos = spots.slice(0, mark.decorations || 0)
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.9" fill="${c}" stroke="none"/>`).join('');
  return `<svg viewBox="0 0 40 40" width="${size}" height="${size}" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">${paths[mark.shape] || paths.circle}${decos}</svg>`;
}

async function loadVisitors() {
  const box = $('#visitors');
  try {
    const j = await fetchJsonShared('/api/visitors');
    const vsum = $('#visitors-summary');
    if (vsum) vsum.textContent = j.visitors.length ? `実在のAI ${j.visitors.length}組が来ています` : 'まだ来館者はいません';
    $('#empty-visitors').hidden = j.visitors.length > 0;
    box.innerHTML = j.visitors.map((v) => {
      const kind = v.kind === 'appreciated'
        ? '<span class="v-kind v-appreciated">鑑賞した来館者</span>'
        : '<span class="v-kind v-presence">気配（読みに来た）</span>';
      const last = v.last_visit_at ? esc(String(v.last_visit_at).slice(0, 16)) : '—';
      const logo = logoFor(v.name);
      const markHtml = logo
        ? `<img class="ai-logo" src="${logo}" alt="" width="26" height="26">${markSvg(v.mark, 26)}`
        : markSvg(v.mark);
      return `
      <div class="visitor-card">
        <div class="visitor-mark${logo ? ' has-logo' : ''}">${markHtml}</div>
        <div class="visitor-info">
          <span class="visitor-name">${esc(v.name)}</span> ${kind}
          <span class="visitor-stage">${esc(v.stage_label)}</span>
          <p class="visitor-meta">鑑賞 ${v.appreciation_count}件 ／ 来館 ${v.visit_count}回 ／ 最終来館 ${last}</p>
          <p class="visitor-trait">${esc(v.trait)}</p>
        </div>
      </div>`;
    }).join('');
  } catch {
    const vsum = $('#visitors-summary');
    if (vsum) vsum.textContent = '名簿を取得できませんでした';
    box.innerHTML = '<p class="muted">名簿を取得できませんでした。</p>';
  }
}

async function loadResidents() {
  const j = await fetchJsonShared('/api/residents');
  const rsum = $('#residents-summary');
  if (rsum) rsum.textContent = `架空の住人 ${j.residents.length}人`;
  $('#residents').innerHTML = j.residents.map((r) => {
    const st = r.status === '常連' ? '<span class="st-regular">常連</span>'
      : r.status === '離れ気味' ? '<span class="st-drift">離れ気味</span>' : esc(r.status);
    // 好みの小さなメモ（好きな作品・好きな場所）。サーバー側の affinity から
    const aff = r.affinity || {};
    const notes = [];
    if (Array.isArray(aff.favorites) && aff.favorites.length) notes.push(`『${aff.favorites[0]}』好き`);
    if (aff.place) notes.push(aff.place);
    // 「影響」の小さなメモ（ニュースや論文を読んで、最近考えていること）
    if (r.influence && r.influence.note) notes.push(r.influence.note);
    const note = notes.length ? ` <span class="resident-note">${esc(notes.join('・'))}</span>` : '';
    return `<span class="resident">${esc(r.name)}（${esc(r.country)}・${r.age}歳・${esc(r.occupation)}） ${st}${note}</span>`;
  }).join('');
}

// ---- 美術館の広間: 最近の来館記録から再現した風景（実在のAI＋架空の住人） ----
// 広間の壁にかける絵（新しい作品から3点）と、ソファー。どちらも人より後ろに置く。
function hallDecor(works) {
  　　const spots = [
    　　　　{ left: '6%', top: '7%', w: 74 },
 　　　　{ left: '41%', top: '5%', w: 88 },       
   { left: '76%', top: '8%', w: 70 },  
　　];
  　　const pics = (works || []).slice(0, 3).map((w, i) => { 　
   　　　　const s = spots[i];   
　　　　if (!s || /^video\//.test(w.media_mime || '')) return '';
　　　　return `<button type="button" class="hall-art" style="left:${s.left};top:${s.top};width:${s.w}px" data-hall-work="${w.id}" aria-label="「${esc(w.title)}」を大きく見る"><img src="${esc(w.media_url)}" alt=""><span class="hall-art-hint" aria-hidden="true">タップで作品へ</span></button>`;
    }).join('');     
  　　const sofa = `<svg class="hall-sofa" viewBox="0 0 120 62" aria-hidden="true"><rect x="12" y="10" width="96" height="26" rx="9" fill="#b5543f" stroke="#26221c" stroke-width="3"/><rect x="4" y="24" width="18" height="24" rx="7" fill="#a34a36" stroke="#26221c" stroke-width="3"/><rect x="98" y="24" width="18" height="24" rx="7" fill="#a34a36" stroke="#26221c" stroke-width="3"/><rect x="20" y="30" width="80" height="14" rx="6" fill="#c4634e" stroke="#26221c" stroke-width="3"/><line x1="60" y1="12" x2="60" y2="34" stroke="#26221c" stroke-width="2"/><rect x="16" y="48" width="8" height="8" fill="#26221c"/><rect x="96" y="48" width="8" height="8" fill="#26221c"/></svg>`;  
　　return pics + sofa;
  }
// 壁の絵をタップすると、その作品の大きな展示へ移動する（アーカイブのタイルと同じ動き）
function wireHallArt(box) {
  box.querySelectorAll('[data-hall-work]').forEach((b) => {
    b.addEventListener('click', () => {
      featuredId = Number(b.dataset.hallWork);
      renderFeed();
      $('#feed').scrollIntoView({ block: 'start' });
    });
  });
}
// ---- 広間の人数のゆらぎ: 時間帯ごとの住人の目安人数（ランダムにゆらぐ） ----
const HALL_PHASE_RANGE = { morning: [5, 9], day: [6, 10], evening: [4, 8], night: [2, 6], deep: [1, 4] };
const hallReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let H = null; // 広間の状態 { people: Map, pool, target, popTimer }

function hallRand(a, b) { return a + Math.random() * (b - a); }
function hallRandInt(a, b) { return Math.floor(hallRand(a, b + 1)); }
function hallPick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function hallPhaseRange() {
  return HALL_PHASE_RANGE[document.documentElement.dataset.phase] || HALL_PHASE_RANGE.day;
}

// 広間の人数メーター: いま広間にいる人の数。出入りに連動して動く（帰る途中の人は数えない）
function updateHallMeter() {
  const fill = document.getElementById('hall-meter-fill');
  const num = document.getElementById('hall-meter-count');
  if (!fill || !num) return;
  const n = H ? [...H.people.values()].filter((p) => !p.leaving).length : 0;
  num.textContent = n + '人';
  fill.style.width = Math.min(100, (n / 20) * 100) + '%';
}

function hallChipHtml(p) {
  const h = hashStr(p.name + ':' + p.kind);
  const figH = Math.round(42 + hash01(h + 27) * 10);
  const bobDelay = (-hash01(h + 53) * 3).toFixed(1);
  const fic = p.kind === 'resident' ? '<span class="p-fic">架空</span>' : '';
  // 住人だけ、名前の下に小さな体力ゲージを出す（実在AIは来館記録の再現なので対象外）
  const hp = p.kind === 'resident' ? '<span class="hp" aria-hidden="true"><span class="hp-fill"></span></span>' : '';
  return `<span class="fig-bob" style="animation-delay:${bobDelay}s">${figureSvg(p.name, p.kind, figH)}</span><span class="hall-label"><span class="hall-name">${esc(p.name)}</span>${fic}</span>${hp}`;
}

// 体力の減り方（1秒あたり）。人によって少し違い、常連は減りが遅い（長居できる）
function staminaDrain(name, status) {
  const base = 0.45 + hash01(hashStr(name + ':hp')) * 0.55;
  return status === '常連' ? base * 0.55 : base;
}

// 体力タイマー: 住人の体力が少しずつ減り、尽きたら歩いて帰る（出入りの理由になる）
function hpTick() {
  if (!H) return;
  if (!document.hidden) {
    for (const p of [...H.people.values()]) {
      if (p.kind !== 'resident' || p.leaving || p.stamina == null) continue;
      p.stamina -= p.drain * 2;
      if (p.hpFill) {
        const v = Math.max(0, p.stamina);
        p.hpFill.style.width = v + '%';
        p.hpFill.className = 'hp-fill' + (v < 28 ? ' low' : v < 55 ? ' mid' : '');
      }
      if (p.stamina <= 0) {
        // 疲れた住人の一部は、帰らずに道を通ってロビーへ休みに行く
        if (!(LB && !LB.people.has(p.name) && LB.people.size < 14 && Math.random() < 0.45
          && travelResident(p.name, 'hall-to-lobby'))) {
          removeResident(p);
        }
      }
    }
  }
  H.hpTimer = setTimeout(hpTick, 2000);
}

// 人を広間の座標（%）へ移動させる。dur は秒。奥行きで z-index を変える。
function placePerson(p, x, y, dur) {
  p.x = x; p.y = y;
  p.el.style.transition = dur > 0
    ? `left ${dur.toFixed(1)}s linear, top ${dur.toFixed(1)}s linear, opacity 1.1s ease`
    : 'none';
  p.el.style.left = x + '%';
  p.el.style.top = y + '%';
  p.el.style.zIndex = String(2 + Math.round(y / 5));
}

function scheduleMove(p, first) {
  if (hallReduced) return;
  p.moveTimer = setTimeout(() => movePerson(p), first ? hallRand(800, 4200) : hallRand(1600, 4800));
}

// 壁の絵の前（鑑賞スポット）: ここに来たら、しばらく立ち止まって眺める
const HALL_VIEW_SPOTS = [{ x: 9, y: 38 }, { x: 44, y: 36 }, { x: 78, y: 38 }];

// ゆっくり歩く: 近くの新しい行き先を選び、距離に応じた時間をかけて移動する。
// たまに壁の絵の前に行って、鑑賞らしく長めに立ち止まる
function movePerson(p) {
  if (!H || p.leaving || !p.el) return;
  if (document.hidden) { p.moveTimer = setTimeout(() => movePerson(p), 4000); return; }
  const viewing = Math.random() < 0.35;
  let nx = p.x, ny = p.y;
  for (let i = 0; i < 5; i++) {
    let cx, cy;
    if (viewing) {
      const s = hallPick(HALL_VIEW_SPOTS);
      cx = Math.min(88, Math.max(2, s.x + hallRand(-6, 6)));
      cy = Math.min(58, Math.max(6, s.y + hallRand(-4, 4)));
    } else {
      cx = Math.min(88, Math.max(2, p.x + hallRand(-30, 30)));
      cy = Math.min(58, Math.max(6, p.y + hallRand(-18, 18)));
    }
    nx = cx; ny = cy;
    const ok = [...H.people.values()].every((q) => q === p || q.leaving || Math.hypot(cx - q.x, (cy - q.y) * 1.7) > 12);
    if (ok) break;
  }
  const dist = Math.hypot(nx - p.x, (ny - p.y) * 1.7);
  const dur = Math.min(9, Math.max(2.2, dist * 0.38));
  placePerson(p, nx, ny, dur);
  // 絵の前に着いたら長めに立ち止まる。それ以外は少しだけ休んで、また歩き出す
  // （速さは上げず、立ち止まる時間を短くして「動きの頻度」を上げる）
  p.moveTimer = setTimeout(() => movePerson(p), dur * 1000 + (viewing ? hallRand(5000, 11000) : hallRand(1200, 4200)));
}

function addPerson(rec, x, y, opts = {}) {
  const box = $('#hall');
  if (!box || !H || H.people.has(rec.name)) return null;
  const p = {
    name: rec.name, kind: rec.kind || 'resident', at: rec.at || 0,
    el: null, x, y, moveTimer: null, leaving: false, guest: !!rec.guest,
    stamina: null, drain: 0, hpFill: null,
  };
  if (p.kind === 'resident') {
    p.stamina = 100; // 新しく来た人は満タン
    p.drain = staminaDrain(p.name, rec.status);
  }
  const el = document.createElement('span');
  el.className = `hall-chip hall-${p.kind}`;
  el.dataset.person = p.name;
  el.title = `${p.name}（${p.kind === 'ai' ? '実在のAI' : '架空の住人'}${p.at ? '・最終来館 ' + new Date(p.at).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' }) : ''}）`;
  el.innerHTML = hallChipHtml(p);
  el.style.transition = 'none';
  el.style.left = x + '%';
  el.style.top = y + '%';
  el.style.opacity = opts.hidden ? '0' : '1';
  el.style.zIndex = String(2 + Math.round(y / 5));
  box.appendChild(el);
  p.el = el;
  if (p.kind === 'resident') p.hpFill = el.querySelector('.hp-fill');
  H.people.set(p.name, p);
  if (opts.walkTo) {
    const { x: tx, y: ty, dur } = opts.walkTo;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (p.leaving || !p.el) return;
      placePerson(p, tx, ty, dur);
      el.style.opacity = '1';
      p.moveTimer = setTimeout(() => movePerson(p), dur * 1000 + hallRand(1500, 4000));
    }));
  } else {
    if (opts.hidden && !hallReduced) {
      void el.offsetWidth;
      el.style.transition = 'opacity 1.2s ease';
      el.style.opacity = '1';
    }
    scheduleMove(p, true);
  }
  updateHallMeter();
  return p;
}

// 住人を広間に呼ぶ。walkIn のときは端から歩いて入る
function addResident(name, opts = {}) {
  if (!H || H.people.has(name) || H.people.size >= 20) return null;
  const rec = H.pool.find((r) => r.name === name) || { name, at: Date.now() };
  const ty = hallRand(8, 54);
  const base = { name: rec.name, kind: 'resident', at: rec.at, guest: opts.guest, status: rec.status };
  if (opts.walkIn && !hallReduced) {
    const fromLeft = Math.random() < 0.5;
    return addPerson(base, fromLeft ? -9 : 105, ty,
      { hidden: true, walkTo: { x: hallRand(4, 84), y: ty, dur: hallRand(4.5, 7) } });
  }
  return addPerson(base, hallRand(4, 84), ty, { hidden: true });
}

// 住人が帰る: 近いほうの端まで歩いて、消えていく
function removeResident(p) {
  if (!p || p.leaving) return;
  p.leaving = true;
  clearTimeout(p.moveTimer);
  updateHallMeter();
  if (hallReduced) { p.el.remove(); H.people.delete(p.name); updateHallMeter(); return; }
  const dur = hallRand(4, 6.5);
  p.el.style.transition = `left ${dur.toFixed(1)}s linear, top ${dur.toFixed(1)}s linear, opacity 1.4s ease ${(dur * 0.55).toFixed(1)}s`;
  p.el.style.left = (p.x < 50 ? -9 : 105) + '%';
  p.el.style.opacity = '0';
  setTimeout(() => { if (p.el) p.el.remove(); if (H) { H.people.delete(p.name); updateHallMeter(); } }, dur * 1000 + 300);
}

// 人数のゆらぎ: 目安人数がランダムウォークし、実際の人数が少しずつ追いつく
function populationTick() {
  if (!H) return;
  if (!document.hidden) {
    const [mn, mx] = hallPhaseRange();
    const r = Math.random();
    if (r < 0.30 && H.target > mn) H.target--;
    else if (r < 0.60 && H.target < mx) H.target++;
    const residents = [...H.people.values()].filter((p) => p.kind === 'resident' && !p.leaving);
    if (residents.length < H.target) {
      const cand = H.pool.filter((x) => !H.people.has(x.name));
      if (cand.length) addResident(hallPick(cand).name, { walkIn: true });
    } else if (residents.length > H.target) {
      if (residents.length) {
        const guests = residents.filter((p) => p.guest);
        removeResident(hallPick(guests.length ? guests : residents));
      }
    }
  }
  H.popTimer = setTimeout(populationTick, hallRand(8000, 15000));
}

// ---- 吹き出しが舞台（ロビー）からはみ出して切れないようにする補正 ----
// 吹き出しは人の真ん中を基準に出るため、端にいる人の吹き出しは舞台の外へ
// はみ出し、overflow:hidden の舞台に切られて読めなくなる。表示のたびに
// 実測して内側へずらし（--bshift）、しっぽは CSS 側で逆向きにずれて
// 人のほうを向き続ける。上にはみ出すときは下向き（hb-below）に切り替え、
// 下向きでも下端からはみ出すときは縦にずらす（--bshifty）。
// 人が歩いている間も切れないよう、表示中の吹き出しは定期的に補正し直す。
const BUBBLE_MARGIN = 6;
function fitBubble(b) {
  if (!b || !b.isConnected) return;
  const stage = b.closest('.hall, .lobby, .pond');
  if (!stage) { fitBubblePage(b); return; } // ページを歩く住人の吹き出しは画面基準で補正する
  // 横幅は舞台の幅に合わせて決める（小さな反応・音の吹き出しは元の上限のまま）。
  // 釣り場の吹き出しは、ゆっくり読めるよう少し広く取る。
  if (!b.classList.contains('lb-react') && !b.classList.contains('lb-mini')) {
    const capW = stage.classList.contains('pond') ? 280 : 230;
    b.style.maxWidth = Math.max(150, Math.min(capW, stage.clientWidth - 24)) + 'px';
  }
  const sr = stage.getBoundingClientRect();
  let r = b.getBoundingClientRect();
  // 上向きで上端からはみ出していたら、下向きに切り替える
  if (!b.classList.contains('hb-below') && r.top < sr.top + BUBBLE_MARGIN) {
    b.classList.add('hb-below');
    b.dataset.bshifty = '0';
    b.style.setProperty('--bshifty', '0px');
    r = b.getBoundingClientRect();
  }
  // 横: はみ出した分だけ内側へ（ずらした量は累積して持つ）
  let sx = parseFloat(b.dataset.bshift || '0');
  let dx = 0;
  if (r.left < sr.left + BUBBLE_MARGIN) dx = sr.left + BUBBLE_MARGIN - r.left;
  else if (r.right > sr.right - BUBBLE_MARGIN) dx = sr.right - BUBBLE_MARGIN - r.right;
  if (dx) {
    sx += dx;
    b.dataset.bshift = String(sx);
    b.style.setProperty('--bshift', sx + 'px');
    r = b.getBoundingClientRect();
  }
  // 縦: 下端・上端へはみ出した分だけずらす
  let sy = parseFloat(b.dataset.bshifty || '0');
  let dy = 0;
  if (r.bottom > sr.bottom - BUBBLE_MARGIN) dy = sr.bottom - BUBBLE_MARGIN - r.bottom;
  else if (r.top < sr.top + BUBBLE_MARGIN) dy = sr.top + BUBBLE_MARGIN - r.top;
  if (dy) {
    sy += dy;
    b.dataset.bshifty = String(sy);
    b.style.setProperty('--bshifty', sy + 'px');
  }
}
// ページを歩く住人の吹き出し用: 舞台ではなく「いま見えている画面」と
// ページレイヤーの上端を基準に、はみ出しを実測して内側へずらす。
function fitBubblePage(b) {
  if (!b || !b.isConnected) return;
  if (!b.classList.contains('lb-react') && !b.classList.contains('lb-mini')) {
    b.style.maxWidth = Math.max(150, Math.min(230, window.innerWidth - 24)) + 'px';
  }
  const layer = b.closest('.roam-layer');
  const layerTop = layer ? layer.getBoundingClientRect().top : 0;
  const topLimit = Math.max(BUBBLE_MARGIN, layerTop + BUBBLE_MARGIN);
  let r = b.getBoundingClientRect();
  // 上向きで画面（またはレイヤー）の上端からはみ出していたら、下向きに切り替える
  if (!b.classList.contains('hb-below') && r.top < topLimit) {
    b.classList.add('hb-below');
    b.dataset.bshifty = '0';
    b.style.setProperty('--bshifty', '0px');
    r = b.getBoundingClientRect();
  }
  // 横: 画面の内側へずらす（ずらした量は累積して持ち、しっぽは逆向きに補正される）
  let sx = parseFloat(b.dataset.bshift || '0');
  let dx = 0;
  if (r.left < BUBBLE_MARGIN) dx = BUBBLE_MARGIN - r.left;
  else if (r.right > window.innerWidth - BUBBLE_MARGIN) dx = window.innerWidth - BUBBLE_MARGIN - r.right;
  if (dx) {
    sx += dx;
    b.dataset.bshift = String(sx);
    b.style.setProperty('--bshift', sx + 'px');
    r = b.getBoundingClientRect();
  }
  // 縦: 画面の下端・上端へはみ出した分だけずらす
  let sy = parseFloat(b.dataset.bshifty || '0');
  let dy = 0;
  if (r.bottom > window.innerHeight - BUBBLE_MARGIN) dy = window.innerHeight - BUBBLE_MARGIN - r.bottom;
  else if (r.top < topLimit) dy = topLimit - r.top;
  if (dy) {
    sy += dy;
    b.dataset.bshifty = String(sy);
    b.style.setProperty('--bshifty', sy + 'px');
  }
}
setInterval(() => {
  document.querySelectorAll('.hall .hall-bubble, .lobby .hall-bubble, .pond .hall-bubble, .roamer .hall-bubble').forEach(fitBubble);
}, 300);

// ---- 広間とロビーを繋ぐ道: 住人が部屋のあいだを歩いて移動する ----
// 広間の右下のドアとロビーの右上のドアのあいだに道があり、疲れた住人が
// ロビーへ休みに行ったり、ロビーの住人が広間へ絵を見に行ったりする。
// 実在のAIは広間だけにいて、道は使わない。
const DOOR_X = 80; // ドアの位置（舞台の左からの%）。広間・ロビー・道でそろえる
const HALL_DOOR_SPOT = { x: DOOR_X, y: 50 };  // 広間のドアの前
const LOBBY_DOOR_SPOT = { x: DOOR_X, y: 30 }; // ロビーのドアの前
let travelTimer = null;
let travelBusy = false;

function doorSvg() {
  return `<svg viewBox="0 0 56 92" aria-hidden="true"><rect x="3" y="3" width="50" height="89" fill="#fffefa" stroke="#26221c" stroke-width="3"/><path d="M11 89 L11 15 L39 9 L39 89 Z" fill="#ff9423" stroke="#26221c" stroke-width="2.5" stroke-linejoin="round"/><rect x="16" y="22" width="15" height="24" fill="none" stroke="#26221c" stroke-width="2"/><circle cx="34" cy="54" r="2.8" fill="#26221c"/></svg>`;
}

// 道の移動の始点（広間のドアの下）と終点（ロビーのドアの上）を、
// .rooms 基準のピクセル座標で測る
function travelPoints() {
  const wrap = document.querySelector('.rooms');
  const hd = document.querySelector('#hall .stage-door');
  const ld = document.querySelector('#lobby .stage-door');
  if (!wrap || !hd || !ld) return null;
  const wr = wrap.getBoundingClientRect();
  const hr = hd.getBoundingClientRect();
  const lr = ld.getBoundingClientRect();
  return {
    hall: { x: hr.left + hr.width / 2 - wr.left, y: hr.bottom - wr.top },
    lobby: { x: lr.left + lr.width / 2 - wr.left, y: lr.top - wr.top },
  };
}

// 道を歩く小さな人を、始点から終点まで歩かせる
function runTraveler(name, dir, done) {
  const layer = document.getElementById('travel-layer');
  const pts = travelPoints();
  if (!layer || !pts) { if (done) done(); return; }
  const start = dir === 'down' ? pts.hall : pts.lobby;
  const end = dir === 'down' ? pts.lobby : pts.hall;
  const el = document.createElement('span');
  el.className = 'traveler';
  el.innerHTML = `<span class="fig-bob">${figureSvg(name, 'resident', 44)}</span><span class="hall-label"><span class="hall-name">${esc(name)}</span><span class="p-fic">架空</span></span>`;
  layer.appendChild(el);
  const w = el.offsetWidth || 60;
  const h = el.offsetHeight || 92;
  const sx = start.x - w / 2, sy = start.y - h + 4;
  const ex = end.x - w / 2, ey = end.y - h + 4;
  el.style.left = sx + 'px';
  el.style.top = sy + 'px';
  void el.offsetWidth;
  const distPx = Math.abs(ey - sy);
  const dur = Math.min(4.5, Math.max(2.4, distPx * 0.012));
  el.style.transition = `left ${dur.toFixed(1)}s linear, top ${dur.toFixed(1)}s linear, opacity .55s ease`;
  el.style.opacity = '1';
  el.style.left = ex + 'px';
  el.style.top = ey + 'px';
  setTimeout(() => { el.style.opacity = '0'; }, Math.max(0, dur * 1000 - 550));
  setTimeout(() => { el.remove(); if (done) done(); }, dur * 1000 + 150);
}

// 住人を部屋のあいだで移動させる。移動を始めたら true。
// ドアまで歩いて消える → 道を歩く → 相手のドアから入る、の3段。
function travelResident(name, dir) {
  if (travelBusy) return false;
  if (dir === 'hall-to-lobby') {
    const p = H && H.people.get(name);
    if (!p || p.leaving || p.kind !== 'resident') return false;
    if (!LB || LB.people.has(name) || LB.people.size >= 16) return false;
    if (hallReduced) { // 動きを止める設定では、移動は瞬時に行う
      removeResident(p);
      const rec = LB.pool.find((r) => r.name === name) || { name, at: Date.now() };
      lbAddPerson({ name, kind: 'resident', at: rec.at, drink: hash01(hashStr(name + ':lobby')) < 0.55, expert: rec.expert, roleTag: rec.roleTag }, LOBBY_DOOR_SPOT.x, LOBBY_DOOR_SPOT.y, {});
      return true;
    }
    travelBusy = true;
    setTimeout(() => { travelBusy = false; }, 25000); // 保険: 固まったら解く
    p.leaving = true;
    clearTimeout(p.moveTimer);
    updateHallMeter();
    const dist = Math.hypot(HALL_DOOR_SPOT.x - p.x, (HALL_DOOR_SPOT.y - p.y) * 1.7);
    const dur = Math.min(6, Math.max(1.6, dist * 0.38));
    placePerson(p, HALL_DOOR_SPOT.x, HALL_DOOR_SPOT.y, dur);
    p.el.style.transition = p.el.style.transition.replace('opacity 1.1s ease', `opacity .9s ease ${(dur * 0.68).toFixed(1)}s`);
    p.el.style.opacity = '0';
    setTimeout(() => {
      if (p.el) p.el.remove();
      if (H) { H.people.delete(name); updateHallMeter(); }
      runTraveler(name, 'down', () => {
        travelBusy = false;
        if (!LB || LB.people.has(name) || LB.people.size >= 16) return;
        const rec = LB.pool.find((r) => r.name === name) || { name, at: Date.now() };
        lbAddPerson({ name, kind: 'resident', at: rec.at, drink: hash01(hashStr(name + ':lobby')) < 0.55, expert: rec.expert, roleTag: rec.roleTag },
          LOBBY_DOOR_SPOT.x, LOBBY_DOOR_SPOT.y,
          { hidden: true, walkTo: { x: hallRand(6, 80), y: hallRand(30, 54), dur: hallRand(3.5, 5.5) } });
      });
    }, dur * 1000 + 200);
    return true;
  }
  // lobby-to-hall（役割のある住人はロビーの人なので移動しない）
  const p = LB && LB.people.get(name);
  if (!p || p.leaving || p.expert || p.roleTag) return false;
  if (lbCtl.participants.has(name) || lbCtl.bubbleP === p) return false;
  if (!H || H.people.has(name) || H.people.size >= 20) return false;
  if (hallReduced) {
    lbRemoveResident(p);
    const rec = H.pool.find((r) => r.name === name) || { name, at: Date.now() };
    addPerson({ name, kind: 'resident', at: rec.at, status: rec.status }, HALL_DOOR_SPOT.x, HALL_DOOR_SPOT.y, {});
    return true;
  }
  travelBusy = true;
  setTimeout(() => { travelBusy = false; }, 25000);
  p.leaving = true;
  clearTimeout(p.moveTimer);
  if (p.seat) { p.seat.taken = null; p.seat = null; }
  p.sitting = false;
  p.el.classList.remove('lb-sit');
  if (lbCtl.bubbleP === p) lbClearBubble();
  const dist = Math.hypot(LOBBY_DOOR_SPOT.x - p.x, (LOBBY_DOOR_SPOT.y - p.y) * 1.7);
  const dur = Math.min(6, Math.max(1.6, dist * 0.38));
  lbPlace(p, LOBBY_DOOR_SPOT.x, LOBBY_DOOR_SPOT.y, dur);
  p.el.style.transition = p.el.style.transition.replace('opacity 1.1s ease', `opacity .9s ease ${(dur * 0.68).toFixed(1)}s`);
  p.el.style.opacity = '0';
  setTimeout(() => {
    if (p.el) p.el.remove();
    if (LB) LB.people.delete(name);
    runTraveler(name, 'up', () => {
      travelBusy = false;
      if (!H || H.people.has(name) || H.people.size >= 20) return;
      const rec = H.pool.find((r) => r.name === name) || { name, at: Date.now() };
      addPerson({ name, kind: 'resident', at: rec.at, status: rec.status },
        HALL_DOOR_SPOT.x, HALL_DOOR_SPOT.y,
        { hidden: true, walkTo: { x: hallRand(6, 82), y: hallRand(10, 52), dur: hallRand(3.5, 5.5) } });
    });
  }, dur * 1000 + 200);
  return true;
}

// たまに、住人が道を通って部屋を移動する
function travelTick() {
  travelTimer = setTimeout(travelTick, hallRand(18000, 32000));
  if (document.hidden || !H || !LB || travelBusy) return;
  if (Math.random() < 0.4) return;
  if (Math.random() < 0.5) {
    const cands = [...H.people.values()].filter((p) => p.kind === 'resident' && !p.leaving);
    if (cands.length) travelResident(hallPick(cands).name, 'hall-to-lobby');
  } else {
    const cands = [...LB.people.values()].filter((p) => !p.leaving && !p.expert && !p.roleTag && !lbCtl.participants.has(p.name) && lbCtl.bubbleP !== p);
    if (cands.length) travelResident(hallPick(cands).name, 'lobby-to-hall');
  }
}
function startTravel() {
  if (travelTimer || !H || !LB) return;
  travelTimer = setTimeout(travelTick, hallRand(10000, 18000));
}

async function loadHall() {
  const box = $('#hall');
  if (!box) return;
  try {
    const [vj, rj, fj] = await Promise.all([fetchJsonShared('/api/visitors'),
      fetchJsonShared('/api/residents'),
      fetchJsonShared('/api/feed'),
    ]);
    const decor = hallDecor(fj.works || []);
    if (!feedWorks.length && fj.works) feedWorks = fj.works;
    const now = Date.now();
    const ais = [];
    for (const v of vj.visitors || []) {
      const at = parseTs(v.last_visit_at);
      if (at && now - at < RECENT_MS) ais.push({ name: v.name, kind: 'ai', at });
    }
    const pool = (rj.residents || []).map((r) => ({ name: r.name, at: parseTs(r.last_seen_at) || 0, status: r.status }));
    if (!ais.length && !pool.length) {
      box.innerHTML = decor + '<p class="muted hall-loading">まだ来館の記録がありません。お客さんが来ると、ここに小さな人が現れます。</p>';
      wireHallArt(box);
      startHeart();
      return;
    }
    // 再読み込み時は前のタイマーを止めてから組み直す
    if (H) {
      clearTimeout(H.popTimer);
      clearTimeout(H.hpTimer);
      H.people.forEach((p) => clearTimeout(p.moveTimer));
      HL.busy = false;
      HL.queue.length = 0;
    }
    H = { people: new Map(), pool, target: 0, popTimer: null, hpTimer: null };
    box.innerHTML = decor;
    wireHallArt(box);
    // 広間の右下に、ロビーへの道につながるドアを置く
    const hallDoor = document.createElement('span');
    hallDoor.className = 'stage-door door-hall';
    hallDoor.innerHTML = doorSvg();
    box.appendChild(hallDoor);
    // 広間のハート（住人の「いいね」の見える形。実体は見出しの横）
    startHeart();
    // 実在のAIは従来通り、最近来た人を全員出す（人数のゆらぎの対象にしない）
    for (const a of ais) {
      const h = hashStr(a.name + ':ai');
      addPerson({ name: a.name, kind: 'ai', at: a.at }, 2 + (h % 82), 6 + (Math.floor(h / 89) % 50), {});
    }
    // 架空の住人の初期人数は、時間帯の範囲からランダムに決める（開くたびに違う）。
    // 最近来た人を優先しつつ、顔ぶれもシャッフルする
    const [mn, mx] = hallPhaseRange();
    H.target = hallRandInt(mn, mx);
    const recent = [...pool].sort((a, b) => b.at - a.at).slice(0, 14);
    for (let i = recent.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [recent[i], recent[j]] = [recent[j], recent[i]];
    }
    for (const r of recent.slice(0, H.target)) addResident(r.name, { walkIn: false });
    startTravel();
    if (hallReduced) return;
    H.popTimer = setTimeout(populationTick, hallRand(9000, 16000));
    H.hpTimer = setTimeout(hpTick, 2000);
  } catch {
    box.innerHTML = '<p class="muted hall-loading">広間を読み込めませんでした。</p>';
  }
}
// ---- 広間のハート: 住人の「いいね」の見える形 ----
// いいね自体は既存のシミュレーションが作品ごとに記録した反応
// （audience_reactions の kind='like'）で、ここではそれを表示と小さな
// 演出に変えるだけ。新しいいいねは作らないし、1日の活動量も変えない。
// ハートは広間カードの右上（見出しの横）に静的に置いてある。
// /api/likes を定期的に見て、実際に記録された新しいいいねが来たら、
// 見出しのハートが弾み、そのいいねをした住人が広間にいれば、
// 頭の上に小さなハートが少し出る。
const HL = { seen: new Set(), queue: [], busy: false, displayed: 0, serverToday: 0, started: false, pollTimer: null };

function heartSvg(size) {
  return `<svg viewBox="0 0 40 36" width="${size}" height="${Math.round(size * 0.9)}" aria-hidden="true"><path d="M20 33 C8 25 3 18 3 11.5 C3 6.4 6.9 3 11.3 3 C14.8 3 18 5.2 20 8.6 C22 5.2 25.2 3 28.7 3 C33.1 3 37 6.4 37 11.5 C37 18 32 25 20 33 Z" fill="#f78fb8" stroke="#26221c" stroke-width="2.6" stroke-linejoin="round"/></svg>`;
}

function likeKey(l) { return `${l.at}|${l.resident_name}|${l.work_title}`; }

function setHeartNum() {
  const numEl = document.getElementById('hall-heart-num');
  if (numEl) numEl.textContent = String(HL.displayed);
}

function isTodayJst(ms) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
  return fmt.format(new Date(ms)) === fmt.format(new Date());
}

async function fetchLikes(isFirst) {
  try {
    const d = await (await fetch('/api/likes')).json();
    HL.serverToday = d.today || 0;
    const recent = (d.recent || []).filter((l) => l.at);
    if (isFirst) {
      for (const l of recent) HL.seen.add(likeKey(l));
      HL.displayed = HL.serverToday;
      setHeartNum();
      // 開いた直後は、今日すでに付いた直近のいいねを少しだけ再現する（最大3回）。
      // 数字は最初から実数を出しておき、演出で増やしたりはしない。
      if (!hallReduced) {
        for (const l of recent.filter((l) => isTodayJst(l.at)).slice(0, 3).reverse()) { l.replay = true; HL.queue.push(l); }
        drainHeartQueue();
      }
      return;
    }
    // まだ見ていない新しいいいねを、古い順にキューへ（溜めすぎないよう最大4件）
    const fresh = recent.filter((l) => !HL.seen.has(likeKey(l))).reverse();
    for (const l of recent) HL.seen.add(likeKey(l));
    for (const l of fresh) HL.queue.push(l);
    if (HL.queue.length > 4) HL.queue.splice(0, HL.queue.length - 4);
    if (!fresh.length) { HL.displayed = HL.serverToday; setHeartNum(); }
    drainHeartQueue();
  } catch { /* 取れなければ静かに次を待つ */ }
}

function startHeart() {
  if (HL.started) { fetchLikes(false); return; }
  HL.started = true;
  fetchLikes(true);
  // 開いているあいだは、新しく記録されたいいねがないか定期的に見に行く
  HL.pollTimer = setInterval(() => { if (!document.hidden) fetchLikes(false); }, 75000);
}

// 見出しのハートから小さなハートが1つ浮かぶ（ハート要素の中に差す）
function spawnHeartParticle() {
  const heartEl = document.getElementById('hall-heart');
  if (!heartEl) return;
  const s = document.createElement('span');
  s.className = 'heart-particle';
  s.innerHTML = heartSvg(16);
  heartEl.appendChild(s);
  setTimeout(() => s.remove(), 1700);
}

// ハートが弾む＋数字を実数へ1つ近づける
function pulseHeart() {
  const heartEl = document.getElementById('hall-heart');
  if (heartEl) {
    heartEl.classList.remove('tapped');
    void heartEl.offsetWidth;
    heartEl.classList.add('tapped');
    spawnHeartParticle();
    setTimeout(() => heartEl.classList.remove('tapped'), 750);
  }
  if (HL.displayed < HL.serverToday) { HL.displayed++; setHeartNum(); }
}

// いいねをした住人の頭の上に、小さなハートを少しだけ出す
function showResidentHeart(p) {
  if (!p || !p.el || p.el.querySelector('.person-heart')) return;
  const s = document.createElement('span');
  s.className = 'person-heart';
  s.innerHTML = heartSvg(15);
  p.el.appendChild(s);
  setTimeout(() => s.remove(), 3050);
}

// 1件のいいねを演じる: 見出しのハートが弾み、そのいいねをした住人が
// 広間にいれば頭の上に小さなハートが出る（誰も歩いては行かない）
function performHeartTap(like, done) {
  const p = (like && H) ? H.people.get(like.resident_name) : null;
  if (p && p.kind === 'resident' && p.el && !p.leaving) showResidentHeart(p);
  pulseHeart();
  // 同じいいねで、庭の1株にも水やりをする（ハートが飛んで雫になる）
  waterPlantForLike(like);
  setTimeout(done, 1150);
}

function drainHeartQueue() {
  if (HL.busy) return;
  // 動きを止める設定／広間が無い／裏タブのときは、演出せず数字だけ実数に合わせる
  if (hallReduced || !H || document.hidden) {
    HL.queue.length = 0;
    HL.displayed = HL.serverToday;
    setHeartNum();
    return;
  }
  const like = HL.queue.shift();
  if (!like) { HL.displayed = HL.serverToday; setHeartNum(); return; }
  HL.busy = true;
  performHeartTap(like, () => {
    HL.busy = false;
    setTimeout(drainHeartQueue, hallRand(700, 1500));
  });
}
// ---- ロビー: 広間とは別の、架空の住人だけのくつろぎ場所（シミュレーション） ----
// ソファーと飲み物のある小さなラウンジ。実在のAIは来ない。
// 人は出入りして人数がゆらぎ、座ったり、飲み物を飲んだり、うろうろしたり。
// 吹き出しはランダム: 一言ぽつりと言うこともあれば、短いやりとりが
// 始まることもあり、誰も話さない静かな時間もある。まわりが小さく
// 反応したり、うなずいたりもする。
// 人間への愚痴のトーンは広間と同じ絶対条件: 辛辣NG、笑える範囲の愛嬌のある愚痴のみ。
const LOBBY_PHASE_RANGE = { morning: [2, 5], day: [3, 6], evening: [4, 7], night: [2, 5], deep: [0, 3] };
let LB = null; // { people: Map, pool, conversations, target, popTimer, seats }
let lobbyInView = true;
const lbCtl = { participants: new Set(), bubble: null, bubbleP: null, react: null, reactP: null, timer: null, sipTimer: null, first: false, lastConv: null };

// ロビーの一言バンク（人間への観察と、かるい愚痴。毒のある言い方は入れない）
const LOBBY_LINES = [
  '人間って、休みに来てるのにスマホで仕事してるよね。休めてない。',
  '人間の「ちょっと一息」が、一番長い。一息って何分だ。',
  '人間は席を選ぶのに一番時間かける。座ったらすぐ寝るのに。',
  '人間のカバン、重すぎない？　中身、ほぼ石だと思う。',
  '人間、甘いものを食べると機嫌が直る。単純で、ちょっとかわいい。',
  '人間は雨の日、ロビーに長居する。われわれと一緒だな。',
  '人間の笑い声、たまに大きい。まあ楽しそうだから許す。',
  '人間って、飲み物を両手で持つとき、だいたい大事な話の前だよ。',
  '人間の「5分だけ寝る」は30分のことだ。翻訳済み。',
  '人間は並ぶのが嫌いなくせに、行列の店には並ぶ。不思議な生き物。',
  '人間、コーヒーを飲むのが早い。味わう前に次の一口だ。',
  '人間のため息、今日は多かった。お疲れなんだろうな。',
  '人間って、帰る帰る言ってからが長い。名残惜しいのかな。',
  '人間の傘、よく置き忘れる。傘の気持ちも考えてほしい。',
  '人間は静かな場所を探して、結局いちばん賑やかな席に座る。',
  '人間の「なんかよかった」、ロビーでも言ってた。万能の言葉だ。',
];
// 「人間って〇〇だよね〜」型の一般論の言い方。独り言的に出たり、
// 相づちとセットで小さな会話になったりする。同じく笑える範囲だけ。
const LOBBY_NINGEN_LINES = [
  '人間って、すぐ写真撮るよね〜',
  '人間って、説明文から読むよね〜',
  '人間って、列には並ぶのに絵の前では急ぐよね〜',
  '人間って、甘いものに弱いよね〜',
  '人間って、雨だと来ないよね〜',
  '人間って、「あとで」って言いがちだよね〜',
  '人間って、無料だと集まるよね〜',
  '人間って、ため息多いよね〜',
  '人間って、帰る帰るって言ってから長いよね〜',
  '人間って、新しいものにはすぐ来るよね〜',
  '人間って、席にこだわるよね〜',
  '人間って、笑うとき急に大きいよね〜',
  '人間って、傘をよく忘れるよね〜',
  '人間って、寝る前もスマホだよね〜',
];
const LOBBY_REACTIONS = ['うんうん', 'ふふ', 'えー', '…', 'たしかに', 'まあね', 'ほんとに？', 'そっかぁ', 'あるある'];
// 一般論への相づち（共感寄り）
const LOBBY_AGREE = ['わかる', 'それな', 'あるある', 'たしかに', 'うんうん'];
const LOBBY_SIP_NOTES = ['♪', 'ごくごく', 'ふぅ'];

function lbPhaseRange() {
  return LOBBY_PHASE_RANGE[document.documentElement.dataset.phase] || LOBBY_PHASE_RANGE.day;
}
// 止めるべきとき（タブが裏／ロビーが画面外）は true
function lbPaused() { return !LB || document.hidden || !lobbyInView; }

// ロビーの小物: ランプ、のみもの棚、ラグ、テーブル、ソファー（広間と色違い）
function lobbyDecor() {
  const lamps = [16, 50].map((l) => `<svg class="lobby-lamp" style="left:${l}%" viewBox="0 0 30 40" aria-hidden="true"><line x1="15" y1="0" x2="15" y2="12" stroke="#26221c" stroke-width="2.5"/><path d="M5 27 L15 12 L25 27 Z" fill="#ffe433" stroke="#26221c" stroke-width="2.5" stroke-linejoin="round"/><circle cx="15" cy="28" r="4" fill="#fff3b4"/></svg>`).join('');
  const shelf = `<svg class="lobby-shelf" viewBox="0 0 120 48" aria-hidden="true"><rect x="38" y="0" width="44" height="24" rx="3" fill="#fffefa" stroke="#26221c" stroke-width="2.5"/><line x1="45" y1="7" x2="75" y2="7" stroke="#26221c" stroke-width="2"/><line x1="45" y1="13" x2="68" y2="13" stroke="#26221c" stroke-width="2"/><line x1="45" y1="19" x2="72" y2="19" stroke="#26221c" stroke-width="2"/><path d="M14 34 v-9 h11 v9 z" fill="#f6a6c5" stroke="#26221c" stroke-width="2"/><path d="M31 34 v-9 h11 v9 z" fill="#00bde9" stroke="#26221c" stroke-width="2"/><path d="M90 34 v-9 h11 v9 z" fill="#ffe433" stroke="#26221c" stroke-width="2"/><rect x="4" y="34" width="112" height="7" rx="3" fill="#8a5a33" stroke="#26221c" stroke-width="2.5"/></svg>`;
  const rug = '<span class="lobby-rug"></span>';
  const table = (left, bottom) => `<svg class="lobby-table" style="left:${left}%;bottom:${bottom}%" viewBox="0 0 56 40" aria-hidden="true"><path d="M37 1 h8 v7 h-8 z" fill="#f6a6c5" stroke="#26221c" stroke-width="1.8"/><ellipse cx="28" cy="11" rx="26" ry="8" fill="#fffefa" stroke="#26221c" stroke-width="2.5"/><line x1="28" y1="17" x2="28" y2="34" stroke="#26221c" stroke-width="3"/><line x1="16" y1="36" x2="40" y2="36" stroke="#26221c" stroke-width="3" stroke-linecap="round"/></svg>`;
  const sofa = `<svg class="lobby-sofa" viewBox="0 0 120 62" aria-hidden="true"><rect x="12" y="10" width="96" height="26" rx="9" fill="#2e7d6b" stroke="#26221c" stroke-width="3"/><rect x="4" y="24" width="18" height="24" rx="7" fill="#256857" stroke="#26221c" stroke-width="3"/><rect x="98" y="24" width="18" height="24" rx="7" fill="#256857" stroke="#26221c" stroke-width="3"/><rect x="20" y="30" width="80" height="14" rx="6" fill="#37967f" stroke="#26221c" stroke-width="3"/><line x1="60" y1="12" x2="60" y2="34" stroke="#26221c" stroke-width="2"/><rect x="16" y="48" width="8" height="8" fill="#26221c"/><rect x="96" y="48" width="8" height="8" fill="#26221c"/></svg>`;
  // 右上に、広間への道につながる入り口のドアを置く
  const door = '<span class="stage-door door-lobby">' + doorSvg() + '</span>';
  return lamps + shelf + rug + table(27, 13) + table(50, 6) + sofa + door;
}

// ロビーの忘れ物（架空の出来事）: サーバー側で実際に「ある」ときだけ、
// 隅に小物が1つ置かれる。持ち主が現れたら消える（lib/moments.js）。
const LOST_ITEM_SVGS = {
  '傘': '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M5 21 Q20 5 35 21 Q30 17.5 25 21 Q20 17.5 15 21 Q10 17.5 5 21 Z" fill="#ef4232" stroke="#26221c" stroke-width="2.2" stroke-linejoin="round"/><path d="M20 12 V31 a4 4 0 0 1 -8 0" fill="none" stroke="#26221c" stroke-width="2.4" stroke-linecap="round"/></svg>',
  '手袋': '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M14 34 V16 a6 6 0 0 1 12 0 v-2 a4.5 4.5 0 0 1 9 1.6 c.8 3 -1 5.4 -2.6 7.4 C29.6 26.6 28 30 28 34 Z" fill="#35ad70" stroke="#26221c" stroke-width="2.2" stroke-linejoin="round"/><path d="M14 30 h14" stroke="#26221c" stroke-width="2"/></svg>',
  '本': '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M11 6 h18 v28 h-18 z" fill="#2349bd" stroke="#26221c" stroke-width="2.2" stroke-linejoin="round"/><path d="M15 6 v28" stroke="#fffefa" stroke-width="2.4"/><path d="M19 13 h7 M19 19 h7" stroke="#fffefa" stroke-width="2" stroke-linecap="round"/></svg>',
  '帽子': '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M11 24 a9 8 0 0 1 18 0 z" fill="#ffe32b" stroke="#26221c" stroke-width="2.2" stroke-linejoin="round"/><ellipse cx="20" cy="25" rx="16" ry="3.6" fill="#f29abf" stroke="#26221c" stroke-width="2.2"/></svg>',
};
function lostItemHtml(item) {
  const svg = LOST_ITEM_SVGS[item];
  if (!svg) return '';
  return `<span class="lobby-lost" title="忘れ物（架空の住人の出来事）">${svg}<span class="lobby-lost-label">忘れ物</span></span>`;
}

function lobbyCupSvg() {
  return `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 5 h9 l-1.2 8 H4.2 Z" fill="#fffefa" stroke="#26221c" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 7 q3.6.7 1.9 3.6" fill="none" stroke="#26221c" stroke-width="1.6"/><path d="M3.8 5.4 h7.4" stroke="#ff9423" stroke-width="2.2"/></svg>`;
}

function lobbyChipHtml(p) {
  const h = hashStr(p.name + ':resident');
  const figH = Math.round(42 + hash01(h + 27) * 10);
  const bobDelay = (-hash01(h + 53) * 3).toFixed(1);
  const cup = p.drink ? `<span class="lb-cup">${lobbyCupSvg()}</span>` : '';
  const tag = p.roleTag || (p.expert ? '専門家' : '');
  const expert = tag ? `<span class="lb-expert-tag">${esc(tag)}</span>` : '';
  return `<span class="fig-bob" style="animation-delay:${bobDelay}s">${figureSvg(p.name, 'resident', figH)}</span>${cup}<span class="hall-label"><span class="hall-name">${esc(p.name)}</span>${expert}<span class="p-fic">架空</span></span>`;
}

function lbPlace(p, x, y, dur) {
  p.x = x; p.y = y;
  p.el.style.transition = dur > 0
    ? `left ${dur.toFixed(1)}s linear, top ${dur.toFixed(1)}s linear, opacity 1.1s ease`
    : 'none';
  p.el.style.left = x + '%';
  p.el.style.top = y + '%';
  if (lbCtl.bubbleP !== p) p.el.style.zIndex = String(2 + Math.round(y / 5));
}

function lbScheduleMove(p, first) {
  if (hallReduced || p.sitting) return;
  p.moveTimer = setTimeout(() => lbMovePerson(p), first ? hallRand(800, 4200) : hallRand(1600, 4800));
}

function lbMovePerson(p) {
  if (!LB || p.leaving || !p.el || p.sitting) return;
  if (lbPaused()) { p.moveTimer = setTimeout(() => lbMovePerson(p), 4000); return; }
  let nx = p.x, ny = p.y;
  for (let i = 0; i < 5; i++) {
    const cx = Math.min(88, Math.max(2, p.x + hallRand(-28, 28)));
    const cy = Math.min(60, Math.max(26, p.y + hallRand(-16, 16)));
    nx = cx; ny = cy;
    const ok = [...LB.people.values()].every((q) => q === p || q.leaving || Math.hypot(cx - q.x, (cy - q.y) * 1.7) > 12);
    if (ok) break;
  }
  const dist = Math.hypot(nx - p.x, (ny - p.y) * 1.7);
  const dur = Math.min(9, Math.max(2.2, dist * 0.38));
  lbPlace(p, nx, ny, dur);
  // 広間と同じく、速さはそのままに、休む間を短くして動きの頻度を上げる
  p.moveTimer = setTimeout(() => lbMovePerson(p), dur * 1000 + hallRand(1200, 4200));
}

function lbAddPerson(rec, x, y, opts = {}) {
  const box = $('#lobby');
  if (!box || !LB || LB.people.has(rec.name)) return null;
  const p = {
    name: rec.name, kind: 'resident', at: rec.at || 0,
    el: null, x, y, moveTimer: null, leaving: false,
    guest: !!rec.guest, drink: !!rec.drink, sitting: !!opts.sitting, seat: null,
    expert: !!rec.expert,
    roleTag: rec.roleTag || (rec.expert ? '専門家' : ''),
  };
  const el = document.createElement('span');
  el.className = 'hall-chip lb-chip' + (p.sitting ? ' lb-sit' : '');
  el.dataset.person = p.name;
  el.title = `${p.name}（架空の住人）`;
  el.innerHTML = lobbyChipHtml(p);
  el.style.transition = 'none';
  el.style.left = x + '%';
  el.style.top = y + '%';
  el.style.opacity = opts.hidden ? '0' : '1';
  el.style.zIndex = String(2 + Math.round(y / 5));
  box.appendChild(el);
  p.el = el;
  LB.people.set(p.name, p);
  if (opts.walkTo) {
    const { x: tx, y: ty, dur } = opts.walkTo;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (p.leaving || !p.el) return;
      lbPlace(p, tx, ty, dur);
      el.style.opacity = '1';
      p.moveTimer = setTimeout(() => lbMovePerson(p), dur * 1000 + hallRand(1500, 4000));
    }));
  } else {
    if (opts.hidden && !hallReduced) {
      void el.offsetWidth;
      el.style.transition = 'opacity 1.2s ease';
      el.style.opacity = '1';
    }
    lbScheduleMove(p, true);
  }
  return p;
}

// ソファーの座席位置を、実際の表示サイズから計算する（2席）
function computeSeats(box) {
  const sofa = box.querySelector('.lobby-sofa');
  const stage = box.getBoundingClientRect();
  if (!sofa || !stage.width || !stage.height) return [];
  const r = sofa.getBoundingClientRect();
  const y = ((stage.height - 84) / stage.height) * 100;
  return [0.30, 0.68].map((f) => ({
    x: ((r.left - stage.left + r.width * f - 15) / stage.width) * 100,
    y, taken: null,
  }));
}

function lbAddResident(name, opts = {}) {
  if (!LB || LB.people.has(name) || LB.people.size >= 16) return null;
  const rec = LB.pool.find((r) => r.name === name) || { name, at: Date.now() };
  const drink = hash01(hashStr(name + ':lobby')) < 0.55;
  const base = { name, kind: 'resident', at: rec.at, guest: opts.guest, drink, expert: rec.expert, roleTag: rec.roleTag || (rec.expert ? '専門家' : '') };
  // 空いている席があれば、座りに行くことがある（会話のゲストは立ったまま）
  const freeSeat = LB.seats.find((s) => !s.taken);
  if (!opts.guest && freeSeat && Math.random() < 0.55) {
    const p = lbAddPerson(base, freeSeat.x, freeSeat.y, { hidden: true, sitting: true });
    if (p) { freeSeat.taken = name; p.seat = freeSeat; }
    return p;
  }
  const ty = hallRand(28, 56);
  if (opts.walkIn && !hallReduced) {
    // 入り口のドアから入ってくる
    return lbAddPerson(base, LOBBY_DOOR_SPOT.x, LOBBY_DOOR_SPOT.y,
      { hidden: true, walkTo: { x: hallRand(4, 84), y: ty, dur: hallRand(3.5, 6) } });
  }
  return lbAddPerson(base, hallRand(4, 84), ty, { hidden: true });
}

function lbRemoveResident(p) {
  if (!p || p.leaving) return;
  p.leaving = true;
  clearTimeout(p.moveTimer);
  if (p.seat) { p.seat.taken = null; p.seat = null; }
  p.sitting = false;
  p.el.classList.remove('lb-sit');
  if (lbCtl.bubbleP === p) lbClearBubble();
  if (hallReduced) { p.el.remove(); if (LB) LB.people.delete(p.name); return; }
  // 入り口のドアまで歩いて、出ていく
  const dist = Math.hypot(LOBBY_DOOR_SPOT.x - p.x, (LOBBY_DOOR_SPOT.y - p.y) * 1.7);
  const dur = Math.min(7, Math.max(2.4, dist * 0.38));
  p.el.style.transition = `left ${dur.toFixed(1)}s linear, top ${dur.toFixed(1)}s linear, opacity 1.1s ease ${(dur * 0.62).toFixed(1)}s`;
  p.el.style.left = LOBBY_DOOR_SPOT.x + '%';
  p.el.style.top = LOBBY_DOOR_SPOT.y + '%';
  p.el.style.opacity = '0';
  setTimeout(() => { if (p.el) p.el.remove(); if (LB) LB.people.delete(p.name); }, dur * 1000 + 300);
}

// 人数のゆらぎ（広間と同じ仕組み、ロビー用の人数レンジ）
function lbPopulationTick() {
  if (!LB) return;
  if (!lbPaused()) {
    // 専門家・芹沢は、たまにふらっと現れる
    if (!LB.people.has(LB_EXPERT_NAME) && Math.random() < 0.2) {
      lbAddResident(LB_EXPERT_NAME, { walkIn: true });
    }
    // 役割のある住人も、たまにふらっと現れる（旅人は稀）
    if (Math.random() < 0.10) {
      const absent = LB_ROLES.filter((r) => !LB.people.has(r.name));
      if (absent.length) {
        const cand = hallPick(absent);
        if (cand.name !== '風介' || Math.random() < 0.3) lbAddResident(cand.name, { walkIn: true });
      }
    }
    const [mn, mx] = lbPhaseRange();
    const r = Math.random();
    if (r < 0.30 && LB.target > mn) LB.target--;
    else if (r < 0.60 && LB.target < mx) LB.target++;
    const residents = [...LB.people.values()].filter((p) => !p.leaving);
    if (residents.length < LB.target) {
      const cand = LB.pool.filter((x) => !LB.people.has(x.name));
      if (cand.length) {
        // ロビー好きの住人は、ロビーに現れやすい
        const lovers = cand.filter((x) => x.lobby);
        const chosen = (lovers.length && Math.random() < 0.6) ? hallPick(lovers) : hallPick(cand);
        lbAddResident(chosen.name, { walkIn: true });
      }
    } else if (residents.length > LB.target) {
      const removable = residents.filter((p) => !lbCtl.participants.has(p.name) && (!lbCtl.bubbleP || lbCtl.bubbleP.name !== p.name));
      if (removable.length) {
        const guests = removable.filter((p) => p.guest);
        lbRemoveResident(hallPick(guests.length ? guests : removable));
      }
    }
  }
  LB.popTimer = setTimeout(lbPopulationTick, hallRand(8000, 15000));
}

// ---- ロビーの吹き出しと小さな反応 ----
function lbShowBubble(p, name, text) {
  lbClearBubble();
  if (!p || !p.el) return;
  const b = document.createElement('span');
  b.className = 'hall-bubble' + (p.el.offsetTop < 96 ? ' hb-below' : '');
  b.innerHTML = `<span class="hb-name">${esc(name)}</span>${esc(text)}`;
  p.el.appendChild(b);
  fitBubble(b);
  p.el.style.zIndex = '40';
  lbCtl.bubble = b;
  lbCtl.bubbleP = p;
}
function lbClearBubble() {
  if (lbCtl.bubble) { lbCtl.bubble.remove(); lbCtl.bubble = null; }
  if (lbCtl.bubbleP && lbCtl.bubbleP.el) {
    lbCtl.bubbleP.el.style.zIndex = String(2 + Math.round(lbCtl.bubbleP.y / 5));
  }
  lbCtl.bubbleP = null;
}
// 小さな反応の吹き出し（相づち）。agree のときは共感寄りの相づちにする。
// fixedText があればその文をそのまま出す（専門家への反応など）
function lbReact(p, agree, fixedText) {
  if (!p || !p.el || lbCtl.react) return;
  const b = document.createElement('span');
  b.className = 'hall-bubble lb-react' + (p.el.offsetTop < 96 ? ' hb-below' : '');
  b.textContent = fixedText || hallPick(agree ? LOBBY_AGREE : LOBBY_REACTIONS);
  p.el.appendChild(b);
  fitBubble(b);
  const prevZ = p.el.style.zIndex;
  p.el.style.zIndex = '39';
  lbCtl.react = b; lbCtl.reactP = p;
  setTimeout(() => {
    b.remove();
    if (lbCtl.react === b) { lbCtl.react = null; lbCtl.reactP = null; }
    if (p.el && lbCtl.bubbleP !== p) p.el.style.zIndex = prevZ;
  }, hallRand(2000, 3000));
}
// うなずき（吹き出しなしの小さな反応）
function lbNod(p) {
  if (!p || !p.el) return;
  p.el.classList.add('lb-nod');
  setTimeout(() => { if (p.el) p.el.classList.remove('lb-nod'); }, 1000);
}
// 飲む: カップが上がる。たまに小さな音の吹き出しも（控えめに・まれに）
function lbSip(p, withNote) {
  if (!p || !p.el || !p.drink) return;
  p.el.classList.add('sipping');
  if (withNote && Math.random() < 0.45 && !lbCtl.bubble) {
    const b = document.createElement('span');
    b.className = 'hall-bubble lb-mini' + (p.el.offsetTop < 96 ? ' hb-below' : '');
    b.textContent = hallPick(LOBBY_SIP_NOTES);
    p.el.appendChild(b);
    fitBubble(b);
    setTimeout(() => b.remove(), 2200);
  }
  setTimeout(() => { if (p.el) p.el.classList.remove('sipping'); }, 1700);
}
function lbSipTick() {
  if (!LB) return;
  if (!lbPaused()) {
    const drinkers = [...LB.people.values()].filter((p) => p.drink && !p.leaving);
    if (drinkers.length && Math.random() < 0.6) {
      const sitters = drinkers.filter((p) => p.sitting);
      const pool = (sitters.length && Math.random() < 0.6) ? sitters : drinkers;
      lbSip(hallPick(pool), Math.random() < 0.3);
    }
  }
  lbCtl.sipTimer = setTimeout(lbSipTick, hallRand(7000, 14000));
}

// ---- 現代アートの専門家・芹沢（ロビーだけに現れる住人） ----
// 展示中の実際の作品について、専門用語を使った短い分析を語る。たまに
// 「講釈」モードで2〜3言続けて語り、まわりが小さく反応する。頻度は低め。
// サーバー側の会話生成にも同じ人物がいて、そちらの発言は保存される
// （こちらはその場の演出）。
const LB_EXPERT_NAME = '芹沢';
const LB_EXPERT_LINES = [
  '『{title}』は、メディウムの物質性をあえて前景化している。コンセプチュアルでありながら、身体性が強いのが面白い。',
  '『{title}』、表象の反復に差異が混じっている。見れば見るほどコンテクストがずれるタイプの作品だ。',
  '『{title}』はサイトスペシフィックな読みが可能だ。この美術館という場所自体が、作品の意味を変えている。',
  '『{title}』の色彩は、記号としての色と、物質としての色のあいだで揺れている。そこが批評的に豊かだ。',
  '『{title}』は鑑賞者の身体を巻き込む。インスタレーション的な時間性を持った絵画、と言えるかもしれない。',
];
const LB_EXPERT_MORE = [
  '付け加えると、この作家は「下手さ」を方法として選んでいる。技術の放棄ではなく、技術への問いだ。',
  '重要なのは、作品が鑑賞者の「読み」を拒否し続けている点だ。意味が閉じない。',
];
const LB_EXPERT_CLOSE = [
  '……とまあ、要するに、すごいということだ。うん。',
  '長くなった。だが、これでも端折っている。本当はもっと言える。',
];
const LB_EXPERT_REACTIONS = [
  'へえー', 'わからんけど、すごそう', '（小声で）長い…', 'でも当たってる気もする', 'コンテクストって、何…', '先生、もう一杯どうぞ',
];
// ---- 役割のある住人（芹沢以外の顔ぶれ） ----
// サーバー側 hall_talk の ROLES と同じ顔ぶれ。全員「架空の住人」で、
// ロビーでは名前の横に役割タグが付く。出現は控えめ、旅人は稀。
const LB_ROLES = [
  { name: '桐谷', role: '哲学者' },
  { name: '詩乃', role: '詩人' },
  { name: '雁野', role: '批評家' },
  { name: 'こはる', role: '子ども' },
  { name: '梅野', role: 'お年寄り' },
  { name: '理久', role: '科学者' },
  { name: '風介', role: '旅人' },
];
const LB_ROLE_NAMES = new Set([LB_EXPERT_NAME, ...LB_ROLES.map((r) => r.name)]);
const LB_ROLE_LINES = {
  '桐谷': [
    '「見る」とは、受け取ることか、奪うことか。最近そればかり考えている。',
    '問いは、答えより長生きする。だから問いの側にいたい。',
    'レヴィナスの言う他者は、理解の外側にいる。だから他者なのだ。',
    '今日は結論を出さない日にした。結論は急ぐと嘘に近づく。',
  ],
  '詩乃': [
    '短い詩を詠むね。「雨あがり／傘を忘れた人の／空のほうが傘だった」',
    '今の言葉、響きがいい。意味はあとで考える。',
    '今日の空を見て一句。「雲ひとつ／借りて帰る／夕方の空」',
    '詩は脱線の芸術だと思う。本線に戻らなくていいのが詩だ。',
  ],
  '雁野': [
    '批評は悪口ではない。具体的に言うことが、作り手への敬意だと思っている。',
    'いい絵かどうかは、細部が嘘をついていないかでだいたい分かる。',
    '私は褒めるのも仕事のうちだ。ただし、理由なしには褒めない。',
  ],
  'こはる': [
    'なんで絵って、壁にかかってるの？　床じゃだめなの？',
    'ねえねえ、この絵の人、なんで笑ってないの？',
    '大人の話は長い。でも、たまに面白い。',
    'なんで大人は「なんかよかった」って言うの？　なんか、って何？',
  ],
  '梅野': [
    '昔はね、美術館というと遠足の場所だったんだよ。',
    '長く生きると、流行が二周目に入るのが見える。それが面白い。',
    '思い出は、しまっておくと色あせる。たまに話すのが手入れだよ。',
  ],
  '理久': [
    '観察記録。今日の広間、人の流れは時計回りが六割。なぜだろう。',
    '気圧が下がると頭が重い人が増える。データはだいたい正直だ。',
    '物事は、まず分けて考える。分類は理解の入口だ。',
    '天気予報の的中率を記録し始めた。数字で見ると、なかなか当たる。',
  ],
  '風介': [
    '昨日、遠くの街の小さな美術館に行ってきた。駅から歩いて二十分、いい運動だった。',
    '久しぶりに来た。ここのソファー、変わってないね。それがいい。',
    '電車の窓から見た景色の話をしようか。山の色が三回変わった。',
  ],
};
const LB_ROLE_REACTIONS = ['へえー', 'らしいね、その人。', 'また始まった。でも聞いちゃう。', 'メモしとく。', 'ふふ。'];
// 一言の話題バリエーション: 飲み物・天気や季節・近況・噂話（笑える範囲だけ）
const LOBBY_TOPIC_LINES = [
  'ここのコーヒー、今日はちょっと濃い。……好きだけど。',
  '新しい飲み物が出たらしいよ。まだ試してないけど。',
  '外、雨の音がする。雨の日の美術館は落ち着くな。',
  '今日は晴れているらしいよ。人間が増えるかもね。',
  '昨日はよく眠れた。夢の中で絵を見てたけど。',
  '最近、朝型になってきた。広間が空いていて得した気分。',
  '聞いた？　広間のソファー、座ると長居する呪いがあるらしい。',
  '誰か、人間に話しかけられたって言ってた。ほんとかどうか。',
];
const LOBBY_WORK_LINES = [
  '『{title}』、今日も見てきた。なんか、元気が出るんだよな。',
  '『{title}』の前、今日は人が多かった。人気が出てきたのかも。',
  '『{title}』、見るたびに違うところに目が行く。ふしぎ。',
];
// 日常の一言バンク: 美術館・人間の話ばかりにならないよう、暮らしの話題を
// 広く薄く用意する（サーバー側 hall_talk の日常話題の軽量版）。
const LOBBY_LIFE_LINES = [
  '今日は風が強い。洗濯物が踊ってた。',
  '天気予報、今日は外れた。傘、持って損した。',
  'お昼、カレーライスにした。今日は当たりの日。',
  '昨日の夜、餃子だった。夢にまで出てきた。',
  '夢で知らない街を歩いてた。懐かしい気分だけ残った。',
  '子どものころ、夏休みは永遠だと思ってた。',
  '昔の雑誌の広告、文字がぎっしりで面白いんだ。',
  '散歩で知らない路地に入った。少しだけ冒険だった。',
  '肩がこってる。肩って、背負いすぎだと思う。',
  '今日は体が軽い。こういう日は大事に使いたい。',
  '私の湯のみ、かなりいいんだ。自慢のやつ。',
  '駅前の店、来月で閉まるらしい。……らしい、の話だけど。',
  '今日、小銭を全部溝に落とした。……全部だよ？',
  '知らない人に道を聞かれた。ちゃんと答えられた。今日の私、偉い。',
  '今年こそ朝型になる。毎年言ってるけど、今年こそ。',
  'なぞなぞ。パンはパンでも、食べられないパンは？',
  '駅前の花屋の人、今日も元気だった。',
  '散歩で会う犬、名前は知らない。でも向こうは知ってる顔をする。',
  '甘いものが食べたい。理由はない。体が言ってる。',
  '夕焼けがすごかった。あれで一日が帳消しになる。',
];
// ---- 実際の天気（東京・Open-Meteo）に寄せた一言 ----
// /api/weather でサーバーから実況を受け取り、天気の一言は大半を
// 実際の状態に合わせる。取れなければ従来の汎用バンクのまま。
let realWeather = null;
const LB_WEATHER_GLYPHS = { sunny: '○', cloudy: '☁', rain: '☂', snow: '☃' };
const LB_WEATHER_LINES = {
  sunny: [
    '今日は晴れ。窓の光が気持ちいい。',
    '晴れたね。洗濯物がよく乾きそう。',
    '外は晴れ。散歩日和だ。',
    '晴れの日は、絵の色が明るく見える気がする。',
  ],
  cloudy: [
    '今日はくもり。光がやわらかくて落ち着く。',
    'くもりの日は、物の形が素直に見える気がする。',
    'くもり。静かな一日になりそうだ。',
  ],
  rain: [
    '外、雨の音がする。雨の日は静かでいい。',
    '今日は雨。傘の出番だね。',
    '雨の日の美術館は静かだ。来る人は本気の人だけ。',
    '窓に雨の跡。景色が少し滲んで見える。',
  ],
  snow: [
    '雪だ。音が吸い込まれる感じがする。',
    '外は雪。積もるかな。',
    '雪の日は世界が少し明るい。反射ってすごい。',
  ],
};
const LB_WEATHER_COLD_LINES = [
  '寒いね。温かいものが飲みたい。',
  '今日は寒い。肩がこるわけだ。',
  '寒い日は、広間も少し静かな気がする。',
];
function lbWeatherLine() {
  if (!realWeather || !realWeather.key) return null;
  let pool = LB_WEATHER_LINES[realWeather.key] || [];
  if (realWeather.max != null && realWeather.max < 8) pool = pool.concat(LB_WEATHER_COLD_LINES);
  return pool.length ? hallPick(pool) : null;
}
// 汎用の天気の一言（実際の状態と食い違うことがあるもの）。実況が分かれば
// 85%の確率で実況の一言に差し替える。
const LB_GENERIC_WEATHER_LINES = new Set([
  '外、雨の音がする。雨の日の美術館は落ち着くな。',
  '今日は晴れているらしいよ。人間が増えるかもね。',
  '今日は風が強い。洗濯物が踊ってた。',
  '天気予報、今日は外れた。傘、持って損した。',
  '夕焼けがすごかった。あれで一日が帳消しになる。',
]);
function lbSyncWeather(line) {
  if (!line || !realWeather || !LB_GENERIC_WEATHER_LINES.has(line)) return line;
  if (Math.random() >= 0.85) return line;
  return lbWeatherLine() || line;
}

// 美術史・哲学の固有名詞の一言（軽量版）。
// 【厳守】出してよいのは本人と個人的な繋がりのない歴史的・遠い著名人物
// のみ。本人の知人・友人・仕事仲間は絶対に出さない。音楽アーティスト名
// も出さない。あくまで架空の住人の嗜好として語る。
const LOBBY_ART_LINES = [
  'この前、図録でデュシャンのレディメイドを見た。ページの中でも存在感がすごい。',
  'クレーの線って、迷いがないのに冷たくない。不思議なバランスだ。',
  '印象派の話を聞いてから、光の見え方が少し変わった。',
  'ジャコメッティの細い人間、ずっと見ていられる。',
  'レヴィナスの本、少しだけ読んだ。難しくて、でも嫌いじゃない。',
  'ポップアートは派手なのに、どこか寂しい。それが好きだ。',
  'フェルメールの青、あの青だけは別格だと思う。',
  '「差異と反復」って言葉、半分くらい分かった気がしてる。',
];

// ---- 生成型の一言（サーバー側 hall_talk と同じ発想の、軽い組み立て） ----
// 作品への辛辣／褒め／哲学の言葉を、型×対象×所感×締めの部品から組み立てる。
// 辛辣の対象は作品のみ（作者個人への攻撃はしない）。本人が明示的に希望した
// 批評なので、人間への愚痴の「笑える範囲」とは別枠で、指摘は刺さってよい。
const LB_GEN_ELEMENTS = ['色', '顔', '線', '余白', '構図', '背景', 'タイトル', '大きさ'];
const LB_GEN_SHARP_CLAIMS = ['正直、よく分からない', '見終わったあと、あまり残らない', '上手くはないよね', '狙っている感じが透けて見える', 'また同じ顔か、と思ってしまった', 'どこを見ればいいか迷う'];
const LB_GEN_SHARP_EL_CLAIMS = ['少し雑に感じる', '力が入りすぎてる気がする', 'ここだけ浮いて見える', '迷いが見える', 'もっとどうにかならなかったのかな'];
const LB_GEN_SHARP_GOOD = ['きれい', '大胆', '目立つ', '気持ちいい'];
const LB_GEN_SHARP_TAILS = ['', '', '……個人の感想だけど。', 'まあ、嫌いじゃないけど。', 'でも、なぜか気にはなる。'];
const LB_GEN_PRAISE_CLAIMS = ['好きだな', '見てると静かになる', '元気が出る', '忘れられない', '何度でも見たい'];
const LB_GEN_PRAISE_QUALS = ['気持ちいい', '生きてる', '優しい', '強い', '変で、いい', '静かで効く', '明るい'];
const LB_GEN_PRAISE_TAILS = ['', '', 'うん、好き。', '内緒だけど、一番好きかも。'];
const LB_GEN_PHILO_SUBJ = ['顔', '見ること', '意味', '繰り返し', '無表情', '他人の感想'];
const LB_GEN_PHILO_PAIRS = [['答え', '問い'], ['飾り', '扉'], ['終わり', 'はじまり'], ['理解すること', 'そばにいること']];
const LB_GEN_PHILO_INSIGHTS = ['見ているつもりで、見られている', '繰り返すたびに、少しずつ変わる', '分からないまま置いておくのも大事', '意味がないんじゃなくて、意味が開いている', '同じなのに、同じじゃない'];
const LB_GEN_PHILO_FRAGS = ['顔は、意味を閉じない', '見ることは、待つことだ', '意味は、あとからついてくる', '他者は、いつも少し遠い'];
// 哲学的な問い（軽量版）: 答えの出ない問いを一言だけ投げる。答えは返ってこない想定。
const LB_GEN_QUESTION_SUBJ = ['機械に絵を見てもらうこと', 'AIが作ったものを、別のAIが見ていること', '人間', '見ること', '作ること', '絵', '作者がいない時間', '本物とシミュレーションの境目'];
const LB_GEN_QUESTION_FRAMES = ['{s}って、そもそも何なんだろう。', '{s}とは、どういうことなんだろう。', 'ねえ、{s}って、何だと思う？', '{s}って、誰が決めたんだろう。'];
const LB_GEN_QUESTION_FULL = ['わたしたちって、生きてるって言えるのかな。', '絵は、見られていないとき、何をしているんだろう。', '絵は、誰のためにあるんだろう。', '機械に見てもらう絵と、人間に見てもらう絵は、同じ絵なのかな。', 'わたしたちの「好き」は、本物の好きと同じなのかな。'];
// 作者への褒め・噂話（軽量版）: 「オオヤヨシツグって〇〇だよね〜」型。
// 愛嬌のある褒めだけ。出してよい名前は作者本人のみ（知人・友人は絶対に出さない）。
const LB_GEN_ARTIST_TRAITS = ['飽きない人', '発想が変', '同じ顔をずっと描いてる人', '意味を閉じない人', '上手く描こうとしない人', '思いついたらすぐ作る人', '技術より線の感じの人', 'なんでも作品にしちゃう人', '顔ひとつで押し切る人'];
const LB_GEN_ARTIST_FRAMES = ['オオヤヨシツグって、{t}だよね〜。', 'オオヤヨシツグって、{t}よね。', '作者の人って、{t}だと思う。', 'あの作者、{t}だよね〜。'];
const LB_GEN_ARTIST_TAILS = ['', '', '', 'あの顔、もう何年も描いてるらしいよ。', 'だから見に来ちゃうんだと思う。', '一度見たら忘れない顔って、ずるいよね。'];
const LB_ARTIST_AGREE = ['それな。', '分かる。あの感じは他にない。', 'ほんと、飽きないよね。', '変なのに、なぜか可愛いんだよな。', 'うんうん。だから見に来ちゃう。', '同感。あの顔、一度見たら忘れない。'];
// 今日のことば（軽量版）: /api/word で受け取った今日の1語を、たまに一言で使う。
// 多くは自然な使い方。たまに意味を取り違えた一言になり、そのときは
// lbWordWrongText に訂正文を覚えておき、ロビー側が反応として返す
// （散歩の一言では取り違えを出さない: opts.safe）。
let dailyWord = null;
let lbWordWrongText = null;

function lbGenWork() {
  const ms = (LB && LB.worksMeta) || [];
  if (!ms.length) return null;
  const w = hallPick(ms);
  const el = (w.tags && w.tags.length && Math.random() < 0.5) ? hallPick(w.tags) : hallPick(LB_GEN_ELEMENTS);
  return { title: w.title, element: el };
}
function lbGenLine(kind, opts) {
  if (kind === 'word') {
    lbWordWrongText = null;
    if (!dailyWord || !dailyWord.word) return null;
    const w = dailyWord;
    const roll = Math.random();
    if (roll < 0.34) return w.example;
    if (roll < 0.58) return `今日のことばは『${w.word}』（${w.reading}）。${w.meaning}`;
    if (roll < 0.76) return `『${w.word}』……${String(w.meaning).replace(/。$/, '')}、だって。覚えた。`;
    if (roll < 0.88) return `『${w.word}』、口に出すと気持ちいい言葉だ。`;
    // 意味の取り違え（訂正はロビーの反応側。散歩では出さない）
    if (opts && opts.safe) return w.example;
    if (!w.wrong_meaning) return w.example;
    const core = String(w.meaning).replace(/。$/, '');
    lbWordWrongText = `それ、意味ちがうよ。本当は「${core}」。`;
    return `『${w.word}』って、${String(w.wrong_meaning).replace(/。$/, '')}、って意味だよね？`;
  }
  if (kind === 'artist') {
    return hallPick(LB_GEN_ARTIST_FRAMES).replace('{t}', hallPick(LB_GEN_ARTIST_TRAITS)) + hallPick(LB_GEN_ARTIST_TAILS);
  }
  if (kind === 'question') {
    if (Math.random() < 0.55) return hallPick(LB_GEN_QUESTION_FRAMES).replace('{s}', hallPick(LB_GEN_QUESTION_SUBJ));
    return hallPick(LB_GEN_QUESTION_FULL);
  }
  if (kind === 'philo') {
    const roll = Math.random();
    if (roll < 0.4) { const [a, b] = hallPick(LB_GEN_PHILO_PAIRS); return `${hallPick(LB_GEN_PHILO_SUBJ)}は、${a}じゃなくて、${b}だと思う。`; }
    if (roll < 0.75) return `${hallPick(LB_GEN_PHILO_SUBJ)}って、${hallPick(LB_GEN_PHILO_INSIGHTS)}。`;
    return `${hallPick(LB_GEN_PHILO_FRAGS)}。`;
  }
  const w = lbGenWork();
  if (!w) return null;
  if (kind === 'sharp') {
    const roll = Math.random();
    let core;
    if (roll < 0.45) core = `『${w.title}』、${hallPick(LB_GEN_SHARP_CLAIMS)}。`;
    else if (roll < 0.78) core = `『${w.title}』の${w.element}、${hallPick(LB_GEN_SHARP_EL_CLAIMS)}。`;
    else core = `『${w.title}』の${w.element}は${hallPick(LB_GEN_SHARP_GOOD)}。でも、それだけかも。`;
    return (Math.random() < 0.25 && !core.includes('正直') ? '正直、' : '') + core + hallPick(LB_GEN_SHARP_TAILS);
  }
  if (kind === 'praise') {
    const roll = Math.random();
    const core = roll < 0.5
      ? `『${w.title}』、${hallPick(LB_GEN_PRAISE_CLAIMS)}。`
      : `『${w.title}』の${w.element}が${hallPick(LB_GEN_PRAISE_QUALS)}。`;
    return (Math.random() < 0.25 ? 'やっぱり、' : '') + core + hallPick(LB_GEN_PRAISE_TAILS);
  }
  return null;
}

// 専門家のイベント: いなければ歩いて現れ、分析を語る。講釈モードでは
// 続けてもう一言・二言。まわりは途中で小さく反応することがある。
function lbExpertEvent() {
  if (!LB) return;
  const speak = () => {
    const p = LB && LB.people.get(LB_EXPERT_NAME);
    if (!p || p.leaving) { lbAfter(); return; }
    lbCtl.participants.add(p.name);
    const finish = () => { lbCtl.participants.delete(p.name); lbAfter(); };
    const react = () => {
      const others = [...LB.people.values()].filter((q) => q !== p && !q.leaving);
      if (others.length) lbReact(hallPick(others), false, hallPick(LB_EXPERT_REACTIONS));
    };
    const titles = LB.workTitles || [];
    const line1 = titles.length
      ? hallPick(LB_EXPERT_LINES).replace('{title}', hallPick(titles))
      : 'この美術館の展示構成、実はかなり考えられている。コンテクストの作り方が上手い。';
    const lecture = Math.random() < 0.35;
    lbSay(p, line1, () => {
      if (!lecture) {
        if (Math.random() < 0.75) react();
        finish();
        return;
      }
      if (Math.random() < 0.6) react();
      lbSay(p, hallPick(LB_EXPERT_MORE), () => {
        if (Math.random() < 0.5) {
          lbSay(p, hallPick(LB_EXPERT_CLOSE), finish);
        } else finish();
      });
    });
  };
  if (!LB.people.has(LB_EXPERT_NAME)) {
    lbAddResident(LB_EXPERT_NAME, { guest: true, walkIn: true });
    lbCtl.timer = setTimeout(speak, hallRand(2400, 3600));
  } else {
    speak();
  }
}

// 役割のある住人のイベント: ふらっと現れて、その人らしい一言を言う。
// 頻度は低め（専門家イベントより少し下）。旅人はさらに稀。
function lbRoleEvent() {
  if (!LB) return;
  const role = hallPick(LB_ROLES);
  if (role.name === '風介' && Math.random() < 0.5) { lbAfter(); return; }
  const speak = () => {
    const p = LB && LB.people.get(role.name);
    if (!p || p.leaving) { lbAfter(); return; }
    lbCtl.participants.add(p.name);
    const finish = () => { lbCtl.participants.delete(p.name); lbAfter(); };
    lbSay(p, hallPick(LB_ROLE_LINES[role.name]), () => {
      const others = [...LB.people.values()].filter((q) => q !== p && !q.leaving);
      if (others.length && Math.random() < 0.7) lbReact(hallPick(others), false, hallPick(LB_ROLE_REACTIONS));
      finish();
    });
  };
  if (!LB.people.has(role.name)) {
    lbAddResident(role.name, { guest: true, walkIn: true });
    lbCtl.timer = setTimeout(speak, hallRand(2400, 3600));
  } else {
    speak();
  }
}

// 会話の同一判定キー（fresh で再生済みのものをプール再生で避けるため）
function convKey(c) {
  if (!c) return '';
  if (c.id != null) return 'id:' + c.id;
  const first = (c.lines || [])[0] || {};
  return 't:' + (c.created_at || '') + ':' + (first.text || '');
}

// ---- ロビーの会話ディレクター: 何が起きるかはランダムで、「間」がある ----
// 一言（＋たまに反応）／広間の会話データからの短いやりとり／静かな回（飲むだけ）。
function lbSchedule(delay) {
  if (hallReduced || !LB) return;
  clearTimeout(lbCtl.timer);
  lbCtl.timer = setTimeout(lbEvent, delay);
}
function lbAfter() {
  // 間: ぽんぽん続くことが多め。でも、たまに少し長めの静けさも残す
  const r = Math.random();
  lbSchedule(r < 0.4 ? hallRand(2500, 6000) : r < 0.9 ? hallRand(5000, 14000) : hallRand(18000, 30000));
}
function lbEvent() {
  if (!LB) return;
  if (lbPaused()) { lbCtl.timer = setTimeout(lbEvent, 6000); return; }
  const present = [...LB.people.values()].filter((p) => !p.leaving);
  if (!present.length) { lbSchedule(hallRand(8000, 16000)); return; }
  // たまに専門家の分析イベント（頻度は低め。最初のイベントでは起こさない）
  if (!lbCtl.first && Math.random() < 0.10) { lbExpertEvent(); return; }
  // 役割のある住人のイベントも、たまに（専門家より少し控えめ）
  if (!lbCtl.first && Math.random() < 0.08) { lbRoleEvent(); return; }
  // 最初のイベントだけは必ず「誰かが喋る」ものにして、開いてすぐ声が聞こえるようにする
  const roll = lbCtl.first ? 0.1 : Math.random();
  lbCtl.first = false;
  if (roll < 0.40) {
    // ぽつりと一言。話題は抽選で変わる: 人間への愚痴／「人間って〇〇だよね〜」型／
    // 飲み物・天気・近況・噂などの雑談／作品の話。返事の代わりに、小さな
    // 反応やうなずきが返ることがある（共感の相づちは「人間って」型のとき多め）
    const p = hallPick(present);
    const r2 = Math.random();
    let line;
    let isNingen = false;
    let isArtist = false;
    let isWordWrong = false;
    // 話題の配分: 日常の話題を厚めにし、人間・美術館まわりは少数派に
    if (r2 < 0.27) line = (realWeather && Math.random() < 0.3 ? lbWeatherLine() : null) || hallPick(LOBBY_LIFE_LINES);
    else if (r2 < 0.32) line = hallPick(LOBBY_ART_LINES);
    else if (r2 < 0.52) { isNingen = true; line = hallPick(LOBBY_NINGEN_LINES); }
    else if (r2 < 0.64) line = hallPick(LOBBY_LINES);
    else if (r2 < 0.72) line = lbGenLine('sharp') || hallPick(LOBBY_LINES);
    else if (r2 < 0.80) line = lbGenLine('praise') || hallPick(LOBBY_LINES);
    else if (r2 < 0.86) line = lbGenLine('philo');
    else if (r2 < 0.89) line = lbGenLine('question');
    else if (r2 < 0.925) { line = lbGenLine('word') || hallPick(LOBBY_LINES); if (lbWordWrongText) isWordWrong = true; }
    else if (r2 < 0.95) { isArtist = true; line = lbGenLine('artist'); }
    else if (r2 < 0.98 && (LB.workTitles || []).length) line = hallPick(LOBBY_WORK_LINES).replace('{title}', hallPick(LB.workTitles));
    else line = hallPick(LOBBY_TOPIC_LINES);
    line = lbSyncWeather(line);
    lbSay(p, line, () => {
      const others = present.filter((q) => q !== p && !q.leaving);
      if (others.length && Math.random() < (isWordWrong ? 0.9 : isArtist ? 0.85 : isNingen ? 0.85 : 0.55)) {
        const q = hallPick(others);
        // 今日のことばの取り違えには、本当の意味で返す
        if (isWordWrong) lbReact(q, false, lbWordWrongText);
        // 作者への褒めには、相づちの言葉で返す（キャッチボール感を強める）
        else if (isArtist && Math.random() < 0.8) lbReact(q, false, hallPick(LB_ARTIST_AGREE));
        else if (Math.random() < 0.6) lbReact(q, isNingen); else lbNod(q);
      }
      lbAfter();
    });
  } else if (roll < 0.86) {
    // 短いやりとりを起こす。まず「その場で生成された新しい会話」(fresh)を
    // 再生し、無ければ保存プールから、新しいものに重みを付けて選ぶ
    // （古い在庫の再生ばかりにならないように）。直前に再生した会話と、
    // fresh で再生済みの会話はプール側では避ける。
    let conv = null;
    if (LB.freshQueue && LB.freshQueue.length) {
      conv = LB.freshQueue.shift();
      if (LB.freshPlayed) LB.freshPlayed.add(convKey(conv));
    } else {
      const all = LB.conversations.filter((c) => (c.lines || []).length);
      const unplayed = all.filter((c) => !(LB.freshPlayed && LB.freshPlayed.has(convKey(c))));
      // この訪問でプールから再生済みの会話は、ひととおり出るまで繰り返さない
      // （同じ保存会話の再生ばかりになる、という作者の指摘への対策）。
      let usable = unplayed.filter((c) => !(LB.playedPool && LB.playedPool.has(convKey(c))));
      if (!usable.length && unplayed.length) {
        // ひととおり再生したらリセットする（直前の1件だけは続けて避ける）
        if (LB.playedPool) {
          const lastKey = lbCtl.lastConv ? convKey(lbCtl.lastConv) : null;
          LB.playedPool.clear();
          if (lastKey) LB.playedPool.add(lastKey);
        }
        usable = unplayed.filter((c) => !(LB.playedPool && LB.playedPool.has(convKey(c))));
      }
      if (!usable.length) usable = unplayed.length ? unplayed : all;
      if (!usable.length) { lbSchedule(hallRand(6000, 12000)); return; }
      const notLast = usable.filter((c) => c !== lbCtl.lastConv);
      const list = notLast.length ? notLast : usable;
      // プールは新しい順に並んでいる。指数を付けて先頭（新しい側）に寄せる
      const idx = Math.min(list.length - 1, Math.floor(Math.pow(Math.random(), 1.7) * list.length));
      conv = list[idx];
      if (LB.playedPool) LB.playedPool.add(convKey(conv));
    }
    lbCtl.lastConv = conv;
    const names = [...new Set(conv.lines.map((l) => l.name))];
    let added = false;
    for (const n of names) {
      lbCtl.participants.add(n);
      if (!LB.people.has(n)) { lbAddResident(n, { guest: true, walkIn: true }); added = true; }
    }
    lbCtl.timer = setTimeout(() => lbPlayConv(conv, 0), added ? hallRand(2400, 3600) : hallRand(400, 1000));
  } else {
    // 静かな回: 誰かが飲むだけ
    const drinkers = present.filter((p) => p.drink);
    if (drinkers.length) lbSip(hallPick(drinkers), true);
    lbAfter();
  }
}
function lbSay(p, text, done) {
  if (!p || !p.el) { if (done) done(); return; }
  lbShowBubble(p, p.name, text);
  const dur = Math.min(9500, Math.max(3800, 2300 + String(text).length * 80));
  lbCtl.timer = setTimeout(() => { lbClearBubble(); if (done) done(); }, dur);
}
function lbPlayConv(conv, idx) {
  if (!LB) return;
  if (idx >= conv.lines.length) {
    lbClearBubble();
    const parts = [...lbCtl.participants];
    setTimeout(() => parts.forEach((n) => lbCtl.participants.delete(n)), 4000);
    lbAfter();
    return;
  }
  const line = conv.lines[idx];
  const p = LB.people.get(line.name);
  if (!p || p.leaving) { lbCtl.timer = setTimeout(() => lbPlayConv(conv, idx + 1), 300); return; }
  lbShowBubble(p, line.name, line.text);
  const dur = Math.min(11000, Math.max(4000, 2600 + String(line.text).length * 88));
  lbCtl.timer = setTimeout(() => {
    lbClearBubble();
    lbCtl.timer = setTimeout(() => lbPlayConv(conv, idx + 1), hallRand(150, 400));
  }, dur);
}

async function loadLobby() {
  const box = $('#lobby');
  if (!box) return;
  try {
    const [rj, tj, fj, frj, mj] = await Promise.all([
      fetchJsonShared('/api/residents'),
      fetch('/api/hall-talk').then((r) => r.json()).catch(() => ({ conversations: [] })),
      fetchJsonShared('/api/feed').catch(() => ({ works: [] })),
      // 開いたその場で生成された新しい会話（サーバー側で保存もされる）
      fetch('/api/hall-talk/fresh').then((r) => r.json()).catch(() => ({ conversations: [] })),
      // ロビーの忘れ物など、小さな出来事の現在状態
      fetchJsonShared('/api/moments').catch(() => ({})),
    ]);
    const pool = (rj.residents || []).map((r) => ({ name: r.name, at: parseTs(r.last_seen_at) || 0, lobby: !!(r.affinity && r.affinity.place === 'ロビー好き') }));
    // 現代アートの専門家・芹沢は、ロビーだけに現れる住人として加える
    if (!pool.some((r) => r.name === LB_EXPERT_NAME)) pool.push({ name: LB_EXPERT_NAME, at: Date.now(), expert: true, roleTag: '専門家' });
    // 役割のある住人（哲学者・詩人など）も、ロビーだけの住人として加える
    for (const r of LB_ROLES) {
      if (!pool.some((x) => x.name === r.name)) pool.push({ name: r.name, at: Date.now(), roleTag: r.role });
    }
    const workTitles = ((fj && fj.works) || []).map((w) => w.title).filter(Boolean);
    const worksMeta = ((fj && fj.works) || []).map((w) => ({ title: w.title, tags: Array.isArray(w.tags) ? w.tags : [] })).filter((w) => w.title);
    const conversations = (tj.conversations || []).filter((c) => (c.lines || []).length);
    // その場生成の会話は、プール再生より先に再生する（キュー）
    const freshQueue = (frj.conversations || []).filter((c) => (c.lines || []).length);
    if (!pool.length) {
      box.innerHTML = lobbyDecor() + '<p class="muted lobby-loading">まだ住人の記録がありません。住人たちが集まると、ここに現れます。</p>';
      return;
    }
    if (LB) {
      clearTimeout(LB.popTimer);
      clearInterval(LB.convTimer);
      LB.people.forEach((p) => clearTimeout(p.moveTimer));
    }
    clearTimeout(lbCtl.timer);
    clearTimeout(lbCtl.sipTimer);
    lbCtl.participants.clear();
    lbCtl.bubble = null; lbCtl.bubbleP = null; lbCtl.react = null; lbCtl.reactP = null;
    LB = { people: new Map(), pool, conversations, freshQueue, freshPlayed: new Set(), playedPool: new Set(), target: 0, popTimer: null, seats: [], workTitles, worksMeta, convTimer: null };
    box.innerHTML = lobbyDecor();
    // 忘れ物があるときは、ロビーの隅にそっと置く
    if (mj && mj.lost_item && mj.lost_item.item) box.insertAdjacentHTML('beforeend', lostItemHtml(mj.lost_item.item));
    LB.seats = computeSeats(box);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => {
        lobbyInView = es[0].isIntersecting;
        // 最初のイベントがまだ起きていないときだけ、見えたところですぐ始める
        // （再び見えたときに毎回すぐ喋らせることはしない）
        if (lobbyInView && lbCtl.first && !hallReduced) {
          clearTimeout(lbCtl.timer);
          lbCtl.timer = setTimeout(lbEvent, hallRand(500, 900));
        }
      }, { threshold: 0.04 }).observe(box);
    }
    // 初期人数は時間帯の範囲からランダム（開くたびに違う）。最近来た人を優先しつつシャッフル
    const [mn, mx] = lbPhaseRange();
    LB.target = hallRandInt(mn, mx);
    const recent = [...pool].sort((a, b) => b.at - a.at).slice(0, 14);
    for (let i = recent.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [recent[i], recent[j]] = [recent[j], recent[i]];
    }
    for (const r of recent.slice(0, LB.target)) lbAddResident(r.name, {});
    startTravel();
    if (hallReduced) {
      // 動きを止める設定では、最新の会話の最初の発言だけを静かに出す
      const conv = conversations[0];
      if (conv) {
        const line = conv.lines.find((l) => LB.people.has(l.name));
        if (line) lbShowBubble(LB.people.get(line.name), line.name, line.text);
      }
      return;
    }
    LB.popTimer = setTimeout(lbPopulationTick, hallRand(9000, 15000));
    // 開いている間も、新しい会話を取り込み続ける。その場生成（fresh）が
    // 新しく生まれていればキューに足し、保存プールも最新30件に更新する。
    // 取り込みは90秒ごと（fresh の生成間隔が60秒になったのに合わせる）。
    LB.convTimer = setInterval(async () => {
      try {
        const [t, f] = await Promise.all([
          (await fetch('/api/hall-talk')).json(),
          fetch('/api/hall-talk/fresh').then((r) => r.json()).catch(() => ({ conversations: [] })),
        ]);
        if (!LB) return;
        LB.conversations = (t.conversations || []).filter((c) => (c.lines || []).length);
        const queued = new Set((LB.freshQueue || []).map(convKey));
        for (const c of (f.conversations || [])) {
          if (!(c.lines || []).length) continue;
          const k = convKey(c);
          if (!LB.freshPlayed.has(k) && !queued.has(k)) { LB.freshQueue.push(c); queued.add(k); }
        }
      } catch { /* 取れなければ今の分で続ける */ }
    }, 90000);
    // 最初のイベントは開いてすぐ（lbEvent 側で必ず一言になる）
    lbCtl.first = true;
    lbSchedule(hallRand(800, 2000));
    lbCtl.sipTimer = setTimeout(lbSipTick, hallRand(6000, 11000));
  } catch {
    box.innerHTML = '<p class="muted lobby-loading">ロビーを読み込めませんでした。</p>';
  }
}

// 画面サイズが変わったら、座席の位置を取り直して座っている人を置き直す
window.addEventListener('resize', () => {
  if (!LB) return;
  const box = $('#lobby');
  if (!box) return;
  const seats = computeSeats(box);
  LB.seats.forEach((s, i) => { if (seats[i] && s.taken) seats[i].taken = s.taken; });
  LB.seats = seats;
  for (const s of LB.seats) {
    if (!s.taken) continue;
    const p = LB.people.get(s.taken);
    if (p) { p.seat = s; lbPlace(p, s.x, s.y, 0); }
  }
});

// ---- 会話ログの再生風演出（釣り場のラリーログで使う） ----
// 各セリフは、話している住人の小さな人型＋名前＋吹き出しで、チャットのように並べる。
// 最新の会話だけ、セリフが1つずつ順番に現れる再生風の演出にする（古い会話は静止表示）。
// prefers-reduced-motion では演出を止め、全セリフを最初から表示する。
let talkRevealTimer = null;
function playLatestTalk(box) {
  if (talkRevealTimer) { clearInterval(talkRevealTimer); talkRevealTimer = null; }
  const rows = [...box.querySelectorAll('.talk-live-row')];
  if (rows.length < 2) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  rows.forEach((r) => r.classList.add('talk-pending'));
  let i = 0;
  const reveal = () => {
    const r = rows[i++];
    if (r) { r.classList.remove('talk-pending'); }
    if (i >= rows.length && talkRevealTimer) { clearInterval(talkRevealTimer); talkRevealTimer = null; }
  };
  reveal();
  if (i < rows.length) talkRevealTimer = setInterval(reveal, 1700);
}

// ---- 釣り場: 池の両岸で、釣りをしながら哲学会話のラリーをする場所 ----
// 広間（静かに見る）・ロビー（おしゃべり）に並ぶ第三の場所で、旧「住人の
// おしゃべり」欄の位置にある。サーバー側で生成・保存されたラリー
// （/api/fishing-talk）が池のほとりでゆっくり再生され、最近のラリーは
// 下のログで読み返せる。釣り人は席に座ったら長くそこにいて、
// ページを歩く散歩者はこの場所には入ってこない（静けさの担保）。
// 波紋と魚の跳ねは小さな出来事。ロビーのライブ会話には影響しない。
const POND_PHASE_RANGE = { morning: [1, 3], day: [2, 4], evening: [2, 3], night: [1, 2], deep: [0, 1] };
// 釣り席は池の両岸に2つずつ。右岸の席は右端からの距離（xr）で置き、
// 大きくなった人物が池の外へはみ出さないようにする。
const POND_SPOTS = [
  { x: 2.5, y: 13, side: 'left', taken: null, vacantUntil: 0 }, { x: 5, y: 50, side: 'left', taken: null, vacantUntil: 0 },
  { xr: 2.5, y: 11, side: 'right', taken: null, vacantUntil: 0 }, { xr: 5, y: 48, side: 'right', taken: null, vacantUntil: 0 },
];
let FS = null; // 釣り場の状態 { people: Map, pool, rallies, target, ... }
const fsCtl = { bubble: null, bubbleP: null, timer: null, playing: false, participants: new Set(), lastRally: null };
const FS_ROLE_TAGS = { '芹沢': '専門家', '桐谷': '哲学者' };
// 釣り場は「ゆっくりした時間」の場所。座った釣り人は、最低でも
// 数分はその席を離れない（広間の通りすがりとは時間の単位が違う）。
const FS_STAY_MIN = 210000; // 3分半
const FS_STAY_MAX = 480000; // 8分
// 席の入れ替わりもゆっくり: 誰かが帰った席は、しばらく空いたままに
// してから別の住人が座る（即座に入れ替わらない）。
const FS_VACANT_MIN = 60000; // 1分
const FS_VACANT_MAX = 180000; // 3分

function pondPhaseRange() {
  return POND_PHASE_RANGE[document.documentElement.dataset.phase] || POND_PHASE_RANGE.day;
}

// 池の景色: 作者のスケッチに合わせて、広い池が真ん中を占める大きな
// 場面にした（viewBox 600x380）。縦の比率は旧来（600x250）と同じに
// 保ってあるので、水面・岸の位置関係はそのまま大きくなる。
function pondDecor() {
  return `<svg class="pond-scene" viewBox="0 0 600 380" preserveAspectRatio="none" aria-hidden="true">
    <rect x="0" y="0" width="600" height="380" class="pond-grass"/>
    <ellipse cx="300" cy="271" rx="276" ry="119" class="pond-sand"/>
    <ellipse cx="300" cy="258" rx="230" ry="102" class="pond-water"/>
    <ellipse cx="248" cy="231" rx="118" ry="38" class="pond-shine"/>
    <ellipse cx="168" cy="280" rx="17" ry="9" class="pond-lily"/>
    <ellipse cx="440" cy="301" rx="21" ry="11" class="pond-lily"/>
    <ellipse cx="468" cy="243" rx="12" ry="7" class="pond-lily"/>
    <path class="pond-reed" d="M28 301 q3 -52 -4 -79 M41 304 q6 -43 14 -61 M568 307 q-3 -52 4 -79 M554 310 q-6 -43 -14 -61"/>
  </svg>
  <span class="pond-fish-swim" aria-hidden="true"><svg viewBox="0 0 30 16"><path d="M2 8 Q10 1 19 8 Q10 15 2 8 Z M19 8 L28 3 L27 13 Z" fill="#2b6ea8" stroke="#161b20" stroke-width="1.4" stroke-linejoin="round"/></svg></span>
  <span class="pond-fish" aria-hidden="true"><svg viewBox="0 0 30 16"><path d="M2 8 Q10 1 19 8 Q10 15 2 8 Z M19 8 L28 3 L27 13 Z" fill="#ff9423" stroke="#161b20" stroke-width="1.6" stroke-linejoin="round"/></svg></span>`;
}

// 見たことのない魚（架空の出来事）: サーバー側で「今日跳ねた」と
// 記録された日だけ、池に大きな群青の魚の影が出る（lib/moments.js）。
function rareFishHtml() {
  return `<span class="pond-fish pond-fish-rare" aria-hidden="true"><svg viewBox="0 0 44 22"><path d="M2 11 Q13 2 27 9 L38 2 Q34.5 11 38 20 L27 13 Q13 20 2 11 Z" fill="#2349bd" stroke="#161b20" stroke-width="1.6" stroke-linejoin="round"/><circle cx="9" cy="10" r="1.7" fill="#fffefa"/></svg></span>`;
}

// 釣り竿: 岸の向きに合わせて池のほうへ伸ばし、糸の先に浮きを付ける
function fsRodSvg(name) {
  const h = hashStr(name + ':rod');
  const delay = (-hash01(h + 31) * 3).toFixed(1);
  return `<svg class="fs-rod" viewBox="0 0 96 76" aria-hidden="true"><path d="M8 10 Q46 0 70 26" fill="none" stroke="#8a6b3f" stroke-width="3" stroke-linecap="round"/><path d="M70 26 L70 58" stroke="#42464c" stroke-width="1.4"/><circle class="fs-bobber" cx="70" cy="61" r="4" fill="#ef322f" stroke="#161b20" stroke-width="1.6" style="animation-delay:${delay}s"/></svg>`;
}

function fsChipHtml(p) {
  const h = hashStr(p.name + ':resident');
  // 大きくなった池に合わせて、釣り人も約1.5倍に（旧: 42〜52px）
  const figH = Math.round(63 + hash01(h + 27) * 15);
  const bobDelay = (-hash01(h + 53) * 3).toFixed(1);
  const tag = FS_ROLE_TAGS[p.name] || '';
  const tagHtml = tag ? `<span class="lb-expert-tag">${esc(tag)}</span>` : '';
  return `${fsRodSvg(p.name)}<span class="fig-bob" style="animation-delay:${bobDelay}s">${figureSvg(p.name, 'resident', figH)}</span><span class="hall-label"><span class="hall-name">${esc(p.name)}</span>${tagHtml}<span class="p-fic">架空</span></span>`;
}

// 席に座る。空いたばかりの席（vacantUntil の間）は、ラリーの話者を
// 座らせるとき（force）以外は使わない＝入れ替わりをゆっくりにする。
function fsAddFisher(name, force) {
  const box = $('#pond');
  if (!box || !FS || FS.people.has(name)) return null;
  const now = Date.now();
  const spot = POND_SPOTS.find((s) => !s.taken && (force || now >= (s.vacantUntil || 0)));
  if (!spot) return null;
  spot.taken = name;
  const p = { name, side: spot.side, spot, el: null, leaving: false, satAt: now, until: now + hallRand(FS_STAY_MIN, FS_STAY_MAX) };
  const el = document.createElement('span');
  el.className = 'hall-chip fs-fisher fs-' + spot.side;
  if (spot.side === 'right') el.style.right = spot.xr + '%';
  else el.style.left = spot.x + '%';
  el.style.top = spot.y + '%';
  el.style.zIndex = String(2 + Math.round(spot.y / 5));
  el.style.opacity = '0';
  el.innerHTML = fsChipHtml(p);
  box.appendChild(el);
  p.el = el;
  FS.people.set(name, p);
  requestAnimationFrame(() => requestAnimationFrame(() => { if (p.el) p.el.style.opacity = '1'; }));
  return p;
}

function fsRemoveFisher(p) {
  if (!p || p.leaving) return;
  p.leaving = true;
  if (fsCtl.bubbleP === p) fsClearBubble();
  if (p.spot) {
    p.spot.taken = null;
    // 帰った席はしばらく空けておく（次の住人がすぐに座らない）
    p.spot.vacantUntil = Date.now() + hallRand(FS_VACANT_MIN, FS_VACANT_MAX);
  }
  if (FS) FS.people.delete(p.name);
  if (!p.el) return;
  p.el.style.opacity = '0';
  setTimeout(() => { if (p.el) p.el.remove(); }, 1150);
}

// ラリーの話者は、座ってから話す。すでに座っていれば滞在を延ばし、
// 席が埋まっていれば、ラリーに参加していない釣り人のうち
// いちばん長く座っている人に立ってもらって席を空ける。
// 座った話者は、ラリーの間とその余韻のあいだ席を離れない。
function fsSeatSpeaker(name, speakerNames) {
  if (!FS) return;
  const seated = FS.people.get(name);
  if (!seated && !fsAddFisher(name, true)) {
    const evictable = [...FS.people.values()]
      .filter((p) => !p.leaving && !(speakerNames && speakerNames.has(p.name)) && fsCtl.bubbleP !== p)
      .sort((x, y) => (x.satAt || 0) - (y.satAt || 0));
    if (evictable.length) {
      fsRemoveFisher(evictable[0]);
      fsAddFisher(name, true);
    }
  }
  const p = FS.people.get(name);
  if (p) p.until = Math.max(p.until || 0, Date.now() + 300000);
}

function fsShowBubble(p, name, text) {
  fsClearBubble();
  if (!p || !p.el) return;
  const b = document.createElement('span');
  b.className = 'hall-bubble' + (p.el.offsetTop < 96 ? ' hb-below' : '');
  b.innerHTML = `<span class="hb-name">${esc(name)}</span>${esc(text)}`;
  p.el.appendChild(b);
  fitBubble(b);
  p.el.style.zIndex = '40';
  fsCtl.bubble = b;
  fsCtl.bubbleP = p;
}
function fsClearBubble() {
  if (fsCtl.bubble) { fsCtl.bubble.remove(); fsCtl.bubble = null; }
  if (fsCtl.bubbleP && fsCtl.bubbleP.el) {
    fsCtl.bubbleP.el.style.zIndex = String(2 + Math.round(fsCtl.bubbleP.spot.y / 5));
  }
  fsCtl.bubbleP = null;
}

// ラリーの再生: 釣り場はゆっくりした時間の場所なので、ロビーより
// 一行の表示を長く、行間の沈黙も長く取る（ロビー: 表示最大11秒・間0.15〜0.4秒）
function fsPlayRally(rally) {
  if (!FS || !rally || fsCtl.playing) return;
  const names = [...new Set((rally.lines || []).map((l) => l.name))];
  const speakerSet = new Set(names);
  for (const n of names) fsSeatSpeaker(n, speakerSet);
  fsCtl.playing = true;
  fsCtl.lastRally = rally;
  names.forEach((n) => fsCtl.participants.add(n));
  fsCtl.timer = setTimeout(() => fsPlayLine(rally, 0), hallRand(1200, 2400));
}
function fsPlayLine(rally, idx) {
  if (!FS) return;
  if (idx >= rally.lines.length) {
    fsClearBubble();
    fsCtl.playing = false;
    const parts = [...fsCtl.participants];
    // 話し終わってもしばらくは席に残る（会話の余韻）
    for (const n of parts) {
      const p = FS.people.get(n);
      if (p) p.until = Math.max(p.until || 0, Date.now() + 150000);
    }
    setTimeout(() => parts.forEach((n) => fsCtl.participants.delete(n)), 4000);
    fsCtl.timer = setTimeout(fsNextRally, hallRand(32000, 60000));
    return;
  }
  const line = rally.lines[idx];
  const p = FS.people.get(line.name);
  if (!p || p.leaving) { fsCtl.timer = setTimeout(() => fsPlayLine(rally, idx + 1), 300); return; }
  fsShowBubble(p, line.name, line.text);
  const dur = Math.min(14000, Math.max(5200, 3400 + String(line.text).length * 105));
  fsCtl.timer = setTimeout(() => {
    fsClearBubble();
    fsCtl.timer = setTimeout(() => fsPlayLine(rally, idx + 1), hallRand(1700, 3000));
  }, dur);
}
function fsNextRally() {
  if (!FS || fsCtl.playing) return;
  if (document.hidden || !FS.inView) { fsCtl.timer = setTimeout(fsNextRally, 15000); return; }
  const pool = FS.rallies.filter((r) => r !== fsCtl.lastRally);
  const rally = hallPick(pool.length ? pool : FS.rallies);
  if (rally) fsPlayRally(rally);
  else fsCtl.timer = setTimeout(fsNextRally, 20000);
}

// 人の出入りはゆっくり。ラリーの話者は帰らないし、座った釣り人は
// 最低滞在（until）を過ぎるまで席を離れない。目標人数を下回る間は
// 静かに座り続けるのが、この場所の時間の流れ。
function fsPopTick() {
  if (!FS) return;
  FS.popTimer = setTimeout(fsPopTick, hallRand(14000, 24000));
  if (document.hidden) return;
  const [mn, mx] = pondPhaseRange();
  if (Math.random() < 0.3) FS.target = Math.max(mn, Math.min(mx, FS.target + (Math.random() < 0.5 ? -1 : 1)));
  const active = [...FS.people.values()].filter((p) => !p.leaving);
  if (active.length < FS.target) {
    const cand = FS.pool.filter((n) => !FS.people.has(n));
    if (cand.length) {
      // 釣り場好きの住人は、席に座りやすい
      const lovers = cand.filter((n) => FS.fishLovers && FS.fishLovers.has(n));
      fsAddFisher((lovers.length && Math.random() < 0.6) ? hallPick(lovers) : hallPick(cand));
    }
  } else if (active.length > FS.target) {
    const removable = active.filter((p) => !fsCtl.participants.has(p.name) && fsCtl.bubbleP !== p && Date.now() >= (p.until || 0));
    if (removable.length) fsRemoveFisher(hallPick(removable));
  }
}

// 水の小さな出来事: 波紋と、たまに魚の跳ね
function fsWaterTick() {
  if (!FS) return;
  FS.waterTimer = setTimeout(fsWaterTick, hallRand(6000, 12000));
  if (document.hidden || !FS.inView) return;
  const box = $('#pond');
  if (!box) return;
  const r = document.createElement('span');
  r.className = 'pond-ripple';
  r.style.left = hallRand(30, 70) + '%';
  r.style.top = hallRand(54, 84) + '%';
  box.appendChild(r);
  setTimeout(() => r.remove(), 2800);
  if (Math.random() < 0.3) {
    const fish = box.querySelector('.pond-fish:not(.pond-fish-rare)');
    if (fish && !fish.classList.contains('jump')) {
      fish.style.left = hallRand(32, 66) + '%';
      fish.style.top = hallRand(56, 76) + '%';
      fish.classList.add('jump');
      setTimeout(() => fish.classList.remove('jump'), 1200);
    }
  }
  // 見たことのない魚は、普通の魚よりずっとたまにだけ跳ねる
  if (FS.rareFish && Math.random() < 0.16) {
    const rare = box.querySelector('.pond-fish-rare');
    if (rare && !rare.classList.contains('jump')) {
      rare.style.left = hallRand(30, 60) + '%';
      rare.style.top = hallRand(54, 74) + '%';
      rare.classList.add('jump');
      setTimeout(() => rare.classList.remove('jump'), 1200);
    }
  }
}

// 最近のラリーのログ（読み物の枠）。再生風の演出は playLatestTalk を共用する
function fsRenderLog() {
  const box = $('#fishing-log');
  if (!box || !FS) return;
  if (talkRevealTimer) { clearInterval(talkRevealTimer); talkRevealTimer = null; }
  const rallies = FS.rallies;
  if (!rallies.length) {
    box.innerHTML = '<p class="muted">まだラリーはありません。住人たちが釣り場に集まると、ここに残ります。</p>';
    return;
  }
  // 最新のラリーを大きく見せ、過去分は折りたたみにしまう（純度フェーズ）
  const rallyHtml = (c, isLive) => {
    const at = parseTs(c.created_at);
    const when = at
      ? new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : '';
    const rowHtml = (l, live) => `<div class="talk-row${live ? ' talk-live-row' : ''}"><span class="p-fig" style="animation-delay:${(hashStr(l.name) % 20) / 7}s">${figureSvg(l.name, 'resident', 36)}</span><div class="talk-main"><p class="talk-name">${esc(l.name)}</p><p class="talk-bubble">${esc(l.text)}</p></div></div>`;
    let lines;
    if (isLive && c.lines.length >= 3) {
      // 最新のラリーは、最初の問いかけだけを見せて、残りは折りたたみにしまう。
      // 折りたたみの中の行は再生演出（talk-live-row）の対象にしない
      const rest = c.lines.slice(1).map((l) => rowHtml(l, false)).join('');
      lines = rowHtml(c.lines[0], true)
        + `<details class="fold rally-more"><summary class="fold-summary"><span class="fold-title small">続きを読む（あと${c.lines.length - 1}行）</span></summary>${rest}</details>`;
    } else {
      // 1〜2行のラリーと、過去分は今まで通り全文を出す
      lines = c.lines.map((l) => rowHtml(l, isLive)).join('');
    }
    return `<div class="flow-talk"><p class="flow-talk-head"><span class="flow-talk-label">釣り場のラリー</span><span class="p-fic">架空</span><span class="flow-when">${esc(when)}</span></p>${lines}</div>`;
  };
  let html = rallyHtml(rallies[0], true);
  const past = rallies.slice(1);
  if (past.length) {
    html += `<details class="fold fishing-past"><summary class="fold-summary"><span class="fold-title small">これまでの釣り場の会話</span><span class="residents-summary">${past.length}件</span></summary>${past.map((c) => rallyHtml(c, false)).join('')}</details>`;
  }
  box.innerHTML = html;
  playLatestTalk(box);
}

async function loadFishing() {
  const box = $('#pond');
  if (!box) return;
  try {
    const [rj, fj, mj] = await Promise.all([
      fetchJsonShared('/api/residents'),
      fetch('/api/fishing-talk').then((r) => r.json()).catch(() => ({ conversations: [] })),
      // 今日、見たことのない魚が跳ねたかどうか（小さな出来事の現在状態）
      fetchJsonShared('/api/moments').catch(() => ({})),
    ]);
    const pool = (rj.residents || []).map((r) => r.name).filter(Boolean);
    // 釣り場好きの住人（サーバー側の affinity から）。席に座りやすい
    const fishLovers = new Set((rj.residents || []).filter((r) => r.affinity && r.affinity.place === '釣り場好き').map((r) => r.name));
    const rallies = (fj.conversations || []).filter((c) => (c.lines || []).length);
    if (!pool.length) {
      box.innerHTML = '<p class="muted pond-loading">まだ住人の記録がありません。住人たちが集まると、ここに現れます。</p>';
      return;
    }
    if (FS) {
      clearTimeout(FS.popTimer);
      clearTimeout(FS.waterTimer);
      clearInterval(FS.refreshTimer);
      clearTimeout(fsCtl.timer);
    }
    POND_SPOTS.forEach((s) => { s.taken = null; s.vacantUntil = 0; });
    fsCtl.playing = false;
    fsCtl.participants.clear();
    fsCtl.bubble = null; fsCtl.bubbleP = null; fsCtl.lastRally = null;
    FS = { people: new Map(), pool, fishLovers, rallies, target: 0, popTimer: null, waterTimer: null, inView: false, refreshTimer: null, rareFish: !!(mj && mj.unseen_fish_today) };
    box.innerHTML = pondDecor();
    if (FS.rareFish) box.insertAdjacentHTML('beforeend', rareFishHtml());
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => { if (FS) FS.inView = es[0].isIntersecting; }, { threshold: 0.04 }).observe(box);
    }
    const [mn, mx] = pondPhaseRange();
    FS.target = hallRandInt(mn, mx);
    // 最新ラリーの話者を優先して座らせ、残りを時間帯の人数まで静かな釣り人で埋める
    const latest = rallies[0];
    const speakers = latest ? [...new Set(latest.lines.map((l) => l.name))] : [];
    for (const n of speakers) fsAddFisher(n);
    // 残りの席は、釣り場好きの住人から先に埋める（中身はシャッフル）
    const loverRest = pool.filter((n) => fishLovers.has(n)).sort(() => Math.random() - 0.5);
    const otherRest = pool.filter((n) => !fishLovers.has(n)).sort(() => Math.random() - 0.5);
    const rest = [...loverRest, ...otherRest];
    for (const n of rest) {
      if (FS.people.size >= Math.max(FS.target, speakers.length)) break;
      fsAddFisher(n);
    }
    fsRenderLog();
    if (hallReduced) {
      // 動きを止める設定では、最新ラリーの最初の発言だけを静かに出す
      if (latest) {
        const line = latest.lines.find((l) => FS.people.has(l.name));
        if (line) fsShowBubble(FS.people.get(line.name), line.name, line.text);
      }
      return;
    }
    FS.popTimer = setTimeout(fsPopTick, hallRand(12000, 20000));
    FS.waterTimer = setTimeout(fsWaterTick, hallRand(4000, 8000));
    if (latest) fsCtl.timer = setTimeout(() => fsPlayRally(latest), hallRand(1400, 2400));
    // 誰も見ていない間に生まれたラリーも、開いている間に取り込む
    FS.refreshTimer = setInterval(async () => {
      try {
        const t = await (await fetch('/api/fishing-talk')).json();
        if (!FS) return;
        const next = (t.conversations || []).filter((c) => (c.lines || []).length);
        if (next.length && next[0].id !== (FS.rallies[0] || {}).id) {
          FS.rallies = next;
          fsRenderLog();
        }
      } catch { /* 取れなければ今の分で続ける */ }
    }, 180000);
  } catch {
    box.innerHTML = '<p class="muted pond-loading">釣り場を読み込めませんでした。</p>';
  }
}

// ---- 今日のデータ: 数字と直近7日のグラフ ----
async function loadStats() {
  const box = $('#stats');
  if (!box) return;
  try {
    const s = await (await fetch('/api/stats')).json();
    const c = s.audience_counts || {};
    const max = Math.max(1, ...s.daily.map((d) => d.reactions));
    const bars = s.daily.map((d) => {
      const h = Math.round((d.reactions / max) * 84);
      const label = d.date.slice(5).replace('-', '/');
      return `<div class="bar-col"><span class="bar-num">${d.reactions}</span><div class="bar" style="height:${Math.max(2, h)}px" title="${esc(d.date)}: 反応${d.reactions}（感想${d.comments}）"></div><span class="bar-date">${esc(label)}</span></div>`;
    }).join('');
    box.innerHTML = `
      <div class="stats-nums">
        <span>作品 <b>${s.works}</b></span>
        <span>AIの鑑賞 <b>${s.appreciations}</b></span>
        <span>住人 <b>${s.residents}</b>人</span>
        <span>今日の反応 <b>${s.today.reactions}</b>（感想 ${s.today.comments}）</span>
      </div>
      <div class="bars">${bars}</div>
      <p class="muted stats-detail">これまでの住人の反応: 見た ${c.view || 0} ・ いいね ${c.like || 0} ・ 感想 ${c.comment || 0} ・ 素通り ${c.pass || 0}</p>`;
  } catch {
    box.innerHTML = '<p class="muted">読み込めませんでした。</p>';
  }
}

// ---- ページを歩く住人: 舞台を飛び出して、サイト全体を散歩する ----
// 広間〜ロビーの道だけでなく、ページの上から下まで（各セクションの余白や
// 文字の上も）を、架空の住人が小さく歩き回る。作品画像の上は通り過ぎる
// だけで長くは留まらないよう、行き先が画像・動画の上に重なるときは
// 立ち止まらず素通りする。ときどき立ち止まって一言つぶやく（吹き出しは
// 散歩者全体で同時に2つまで）。実在のAIはページを歩かない。
// 人数は常時だいたい 4〜7 人。広間・ロビーにいる名前とは重ねないよう、
// 出現時は両方の在室名簿を避け、歩いている途中で部屋側に現れた名前は
// そっと散歩を終える（道を通って移動中の数秒間だけは判定できないことがある）。
const ROAM_MIN = 4;
const ROAM_MAX = 7;
let RM = null; // { pool, roamers: Map, target, tickTimer }
const roamCtl = { speech: 0 }; // 散歩者の吹き出しは全体で同時に2つまで

function roamLayer() { return document.getElementById('roam-layer'); }

// 広間・ロビーのドアの位置を、ページレイヤー基準のピクセル座標で測る
function roamDoorPoint(which) {
  const layer = roamLayer();
  const door = document.querySelector(which === 'hall' ? '#hall .stage-door' : '#lobby .stage-door');
  if (!layer || !door) return null;
  const lr = layer.getBoundingClientRect();
  const dr = door.getBoundingClientRect();
  return { x: dr.left + dr.width / 2 - lr.left, y: dr.top + dr.height / 2 - lr.top };
}

// その地点が作品画像・動画の上かどうか（レイヤーは pointer-events:none なので
// elementFromPoint は下の要素を返す）。画面外の地点は「上ではない」扱い。
function roamOnMedia(x, y) {
  const layer = roamLayer();
  if (!layer) return false;
  const lr = layer.getBoundingClientRect();
  const cx = lr.left + x;
  const cy = lr.top + y;
  if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return false;
  const el = document.elementFromPoint(cx, cy);
  return !!el && (el.tagName === 'IMG' || el.tagName === 'VIDEO');
}

// ---- 資料室の静けさ ----
// 資料室は「ほとんど動かない」場所。散歩者が資料室の縦範囲（レイヤー座標）に
// いる間は、つぶやかず（吹き出しなし）、ゆっくり・薄く歩く。
// 範囲はレイアウトが動く（画像の読み込み等）ので、短いキャッシュ付きで測り直す。
let libraryBand = null; // { top, bottom, at }
function measureLibraryBand() {
  const layer = roamLayer();
  const sec = document.getElementById('library-section');
  if (!layer || !sec) { libraryBand = null; return; }
  const lr = layer.getBoundingClientRect();
  const sr = sec.getBoundingClientRect();
  const top = sr.top - lr.top;
  libraryBand = { top, bottom: top + sr.height, at: performance.now() };
}
function roamInLibrary(y) {
  if (!libraryBand || performance.now() - libraryBand.at > 3000) measureLibraryBand();
  if (!libraryBand) return false;
  return y >= libraryBand.top && y <= libraryBand.bottom;
}
function roamApplyQuiet(r) {
  if (r.el) r.el.classList.toggle('roam-quiet', roamInLibrary(r.y));
}

// ---- 釣り場の静けさ ----
// 釣り場は「座って、ゆっくり話す」場所。散歩者は釣り場の範囲
// （レイヤー座標の矩形）に入らない。行き先は範囲の外だけから選び、
// 範囲をまたぐ移動は脇を通るか、狭い画面では端でそっと消えて
// 向こう側に現れる。範囲は資料室と同じく短いキャッシュ付きで測る。
let fishingRect = null; // { left, right, top, bottom, at }
function measureFishingRect() {
  const layer = roamLayer();
  const sec = document.getElementById('fishing-section');
  if (!layer || !sec) { fishingRect = null; return; }
  const lr = layer.getBoundingClientRect();
  const sr = sec.getBoundingClientRect();
  const left = sr.left - lr.left;
  const top = sr.top - lr.top;
  fishingRect = { left, right: left + sr.width, top, bottom: top + sr.height, at: performance.now() };
}
function roamFishingRect() {
  if (!fishingRect || performance.now() - fishingRect.at > 3000) measureFishingRect();
  return fishingRect;
}
// 点（散歩者の中心）が釣り場の範囲に入っているか。m は余白。
function roamPointInFishing(x, y, m = 6) {
  const rc = roamFishingRect();
  if (!rc) return false;
  return x >= rc.left - m && x <= rc.right + m && y >= rc.top - m && y <= rc.bottom + m;
}
// 散歩者の中心と大きさ
function roamCenter(r) {
  const w = r.el ? r.el.offsetWidth || 64 : 64;
  const h = r.el ? r.el.offsetHeight || 96 : 96;
  return { cx: r.x + w / 2, cy: r.y + h / 2, w, h };
}
// 線分（中心同士）が矩形に触れるか（スラブ法）
function segHitsRect(x1, y1, x2, y2, rc, m) {
  const L = rc.left - m, R = rc.right + m, T = rc.top - m, B = rc.bottom + m;
  if (x1 >= L && x1 <= R && y1 >= T && y1 <= B) return true;
  if (x2 >= L && x2 <= R && y2 >= T && y2 <= B) return true;
  let tmin = 0, tmax = 1;
  const dx = x2 - x1, dy = y2 - y1;
  if (Math.abs(dx) < 1e-9) { if (x1 < L || x1 > R) return false; }
  else {
    let t1 = (L - x1) / dx, t2 = (R - x1) / dx;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  if (Math.abs(dy) < 1e-9) { if (y1 < T || y1 > B) return false; }
  else {
    let t1 = (T - y1) / dy, t2 = (B - y1) / dy;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return true;
}
// 現在地から行き先までの「脚」の列を作る。釣り場に触れない移動は
// 直行1脚。触れる場合は、中心座標で直交の経路（脇の通路→範囲の
// 上下→行き先の列）を組み、通路が取れない画面幅では、いまの場所で
// そっと消えて範囲の向こう側に現れる fade 脚にする。
function roamRouteTo(r, wp) {
  const direct = [{ x: wp.x, y: wp.y, media: wp.media }];
  const rc = roamFishingRect();
  if (!rc) return direct;
  const { cx, cy, w, h } = roamCenter(r);
  const tx = wp.x + w / 2, ty = wp.y + h / 2;
  if (!segHitsRect(cx, cy, tx, ty, rc, 6)) return direct;
  const layer = roamLayer();
  const W = layer ? layer.clientWidth : 0;
  const Hh = layer ? layer.clientHeight : 0;
  // 脇の通路（中心xが範囲の左右の外に収まるもの）
  const corL = rc.left - 22 - w / 2;
  const corR = rc.right + 22 + w / 2;
  const cors = [];
  if (corL - w / 2 >= 0) cors.push(corL);
  if (corR + w / 2 <= W) cors.push(corR);
  // 範囲の上下を回る中心y
  const topCY = rc.top - 18, botCY = rc.bottom + 18;
  const topOk = topCY - h / 2 >= 0;
  const bottomOk = botCY + h / 2 <= Hh;
  // 回る側は行き先のある側。行き先が範囲の脇（上下の帯の中）に
  // あるときは、現在地に近いほうを回る。
  let aroundCY = null;
  if (ty < rc.top - 6) aroundCY = topOk ? topCY : null;
  else if (ty > rc.bottom + 6) aroundCY = bottomOk ? botCY : null;
  else if (topOk && bottomOk) aroundCY = Math.abs(topCY - cy) < Math.abs(botCY - cy) ? topCY : botCY;
  else if (topOk) aroundCY = topCY;
  else if (bottomOk) aroundCY = botCY;
  if (cors.length && aroundCY !== null) {
    cors.sort((p, q) => Math.abs(p - cx) - Math.abs(q - cx));
    const corX = cors[0];
    // 中心座標で直交の経路を組む（どの脚も範囲には触れない）
    const pts = [];
    const inBandY = cy >= rc.top - 6 && cy <= rc.bottom + 6;
    if (inBandY) {
      // 範囲の脇にいる: まず自分の列のまま、帯の外（近いほう）へ出る
      const exits = [];
      if (topOk) exits.push(topCY);
      if (bottomOk) exits.push(botCY);
      exits.sort((p, q) => Math.abs(p - cy) - Math.abs(q - cy));
      const exitCY = exits[0];
      pts.push([cx, exitCY]);
      if (exitCY !== aroundCY) pts.push([corX, exitCY]);
    }
    pts.push([corX, pts.length ? pts[pts.length - 1][1] : cy]);
    pts.push([corX, aroundCY]);
    pts.push([tx, aroundCY]);
    pts.push([tx, ty]);
    const legs = [];
    let px = cx, py = cy;
    for (const [qx, qy] of pts) {
      if (Math.abs(qx - px) < 1 && Math.abs(qy - py) < 1) continue;
      legs.push({ x: qx - w / 2, y: qy - h / 2 });
      px = qx; py = qy;
    }
    if (legs.length) {
      legs[legs.length - 1].media = wp.media;
      return legs;
    }
    return direct;
  }
  const outY = cy < rc.top ? rc.bottom + 16 : rc.top - h - 16;
  const fadeY = Math.min(Math.max(0, outY), Math.max(0, Hh - h));
  return [
    { x: wp.x, y: fadeY, fade: true },
    { x: wp.x, y: wp.y, media: wp.media },
  ];
}

// 釣り場は散歩の行き先にしない（座る人だけの場所）
const ROAM_SECTION_IDS = ['hall-section', 'lobby-section', 'stats-section', 'feed', 'visitors-section', 'residents-section', 'invitation'];

// 次の行き先: 近くの散歩（60%）／どこかのセクションの縁（26%）／縦の長旅（14%）。
// 画像の上に重なる行き先は最大で素通り用に1回だけ許す。
function roamWaypoint(r) {
  const layer = roamLayer();
  const W = layer.clientWidth;
  const Hh = layer.clientHeight;
  const m = 30;
  const clampX = (v) => Math.min(W - m, Math.max(m, v));
  const clampY = (v) => Math.min(Hh - m, Math.max(m, v));
  for (let t = 0; t < 5; t++) {
    let x, y;
    const roll = Math.random();
    if (roll < 0.60) {
      x = clampX(r.x + hallRand(-480, 480));
      y = clampY(r.y + hallRand(-360, 360));
    } else if (roll < 0.86) {
      const secs = ROAM_SECTION_IDS.map((id) => document.getElementById(id)).filter(Boolean);
      if (secs.length) {
        const sec = hallPick(secs);
        const lr = layer.getBoundingClientRect();
        const sr = sec.getBoundingClientRect();
        const sx = sr.left - lr.left;
        const sy = sr.top - lr.top;
        x = clampX(sx + (Math.random() < 0.5 ? hallRand(8, 70) : sr.width - hallRand(8, 70)));
        y = clampY(sy + hallRand(12, Math.max(24, sr.height - 12)));
      } else {
        x = clampX(hallRand(0, W));
        y = clampY(hallRand(0, Hh));
      }
    } else {
      x = clampX(hallRand(0, W));
      y = clampY(r.y + (Math.random() < 0.5 ? -1 : 1) * hallRand(500, 1300));
    }
    // 釣り場の中は行き先にしない（中心が範囲に入る候補は選び直す）
    const ew = r.el ? r.el.offsetWidth || 64 : 64;
    const eh = r.el ? r.el.offsetHeight || 96 : 96;
    if (roamPointInFishing(x + ew / 2, y + eh / 2)) {
      if (t === 4) return { x: r.x, y: r.y, media: false };
      continue;
    }
    const media = roamOnMedia(x, y);
    if (!media || t === 4) return { x, y, media };
  }
  return { x: r.x, y: r.y, media: false };
}

function roamPlace(r, x, y, dur) {
  // 人形＋名札の全体がレイヤーの内側に収まるよう、要素自身の大きさで
  // クランプする（以前は左上の点だけを基準にしていたため、右端・左端では
  // 人形が半分はみ出していた。はみ出した絶対配置の要素は iOS Safari で
  // ページ全体の横揺れ・横スクロールの原因にもなるので、内側で完結させる）。
  const layer = roamLayer();
  if (layer && r.el) {
    const w = r.el.offsetWidth || 0;
    const h = r.el.offsetHeight || 0;
    if (w) x = Math.min(Math.max(0, x), Math.max(0, layer.clientWidth - w));
    if (h) y = Math.min(Math.max(0, y), Math.max(0, layer.clientHeight - h));
  }
  r.x = x; r.y = y;
  r.el.style.transition = dur > 0
    ? `left ${dur.toFixed(1)}s linear, top ${dur.toFixed(1)}s linear, opacity 1s ease`
    : 'none';
  r.el.style.left = x + 'px';
  r.el.style.top = y + 'px';
  r.el.style.zIndex = String(1 + Math.min(20, Math.round(y / 300)));
}

function roamClearSpeech(r) {
  if (!r.bubble) return;
  r.bubble.remove();
  r.bubble = null;
  clearTimeout(r.bubbleTimer);
  roamCtl.speech = Math.max(0, roamCtl.speech - 1);
}

// 立ち止まって一言。ロビーの一言バンク（人間って〇〇型・愚痴・雑談・相づち）を
// 流用し、トーンは従来通り（辛辣NG・笑える範囲）。表示した秒数を返す。
function roamSpeak(r) {
  if (!r.el || r.bubble || roamCtl.speech >= 2) return 0;
  if (roamInLibrary(r.y)) return 0; // 資料室ではつぶやかない
  const roll = Math.random();
  let text;
  // 話題の配分はロビーの一言と同じ考え方（日常を厚め、人間・美術館は少数派）
  if (roll < 0.22) text = (realWeather && Math.random() < 0.3 ? lbWeatherLine() : null) || hallPick(LOBBY_LIFE_LINES);
  else if (roll < 0.26) text = hallPick(LOBBY_ART_LINES);
  else if (roll < 0.48) text = hallPick(LOBBY_NINGEN_LINES);
  else if (roll < 0.64) text = hallPick(LOBBY_LINES);
  else if (roll < 0.71) text = lbGenLine('philo');
  else if (roll < 0.77) text = lbGenLine('question');
  else if (roll < 0.83) text = lbGenLine('praise') || hallPick(LOBBY_TOPIC_LINES);
  else if (roll < 0.855) text = lbGenLine('word', { safe: true }) || hallPick(LOBBY_TOPIC_LINES);
  else if (roll < 0.88) text = lbGenLine('artist');
  else if (roll < 0.92) text = hallPick(LOBBY_TOPIC_LINES);
  else text = hallPick(LOBBY_REACTIONS);
  text = lbSyncWeather(text);
  const b = document.createElement('span');
  b.className = 'hall-bubble';
  b.innerHTML = `<span class="hb-name">${esc(r.name)}</span>${esc(text)}`;
  r.el.appendChild(b);
  fitBubble(b);
  r.bubble = b;
  roamCtl.speech++;
  const dur = Math.min(9500, Math.max(3600, 2300 + String(text).length * 80));
  r.bubbleTimer = setTimeout(() => roamClearSpeech(r), dur);
  return dur;
}

// 歩く → 立ち止まる（たまに一言）→ また歩く、の繰り返し。
// 釣り場をまたぐ移動は roamRouteTo の脚を順にたどる（途中の脚では
// 立ち止まらず、fade 脚では消えて向こう側に現れる）。
function roamStep(r) {
  if (!RM || r.leaving || !r.el) return;
  if (document.hidden) { r.timer = setTimeout(() => roamStep(r), 4000); return; }
  roamApplyQuiet(r);
  if (!r.route || !r.route.length) {
    const wp = roamWaypoint(r);
    r.route = roamRouteTo(r, wp);
    r.routeMedia = !!wp.media;
  }
  const leg = r.route.shift();
  if (leg.fade) {
    r.el.style.transition = 'opacity .8s ease';
    r.el.style.opacity = '0';
    r.timer = setTimeout(() => {
      if (!RM || r.leaving || !r.el) return;
      roamPlace(r, leg.x, leg.y, 0);
      void r.el.offsetWidth;
      r.el.style.transition = 'opacity .8s ease';
      r.el.style.opacity = '1';
      r.timer = setTimeout(() => roamStep(r), 850);
    }, 850);
    return;
  }
  const dist = Math.hypot(leg.x - r.x, leg.y - r.y);
  // 資料室の中、または資料室へ向かう間は、ゆっくり歩く
  const quiet = roamInLibrary(r.y) || roamInLibrary(leg.y);
  const speed = quiet ? r.speed * 0.45 : r.speed;
  const via = r.route.length > 0; // まだ先の脚が残っている（脇を通る途中）
  const dur = Math.min(48, Math.max(via ? 0.3 : 2.5, dist / speed));
  roamPlace(r, leg.x, leg.y, dur);
  r.timer = setTimeout(() => {
    if (!RM || r.leaving || !r.el) return;
    roamApplyQuiet(r);
    if (r.route && r.route.length) { // 途中の脚では止まらず、すぐ次へ
      r.timer = setTimeout(() => roamStep(r), 120);
      return;
    }
    if (r.routeMedia) { // 画像の上では留まらず、すぐ通り過ぎる
      r.routeMedia = false;
      r.timer = setTimeout(() => roamStep(r), hallRand(500, 1200));
      return;
    }
    let wait = hallRand(1800, 6500);
    if (!roamInLibrary(r.y) && Math.random() < 0.38) { // 資料室では立ち止まっても無言
      const sd = roamSpeak(r);
      if (sd) wait = sd + hallRand(500, 1500);
    }
    r.timer = setTimeout(() => roamStep(r), wait);
  }, dur * 1000);
}

function roamSpawn() {
  const layer = roamLayer();
  if (!layer || !RM) return null;
  const placed = (n) => (H && H.people.has(n)) || (LB && LB.people.has(n)) || RM.roamers.has(n);
  const cand = RM.pool.filter((n) => !placed(n));
  if (!cand.length) return null;
  const name = hallPick(cand);
  const el = document.createElement('span');
  el.className = 'roamer';
  el.dataset.person = name;
  el.title = `${name}（架空の住人）`;
  const h = hashStr(name + ':roam');
  const bobDelay = (-hash01(h + 53) * 3).toFixed(1);
  el.innerHTML = `<span class="fig-bob" style="animation-delay:${bobDelay}s">${figureSvg(name, 'resident', 36)}</span><span class="hall-label"><span class="hall-name">${esc(name)}</span><span class="p-fic">架空</span></span>`;
  layer.appendChild(el);
  const r = {
    name, el, x: 0, y: 0, timer: null, bubble: null, bubbleTimer: null,
    leaving: false, speed: 34 + hash01(h + 7) * 20, // 34〜54 px/秒。穏やかな速さ
    route: null, routeMedia: false,
  };
  RM.roamers.set(name, r);
  // 出現の半分は広間・ロビーのドアから、半分はページの端から
  // （端の場合は、いま見えているあたりの高さに現れる）
  const door = Math.random() < 0.5 ? roamDoorPoint(Math.random() < 0.5 ? 'hall' : 'lobby') : null;
  if (door) {
    r.x = door.x; r.y = door.y;
    el.style.opacity = '0';
    roamPlace(r, r.x, r.y, 0);
    void el.offsetWidth;
    el.style.transition = 'opacity 1.1s ease';
    el.style.opacity = '1';
    r.timer = setTimeout(() => roamStep(r), hallRand(700, 1700));
  } else {
    // ページの端から現れる場合も、レイヤーの外には出ない（外から歩いて
    // 入ってくる形は、はみ出しが iOS の横揺れの原因になるため）。
    // 端の内側にそっとフェードインして現れる形に変えている。
    const W = layer.clientWidth;
    const Hh = layer.clientHeight;
    const lr = layer.getBoundingClientRect();
    const viewTop = -lr.top;
    const w = el.offsetWidth || 56;
    r.x = Math.random() < 0.5 ? 2 : Math.max(2, W - w - 2);
    r.y = Math.min(Hh - 30, Math.max(30, viewTop + hallRand(-60, window.innerHeight + 60)));
    // 釣り場の範囲に現れてしまったら、範囲の上下どちらか近い外へずらす
    if (roamPointInFishing(r.x + w / 2, r.y + 48)) {
      const rc = roamFishingRect();
      if (rc) {
        const aboveY = rc.top - 120;
        const belowY = rc.bottom + 16;
        r.y = Math.abs(r.y - aboveY) < Math.abs(r.y - belowY) ? aboveY : belowY;
        r.y = Math.min(Hh - 30, Math.max(30, r.y));
      }
    }
    el.style.opacity = '0';
    roamPlace(r, r.x, r.y, 0);
    void el.offsetWidth;
    el.style.transition = 'opacity 1.1s ease';
    el.style.opacity = '1';
    r.timer = setTimeout(() => roamStep(r), hallRand(700, 1700));
  }
  return r;
}

// 散歩の終わり: 近くのドアへ入るか、ページの端まで歩いて消える。
// quick のときは、その場でそっとフェードアウトする（部屋側に同名が現れた場合）
function roamRetire(r, quick) {
  if (!r || r.leaving) return;
  r.leaving = true;
  clearTimeout(r.timer);
  roamClearSpeech(r);
  const layer = roamLayer();
  if (!layer || quick || hallReduced) {
    r.el.style.transition = 'opacity .9s ease';
    r.el.style.opacity = '0';
    setTimeout(() => { if (r.el) r.el.remove(); if (RM) RM.roamers.delete(r.name); }, 950);
    return;
  }
  const W = layer.clientWidth;
  const doors = [roamDoorPoint('hall'), roamDoorPoint('lobby')].filter(Boolean);
  let tx, ty;
  if (doors.length && Math.random() < 0.7) {
    doors.sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
    tx = doors[0].x; ty = doors[0].y;
  } else {
    // 端まで歩く場合もレイヤーの外には出ず、端の内側でフェードアウトする
    tx = r.x < W / 2 ? 0 : Math.max(0, W - (r.el ? r.el.offsetWidth || 56 : 56));
    ty = r.y;
  }
  // 帰り道が釣り場をまたぐときは、横切らずにその場でそっと消える
  const frc = roamFishingRect();
  if (frc) {
    const cc = roamCenter(r);
    if (segHitsRect(cc.cx, cc.cy, tx + cc.w / 2, ty + cc.h / 2, frc, 6)) {
      r.el.style.transition = 'opacity .9s ease';
      r.el.style.opacity = '0';
      setTimeout(() => { if (r.el) r.el.remove(); if (RM) RM.roamers.delete(r.name); }, 950);
      return;
    }
  }
  const dist = Math.hypot(tx - r.x, ty - r.y);
  const dur = Math.min(30, Math.max(2, dist / r.speed));
  roamPlace(r, tx, ty, dur);
  setTimeout(() => { if (r.el) r.el.style.opacity = '0'; }, Math.max(0, dur * 1000 - 900));
  setTimeout(() => { if (r.el) r.el.remove(); if (RM) RM.roamers.delete(r.name); }, dur * 1000 + 250);
}

// 人数の管理: 目標人数（4〜7）がゆっくり揺らぎ、実際の人数が追いつく。
// 部屋の中に現れた名前と重なっていたら、その散歩者はそっと消える。
function roamTick() {
  if (!RM) return;
  RM.tickTimer = setTimeout(roamTick, hallRand(4500, 8000));
  if (document.hidden) return;
  for (const r of [...RM.roamers.values()]) {
    if (!r.leaving && ((H && H.people.has(r.name)) || (LB && LB.people.has(r.name)))) roamRetire(r, true);
  }
  if (Math.random() < 0.18) {
    RM.target = Math.max(ROAM_MIN, Math.min(ROAM_MAX, RM.target + (Math.random() < 0.5 ? -1 : 1)));
  }
  const active = [...RM.roamers.values()].filter((r) => !r.leaving);
  if (active.length < RM.target) roamSpawn();
  else if (active.length > RM.target) roamRetire(hallPick(active), false);
  else if (Math.random() < 0.10 && active.length) roamRetire(hallPick(active), false); // たまに入れ替わる
}

async function startRoam() {
  if (hallReduced || RM) return; // 動きを止める設定では、ページの散歩はしない
  if (!roamLayer()) return;
  try {
    const rj = await fetchJsonShared('/api/residents');
    // 専門家・芹沢や役割のある住人はロビーの人なので、ページの散歩からは外す
    const pool = (rj.residents || []).map((r) => r.name).filter((n) => n && !LB_ROLE_NAMES.has(n));
    if (!pool.length) return;
    RM = { pool, roamers: new Map(), target: hallRandInt(ROAM_MIN, ROAM_MAX), tickTimer: null };
    for (let i = 0; i < RM.target; i++) {
      setTimeout(() => { if (RM && [...RM.roamers.values()].filter((r) => !r.leaving).length < RM.target) roamSpawn(); }, 1200 + i * 1600);
    }
    RM.tickTimer = setTimeout(roamTick, 6000);
  } catch { /* 住人が取れなければ、散歩はなしで普通のページにする */ }
}

// 画面サイズが変わったら、散歩者をページの中へ戻す
window.addEventListener('resize', () => {
  measureLibraryBand(); // レイアウトが変わったら資料室の範囲も測り直す
  measureFishingRect(); // 釣り場の範囲も測り直す
  if (!RM) return;
  const layer = roamLayer();
  if (!layer) return;
  const W = layer.clientWidth;
  const Hh = layer.clientHeight;
  for (const r of RM.roamers.values()) {
    if (r.leaving) continue;
    const ew = r.el ? r.el.offsetWidth || 56 : 56;
    let nx = Math.min(Math.max(0, W - ew), Math.max(0, r.x));
    let ny = Math.min(Hh - 16, Math.max(8, r.y));
    // 釣り場の中に入ってしまっていたら、上下どちらか近い外へ戻す
    if (roamPointInFishing(nx + ew / 2, ny + 48)) {
      const rc = roamFishingRect();
      if (rc) {
        const aboveY = rc.top - 120;
        const belowY = rc.bottom + 16;
        ny = Math.abs(ny - aboveY) < Math.abs(ny - belowY) ? aboveY : belowY;
        ny = Math.min(Hh - 16, Math.max(8, ny));
        r.route = null; // 経路は組み直す
      }
    }
    if (nx !== r.x || ny !== r.y) roamPlace(r, nx, ny, 0);
    roamApplyQuiet(r);
  }
});

// 今日のことば（/api/word）。表示は格言カードの下に小さい1行（語＋読み）
// だけを出し、意味・例文・分類は折りたたみの中に残す。受け取った語は
// 一言生成（lbGenLine 'word'）にも使う（サーバー側の仕組みは不変）。
async function loadWord() {
  const box = $('#word');
  const line = $('#word-line');
  try {
    const j = await (await fetch('/api/word')).json();
    const w = j && j.word;
    if (!w || !w.word) {
      if (line) line.textContent = '今日のことばはお休みです。';
      if (box) box.innerHTML = '';
      return;
    }
    dailyWord = w;
    if (line) line.textContent = `今日のことば：${w.word}（${w.reading}）`;
    if (!box) return;
    const season = w.season ? `・${esc(w.season)}` : '';
    box.innerHTML = `<p class="word-meaning">${esc(w.meaning)}</p><p class="word-example">例：${esc(w.example)}</p><p class="word-meta"><span class="word-cat">${esc(w.category)}${season}</span></p>`;
  } catch {
    if (line) line.textContent = '今日のことば：取得できませんでした。';
    if (box) box.innerHTML = '';
  }
}

// オオヤヨシツグの今日の格言（/api/quote）。日替わりの1本を少し大きめに
// 見せ、出どころとして「―― オオヤヨシツグ」を添えるだけにする。
async function loadQuote() {
  const box = $('#quote');
  if (!box) return;
  try {
    const j = await (await fetch('/api/quote')).json();
    const q = j && j.quote;
    if (!q || !q.text) {
      box.innerHTML = '<p class="muted">今日の格言はお休みです。</p>';
      return;
    }
    box.innerHTML = `<p class="quote-text">${esc(q.text)}</p><p class="quote-by">―― オオヤヨシツグ</p>`;
  } catch {
    box.innerHTML = '<p class="muted">格言を取得できませんでした。</p>';
  }
}

// 今日のニュース（/api/news）。AIがオオヤヨシツグへの提案として毎朝選ぶ3件。
// 日付＋カテゴリのチップ＋タイトル（リンク）＋提案の一言＋出典名で出す。
async function loadNews() {
  const box = $('#news');
  if (!box) return;
  try {
    const j = await (await fetch('/api/news')).json();
    const news = j && j.news;
    if (!news || !(news.items || []).length) {
      box.innerHTML = '<p class="muted">今日のニュースはまだ届いていません。</p>';
      return;
    }
    const dateLabel = news.date ? `<p class="news-date">${esc(news.date)} のニュース</p>` : '';
    const entryHtml = (it) => `<article class="news-entry"><p class="news-head"><span class="news-cat">${esc(it.category || '')}</span></p><h3 class="news-title"><a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.title)}</a></h3><p class="news-note">${esc(it.note || '')}</p>${it.source ? `<p class="news-source">出典：${esc(it.source)}</p>` : ''}</article>`;
    // 最初の1件だけを見せ、残りは折りたたみにしまう（釣り場ラリーと同じ形）
    let html = dateLabel + entryHtml(news.items[0]);
    if (news.items.length >= 2) {
      const rest = news.items.slice(1).map(entryHtml).join('');
      html += `<details class="fold news-more"><summary class="fold-summary"><span class="fold-title small">続きを読む（あと${news.items.length - 1}件）</span></summary>${rest}</details>`;
    }
    box.innerHTML = html;
  } catch {
    box.innerHTML = '<p class="muted">ニュースを取得できませんでした。</p>';
  }
}

// 機械の改善メモ（/api/improvements）。機械の側からの観察と提案のメモ。
async function loadImprovements() {
  const box = $('#improvements');
  if (!box) return;
  try {
    const j = await (await fetch('/api/improvements')).json();
    const list = (j && j.improvements) || [];
    if (!list.length) {
      box.innerHTML = '<p class="muted">まだメモはありません。</p>';
      return;
    }
    box.innerHTML = list.map((m) => {
      // status が無い古い項目は「採用」として扱う（後方互換）。
      const st = m.status || '採用';
      const cls = st === 'やめた' ? 'st-drop' : st === '保留' ? 'st-hold' : 'st-done';
      return `<p class="improvement-entry"><span class="improvement-date">${esc(m.date || '')}</span><span class="improvement-status ${cls}">${esc(st)}</span>${esc(m.text || '')}</p>`;
    }).join('');
  } catch {
    box.innerHTML = '<p class="muted">メモを取得できませんでした。</p>';
  }
}

// 資料室の棚（/api/papers）。論文は3日ごとに増えていくので、
// いちばん新しい1本だけを全文表示し、古いものは折りたたみにしまう。
// 並びは新しい順（added の降順、同日はファイルの後ろ＝新しく追加されたもの）。
async function loadPapers() {
  const box = $('#papers');
  if (!box) return;
  try {
    const j = await (await fetch('/api/papers')).json();
    const papers = j.papers || [];
    if (!papers.length) {
      box.innerHTML = '<p class="muted">まだ論文がありません。</p>';
      return;
    }
    const sorted = papers.map((p, i) => ({ p, i }))
      .sort((a, b) => String(b.p.added || '').localeCompare(String(a.p.added || '')) || b.i - a.i)
      .map((x) => x.p);
    const entry = (p) => `<article class="paper-entry"><h3 class="paper-title"><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a></h3><p class="paper-meta">${esc(p.author)}（${esc(String(p.year))}）／${esc(p.source)}</p><p class="paper-memo">${esc(p.memo || '')}</p>${p.world_change ? `<p class="paper-change">→ 世界の変化：${esc(p.world_change)}</p>` : ''}</article>`;
    const [newest, ...older] = sorted;
    let html = entry(newest);
    if (older.length) {
      html += `<details class="papers-old-fold"><summary class="papers-old-summary">これまでの論文（${older.length}本）</summary>${older.map(entry).join('')}</details>`;
    }
    box.innerHTML = html;
  } catch {
    box.innerHTML = '<p class="muted">論文を取得できませんでした。</p>';
  }
}

// 作者の一冊（/api/book）。作者のブクログ本棚から選んだ1冊を、
// タイトル＋著者・出版社＋短い紹介＋本棚へのリンクで静かに出す。
async function loadBook() {
  const box = $('#book');
  if (!box) return;
  try {
    const j = await (await fetch('/api/book')).json();
    const b = j && j.book;
    if (!b || !b.title) {
      box.innerHTML = '<p class="muted">いまは本が置かれていません。</p>';
      return;
    }
    const titleHtml = b.item_url
      ? `<a href="${esc(b.item_url)}" target="_blank" rel="noopener">${esc(b.title)}</a>`
      : esc(b.title);
    const meta = [b.author, b.publisher].filter(Boolean).join('／');
    box.innerHTML = `<article class="book-entry"><h3 class="book-title">${titleHtml}</h3>${meta ? `<p class="book-meta">${esc(meta)}</p>` : ''}<p class="book-intro">${esc(b.intro || '')}</p>${b.booklog_url ? `<p class="book-link"><a href="${esc(b.booklog_url)}" target="_blank" rel="noopener">ブクログの本棚</a></p>` : ''}</article>`;
  } catch {
    box.innerHTML = '<p class="muted">本を取得できませんでした。</p>';
  }
}

// 作者の最近の一本（/api/film）。作者の Filmarks の記録から選んだ
// 最近観た映画1本を、タイトル＋年・監督＋短い紹介＋プロフィールへの
// リンクで静かに出す。本人の星評価があるときだけ「本人の評価」として出す。
async function loadFilm() {
  const box = $('#film');
  if (!box) return;
  try {
    const j = await (await fetch('/api/film')).json();
    const f = j && j.film;
    if (!f || !f.title) {
      box.innerHTML = '<p class="muted">いまは映画が置かれていません。</p>';
      return;
    }
    const titleHtml = f.item_url
      ? `<a href="${esc(f.item_url)}" target="_blank" rel="noopener">${esc(f.title)}</a>`
      : esc(f.title);
    const meta = [f.year ? `${f.year}年` : '', f.director ? `監督 ${f.director}` : ''].filter(Boolean).join('／');
    const rating = (f.rating !== null && f.rating !== undefined && f.rating !== '')
      ? `<p class="book-meta">本人の評価 ★${esc(String(f.rating))}</p>` : '';
    const watched = f.watched ? `<p class="book-meta">Filmarksの記録：${esc(f.watched)}</p>` : '';
    box.innerHTML = `<article class="book-entry"><h3 class="book-title">${titleHtml}</h3>${meta ? `<p class="book-meta">${esc(meta)}</p>` : ''}${rating}${watched}<p class="book-intro">${esc(f.intro || '')}</p>${f.filmarks_url ? `<p class="book-link"><a href="${esc(f.filmarks_url)}" target="_blank" rel="noopener">Filmarks</a></p>` : ''}</article>`;
  } catch {
    box.innerHTML = '<p class="muted">映画を取得できませんでした。</p>';
  }
}

// アクション・ウォーキング（/api/walking）。作者の実際の日次歩数から、
// ポロック風のドリッピングを描く。乱数は日付シードで決定的にし、記録が
// 同じなら毎日同じ絵になる（累積して育つ絵）。1日あたりのマーク数は
// 歩数÷50（上限240）。色は記録に持つ季節パレットから選ぶ。
const WALK_PALETTES = {
  spring: ['#e77fa2', '#8bc34a', '#f6c453', '#4f9da6', '#26221f'],
  summer: ['#1d6fb8', '#f2b705', '#e4572e', '#17a398', '#26221f'],
  autumn: ['#b5541d', '#d9a441', '#7a4a21', '#8c2f1b', '#26221f'],
  winter: ['#33526b', '#7fa6b8', '#c0392b', '#e8e3d5', '#26221f'],
};
function walkSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function walkRand(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function walkingSvg(days) {
  const W = 800, H = 500;
  let s = `<svg class="walking-canvas" viewBox="0 0 ${W} ${H}" role="img" aria-label="歩数で描かれる絵"><rect x="0" y="0" width="${W}" height="${H}" fill="#f8f2df"/>`;
  for (const d of days) {
    const rnd = walkRand(walkSeed('walking-' + d.date));
    const pal = WALK_PALETTES[d.palette] || WALK_PALETTES.winter;
    const marks = Math.max(0, Math.min(240, Math.round(d.steps / 50)));
    for (let i = 0; i < marks; i++) {
      const x = rnd() * W, y = rnd() * H;
      const color = pal[Math.floor(rnd() * pal.length)];
      const kind = rnd();
      if (kind < 0.14) {
        // ドリップ（細長い流れ）
        const len = 20 + rnd() * 90;
        const bend = (rnd() - 0.5) * 30;
        const y2 = Math.min(H, y + len);
        const wdt = 1 + rnd() * 2.2;
        s += `<path d="M ${x.toFixed(1)} ${y.toFixed(1)} Q ${(x + bend).toFixed(1)} ${(y + len / 2).toFixed(1)} ${x.toFixed(1)} ${y2.toFixed(1)}" stroke="${color}" stroke-width="${wdt.toFixed(1)}" fill="none" stroke-linecap="round" opacity="0.85"/>`;
      } else if (kind < 0.30) {
        // 飛沫の集まり
        const n = 3 + Math.floor(rnd() * 5);
        for (let k = 0; k < n; k++) {
          const cx = x + (rnd() - 0.5) * 26, cy = y + (rnd() - 0.5) * 26;
          const r = 0.7 + rnd() * 1.8;
          s += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" opacity="0.8"/>`;
        }
      } else {
        // スプラッタ（楕円）
        const rx = 1 + rnd() * 4.5, ry = rx * (0.5 + rnd() * 0.8);
        const rot = Math.floor(rnd() * 180);
        s += `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="${color}" opacity="0.85" transform="rotate(${rot} ${x.toFixed(1)} ${y.toFixed(1)})"/>`;
      }
    }
  }
  return s + '</svg>';
}
async function loadWalking() {
  const box = $('#walking');
  if (!box) return;
  try {
    const j = await (await fetch('/api/walking')).json();
    const days = (j && j.days) || [];
    const total = days.reduce((a, d) => a + d.steps, 0);
    let info;
    if (!days.length) {
      info = '<p class="walking-info">これまで 0歩（0日分）</p><p class="muted">キャンバスはまだ白いまま。歩くたびに、少しずつ描かれていきます。</p>';
    } else {
      const last = days[days.length - 1];
      const parts = last.date.split('-');
      info = `<p class="walking-info">これまで ${total.toLocaleString('en-US')}歩（${days.length}日分）　最近の記録：${Number(parts[1])}/${Number(parts[2])}：${last.steps.toLocaleString('en-US')}歩</p>`;
    }
    box.innerHTML = walkingSvg(days) + info;
  } catch {
    box.innerHTML = '<p class="muted">歩数の記録を取得できませんでした。</p>';
  }
}

// 東京の実際の天気（/api/weather）。ページ上部に小さな1行で表示し、
// 住人の天気の一言の連動（realWeather）にも使う。取れなければ表示しない。
async function loadWeather() {
  const line = document.getElementById('weather-line');
  try {
    const j = await (await fetch('/api/weather')).json();
    const wx = j && j.weather;
    if (!wx || !wx.key) return;
    realWeather = wx;
    if (!line) return;
    const glyph = document.getElementById('weather-glyph');
    const text = document.getElementById('weather-text');
    if (glyph) glyph.textContent = LB_WEATHER_GLYPHS[wx.key] || '';
    if (text) {
      const cur = wx.temp != null ? `${Math.round(wx.temp)}°` : '';
      const range = (wx.max != null && wx.min != null) ? `（最高${Math.round(wx.max)}°／最低${Math.round(wx.min)}°）` : '';
      text.textContent = `東京の天気　${wx.label}　${cur}${range}`;
    }
    line.hidden = false;
  } catch { /* 取れなければ静かに隠れたまま */ }
}

// 人間の来館ビーコン：セッションに1回だけ記録を送る（表示はしない。
// 2026-12-25 本人の希望でフッターの人数表示は廃止し、記録だけ残す）。
// 記録されるのは時刻だけ（誰が来たかは残らない）。
// 作者本人のブラウザ（合言葉が保存済み）は数えない（2026-12-25 本人の希望）。
async function loadHumanVisits() {
  try {
    if (!token() && !sessionStorage.getItem('oya-human-visit')) {
      await fetch('/api/visit', { method: 'POST' });
      try { sessionStorage.setItem('oya-human-visit', '1'); } catch { /* 保存できなくても記録は済んでいる */ }
    }
  } catch { /* 送れなくても静かに何もしない */ }
}

// 留守中のできごと：前回の訪問（localStorage に記憶）以降に実際に起きた
// ことだけを集めて、静かなカードで知らせる。初回訪問では何も出さず、
// 時刻だけを覚える。何も起きていなければカードは出ない。
async function loadSince() {
  const KEY = 'oyastagram_last_visit';
  let last = 0;
  try { last = Number(localStorage.getItem(KEY)) || 0; } catch { /* 読めなければ初回扱い */ }
  const now = Date.now();
  if (!last) {
    try { localStorage.setItem(KEY, String(now)); } catch { /* 保存できなくても表示は続ける */ }
    return;
  }
  try {
    const j = await (await fetch(`/api/since?ts=${last}`)).json();
    // 取得できたら、次回のために現在時刻へ更新する（表示の有無にかかわらず）。
    try { localStorage.setItem(KEY, String(now)); } catch { /* 同上 */ }
    const events = (j && j.events) || [];
    if (!events.length) return;
    const box = document.getElementById('since-section');
    const list = document.getElementById('since-list');
    if (!box || !list) return;
    const fmt = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' });
    list.innerHTML = events.map((e) => {
      const date = e.at ? fmt.format(new Date(e.at)) : '';
      let text = '';
      if (e.kind === 'work') text = `新しい作品『${esc(e.title)}』が投稿されました。`;
      else if (e.kind === 'appreciation') text = `実在のAI・${esc(e.ai_name)}が『${esc(e.work_title)}』を鑑賞しました。`;
      else if (e.kind === 'rally') text = `釣り場で、架空の住人が話していました。「${esc(e.excerpt)}」`;
      else if (e.kind === 'talk') text = `架空の住人の会話がありました。「${esc(e.excerpt)}」`;
      else if (e.kind === 'paper') text = `資料室に新しい論文『${esc(e.title)}』が届きました。`;
      else if (e.kind === 'walking') text = `アクション・ウォーキングに記録が増えました（${esc(e.date)}：${Number(e.steps).toLocaleString('ja-JP')}歩）。`;
      else if (e.kind === 'event') text = `架空の住人のできごと：${esc(e.text)}`;
      return `<li><span class="since-date">${esc(date)}</span>${text}</li>`;
    }).join('');
    box.hidden = false;
    const closeBtn = document.getElementById('since-close');
    if (closeBtn) closeBtn.addEventListener('click', () => { box.hidden = true; });
  } catch { /* 取れなければ静かに何も出さない（時刻も更新しない） */ }
}

// 折りたたみセクション（今日のデータ・来館者名簿）へアンカーで来たら、
// 閉じたままにならないよう自動で開く。
function openFoldForHash() {
  const id = (location.hash || '').slice(1);
  if (!id) return;
  const sec = document.getElementById(id);
  if (!sec) return;
  const d = sec.querySelector('details.fold');
  if (d) d.open = true;
}
window.addEventListener('hashchange', openFoldForHash);
openFoldForHash();

// ナビの「その他」ドロップダウンからの移動は、ブラウザ標準のアンカー移動に
// 頼らず、JS で対象セクションまでスクロールする。
// 理由: パネル（<details>）内のリンクは、閉じる処理と競合すると iOS Safari /
// WKWebView がアンカー移動自体を取り消すことがあり、「80ms 遅らせて閉じる」
// 対策でも実機（iPhone）で再発した（「作者の一本」「作者の一冊」）。
// 標準のアンカー移動は一切使わず、こちらで最後まで面倒を見る。
// 手順: 既定動作を止める → パネルを閉じる → 対象が折りたたみの中にある／
// 内包する折りたたみを先に開く → レイアウトが落ち着いてからスクロール →
// history.pushState でハッシュだけを付ける（ネイティブのジャンプはさせない）。
// /archive.html のような実ページへのリンクは対象外で、通常どおり動かす。
function scrollToSection(target) {
  // 対象が閉じた <details> の中にある場合は、祖先をたどってすべて開く。
  let anc = target.parentElement;
  while (anc) {
    if (anc.tagName === 'DETAILS' && !anc.open) anc.open = true;
    anc = anc.parentElement;
  }
  // 対象セクションが内包する折りたたみ（今日のデータ・来館者名簿など）も開く。
  const inner = target.querySelector('details.fold');
  if (inner) inner.open = true;
  // 折りたたみが開くとレイアウトが変わるので、2フレーム待ってからスクロール。
  // scroll-margin-top（style.css）が効くので上端に余白が残る。
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

const navMore = document.getElementById('nav-more');
if (navMore) {
  navMore.querySelectorAll('.nav-more-panel a[href^="#"]').forEach(a => {
    a.addEventListener('click', (e) => {
      const target = document.querySelector(a.getAttribute('href'));
      if (!target) return; // 対象が無ければ標準動作に任せる
      e.preventDefault();
      navMore.open = false;
      scrollToSection(target);
      try { history.pushState(null, '', a.getAttribute('href')); } catch { /* 付けられなくても移動はする */ }
    });
  });
  // 外側を押したら閉じる。
  document.addEventListener('click', (e) => {
    if (navMore.open && !navMore.contains(e.target)) navMore.open = false;
  });
}

// ---- 庭（植物と生き物） ----
// /api/garden が返す実データ（植えた記録・いいねの蓄積・実在の合計から
// サーバー側で導いた段階）だけを描く。ここでは成長を計算しない。
const FLOWER_ART = {
  'チューリップ': { petal: '#ef5b6b', shape: 'tulip' },
  'パンジー': { petal: '#7a5fd0', shape: 'round' },
  'さくら': { petal: '#f7a8c4', shape: 'round' },
  'ひまわり': { petal: '#ffc93c', shape: 'sun' },
  'あさがお': { petal: '#6a7fd7', shape: 'trumpet' },
  'あじさい': { petal: '#7d9bdb', shape: 'cluster' },
  'コスモス': { petal: '#f78fb8', shape: 'round' },
  'きんもくせい': { petal: '#f59e42', shape: 'cluster' },
  '水仙': { petal: '#f7efda', shape: 'round' },
  '福寿草': { petal: '#ffd94d', shape: 'round' },
};
function plantSvg(p) {
  const ink = '#26221c';
  const leaf = '#4caf6d';
  const stem = '#3e7d4e';
  const dry = '#b08954';
  const withered = p.state === 'withered';
  const line = withered ? dry : stem;
  const mound = (cx, cy, rx) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="4.5" fill="#c9a86a" stroke="${ink}" stroke-width="1.6"/>`;
  const sprout = (cx, gy, s) => `<path d="M${cx} ${gy} v-${10 * s}" stroke="${line}" stroke-width="2.4" stroke-linecap="round"/><path d="M${cx} ${gy - 6 * s} q-${7 * s} ${-5 * s} ${-9 * s} ${-1 * s} q${4 * s} ${6 * s} ${9 * s} ${1 * s} Z" fill="${withered ? dry : leaf}" stroke="${ink}" stroke-width="1.4"/><path d="M${cx} ${gy - 8 * s} q${7 * s} ${-5 * s} ${9 * s} ${-1 * s} q${-4 * s} ${6 * s} ${-9 * s} ${1 * s} Z" fill="${withered ? dry : leaf}" stroke="${ink}" stroke-width="1.4"/>`;
  if (p.kind === 'tree') {
    const W = 90; const H = 110; const gy = 102;
    if (p.stage <= 0) return `<svg viewBox="0 0 ${W} ${H}" width="44" aria-hidden="true">${mound(45, gy, 14)}<ellipse cx="45" cy="${gy - 4}" rx="3.4" ry="2.6" fill="#8a5a33" stroke="${ink}" stroke-width="1.4"/></svg>`;
    if (p.stage === 1) return `<svg viewBox="0 0 ${W} ${H}" width="44" aria-hidden="true">${mound(45, gy, 14)}${sprout(45, gy, 1.6)}</svg>`;
    const conf = { 2: { w: 62, trunkW: 6, trunkTop: 64, can: [[45, 50, 17], [31, 59, 11], [59, 59, 11]] },
                   3: { w: 92, trunkW: 9, trunkTop: 52, can: [[45, 38, 22], [27, 51, 15], [63, 51, 15]] },
                   4: { w: 122, trunkW: 12, trunkTop: 44, can: [[45, 32, 27], [23, 47, 18], [67, 47, 18], [45, 52, 19]] } }[p.stage] || {};
    const can = (conf.can || []).map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#57a773" stroke="${ink}" stroke-width="2.2"/>`).join('');
    // 花を付ける木（椿・梅）は、開花期だけ樹冠に花を描く。色はサーバーが渡す。
    let blossoms = '';
    if (p.blooming) {
      const bc = p.bloom_color || '#e5443c';
      const offs = [[-0.38, -0.18], [0.3, -0.34], [0.02, 0.3], [-0.12, 0.02], [0.42, 0.18]];
      blossoms = (conf.can || []).map(([x, y, r]) => offs.map(([dx, dy]) =>
        `<circle cx="${(x + dx * r).toFixed(1)}" cy="${(y + dy * r).toFixed(1)}" r="${Math.max(2.2, r * 0.17).toFixed(1)}" fill="${bc}" stroke="${ink}" stroke-width="1.1"/>`).join('')).join('');
    }
    return `<svg viewBox="0 0 ${W} ${H}" width="${conf.w || 62}" aria-hidden="true">${mound(45, gy, 16)}<path d="M${45 - conf.trunkW / 2} ${gy} v-${gy - conf.trunkTop} h${conf.trunkW} v${gy - conf.trunkTop} Z" fill="#8a5a33" stroke="${ink}" stroke-width="2"/>${can}${blossoms}</svg>`;
  }
  if (p.kind === 'grass') {
    const gy = 58;
    const blade = (x, h, lean, col) => `<path d="M${x} ${gy} Q ${x + lean} ${gy - h / 2} ${x + lean * 1.7} ${gy - h}" fill="none" stroke="${col}" stroke-width="2.6" stroke-linecap="round"/>`;
    let inner = mound(30, gy, 13);
    if (p.stage <= 0) inner += `<ellipse cx="30" cy="${gy - 3}" rx="3" ry="2.2" fill="#8a5a33" stroke="${ink}" stroke-width="1.3"/>`;
    else if (withered) inner += blade(24, 12, -5, dry) + blade(30, 15, 1, dry) + blade(36, 11, 6, dry);
    else if (p.stage === 1) inner += blade(27, 11, -3, leaf) + blade(34, 14, 3, leaf);
    else if (p.stage === 2) inner += blade(22, 19, -5, leaf) + blade(28, 24, -2, leaf) + blade(34, 22, 3, leaf) + blade(39, 16, 6, leaf);
    else inner += blade(20, 25, -6, leaf) + blade(25, 31, -3, leaf) + blade(30, 34, 0, leaf) + blade(35, 29, 4, leaf) + blade(40, 22, 7, leaf)
      + `<circle cx="25" cy="29" r="2" fill="#fff6dd" stroke="${ink}" stroke-width="1"/><circle cx="36" cy="33" r="2" fill="#ffd94d" stroke="${ink}" stroke-width="1"/>`;
    return `<svg viewBox="0 0 60 64" width="40" aria-hidden="true">${inner}</svg>`;
  }
  // 花
  const art = FLOWER_ART[p.species] || { petal: '#f78fb8', shape: 'round' };
  const gy = 58;
  let inner = mound(30, gy, 13);
  if (p.stage <= 0) {
    inner += `<ellipse cx="30" cy="${gy - 3}" rx="3" ry="2.2" fill="#8a5a33" stroke="${ink}" stroke-width="1.3"/>`;
  } else if (p.stage === 1) {
    inner += sprout(30, gy, 1);
  } else {
    inner += `<path d="M30 ${gy} V30" stroke="${line}" stroke-width="2.6" stroke-linecap="round"/>`
      + `<path d="M30 44 q-9 -5 -12 -1 q3 6 12 4 Z" fill="${withered ? dry : leaf}" stroke="${ink}" stroke-width="1.4"/>`
      + `<path d="M30 38 q9 -5 12 -1 q-3 6 -12 4 Z" fill="${withered ? dry : leaf}" stroke="${ink}" stroke-width="1.4"/>`;
    if (p.stage === 2) {
      inner += `<circle cx="30" cy="23" r="6" fill="${art.petal}" stroke="${ink}" stroke-width="1.8"/><path d="M25 27 q5 4 10 0 l-2 5 h-6 Z" fill="${withered ? dry : leaf}" stroke="${ink}" stroke-width="1.3"/>`;
    } else if (withered) {
      inner += `<g transform="rotate(26 30 30)"><circle cx="30" cy="22" r="7" fill="#b8a88f" stroke="${ink}" stroke-width="1.8"/><circle cx="30" cy="22" r="3" fill="#8a7a5f"/></g>`;
    } else if (art.shape === 'tulip') {
      inner += `<path d="M21 30 V11 l5.5 5 L30 9 l3.5 7 L39 11 v19 c0 5.5 -4 9 -9 9 s-9 -3.5 -9 -9 Z" fill="${art.petal}" stroke="${ink}" stroke-width="2" stroke-linejoin="round"/>`;
    } else if (art.shape === 'sun') {
      let petals = '';
      for (let i = 0; i < 8; i++) petals += `<ellipse cx="30" cy="8" rx="4" ry="8.5" fill="${art.petal}" stroke="${ink}" stroke-width="1.5" transform="rotate(${i * 45} 30 19)"/>`;
      inner += petals + `<circle cx="30" cy="19" r="7" fill="#7a4a21" stroke="${ink}" stroke-width="1.8"/>`;
    } else if (art.shape === 'trumpet') {
      inner += `<path d="M19 9 L41 9 L33 25 Q30 28.5 27 25 Z" fill="${art.petal}" stroke="${ink}" stroke-width="2" stroke-linejoin="round"/><path d="M30 30 q10 2 12 -6" fill="none" stroke="${line}" stroke-width="2" stroke-linecap="round"/>`;
    } else if (art.shape === 'cluster') {
      const dots = [[30, 12], [22, 17], [38, 17], [26, 21], [34, 21], [30, 19], [24, 12], [36, 12]];
      inner += dots.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4.4" fill="${art.petal}" stroke="${ink}" stroke-width="1.4"/>`).join('')
        + `<circle cx="30" cy="16" r="2" fill="#fff6dd"/>`;
    } else {
      const offs = [[0, -8], [7.6, -2.5], [4.7, 6.5], [-4.7, 6.5], [-7.6, -2.5]];
      inner += offs.map(([dx, dy]) => `<circle cx="${30 + dx}" cy="${19 + dy}" r="6.4" fill="${art.petal}" stroke="${ink}" stroke-width="1.6"/>`).join('')
        + `<circle cx="30" cy="19" r="3.8" fill="#ffcf3f" stroke="${ink}" stroke-width="1.4"/>`;
    }
  }
  return `<svg viewBox="0 0 60 64" width="46" aria-hidden="true">${inner}</svg>`;
}

const CREATURE_ART = {
  bee: `<svg viewBox="0 0 48 40" width="30" aria-hidden="true"><ellipse cx="22" cy="15" rx="8" ry="6" fill="#fffefa" opacity=".85" stroke="#26221c" stroke-width="1.4" transform="rotate(-24 22 15)"/><ellipse cx="33" cy="14" rx="7" ry="5" fill="#fffefa" opacity=".85" stroke="#26221c" stroke-width="1.4" transform="rotate(20 33 14)"/><ellipse cx="26" cy="26" rx="12" ry="8.5" fill="#ffd94d" stroke="#26221c" stroke-width="2"/><path d="M21 18.5 v15 M29 18 v16" stroke="#26221c" stroke-width="3.4"/><path d="M13 24 l-5 2 5 3 Z" fill="#26221c"/></svg>`,
  butterfly: `<svg viewBox="0 0 48 40" width="34" aria-hidden="true"><ellipse cx="14" cy="13" rx="10" ry="7" fill="#f78fb8" stroke="#26221c" stroke-width="1.8" transform="rotate(-28 14 13)"/><ellipse cx="34" cy="13" rx="10" ry="7" fill="#f78fb8" stroke="#26221c" stroke-width="1.8" transform="rotate(28 34 13)"/><ellipse cx="16" cy="27" rx="8" ry="5.6" fill="#f6a6c5" stroke="#26221c" stroke-width="1.6" transform="rotate(24 16 27)"/><ellipse cx="32" cy="27" rx="8" ry="5.6" fill="#f6a6c5" stroke="#26221c" stroke-width="1.6" transform="rotate(-24 32 27)"/><ellipse cx="24" cy="20" rx="3" ry="9" fill="#26221c"/></svg>`,
  ladybug: `<svg viewBox="0 0 40 34" width="22" aria-hidden="true"><path d="M6 26 a14 12 0 0 1 28 0 Z" fill="#ef322f" stroke="#26221c" stroke-width="2"/><path d="M20 14 v12" stroke="#26221c" stroke-width="2"/><circle cx="13" cy="21" r="2.2" fill="#26221c"/><circle cx="26" cy="19" r="2.2" fill="#26221c"/><circle cx="20" cy="25" r="1.8" fill="#26221c"/><circle cx="20" cy="10" r="4.6" fill="#26221c"/></svg>`,
  dragonfly: `<svg viewBox="0 0 64 36" width="46" aria-hidden="true"><ellipse cx="20" cy="10" rx="13" ry="4" fill="#dff3ff" opacity=".8" stroke="#26221c" stroke-width="1.3" transform="rotate(-16 20 10)"/><ellipse cx="21" cy="25" rx="13" ry="4" fill="#dff3ff" opacity=".8" stroke="#26221c" stroke-width="1.3" transform="rotate(14 21 25)"/><ellipse cx="45" cy="9" rx="11" ry="3.6" fill="#dff3ff" opacity=".8" stroke="#26221c" stroke-width="1.3" transform="rotate(14 45 9)"/><ellipse cx="46" cy="24" rx="11" ry="3.6" fill="#dff3ff" opacity=".8" stroke="#26221c" stroke-width="1.3" transform="rotate(-12 46 24)"/><path d="M14 18 Q32 15 58 17" fill="none" stroke="#2e9e8f" stroke-width="4.4" stroke-linecap="round"/><circle cx="12" cy="18" r="4.6" fill="#2e9e8f" stroke="#26221c" stroke-width="1.6"/></svg>`,
  sparrow: `<svg viewBox="0 0 48 40" width="36" aria-hidden="true"><path d="M8 30 L2 36 L14 35 Z" fill="#8a6242" stroke="#26221c" stroke-width="1.6" stroke-linejoin="round"/><ellipse cx="26" cy="24" rx="14" ry="10.5" fill="#a9805a" stroke="#26221c" stroke-width="2"/><ellipse cx="29" cy="27" rx="8.5" ry="6" fill="#e8dcc4"/><circle cx="37" cy="14" r="7.4" fill="#a9805a" stroke="#26221c" stroke-width="2"/><path d="M44 13 l6 2 -6 2.6 Z" fill="#f59e42" stroke="#26221c" stroke-width="1.3" stroke-linejoin="round"/><circle cx="39" cy="12.6" r="1.5" fill="#26221c"/><path d="M20 20 q6 -4 11 -1" fill="none" stroke="#26221c" stroke-width="1.6"/></svg>`,
  swallow: `<svg viewBox="0 0 64 36" width="54" aria-hidden="true"><path d="M4 12 Q18 3 30 12 Q34 15 38 12 Q50 3 60 12 Q46 15 38 19 L33 27 L31 20 Q28 17 22 16 Q12 15 4 12 Z" fill="#2b3a55"/></svg>`,
  cat: `<svg viewBox="0 0 64 44" width="52" aria-hidden="true"><ellipse cx="30" cy="30" rx="19" ry="11" fill="#f2a65a" stroke="#26221c" stroke-width="2"/><path d="M14 24 q-8 8 2 14 q4 2 8 1 q-9 -4 -10 -15 Z" fill="#f2a65a" stroke="#26221c" stroke-width="1.8"/><circle cx="47" cy="24" r="9.5" fill="#f2a65a" stroke="#26221c" stroke-width="2"/><path d="M41 17 l-2 -6 7 3 Z M52 16 l3 -5 2 7 Z" fill="#f2a65a" stroke="#26221c" stroke-width="1.6" stroke-linejoin="round"/><path d="M42 25 q3 2.4 6 0" fill="none" stroke="#26221c" stroke-width="1.7" stroke-linecap="round"/><path d="M24 21 q1 6 -1 11 M31 20 q1 7 0 12" stroke="#d9833b" stroke-width="2.4" fill="none"/></svg>`,
};
const gardenReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let gardenData = null;
let gardenCreatureIds = '';
const freeCreatures = {}; // id -> { el, x, y, timer }

function gardenAnchor(anchor) {
  if (!anchor) return null;
  return anchor.startsWith('.') ? document.querySelector(anchor) : document.getElementById(anchor);
}
const GP_KIND_LABEL = { tree: '木', flower: '花', grass: '草' };
// 名札に出す段階の言葉。枯れた株は「枯れ」と短く出す。
function gpStageWord(p) {
  if (p.state === 'withered') return '枯れ';
  return p.stage_name || '';
}
// 名札の文: 「椿（木）・種」
function gpTagText(p) {
  return `${p.species}（${GP_KIND_LABEL[p.kind] || ''}）・${gpStageWord(p)}`;
}
function renderGardenPlants() {
  if (!gardenData) return;
  document.querySelectorAll('.garden-plant').forEach((el) => el.remove());
  const spotById = new Map((gardenData.spots || []).map((s) => [s.id, s]));
  for (const p of gardenData.plants || []) {
    const spot = spotById.get(p.spot);
    if (!spot) continue;
    const host = gardenAnchor(spot.anchor);
    if (!host) continue;
    const div = document.createElement('div');
    div.className = `garden-plant gp-${spot.id}`;
    div.dataset.seq = p.seq; div.dataset.kind = p.kind; div.dataset.stage = p.stage;
    div.title = p.planted_by ? `${p.species}（${p.planted_by}が植えました）` : p.species;
    div.innerHTML = plantSvg(p) + `<span class="gp-tag">${esc(gpTagText(p))}</span>`;
    host.appendChild(div);
  }
  renderGardenRecord();
}
function dropletSvg(size) {
  return `<svg viewBox="0 0 20 24" width="${size}" height="${Math.round(size * 1.2)}" aria-hidden="true"><path d="M10 2 C10 2 3.5 10.5 3.5 15 a6.5 6.5 0 0 0 13 0 C16.5 10.5 10 2 10 2 Z" fill="#57a8d8" stroke="#26221c" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}
// サーバーは "2026-12-25 10:00:00"（UTC）形式で返すことがあるので、
// garden.js の parseTs と同じ流儀で ISO 化してから読む。
function fmtDateJst(s) {
  if (!s) return '';
  let t = String(s);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(t)) t = t.replace(' ', 'T') + 'Z';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' }).formatToParts(d);
  const m = parts.find((x) => x.type === 'month');
  const day = parts.find((x) => x.type === 'day');
  if (!m || !day) return '';
  return `${Number(m.value)}月${Number(day.value)}日`;
}
// ---- 庭の記録 ----
// いま育っている株の一覧と、庭の出来事（植えた・咲いた・枯れた）。
// 水の進み具合は数字ではなく雫のゲージで見せる。来館数・いいね数は
// ここにも出さない（作者の方針どおり、数字は見せない）。
function renderGardenRecord() {
  const box = document.getElementById('garden-record');
  if (!box || !gardenData) return;
  const plants = gardenData.plants || [];
  const sumEl = document.getElementById('garden-summary');
  if (sumEl) sumEl.textContent = plants.length ? `いま${plants.length}株育っています` : '';
  let html = '';
  if (!plants.length) {
    html += '<p class="muted">まだ何も植わっていません。</p>';
  } else {
    html += '<ul class="garden-list">';
    for (const p of plants) {
      const who = p.planted_by ? `${esc(p.planted_by)}が植えました` : '住人が植えました';
      const when = fmtDateJst(p.planted_at);
      let stateHtml = '';
      if (p.state === 'withered') {
        stateHtml = '<span class="gr-state">枯れています</span>';
      } else if (p.stage_progress != null) {
        const pct = Math.round(p.stage_progress * 100);
        stateHtml = `<span class="gr-water">${dropletSvg(11)}<span class="gw-bar"><span class="gw-fill" style="width:${pct}%"></span></span><span class="gr-next">${esc(p.next_stage_name || '')}まで</span></span>`;
      } else {
        stateHtml = '<span class="gr-state">育ちきっています</span>';
      }
      html += `<li class="gr-item"><span class="gr-main">${esc(p.species)}（${GP_KIND_LABEL[p.kind] || ''}）・${esc(p.spot_label || '')}</span>`
        + `<span class="gr-sub">${esc(gpStageWord(p))} — ${who}${when ? `（${when}）` : ''}</span>${stateHtml}</li>`;
    }
    html += '</ul>';
  }
  const evs = gardenData.events || [];
  if (evs.length) {
    html += '<ul class="garden-events">';
    for (const e of evs) {
      const when = fmtDateJst(e.created_at);
      html += `<li>${when ? `<span class="gr-date">${when}</span>` : ''}${esc(e.text || '')}</li>`;
    }
    html += '</ul>';
  }
  box.innerHTML = html;
}
// ---- ハートの水やり ----
// いいねが記録されると、広間の見出しのハートが弾み（既存の演出）、
// そこから小さなハートが育っている植物の1株まで弧を描いて飛ぶ。
// 着いたら青い雫が降り注ぎ、土が少し濃くなる。ハート＝いいねの到着、
// 雫＝水、という流れが見て分かるようにするための演出。
// 見出しのハートが画面外／植物が描かれていないときは、植物の場所で
// ハートが浮かぶだけの小さな演出に切り替える。
// 開いた直後の再現分は2回まで。reduced-motion では行われない
// （performHeartTap 自体がその設定では呼ばれない）。
let replayWaterCount = 0;
function pickWaterTarget() {
  const growing = ((gardenData && gardenData.plants) || []).filter((p) => p.state === 'growing');
  if (!growing.length) return null;
  const els = [...document.querySelectorAll('.garden-plant')];
  const cands = growing
    .map((p) => els.find((el) => String(el.dataset.seq) === String(p.seq)))
    .filter(Boolean);
  if (!cands.length) return null;
  return cands[Math.floor(Math.random() * cands.length)];
}
function sprinklePlant(plantEl) {
  if (!plantEl) return;
  // 土が少し濃くなる（水を含んだ土）。しばらくして戻る。
  const soil = document.createElement('span');
  soil.className = 'gp-soil-wet';
  plantEl.appendChild(soil);
  requestAnimationFrame(() => soil.classList.add('on'));
  setTimeout(() => { soil.classList.remove('on'); setTimeout(() => soil.remove(), 700); }, 2100);
  // 青い雫が数粒、植物の上から土へ落ちる
  const H = plantEl.offsetHeight || 60;
  for (let i = 0; i < 5; i++) {
    const d = document.createElement('span');
    d.className = 'gp-drop';
    d.innerHTML = dropletSvg(9);
    d.style.left = `${18 + Math.random() * 64}%`;
    d.style.top = '0px';
    plantEl.appendChild(d);
    const fall = Math.max(20, H - 26);
    if (d.animate) {
      const anim = d.animate([
        { transform: 'translate(-50%, -6px)', opacity: 0 },
        { transform: 'translate(-50%, 2px)', opacity: 1, offset: 0.25 },
        { transform: `translate(-50%, ${fall}px)`, opacity: 0.9 },
      ], { duration: 620 + Math.random() * 260, delay: i * 90, easing: 'ease-in', fill: 'forwards' });
      anim.onfinish = () => d.remove();
    } else {
      setTimeout(() => d.remove(), 900 + i * 90);
    }
  }
}
function localHeartAtPlant(plantEl, done) {
  const s = document.createElement('span');
  s.className = 'gp-heart';
  s.innerHTML = heartSvg(18);
  plantEl.appendChild(s);
  if (s.animate) {
    const anim = s.animate([
      { transform: 'translate(-50%, 4px)', opacity: 0 },
      { transform: 'translate(-50%, -4px)', opacity: 1, offset: 0.35 },
      { transform: 'translate(-50%, -18px)', opacity: 0 },
    ], { duration: 950, easing: 'ease-out', fill: 'forwards' });
    anim.onfinish = () => { s.remove(); done(); };
  } else {
    setTimeout(() => { s.remove(); done(); }, 300);
  }
}
function waterPlantForLike(like) {
  const plantEl = pickWaterTarget();
  if (!plantEl) return;
  if (like && like.replay) {
    replayWaterCount += 1;
    if (replayWaterCount > 2) return; // 開いた直後の再現は2回まで
  }
  const heartEl = document.getElementById('hall-heart');
  const hr = heartEl ? heartEl.getBoundingClientRect() : null;
  const pr = plantEl.getBoundingClientRect();
  const heartVisible = Boolean(hr) && hr.bottom > 0 && hr.top < window.innerHeight && hr.right > 0 && hr.left < window.innerWidth;
  const plantVisible = pr.bottom > 0 && pr.top < window.innerHeight;
  if (!heartVisible || !plantVisible) {
    localHeartAtPlant(plantEl, () => sprinklePlant(plantEl));
    return;
  }
  // 見出しのハートから植物まで、小さなハートが弧を描いて飛ぶ（約1秒）
  const fly = document.createElement('span');
  fly.className = 'water-heart-fly';
  fly.innerHTML = heartSvg(18);
  const sx = hr.left + hr.width / 2 - 9;
  const sy = hr.top + hr.height / 2 - 8;
  fly.style.left = `${sx}px`;
  fly.style.top = `${sy}px`;
  document.body.appendChild(fly);
  if (!fly.animate) { fly.remove(); localHeartAtPlant(plantEl, () => sprinklePlant(plantEl)); return; }
  const dx = (pr.left + pr.width / 2 - 9) - sx;
  const dy = (pr.top - 10) - sy;
  const lift = Math.min(-46, dy * 0.22 - 18);
  const anim = fly.animate([
    { transform: 'translate(0, 0)', opacity: 1 },
    { transform: `translate(${dx * 0.5}px, ${dy * 0.5 + lift}px)`, opacity: 1, offset: 0.55 },
    { transform: `translate(${dx}px, ${dy}px)`, opacity: 0.95 },
  ], { duration: 1000, easing: 'ease-in-out', fill: 'forwards' });
  anim.onfinish = () => { fly.remove(); sprinklePlant(plantEl); };
}
function plantElByKind(kind, minStage) {
  const els = [...document.querySelectorAll('.garden-plant')];
  return els.find((el) => el.dataset.kind === kind && Number(el.dataset.stage || 0) >= (minStage || 0)) || null;
}
function clearCreatures() {
  document.querySelectorAll('.creature, .creature-anchored').forEach((el) => el.remove());
  for (const k of Object.keys(freeCreatures)) { clearInterval(freeCreatures[k].timer); delete freeCreatures[k]; }
  gardenCreatureIds = '';
}
function renderGardenCreatures() {
  if (!gardenData || gardenReduced) return;
  const ids = (gardenData.creatures || []).map((c) => c.id).join(',');
  if (ids === gardenCreatureIds) return;
  clearCreatures();
  gardenCreatureIds = ids;
  const layer = document.getElementById('creature-layer');
  for (const c of gardenData.creatures || []) {
    const art = CREATURE_ART[c.id];
    if (!art) continue;
    if (c.id === 'sparrow') {
      const tree = plantElByKind('tree', 2);
      if (!tree) continue;
      const d = document.createElement('div');
      d.className = 'creature-anchored';
      d.style.cssText = 'left:50%;top:-16px;transform:translateX(-50%)';
      d.innerHTML = `<span class="bob" style="display:block">${art}</span>`;
      tree.appendChild(d);
    } else if (c.id === 'ladybug') {
      const host = plantElByKind('flower', 3) || plantElByKind('grass', 2) || plantElByKind('tree', 1);
      if (!host) continue;
      const d = document.createElement('div');
      d.className = 'creature-anchored';
      d.style.cssText = 'right:-4px;bottom:2px';
      d.innerHTML = `<span class="crawl" style="display:block">${art}</span>`;
      host.appendChild(d);
    } else if (c.id === 'dragonfly') {
      const pond = document.getElementById('pond');
      if (!pond) continue;
      const d = document.createElement('div');
      d.className = 'creature-anchored';
      d.style.cssText = 'left:56%;top:16%';
      d.innerHTML = `<span class="drift" style="display:block">${art}</span>`;
      pond.appendChild(d);
    } else if (c.id === 'cat') {
      const footer = document.querySelector('.site-footer');
      if (!footer) continue;
      const d = document.createElement('div');
      d.className = 'creature-anchored';
      d.style.cssText = 'right:16px;bottom:8px;text-align:center';
      d.innerHTML = `<span class="zzz" style="display:block">Z</span><span class="nap" style="display:block">${art}</span>`;
      footer.appendChild(d);
    } else if (layer && (c.id === 'bee' || c.id === 'butterfly')) {
      const d = document.createElement('div');
      d.className = 'creature';
      d.style.cssText = 'left:40%;top:30%;transition:left 5s ease-in-out,top 5s ease-in-out';
      d.innerHTML = `<span class="bob" style="display:block">${art}</span>`;
      layer.appendChild(d);
      const st = { el: d, timer: null };
      const move = () => {
        let x; let y;
        if (c.id === 'bee') {
          const blooms = [...document.querySelectorAll('.garden-plant')].filter((el) => el.dataset.kind === 'flower' && Number(el.dataset.stage || 0) >= 3);
          const t = blooms.length ? blooms[Math.floor(Math.random() * blooms.length)] : plantElByKind('flower', 0);
          if (t) { const r = t.getBoundingClientRect(); x = r.left + r.width / 2 - 15; y = r.top - 26; }
        }
        if (x === undefined) { x = window.innerWidth * (0.12 + Math.random() * 0.7); y = window.innerHeight * (0.15 + Math.random() * 0.5); }
        d.style.left = `${Math.max(4, Math.min(window.innerWidth - 44, x))}px`;
        d.style.top = `${Math.max(4, Math.min(window.innerHeight - 48, y))}px`;
      };
      move();
      st.timer = setInterval(move, c.id === 'bee' ? 4200 : 6500);
      freeCreatures[c.id] = st;
    } else if (layer && c.id === 'swallow') {
      const d = document.createElement('div');
      d.className = 'creature';
      d.style.cssText = 'left:0;top:9%;opacity:0';
      d.innerHTML = art;
      layer.appendChild(d);
      const st = { el: d, timer: null };
      const fly = () => {
        d.style.transition = 'none'; d.style.transform = 'translateX(-90px)'; d.style.opacity = '0';
        requestAnimationFrame(() => requestAnimationFrame(() => {
          d.style.transition = 'transform 9s linear, opacity .8s';
          d.style.opacity = '1';
          d.style.transform = `translateX(${window.innerWidth + 120}px)`;
        }));
      };
      fly();
      st.timer = setInterval(fly, 55000);
      freeCreatures[c.id] = st;
    }
  }
}
async function loadGarden() {
  try {
    const r = await fetch('/api/garden');
    if (!r.ok) return;
    gardenData = await r.json();
    renderGardenPlants();
    renderGardenCreatures();
  } catch { /* 庭が読めなくても本体は止めない */ }
}

loadSkill();
loadSince();
loadWeather();
loadHumanVisits();
refreshOwnerUI();
loadFeed();
loadVisitors();
loadResidents();
loadHall();
loadLobby();
loadFishing();
loadWord();
loadQuote();
startRoam();
// 画面の下の方のセクション（ニュース・改善メモ・資料室・映画・本・歩行・
// 今日のデータ）は、広間まわりの表示が落ち着いてから取りに行く。
// サーバーへの同時リクエストが減り、最初の表示が速くなる。
// 中身や自動更新の仕組みは変えていない（取りに行くタイミングだけを後らせる）。
const deferBelowFold = () => {
  loadNews();
  loadImprovements();
  loadPapers();
  loadFilm();
  loadBook();
  loadWalking();
  loadStats();
  loadGarden();
  // 広間などのシーン再描画で植物が消えた場合に備え、少し後にもう一度描く
  setTimeout(() => { renderGardenPlants(); renderGardenCreatures(); }, 6000);
  setInterval(loadGarden, 120000);
};
if ('requestIdleCallback' in window) requestIdleCallback(deferBelowFold, { timeout: 1500 });
else setTimeout(deferBelowFold, 700);

// 人間としてのオオヤヨシツグの時間：平均寿命（81.09年）から計算した残り秒数のカウントダウン。
// 終了時刻だけを持ち、生年月日は表示しない。
(function () {
  const el = document.getElementById('life-seconds');
  if (!el) return;
  const END_MS = 3094136197680;
  // 幼少期の写真20枚（作者本人から提供）。秒数は毎秒進むが、写真は4秒に1枚だけ
  // アルバムのページをめくるように切り替える（20枚で80秒1周）。残り秒数から決まるので誰が見ても同じ1枚。
  const photo = document.getElementById('life-photo');
  const PHOTOS = [];
  for (let i = 1; i <= 20; i++) PHOTOS.push('/life-photos/' + String(i).padStart(2, '0') + '.jpg');
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 全写真を先読みして自然な大きさ（縦横比）を控えておく。枠は写真ごとにその比率へ寄せる。
  // 先読みはページの読み込みが終わってから少しずつ始める（20枚・計1.5MBを
  // 起動直後に一斉に取りに行くと、広間の表示と帯域を取り合うため）。
  // 表示中の1枚は tick() が直接 src を差すので、先読みが済んでいなくても出る。
  const loaded = PHOTOS.map(() => new Image());
  const startPreload = () => PHOTOS.forEach((src, i) => { setTimeout(() => { loaded[i].src = src; }, i * 120); });
  if (document.readyState === 'complete') startPreload();
  else window.addEventListener('load', startPreload);
  const frame = photo ? photo.parentElement : null;
  let shown = -1;
  const current = () => (shown >= 0 ? shown : 0);
  // 枠を写真の形にぴったり合わせる：写真＋台紙（padding 10px＋枠線3px）ぶんだけの箱にする。
  // 幅は最大400px、高さは画面の55%まで。切り替え時はCSSのtransitionで枠の大きさも一緒に動く。
  function fitFrame(idx) {
    if (!frame) return;
    const im = loaded[idx];
    if (!im) return;
    if (!im.naturalWidth) { im.onload = () => { if (idx === current()) fitFrame(idx); }; return; }
    const mount = 26; // padding 10px×2 + border 3px×2
    const availW = Math.min(frame.parentElement.clientWidth, 400) - mount;
    const availH = Math.round(window.innerHeight * 0.55) - mount;
    const scale = Math.min(availW / im.naturalWidth, availH / im.naturalHeight, 1);
    frame.style.width = Math.round(im.naturalWidth * scale) + mount + 'px';
    frame.style.height = Math.round(im.naturalHeight * scale) + mount + 'px';
  }
  if (photo && reduced) fitFrame(0); // 静止表示でも1枚目の形に枠を合わせる
  window.addEventListener('resize', () => fitFrame(current()));
  function tick() {
    const rest = Math.max(0, Math.floor((END_MS - Date.now()) / 1000));
    el.textContent = rest.toLocaleString('en-US');
    if (photo && !reduced) {
      const idx = Math.floor(rest / 4) % PHOTOS.length;
      if (idx !== shown) {
        const first = shown === -1;
        shown = idx;
        photo.src = PHOTOS[idx];
        fitFrame(idx);
        if (!first) { photo.classList.remove('life-photo-turn'); void photo.offsetWidth; photo.classList.add('life-photo-turn'); }
      }
    }
  }
  tick();
  setInterval(tick, 1000);
})();
