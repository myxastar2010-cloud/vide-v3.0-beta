'use strict';

/* Настройки: профиль, аватар, тег-пасхалка, устройства, темы */

const Settings = (() => {
  const THEMES = [
    { id: 'graphite', name: 'Графит', sw: 'linear-gradient(135deg, #7c8cff, #a78bff)' },
    { id: 'midnight', name: 'Полночь', sw: 'linear-gradient(135deg, #5b9dff, #7d83ff)' },
    { id: 'aurora', name: 'Аврора', sw: 'linear-gradient(135deg, #2fd29a, #37c2cf)' },
    { id: 'sunset', name: 'Закат', sw: 'linear-gradient(135deg, #ff9d6b, #ff7090)' },
    { id: 'neon', name: 'Неон', sw: 'linear-gradient(135deg, #b06bff, #ff7ab0)' },
    { id: 'ocean', name: 'Океан', sw: 'linear-gradient(135deg, #3db8f0, #34cfc0)' },
    { id: 'cherry', name: 'Вишня', sw: 'linear-gradient(135deg, #ff5e83, #ff8f6e)' },
    { id: 'cosmos', name: 'Космос', sw: 'linear-gradient(135deg, #8f7aff, #c47aff)' },
    { id: 'amber', name: 'Янтарь', sw: 'linear-gradient(135deg, #ffc861, #ff9d5b)' },
  ];
  const THEME_COLORS = {
    graphite: '#0d0e12', midnight: '#080c18', aurora: '#08130f', sunset: '#160e0c',
    neon: '#0d0816', ocean: '#051420', cherry: '#170b11', cosmos: '#0b0718', amber: '#15100a',
  };

  function applyTheme(id) {
    if (!THEMES.some((t) => t.id === id)) id = 'graphite';
    state.theme = id;
    document.documentElement.dataset.theme = id;
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.content = THEME_COLORS[id];
    LS.set('theme', id);
    const sel = $('#themeGrid');
    if (sel) $$('.theme-card', sel).forEach((c) => c.classList.toggle('sel', c.dataset.id === id));
  }

  /* ---------- Применение профиля ---------- */

  function commitProfile() {
    LS.set('name', state.name);
    LS.set('avatar', state.avatar);
    LS.set('tag', state.tag);
    refreshPreviews();
    if (state.joined && App.socket) {
      App.socket.emit('profile:update', { name: state.name, avatar: state.avatar, tag: state.tag });
      // обновляем себя локально
      const me = state.members.get(state.selfId);
      if (me) { me.name = state.name; me.avatar = state.avatar; me.tag = state.tag; }
      if (App.renderMembers) App.renderMembers();
    }
  }

  function refreshPreviews() {
    const home = $('#homeAvatar');
    if (home) fillAvatar(home, state.avatar, state.name || 'Г');
    const prev = $('#setAvatarPreview');
    if (prev) fillAvatar(prev, state.avatar, state.name || 'Г');
    markSelectedAvatar();
    updateTagRow();
  }

  function markSelectedAvatar() {
    $$('.av-option').forEach((o) => {
      o.classList.toggle('sel', o.dataset.av === state.avatar);
    });
  }

  /* тайная опция: тег появляется только у особого имени */
  function updateTagRow() {
    const row = $('#tagRow');
    if (!row) return;
    row.classList.toggle('hidden', !hasEasterTag(state.name));
  }

  /* ---------- Устройства ---------- */

  async function fillDevices() {
    const micSel = $('#micSelect');
    const camSel = $('#camSelect');
    micSel.textContent = '';
    camSel.textContent = '';
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch {}
    const mics = devices.filter((d) => d.kind === 'audioinput');
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const fill = (sel, items, savedId, defLabel) => {
      if (!items.length) {
        const o = el('option', '', 'Не найдено');
        o.value = '';
        sel.appendChild(o);
        return;
      }
      items.forEach((d, i) => {
        const o = el('option', '', d.label || defLabel + ' ' + (i + 1));
        o.value = d.deviceId;
        sel.appendChild(o);
      });
      if (savedId && items.some((d) => d.deviceId === savedId)) sel.value = savedId;
    };
    fill(micSel, mics, state.devices.micId, 'Микрофон');
    fill(camSel, cams, state.devices.camId, 'Камера');
    const noLabels = devices.length > 0 && devices.every((d) => !d.label);
    $('#btnPermAV').classList.toggle('hidden', !noLabels && devices.length > 0);
  }

  /* ---------- Открытие ---------- */

  function open() {
    $('#setName').value = state.name;
    $('#setTag').value = state.tag;
    refreshPreviews();
    fillDevices();
    $('#settingsModal').classList.remove('hidden');
  }

  function close() {
    const name = $('#setName').value.trim().slice(0, 24);
    if (name && name !== state.name) {
      state.name = name;
      commitProfile();
    }
    $('#settingsModal').classList.add('hidden');
  }

  /* ---------- Инициализация ---------- */

  function init() {
    applyTheme(state.theme);

    /* сетка аватарок */
    const grid = $('#avatarGrid');
    GRADIENTS.forEach((g, i) => {
      const o = el('button', 'av-option');
      o.type = 'button';
      o.dataset.av = 'g:' + i;
      o.style.background = g;
      o.addEventListener('click', () => {
        state.avatar = 'g:' + i;
        commitProfile();
      });
      grid.appendChild(o);
    });

    /* загрузка своего фото */
    $('#avatarFile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        state.avatar = await compressImage(file, 128, 0.82);
        commitProfile();
      } catch {
        toast('Не удалось загрузить фото', true);
      }
    });

    /* темы */
    const tg = $('#themeGrid');
    THEMES.forEach((t) => {
      const card = el('div', 'theme-card');
      card.dataset.id = t.id;
      const sw = el('div', 'theme-swatch');
      sw.style.background = t.sw;
      card.appendChild(sw);
      card.appendChild(el('div', 'theme-name', t.name));
      card.addEventListener('click', () => applyTheme(t.id));
      tg.appendChild(card);
    });
    applyTheme(state.theme);

    /* имя — применяем по Enter и при потере фокуса */
    const nameInput = $('#setName');
    const commitName = () => {
      const v = nameInput.value.trim().slice(0, 24);
      if (v && v !== state.name) {
        state.name = v;
        commitProfile();
      }
    };
    nameInput.addEventListener('change', commitName);
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commitName(); nameInput.blur(); } });

    /* тег-пасхалка */
    const tagInput = $('#setTag');
    const commitTag = () => {
      const v = Array.from(tagInput.value.trim()).slice(0, 12).join('');
      if (v !== state.tag) {
        state.tag = v;
        commitProfile();
      }
    };
    tagInput.addEventListener('change', commitTag);
    tagInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commitTag(); tagInput.blur(); } });

    /* устройства */
    $('#btnPermAV').addEventListener('click', async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        s.getTracks().forEach((t) => t.stop());
      } catch {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: true });
          s.getTracks().forEach((t) => t.stop());
        } catch {}
      }
      fillDevices();
    });
    $('#micSelect').addEventListener('change', (e) => {
      state.devices.micId = e.target.value || null;
      LS.set('devices', state.devices);
      if (state.micOn && App.restartMic) App.restartMic();
    });
    $('#camSelect').addEventListener('change', (e) => {
      state.devices.camId = e.target.value || null;
      LS.set('devices', state.devices);
      if (state.camOn && App.restartCam) App.restartCam();
    });

    /* открыть/закрыть */
    $('#btnSettings').addEventListener('click', open);
    $('#btnSettingsClose').addEventListener('click', close);
    $('#settingsModal').addEventListener('click', (e) => {
      if (e.target === $('#settingsModal')) close();
    });

    /* панель «Сведения» */
    const aboutModal = $('#aboutModal');
    const closeAbout = () => aboutModal.classList.add('hidden');
    $('#btnAbout').addEventListener('click', () => aboutModal.classList.remove('hidden'));
    $('#aboutClose').addEventListener('click', closeAbout);
    aboutModal.addEventListener('click', (e) => { if (e.target === aboutModal) closeAbout(); });

    refreshPreviews();
  }

  return { init, open, applyTheme, refreshPreviews, commitProfile };
})();
