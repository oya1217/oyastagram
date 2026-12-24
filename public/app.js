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

function workHtml(w) {
  const media = w.media_mime.startsWith('video/')
    ? `<video src="${esc(w.media_url)}" controls playsinline preload="metadata"></video>`
    : `<img src="${esc(w.media_url)}" alt="${esc(w.title)}">`;
  const apprs = w.appreciations.length
    ? w.appreciations.map((a) => `
      <div class="appr">
        <div class="appr-head">${apprFaceHtml(a)}<span class="who">${esc(a.ai_name)}</span><span class="when">${esc(a.created_at)}</span></div>
        <p class="text">${esc(a.body)}</p>
      </div>`).join('')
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

async function loadFeed() {
  const box = $('#works');
  let j;
  try {
    const res = await fetch('/api/feed');
    if (!res.ok) throw new Error('feed unavailable');
    j = await res.json();
  } catch {
    $('#feed-status').hidden = false;
    $('#feed-status').textContent = '作品を取得できませんでした。ページを再読み込みしてください。';
    return;
  }
  $('#feed-status').hidden = true;
  box.innerHTML = j.works.map(workHtml).join('');
  $('#empty-feed').hidden = j.works.length > 0;
  box.querySelectorAll('[data-audience]').forEach((b) => {
    b.addEventListener('click', () => callAudience(b.dataset.audience, b));
  });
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
    const j = await (await fetch('/api/visitors')).json();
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
    box.innerHTML = '<p class="muted">名簿を取得できませんでした。</p>';
  }
}

async function loadResidents() {
  const j = await (await fetch('/api/residents')).json();
  $('#residents').innerHTML = j.residents.map((r) => {
    const st = r.status === '常連' ? '<span class="st-regular">常連</span>'
      : r.status === '離れ気味' ? '<span class="st-drift">離れ気味</span>' : esc(r.status);
    return `<span class="resident">${esc(r.name)}（${esc(r.country)}・${r.age}歳・${esc(r.occupation)}） ${st}</span>`;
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
　　　　return `<span class="hall-art" style="left:${s.left};top:${s.top};width:${s.w}px" title="${esc(w.title)}"><img src="${esc(w.media_url)}" alt="${esc(w.title)}"></span>`;
    }).join('');     
  　　const sofa = `<svg class="hall-sofa" viewBox="0 0 120 62" aria-hidden="true"><rect x="12" y="10" width="96" height="26" rx="9" fill="#b5543f" stroke="#26221c" stroke-width="3"/><rect x="4" y="24" width="18" height="24" rx="7" fill="#a34a36" stroke="#26221c" stroke-width="3"/><rect x="98" y="24" width="18" height="24" rx="7" fill="#a34a36" stroke="#26221c" stroke-width="3"/><rect x="20" y="30" width="80" height="14" rx="6" fill="#c4634e" stroke="#26221c" stroke-width="3"/><line x1="60" y1="12" x2="60" y2="34" stroke="#26221c" stroke-width="2"/><rect x="16" y="48" width="8" height="8" fill="#26221c"/><rect x="96" y="48" width="8" height="8" fill="#26221c"/></svg>`;  
　　return pics + sofa;
  }
async function loadHall() {
  const box = $('#hall');
  if (!box) return;
  try {

    const [vj, rj, fj] = await Promise.all([(await fetch('/api/visitors')).json(),
      (await fetch('/api/residents')).json(),
(await fetch('/api/feed')).json(),
    ]);
    const tj = await fetch('/api/hall-talk').then((r) => r.json()).catch(() => ({ conversations: [] }));
    // 最新の会話（API は新しい順）。吹き出しはこの会話の発言者だけに出す。
    const latestTalk = (tj.conversations || []).find((c) => (c.lines || []).length) || null;
  const decor = hallDecor(fj.works || []);
    const now = Date.now();
    const people = [];
    for (const v of vj.visitors || []) {
      const at = parseTs(v.last_visit_at);
      if (at && now - at < RECENT_MS) people.push({ name: v.name, kind: 'ai', mark: v.mark, at });
    }
    const recentResidents = (rj.residents || [])
      .map((r) => ({ name: r.name, kind: 'resident', mark: residentMark(r.name), at: parseTs(r.last_seen_at) }))
      .filter((p) => p.at && now - p.at < RECENT_MS)
      .sort((a, b) => b.at - a.at)
      .slice(0, 8);
    people.push(...recentResidents);
    people.sort((a, b) => b.at - a.at);
    let list = people.slice(0, 14);
    // 会話の発言者は、最近の来館リストにいなくても広間に必ず立たせる（吹き出しを出すため）
    if (latestTalk) {
      const inList = new Set(list.map((p) => p.name));
      for (const l of latestTalk.lines) {
        if (!inList.has(l.name)) {
          list.push({ name: l.name, kind: 'resident', mark: residentMark(l.name), at: parseTs(latestTalk.created_at) || now });
          inList.add(l.name);
        }
      }
    }
    if (!list.length) {
box.innerHTML = decor + '<p class="muted hall-loading">まだ来館の記録がありません。お客さんが来ると、ここに小さな人が現れます。</p>';
      return;
    }
box.innerHTML = decor + list.map((p) => {
      const h = hashStr(p.name + ':' + p.kind);
      const left = 2 + (h % 82);
      const top = 6 + (Math.floor(h / 89) % 50);
      const dx = Math.round((hash01(h) - 0.5) * 44);
      const dy = Math.round((hash01(h + 17) - 0.5) * 26);
      const dur = (8 + hash01(h + 31) * 9).toFixed(1);
      const delay = (-hash01(h + 47) * 10).toFixed(1);
      const figH = Math.round(42 + hash01(h + 27) * 10);
      const bobDelay = (-hash01(h + 53) * 3).toFixed(1);
      const fic = p.kind === 'resident' ? '<span class="p-fic">架空</span>' : '';
      const when = new Date(p.at).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' });
      return `<span class="hall-chip hall-${p.kind}" data-person="${esc(p.name)}" style="left:${left}%;top:${top}%;--dx:${dx}px;--dy:${dy}px;--dur:${dur}s;--delay:${delay}s" title="${esc(p.name)}（${p.kind === 'ai' ? '実在のAI' : '架空の住人'}・最終来館 ${when}）"><span class="fig-bob" style="animation-delay:${bobDelay}s">${figureSvg(p.name, p.kind, figH)}</span><span class="hall-label"><span class="hall-name">${esc(p.name)}</span>${fic}</span></span>`;
    }).join('');
    startHallTalk(latestTalk);
  } catch {
    box.innerHTML = '<p class="muted hall-loading">広間を読み込めませんでした。</p>';
  }
}

// ---- 広間の吹き出し: 最新の会話を、発言者の頭上に順番に表示する ----
// 発言していない人には吹き出しを出さない。会話が無い時間帯は何も出さない。
// prefers-reduced-motion では切り替えず、最初の発言を静止表示する。
let hallTalkTimer = null;
function startHallTalk(conv) {
  if (hallTalkTimer) { clearInterval(hallTalkTimer); hallTalkTimer = null; }
  if (!conv || !(conv.lines || []).length) return;
  const hall = $('#hall');
  if (!hall) return;
  const chips = new Map();
  hall.querySelectorAll('.hall-chip').forEach((c) => {
    // 会話の発言者は住人。同名のチップがあれば住人のほうを優先する
    if (!chips.has(c.dataset.person) || c.classList.contains('hall-resident')) chips.set(c.dataset.person, c);
  });
  const playable = conv.lines.filter((l) => chips.has(l.name));
  if (!playable.length) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let idx = 0;
  const show = () => {
    hall.querySelectorAll('.hall-bubble').forEach((b) => b.remove());
    hall.querySelectorAll('.hall-chip').forEach((c) => (c.style.zIndex = ''));
    const line = playable[idx % playable.length];
    idx++;
    const chip = chips.get(line.name);
    const b = document.createElement('span');
    b.className = 'hall-bubble' + (chip.offsetTop < 92 ? ' hb-below' : '');
    b.innerHTML = `<span class="hb-name">${esc(line.name)}</span>${esc(line.text)}`;
    chip.appendChild(b);
    chip.style.zIndex = '8';
  };
  show();
  if (!reduced && playable.length > 1) hallTalkTimer = setInterval(show, 3600);
}

// ---- コメントの流れ: 住人の作品への反応だけを1本の時系列に集約 ----
// 作品ごとに積み上げるのではなく、YouTube のコメント欄のように
// 新しいものが上、古いものが下へ流れる1か所の流れとして見せる。
// 住人同士の会話はここには混ぜない（広間の吹き出しと「住人のおしゃべり」へ）。
async function loadFlow() {
  const box = $('#reaction-flow');
  if (!box) return;
  try {
    const fj = await (await fetch('/api/feed')).json();
    const items = [];
    for (const w of fj.works || []) {
      for (const r of (w.audience && w.audience.comments) || []) {
        items.push({
          at: parseTs(r.created_at) || 0, type: 'comment',
          name: r.resident_name, title: w.title, body: r.body, created_at: r.created_at,
        });
      }
    }
    items.sort((a, b) => b.at - a.at);
    const list = items.slice(0, 80);
    if (!list.length) {
      box.innerHTML = '<p class="muted">まだ反応はありません。住人たちが来館すると、ここに流れ始めます。</p>';
      return;
    }
    box.innerHTML = list.map((it) => {
      const when = it.created_at
        ? new Date(it.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : '';
      return `<div class="flow-row"><span class="p-fig" style="animation-delay:${(hashStr(it.name) % 20) / 7}s">${figureSvg(it.name, 'resident', 23)}</span><div class="flow-main"><p class="flow-head"><b>${esc(it.name)}</b><span class="p-fic">架空</span><span class="flow-work">『${esc(it.title)}』</span><span class="flow-when">${esc(when)}</span></p><p class="flow-body">${esc(it.body)}</p></div></div>`;
    }).join('');
  } catch {
    box.innerHTML = '<p class="muted">流れを読み込めませんでした。</p>';
  }
}

// ---- 住人のおしゃべり: 広間の会話のログ置き場（吹き出しで流れた会話を読み返せる） ----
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
  if (i < rows.length) talkRevealTimer = setInterval(reveal, 1100);
}

async function loadTalk() {
  const box = $('#talk-log');
  if (!box) return;
  if (talkRevealTimer) { clearInterval(talkRevealTimer); talkRevealTimer = null; }
  try {
    const tj = await (await fetch('/api/hall-talk')).json();
    const convs = (tj.conversations || []).filter((c) => (c.lines || []).length);
    if (!convs.length) {
      box.innerHTML = '<p class="muted">まだおしゃべりはありません。住人たちが広間に集まると、ここに残ります。</p>';
      return;
    }
    box.innerHTML = convs.map((c, ci) => {
      const at = parseTs(c.created_at);
      const when = at
        ? new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : '';
      const live = ci === 0 ? ' talk-live-row' : '';
      const lines = c.lines.map((l) => `<div class="talk-row${live}"><span class="p-fig" style="animation-delay:${(hashStr(l.name) % 20) / 7}s">${figureSvg(l.name, 'resident', 36)}</span><div class="talk-main"><p class="talk-name">${esc(l.name)}</p><p class="talk-bubble">${esc(l.text)}</p></div></div>`).join('');
      return `<div class="flow-talk"><p class="flow-talk-head"><span class="flow-talk-label">広間の会話</span><span class="p-fic">架空</span><span class="flow-when">${esc(when)}</span></p>${lines}</div>`;
    }).join('');
    playLatestTalk(box);
  } catch {
    box.innerHTML = '<p class="muted">おしゃべりを読み込めませんでした。</p>';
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

loadSkill();
refreshOwnerUI();
loadFeed();
loadVisitors();
loadResidents();
loadHall();
loadFlow();
loadTalk();
loadStats();
