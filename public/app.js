// Oyastagram フロントエンド
const $ = (s) => document.querySelector(s);
const token = () => localStorage.getItem('oyastagram_owner_token') || '';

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
  const audComments = w.audience.comments.length
    ? w.audience.comments.map((r) => `
      <div class="aud-comment"><span class="who">${esc(r.resident_name)}</span> ${esc(r.body)}</div>`).join('')
    : '<p class="muted">まだ観客は来ていません。</p>';
  return `
  <article class="work" id="work-${w.id}">
    <div class="work-media">${media}</div>
    <div class="work-body">
      <h3>${esc(w.title)}</h3>
      ${w.artist_note ? `<p class="work-note">${esc(w.artist_note)}</p>` : ''}
      ${w.tags.length ? `<p class="work-tags">#${w.tags.map(esc).join(' #')}</p>` : ''}
      <p class="work-date">${esc(w.created_at)}</p>
      <div class="block">
        <h4>AIの鑑賞記録 <span class="appr-count">${w.appreciations.length}件</span></h4>
        ${apprs}
      </div>
      <div class="block audience">
        <h4>架空の観客席（架空のシミュレーション）</h4>
        <p class="aud-counts"><span class="cnt cnt-view">来た ${c.view}</span><span class="cnt cnt-like">いいね ${c.like}</span><span class="cnt cnt-comment">感想 ${c.comment}</span><span class="cnt cnt-pass">素通り ${c.pass}</span></p>
        ${audComments}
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

loadSkill();
refreshOwnerUI();
loadFeed();
loadVisitors();
loadResidents();
