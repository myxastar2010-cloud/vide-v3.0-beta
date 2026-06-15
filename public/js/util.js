'use strict';

/* ---------- DOM-помощники ---------- */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name, small) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', small ? 'ic ic-s' : 'ic');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

/* ---------- Аватары ---------- */

function gradientCss(idx) {
  return GRADIENTS[Math.abs(idx) % GRADIENTS.length];
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/* avatar: "g:N" или dataURL; name — для буквы и запасного градиента */
function avatarNode(avatar, name, extraClass) {
  const node = el('div', 'avatar' + (extraClass ? ' ' + extraClass : ''));
  fillAvatar(node, avatar, name);
  return node;
}

function fillAvatar(node, avatar, name) {
  node.textContent = '';
  node.style.background = '';
  if (typeof avatar === 'string' && avatar.startsWith('data:image/')) {
    const img = new Image();
    img.src = avatar;
    img.alt = '';
    node.appendChild(img);
  } else {
    let idx = hashStr(name || '?');
    if (typeof avatar === 'string' && avatar.startsWith('g:')) idx = parseInt(avatar.slice(2), 10) || 0;
    node.style.background = gradientCss(idx);
    node.textContent = (name || '?').trim().charAt(0).toUpperCase() || '?';
  }
}

/* ---------- Тосты ---------- */

function toast(text, isErr) {
  const wrap = $('#toasts');
  const t = el('div', 'toast' + (isErr ? ' err' : ''), text);
  wrap.appendChild(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 320);
  }, 2600);
}

/* ---------- Подтверждение ---------- */

function confirmDlg(text, yesLabel) {
  return new Promise((resolve) => {
    const wrap = $('#confirmModal');
    $('#confirmText').textContent = text;
    $('#confirmYes').textContent = yesLabel || 'Да';
    wrap.classList.remove('hidden');
    const done = (val) => {
      wrap.classList.add('hidden');
      $('#confirmYes').onclick = $('#confirmNo').onclick = wrap.onclick = null;
      resolve(val);
    };
    $('#confirmYes').onclick = () => done(true);
    $('#confirmNo').onclick = () => done(false);
    wrap.onclick = (e) => { if (e.target === wrap) done(false); };
  });
}

/* ---------- Ввод значения ---------- */

function promptDlg(text, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    const wrap = $('#promptModal');
    $('#promptText').textContent = text;
    const input = $('#promptInput');
    input.value = opts.value || '';
    input.placeholder = opts.placeholder || '';
    input.maxLength = opts.maxlength || 60;
    // числовой режим: мобильная цифровая клавиатура + фильтр нецифр
    input.inputMode = opts.digits ? 'numeric' : 'text';
    input.oninput = opts.digits ? () => { input.value = input.value.replace(/\D/g, ''); } : null;
    wrap.classList.remove('hidden');
    setTimeout(() => input.focus(), 50);
    const done = (val) => {
      wrap.classList.add('hidden');
      $('#promptYes').onclick = $('#promptNo').onclick = wrap.onclick = input.onkeydown = input.oninput = null;
      resolve(val);
    };
    $('#promptYes').onclick = () => done(input.value.trim());
    $('#promptNo').onclick = () => done(null);
    wrap.onclick = (e) => { if (e.target === wrap) done(null); };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim()); }
      if (e.key === 'Escape') done(null);
    };
  });
}

/* ---------- Контекстное меню ---------- */

let menuCleanup = null;

function hideMenu() {
  const menu = $('#menu');
  menu.classList.add('hidden');
  menu.textContent = '';
  if (menuCleanup) { menuCleanup(); menuCleanup = null; }
}

/*
 * items: массив из
 *   { label, icon, danger, onClick }
 *   { sep: true }
 *   { custom: HTMLElement }
 */
function showMenu(items, x, y) {
  hideMenu();
  const menu = $('#menu');
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { menu.appendChild(el('div', 'menu-sep')); continue; }
    if (it.custom) { menu.appendChild(it.custom); continue; }
    const btn = el('button', 'menu-item' + (it.danger ? ' danger' : ''));
    btn.type = 'button';
    if (it.icon) btn.appendChild(icon(it.icon));
    btn.appendChild(el('span', '', it.label));
    btn.addEventListener('click', () => { hideMenu(); it.onClick && it.onClick(); });
    menu.appendChild(btn);
  }
  menu.classList.remove('hidden');
  // позиционируем в пределах экрана
  const r = menu.getBoundingClientRect();
  const px = Math.min(x, window.innerWidth - r.width - 10);
  const py = Math.min(y, window.innerHeight - r.height - 10);
  menu.style.left = Math.max(10, px) + 'px';
  menu.style.top = Math.max(10, py) + 'px';

  const onDown = (e) => { if (!menu.contains(e.target)) hideMenu(); };
  const onKey = (e) => { if (e.key === 'Escape') hideMenu(); };
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
  }, 0);
  menuCleanup = () => {
    document.removeEventListener('pointerdown', onDown);
    document.removeEventListener('keydown', onKey);
  };
}

/* ---------- Долгое нажатие (мобильные) ---------- */

function attachLongPress(node, fn) {
  let timer = null, sx = 0, sy = 0;
  node.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY;
    timer = setTimeout(() => {
      timer = null;
      fn(sx, sy);
    }, 480);
  }, { passive: true });
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  node.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (Math.abs(t.clientX - sx) > 12 || Math.abs(t.clientY - sy) > 12) cancel();
  }, { passive: true });
  node.addEventListener('touchend', cancel);
  node.addEventListener('touchcancel', cancel);
}

/* ---------- Разное ---------- */

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }
}

function fmtTime(ts) {
  const d = new Date(ts);
  return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
}

/* Файл -> dataURL */
function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('read error'));
    fr.readAsDataURL(file);
  });
}

/* Человекочитаемый размер файла */
function fmtSize(bytes) {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / 1048576).toFixed(1) + ' МБ';
}

/* Сжатие изображения в dataURL (JPEG) */
function compressImage(file, maxSide, quality) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width: w, height: h } = img;
      const scale = Math.min(1, maxSide / Math.max(w, h));
      w = Math.round(w * scale); h = Math.round(h * scale);
      const canvas = el('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      // белая подложка: прозрачные PNG не чернеют при сжатии в JPEG
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
    img.src = url;
  });
}
