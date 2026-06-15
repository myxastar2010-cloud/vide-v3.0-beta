'use strict';

/* Главный модуль: подключение, участники, медиа, сцена */

(() => {
  const socket = io({ transports: ['websocket', 'polling'] });
  App.socket = socket;

  /* потоки */
  let micStream = null;
  let camStream = null;
  let screenStream = null;          // локальная трансляция
  const remoteScreens = new Map();  // peerId -> stream (живёт, пока жив peer)
  const camStreams = new Map();     // peerId -> stream
  const speaking = new Set();       // кто сейчас говорит (id или 'self')

  let uiHideTimer = null;
  let micFlashTimer = null;
  let pseudoFs = false;
  let micBusy = false;
  let camBusy = false;

  const IS_TOUCH = window.matchMedia('(pointer: coarse)').matches;
  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  /* ============================================================
     ВХОД И ВЫХОД
     ============================================================ */

  function profilePayload() {
    return { name: state.name || 'Гость', avatar: state.avatar, tag: state.tag, uid: state.uid, secret: state.secret };
  }

  function enterRoom(snapshot) {
    state.joined = true;
    state.code = snapshot.code;
    state.selfId = snapshot.selfId;
    state.hostId = snapshot.hostId;
    state.members = new Map(snapshot.members.map((m) => [m.id, m]));
    state.screenSharerId = snapshot.screenSharerId;
    state.pinnedId = snapshot.pinnedId || null;

    $('#codeText').textContent = state.code;
    history.replaceState(null, '', '?room=' + state.code);
    document.body.classList.remove('on-home');

    $('#home').classList.add('hidden');
    $('#room').classList.remove('hidden');
    setMobileTab('view');

    Chat.reset(snapshot.messages);
    renderMembers();
    renderStage();
    updateControls();

    // соединяемся со всеми, кто уже в комнате
    for (const m of state.members.values()) {
      if (m.id !== state.selfId) RTC.ensurePeer(m.id);
    }
  }

  function resetToHome(message) {
    state.joined = false;
    RTC.closeAll();
    stopMicTracks();
    stopCamTracks();
    stopShareLocal(false);
    remoteScreens.clear();
    camStreams.clear();
    tileVideos.clear();
    speaking.clear();
    peerConnState.clear();
    warnedPeers.clear();
    state.members.clear();
    state.msgs.clear();
    state.msgOrder = [];
    state.micOn = false;
    state.camOn = false;
    state.deafened = false;
    RTC.setDeafened(false);
    state.screenSharerId = null;
    state.code = null;
    state.pinnedId = null;
    Chat.cancelEdit();
    exitFs();
    $('#chatList').textContent = '';
    $('#typingRow').textContent = '';
    $('#membersList').textContent = '';
    $('#camStrip').textContent = '';
    $('#camStrip').classList.add('hidden');
    $('#fsToasts').textContent = '';
    $('#room').classList.add('hidden');
    $('#home').classList.remove('hidden');
    document.body.classList.add('on-home');
    history.replaceState(null, '', location.pathname);
    updateControls();
    renderStage();
    if (message) toast(message);
  }

  function join(kind, code) {
    if (!state.name) {
      const v = $('#homeName').value.trim().slice(0, 24);
      if (v) { state.name = v; LS.set('name', v); }
    }
    if (!state.name) {
      toast('Введите ваше имя', true);
      $('#homeName').focus();
      return;
    }
    RTC.warmup();
    const payload = profilePayload();
    if (kind === 'create') {
      socket.emit('room:create', payload, onJoinAck);
    } else {
      socket.emit('room:join', { ...payload, code }, onJoinAck);
    }
  }

  function onJoinAck(res) {
    if (!res) return toast('Нет ответа от сервера', true);
    if (res.error) return toast(res.error, true);
    enterRoom(res);
  }

  /* ============================================================
     УЧАСТНИКИ
     ============================================================ */

  function roleBadge(m) {
    const out = [];
    if (m.id === state.hostId) {
      const b = el('span', 'badge badge-host');
      b.appendChild(icon('crown', true));
      b.title = 'Админ комнаты';
      out.push(b);
    }
    if (hasEasterTag(m.name)) {
      const t = el('span', 'badge badge-tag', m.tag || 'особенная');
      out.push(t);
    }
    return out;
  }

  function statusIcons(m) {
    const box = el('span', 'm-icons');
    if (m.deafened) {
      const d = icon('deafen-off', true);
      d.classList.add('deaf-ic');
      d.setAttribute('title', 'Не слышит участников');
      box.appendChild(d);
    }
    const mic = icon(m.micOn ? 'mic' : 'mic-off', true);
    if (!m.micOn) mic.classList.add('mic-off');
    box.appendChild(mic);
    return box;
  }

  function nameLine(m) {
    const line = el('span', 'm-name');
    line.appendChild(el('span', '', m.name));
    if (m.id === state.selfId) line.appendChild(el('span', 'm-you', '(вы)'));
    for (const b of roleBadge(m)) line.appendChild(b);
    return line;
  }

  /* цветная точка соединения: зелёная — связь есть (голос/видео идут),
     жёлтая — устанавливается, красная — не удалось (нужен TURN/перезаход).
     у себя не показываем — соединения с самим собой нет */
  const peerConnState = new Map(); // id -> RTCPeerConnectionState
  function connDot(m) {
    if (m.id === state.selfId) return null;
    const st = peerConnState.get(m.id) || 'new';
    let cls = 'pending', title = 'Соединение устанавливается…';
    if (st === 'connected' || st === 'completed') { cls = 'ok'; title = 'Связь установлена'; }
    else if (st === 'failed' || st === 'disconnected' || st === 'closed') { cls = 'bad'; title = 'Нет прямой связи — голос и видео могут не доходить'; }
    const dot = el('span', 'conn-dot conn-' + cls);
    dot.title = title;
    return dot;
  }

  function memberRow(m) {
    const row = el('div', 'member-row');
    row.dataset.id = m.id;
    const wrap = el('div', 'avatar-wrap');
    if (speaking.has(m.id === state.selfId ? 'self' : m.id)) wrap.classList.add('speaking');
    const av = avatarNode(m.avatar, m.name);
    makeAvatarClickable(av, m.avatar, m.name);
    wrap.appendChild(av);
    row.appendChild(wrap);
    row.appendChild(nameLine(m));
    const icons = statusIcons(m);
    const dot = connDot(m);
    if (dot) icons.insertBefore(dot, icons.firstChild);
    row.appendChild(icons);
    bindMemberMenu(row, m);
    return row;
  }

  /* кэш видеоэлементов камер: при обновлении списка участников
     плитки не пересоздаются и видео не мерцает */
  const tileVideos = new Map(); // memberId -> <video>
  function tileVideo(id, stream) {
    let v = tileVideos.get(id);
    if (!v) {
      v = document.createElement('video');
      v.autoplay = true;
      v.playsInline = true;
      v.muted = true; // звук идёт через голосовые элементы, не через плитку
      tileVideos.set(id, v);
    }
    // После выключения/повторного включения камеры дорожка переиспользуется
    // через replaceTrack и НЕ вызывает ontrack заново — поэтому зрители
    // видели застывший кадр (v16) или чёрный экран (v17). Лечим так:
    //   • другой поток — просто привязываем;
    //   • тот же поток, но видео встало (пауза/конец/нет данных) —
    //     принудительно пересобираем конвейер (null → поток), иначе
    //     браузер считает «ничего не изменилось» и кадр не оживает.
    if (v.srcObject !== stream) {
      try { v.srcObject = stream; } catch {}
    } else if (v.paused || v.ended || v.readyState === 0) {
      try { v.srcObject = null; v.srcObject = stream; } catch {}
    }
    const p = v.play();
    if (p) p.catch(() => {});
    return v;
  }

  function memberTile(m, stream, mini) {
    const tile = el('div', 'member-tile');
    tile.dataset.id = m.id;
    if (speaking.has(m.id === state.selfId ? 'self' : m.id)) tile.classList.add('speaking');
    tile.appendChild(tileVideo(m.id, stream));
    const chip = el('div', 'tile-name');
    const av = avatarNode(m.avatar, m.name);
    av.style.width = '20px';
    av.style.height = '20px';
    av.style.fontSize = '9px';
    makeAvatarClickable(av, m.avatar, m.name);
    chip.appendChild(av);
    const nm = el('span', '', m.name + (m.id === state.selfId ? ' (вы)' : ''));
    chip.appendChild(nm);
    if (m.deafened) {
      const d = icon('deafen-off', true);
      d.classList.add('deaf-ic');
      chip.appendChild(d);
    }
    const mic = icon(m.micOn ? 'mic' : 'mic-off', true);
    if (!m.micOn) mic.classList.add('mic-off');
    chip.appendChild(mic);
    const dot = connDot(m);
    if (dot) chip.appendChild(dot);
    tile.appendChild(chip);
    if (!mini) bindMemberMenu(tile, m);
    return tile;
  }

  function streamFor(m) {
    if (m.id === state.selfId) return state.camOn ? camStream : null;
    return camStreams.get(m.id) || null;
  }

  function renderMembers() {
    const listNode = $('#membersList');
    const strip = $('#camStrip');
    listNode.textContent = '';
    strip.textContent = '';

    const members = Array.from(state.members.values());
    // админ всегда сверху
    members.sort((a, b) => (a.id === state.hostId ? -1 : 0) - (b.id === state.hostId ? -1 : 0));

    const withCam = members.filter((m) => m.camOn && streamFor(m));
    const inline = new Set(withCam.slice(0, 2).map((m) => m.id));
    const extra = withCam.slice(2);

    for (const m of members) {
      if (inline.has(m.id)) listNode.appendChild(memberTile(m, streamFor(m)));
      else listNode.appendChild(memberRow(m));
    }
    // блок участников растёт, когда включены камеры
    $('#membersCard').classList.toggle('grown', inline.size > 0);

    // дополнительные камеры — под чатом, с прокруткой
    strip.classList.toggle('hidden', extra.length === 0);
    for (const m of extra) strip.appendChild(memberTile(m, streamFor(m)));

    renderFsStrip();
  }

  /* ---------- Контекстное меню участника ---------- */

  function bindMemberMenu(node, m) {
    const open = (x, y) => openMemberMenu(m.id, x, y);
    // ПКМ на десктопе, долгое нажатие на мобильных. Обычный левый клик
    // меню НЕ открывает (это было неожиданно для пользователя).
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      open(e.clientX, e.clientY);
    });
    attachLongPress(node, open);
  }

  function selfPing() {
    return new Promise((resolve) => {
      const t = performance.now();
      let done = false;
      try {
        socket.emit('rtt', () => { done = true; resolve(Math.round(performance.now() - t)); });
      } catch { resolve(null); return; }
      setTimeout(() => { if (!done) resolve(null); }, 2000);
    });
  }

  function openMemberMenu(id, x, y) {
    const m = state.members.get(id);
    if (!m) return;
    const items = [];
    const self = id === state.selfId;

    /* пинг — показываем для любого участника, в т.ч. для себя
       (свой пинг = задержка до сервера, чужой = задержка прямого канала) */
    const pingRow = el('div', 'menu-ping');
    const bars = el('span', 'sig-bars');
    bars.appendChild(el('i')); bars.appendChild(el('i')); bars.appendChild(el('i'));
    pingRow.appendChild(bars);
    const pingVal = el('span', '', 'Пинг: измеряем…');
    pingRow.appendChild(pingVal);
    items.push({ custom: pingRow });
    (async () => {
      const ms = self ? await selfPing() : await RTC.getPing(id);
      const text = ms == null ? (self ? 'нет данных' : 'связь устанавливается') : ms + ' мс';
      pingVal.textContent = 'Пинг: ' + text;
      // качество: 3 полоски зелёные (<80мс), 2 жёлтые (<200мс), 1 красная (хуже/нет)
      let q = 0;
      if (ms != null) q = ms <= 80 ? 3 : ms <= 200 ? 2 : 1;
      bars.classList.remove('q1', 'q2', 'q3');
      if (q) bars.classList.add('q' + q);
    })();

    /* громкость участника — индивидуально для меня:
       0–200%, по умолчанию 100% ровно посередине, как в Discord */
    if (!self) {
      const vol = el('div', 'menu-vol');
      const label = el('div', 'menu-vol-label');
      const cur = Math.round(Math.min(2, Math.max(0, state.volumes.get(m.uid) ?? 1)) * 100);
      label.appendChild(el('span', '', 'Громкость'));
      const valSpan = el('span', '', cur + '%');
      label.appendChild(valSpan);
      vol.appendChild(label);
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '0'; range.max = '200'; range.step = '5'; range.value = String(cur);
      range.className = 'vol-range';
      range.addEventListener('input', () => {
        const v = parseInt(range.value, 10) / 100;
        valSpan.textContent = range.value + '%';
        state.volumes.set(m.uid, v);
        RTC.setVolume(id, v);
      });
      range.addEventListener('dblclick', () => {
        range.value = '100';
        range.dispatchEvent(new Event('input'));
      });
      vol.appendChild(range);
      items.push({ custom: vol });
    }

    if (!self && isSelfHost()) {
      items.push({ sep: true });
      items.push({
        label: 'Сделать администратором', icon: 'crown',
        onClick: async () => {
          if (await confirmDlg(
            `Назначить ${m.name} администратором? Вы перестанете быть админом: больше нельзя будет вести трансляцию и управлять комнатой.`,
            'Назначить')) {
            socket.emit('admin:transfer', { id });
          }
        },
      });
      items.push({
        label: 'Исключить из комнаты', icon: 'kick', danger: true,
        onClick: async () => {
          if (await confirmDlg(`Исключить ${m.name} из комнаты?`, 'Исключить')) {
            socket.emit('admin:kick', { id });
          }
        },
      });
    }
    if (!items.length) return;
    showMenu(items, x, y);
  }

  /* ---------- Просмотр аватара (увеличение + скачивание) ---------- */

  /* делаем аватар кликабельным: по нажатию открывается крупно, рядом —
     кнопка скачать (как у фото в чате) */
  function makeAvatarClickable(node, avatar, name) {
    node.classList.add('av-clickable');
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      openAvatarViewer(avatar, name);
    });
  }
  App.makeAvatarClickable = makeAvatarClickable;

  /* готовим картинку для скачивания: фото — как есть; нарисованный градиент —
     рендерим в PNG (диагональный градиент + буква имени) */
  function avatarDownload(avatar, name) {
    const safe = (name || 'avatar').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 32) || 'avatar';
    if (typeof avatar === 'string' && avatar.startsWith('data:image/')) {
      const ext = avatar.slice(11, 14).includes('png') ? 'png' : 'jpg';
      return { url: avatar, filename: 'avatar_' + safe + '.' + ext };
    }
    try {
      const css = (typeof avatar === 'string' && avatar.startsWith('g:'))
        ? GRADIENTS[(parseInt(avatar.slice(2), 10) || 0) % GRADIENTS.length]
        : GRADIENTS[hashStr(name || '?') % GRADIENTS.length];
      const cols = (css.match(/#[0-9a-fA-F]{3,8}/g) || ['#5b6cff', '#8a5bff']);
      const c1 = cols[cols.length - 2] || '#5b6cff';
      const c2 = cols[cols.length - 1] || '#8a5bff';
      const S = 512;
      const cv = document.createElement('canvas');
      cv.width = S; cv.height = S;
      const ctx = cv.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, S, S);
      g.addColorStop(0, c1); g.addColorStop(1, c2);
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
      ctx.fillStyle = 'rgba(255,255,255,.95)';
      ctx.font = '700 240px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,.3)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
      ctx.fillText((name || '?').trim().charAt(0).toUpperCase() || '?', S / 2, S / 2 + 10);
      return { url: cv.toDataURL('image/png'), filename: 'avatar_' + safe + '.png' };
    } catch {
      return null;
    }
  }

  function openAvatarViewer(avatar, name) {
    const wrap = $('#avatarViewer');
    const big = $('#avBig');
    fillAvatar(big, avatar, name);
    $('#avName').textContent = name || '';
    const dl = $('#avDownload');
    const info = avatarDownload(avatar, name);
    if (info) {
      dl.classList.remove('hidden');
      dl.href = info.url;
      dl.setAttribute('download', info.filename);
    } else {
      dl.classList.add('hidden');
    }
    wrap.classList.remove('hidden');
  }
  function closeAvatarViewer() { $('#avatarViewer').classList.add('hidden'); }
  App.closeAvatarViewer = closeAvatarViewer;

  /* ============================================================
     МИКРОФОН / КАМЕРА / ЗВУК
     ============================================================ */

  function stopMicTracks() {
    if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
    RTC.setMic(null);
  }

  function stopCamTracks() {
    if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
    RTC.setCam(null);
  }

  function mediaErrorText(e, kind) {
    const what = kind === 'mic' ? 'микрофону' : 'камере';
    if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
      return `Доступ к ${what} запрещён — разрешите его в настройках браузера`;
    }
    if (e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError')) {
      return kind === 'mic' ? 'Микрофон не найден' : 'Камера не найдена';
    }
    if (e && e.name === 'NotReadableError') {
      return kind === 'mic' ? 'Микрофон занят другим приложением' : 'Камера занята другим приложением';
    }
    return `Нет доступа к ${what}`;
  }

  async function getMic() {
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (state.devices.micId) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: state.devices.micId } } });
      } catch {
        // выбранное устройство пропало — пробуем любое
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio: base });
  }

  async function getCam() {
    const base = { width: { ideal: 1280 }, height: { ideal: 720 } };
    if (state.devices.camId) {
      try {
        return await navigator.mediaDevices.getUserMedia({ video: { ...base, deviceId: { exact: state.devices.camId } } });
      } catch {
        // выбранное устройство пропало — пробуем любое
      }
    }
    return navigator.mediaDevices.getUserMedia({ video: base });
  }

  async function toggleMic() {
    if (micBusy) return;
    micBusy = true;
    try {
      if (state.micOn) {
        state.micOn = false;
        stopMicTracks();
      } else {
        RTC.warmup();
        stopMicTracks(); // страховка от осиротевших дорожек
        try {
          micStream = await getMic();
          RTC.setMic(micStream.getAudioTracks()[0]);
          state.micOn = true;
        } catch (e) {
          toast(mediaErrorText(e, 'mic'), true);
          return;
        }
      }
      socket.emit('media:state', { micOn: state.micOn });
      patchSelf({ micOn: state.micOn });
      updateControls();
      popBtn($('#btnMic'));
      renderMembers();
      flashMic();
    } finally { micBusy = false; }
  }

  async function toggleCam() {
    if (camBusy) return;
    camBusy = true;
    try {
      if (state.camOn) {
        state.camOn = false;
        stopCamTracks();
      } else {
        RTC.warmup();
        stopCamTracks(); // страховка: не оставляем горящий диод камеры
        try {
          camStream = await getCam();
          RTC.setCam(camStream.getVideoTracks()[0]);
          state.camOn = true;
        } catch (e) {
          toast(mediaErrorText(e, 'cam'), true);
          return;
        }
      }
      socket.emit('media:state', { camOn: state.camOn });
      patchSelf({ camOn: state.camOn });
      updateControls();
      popBtn($('#btnCam'));
      renderMembers();
    } finally { camBusy = false; }
  }

  function toggleDeafen() {
    state.deafened = !state.deafened;
    RTC.setDeafened(state.deafened);
    socket.emit('media:state', { deafened: state.deafened });
    patchSelf({ deafened: state.deafened });
    updateControls();
    popBtn($('#btnDeafen'));
    renderMembers();
    toast(state.deafened ? 'Звук участников выключен' : 'Звук участников включён');
  }

  async function restartMic() {
    if (!state.micOn) return;
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    try {
      micStream = await getMic();
      RTC.setMic(micStream.getAudioTracks()[0]);
    } catch { toast('Не удалось переключить микрофон', true); }
  }

  async function restartCam() {
    if (!state.camOn) return;
    if (camStream) camStream.getTracks().forEach((t) => t.stop());
    try {
      camStream = await getCam();
      RTC.setCam(camStream.getVideoTracks()[0]);
      renderMembers();
    } catch { toast('Не удалось переключить камеру', true); }
  }

  App.restartMic = restartMic;
  App.restartCam = restartCam;
  App.renderMembers = renderMembers;

  function patchSelf(patch) {
    const me = state.members.get(state.selfId);
    if (me) Object.assign(me, patch);
  }

  function setBtnIcon(btn, name) {
    const use = btn.querySelector('use');
    if (use) use.setAttribute('href', '#i-' + name);
  }

  /* анимация-«пружинка» как в Telegram */
  function popBtn(btn) {
    if (!btn) return;
    btn.classList.remove('pop');
    void btn.offsetWidth;
    btn.classList.add('pop');
  }

  function updateControls() {
    const mic = $('#btnMic');
    mic.classList.toggle('on', state.micOn);
    setBtnIcon(mic, state.micOn ? 'mic' : 'mic-off');

    const cam = $('#btnCam');
    cam.classList.toggle('on', state.camOn);
    setBtnIcon(cam, state.camOn ? 'cam' : 'cam-off');

    const deaf = $('#btnDeafen');
    deaf.classList.toggle('danger-on', state.deafened);
    setBtnIcon(deaf, state.deafened ? 'deafen-off' : 'deafen');
  }

  function flashMic() {
    const flash = $('#micFlash');
    setBtnIcon(flash, state.micOn ? 'mic' : 'mic-off');
    flash.querySelector('span').textContent = state.micOn ? 'Микрофон включён' : 'Микрофон выключен';
    flash.classList.toggle('off', !state.micOn);
    flash.classList.remove('hidden', 'fade');
    clearTimeout(micFlashTimer);
    micFlashTimer = setTimeout(() => {
      flash.classList.add('fade');
      setTimeout(() => flash.classList.add('hidden'), 400);
    }, 1500);
  }

  /* ============================================================
     СЦЕНА И ТРАНСЛЯЦИЯ
     ============================================================ */

  function activeScreenStream() {
    if (state.sharing && screenStream) return screenStream;
    if (state.screenSharerId && state.screenSharerId !== state.selfId) {
      return remoteScreens.get(state.screenSharerId) || null;
    }
    return null;
  }

  /* ---------- Звук трансляции через отдельный <audio> ----------
     Звук демки играет НЕ через видео-элемент, а через скрытый <audio>
     в DOM. Зачем: 1) на телефонах видео-элемент глушится, когда его
     контейнер скрыт (например, переключение вкладок), а отдельный
     аудио-элемент в «отрисованном» контейнере играет надёжно;
     2) видео — только картинка (всегда muted), звук развязан от него. */
  let stageAudioEl = null;
  let stageCtx = null, stageSrc = null, stageGain = null, stageSrcKey = null, stageAudioKey = null;
  // звук временно идёт через сам видео-элемент (для PiP и нативного полного
  // экрана на iPhone — там звук должен быть «внутри» видео)
  let stageAudioToVideo = false;

  function ensureStageAudio() {
    if (stageAudioEl) return stageAudioEl;
    stageAudioEl = document.createElement('audio');
    stageAudioEl.autoplay = true;
    stageAudioEl.setAttribute('playsinline', '');
    stageAudioEl.playsInline = true;
    stageAudioEl.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;';
    document.body.appendChild(stageAudioEl);
    return stageAudioEl;
  }

  function attachStageAudio(stream) {
    const el = ensureStageAudio();
    // свою трансляцию не слушаем; берём только аудио-дорожку потока
    const aTracks = (!state.sharing && stream) ? stream.getAudioTracks() : [];
    if (!aTracks.length) {
      el.srcObject = null;
      stageAudioKey = null;
      $('#stageUnmute').classList.add('hidden');
      return;
    }
    const key = aTracks.map((t) => t.id).join('|');
    if (stageAudioKey !== key) {
      el.srcObject = new MediaStream(aTracks);
      stageAudioKey = key;
    }
    applyStageVolume();
    const p = el.play();
    if (p) p.then(() => $('#stageUnmute').classList.add('hidden'))
           .catch(() => $('#stageUnmute').classList.remove('hidden'));
  }

  function applyStageVolume() {
    const video = $('#stageVideo');
    const vol = Math.min(2, Math.max(0, state.stageVolume));
    const muted = vol === 0; // ВАЖНО: на iPhone volume=0 игнорируется, глушим через .muted

    if (stageAudioToVideo) {
      // звук идёт через сам видео-элемент (PiP / нативный полный экран iOS)
      if (stageAudioEl) stageAudioEl.muted = true;
      if (stageGain) stageGain.gain.value = 0;
      video.muted = state.sharing ? true : muted;
      if (!state.sharing) { try { video.volume = Math.min(1, vol); } catch {} }
      return;
    }

    // обычный режим — звук через отдельный <audio>, видео без звука.
    // Как и с голосом: либо element, либо WebAudio — НИКОГДА оба сразу,
    // иначе две копии дают «робота»/эхо.
    video.muted = true;
    if (!stageAudioEl) return;
    const stream = stageAudioEl.srcObject;
    const wantWebAudio = !IS_IOS && stream && !muted && vol > 1.001; // >100%
    if (wantWebAudio) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC && !stageCtx) stageCtx = new AC();
        if (stageCtx && stageSrcKey !== stageAudioKey) {
          if (stageSrc) { try { stageSrc.disconnect(); } catch {} }
          stageSrc = stageCtx.createMediaStreamSource(stream);
          stageGain = stageCtx.createGain();
          stageSrc.connect(stageGain);
          stageGain.connect(stageCtx.destination);
          stageSrcKey = stageAudioKey;
        }
        if (stageGain) {
          stageAudioEl.muted = true;      // весь звук через WebAudio — без удвоения
          stageGain.gain.value = vol;     // полная громкость (до 200%) через gain
          stageCtx.resume().catch(() => {});
          return;
        }
      } catch {}
    }
    // базовый путь — только сам <audio> (надёжно везде, в т.ч. iOS)
    if (stageGain) stageGain.gain.value = 0;
    stageAudioEl.muted = muted;
    stageAudioEl.volume = Math.min(1, vol);
  }
  App.applyStageVolume = applyStageVolume;

  /* переключение источника звука демки: видео-элемент (для PiP/fullscreen iOS)
     или отдельный <audio> (обычный режим) */
  function routeStageAudio(toVideo) {
    stageAudioToVideo = toVideo;
    applyStageVolume();
    if (!toVideo && stageAudioEl && stageAudioEl.srcObject && state.stageVolume > 0) {
      const p = stageAudioEl.play(); if (p) p.catch(() => {});
    }
  }

  /* Подключение картинки к видео-элементу (звук — отдельно). */
  function attachStage(video, stream) {
    const key = stream.getTracks().map((t) => t.id).join('|');
    if (video.srcObject !== stream) {
      video.srcObject = stream;
      video.dataset.tracksKey = key;
    } else if (video.dataset.tracksKey !== key) {
      video.srcObject = null;
      video.srcObject = stream;
      video.dataset.tracksKey = key;
    }
  }

  /* видео — картинка (в обычном режиме без звука) */
  let stagePlayToken = 0;
  async function playStage(video) {
    const token = ++stagePlayToken;
    if (!stageAudioToVideo) video.muted = true;
    try { await video.play(); }
    catch {
      if (token !== stagePlayToken) return;
      try { await video.play(); } catch {}
    }
  }

  /* жест зрителя — разблокировать звук демки и доиграть видео */
  function stageGesture() {
    if (state.sharing) return;
    const v = $('#stageVideo');
    if (v.srcObject && v.paused) v.play().catch(() => {});
    const a = stageAudioEl;
    if (a && a.srcObject) {
      a.muted = state.stageVolume === 0; // уважаем выключенный звук
      const p = a.play();
      if (p) p.then(() => $('#stageUnmute').classList.add('hidden')).catch(() => {});
    }
  }

  function renderStage() {
    const video = $('#stageVideo');
    const ph = $('#stagePlaceholder');
    const host = state.joined && isSelfHost();
    const stream = state.joined ? activeScreenStream() : null;

    $('#shareControls').classList.toggle('hidden', !host);
    $('#btnNewCode').classList.toggle('hidden', !state.joined || !host);
    $('#btnStopShare').classList.toggle('hidden', !state.sharing);
    // у транслирующего нет смысла разворачивать свою же демку
    $('#btnFullscreen').classList.toggle('hidden', !stream || state.sharing);
    $('#btnPip').classList.toggle('hidden', !stream || state.sharing);
    // громкость трансляции — только зрителям при активном потоке
    $('#stageVolWrap').classList.toggle('hidden', !stream || state.sharing);
    if (!stream || state.sharing) $('#stageVolPop').classList.add('hidden');

    const live = $('#liveChip');
    if (stream) {
      const sharer = state.members.get(state.screenSharerId);
      live.classList.remove('hidden');
      $('#liveName').textContent = state.sharing ? 'Вы в эфире' : 'В эфире · ' + (sharer ? sharer.name : '');
    } else {
      live.classList.add('hidden');
    }

    if (stream) {
      ph.classList.add('hidden');
      video.classList.remove('hidden');
      attachStage(video, stream);
      playStage(video);
      attachStageAudio(stream);
    } else {
      video.srcObject = null;
      video.dataset.tracksKey = '';
      attachStageAudio(null);
      video.classList.add('hidden');
      ph.classList.remove('hidden');
      $('#stageUnmute').classList.add('hidden');
      if (isFs()) exitFs();
      const sharerGone = !state.screenSharerId;
      // у админа — только кнопка трансляции, без подписей «Мини-браузер» и
      // без поля ссылки; у зрителя — ожидание показа
      $('#phTitle').classList.toggle('hidden', host);
      $('#phHint').classList.toggle('hidden', host);
      if (!host) {
        $('#phTitle').textContent = 'Ожидание трансляции';
        $('#phHint').textContent = sharerGone
          ? 'Админ ещё не начал показ. Здесь появится фильм — с картинкой и звуком.'
          : 'Трансляция начинается…';
      }
    }
    scheduleUiHide();
  }

  async function startShare() {
    socket.emit('screen:start', {}, async (res) => {
      if (res && res.error) return toast(res.error, true);
      // основные настройки + запасные: если браузер не понял расширенные
      // опции, пробуем простой вариант, чтобы захват не падал совсем
      const rich = {
        video: {
          frameRate: { ideal: 60 },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        selfBrowserSurface: 'exclude', // нельзя захватить нашу же вкладку (петля)
        systemAudio: 'include',        // звук доступен и при показе всего экрана
        surfaceSwitching: 'include',
      };
      try {
        screenStream = await navigator.mediaDevices.getDisplayMedia(rich);
      } catch (e1) {
        if (e1 && (e1.name === 'NotAllowedError' || e1.name === 'AbortError')) {
          socket.emit('screen:stop'); // пользователь отменил выбор
          return;
        }
        try {
          screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        } catch {
          socket.emit('screen:stop');
          toast('Браузер не дал доступ к экрану', true);
          return;
        }
      }
      const aTrack = screenStream.getAudioTracks()[0];
      if (!aTrack) {
        toast('Включите галочку звука в окне выбора, иначе зрители не услышат видео', true);
      } else {
        const surface = screenStream.getVideoTracks()[0]
          && screenStream.getVideoTracks()[0].getSettings
          && screenStream.getVideoTracks()[0].getSettings().displaySurface;
        if (surface === 'monitor') {
          toast('Звук всего экрана включает и голоса друзей — они могут услышать себя. Для фильма лучше вкладка');
        }
      }
      state.sharing = true;
      RTC.setScreen(screenStream);
      renderStage();
    });
  }

  function stopShareLocal(notify) {
    if (screenStream) {
      screenStream.getTracks().forEach((t) => t.stop());
      screenStream = null;
    }
    if (state.sharing) {
      state.sharing = false;
      RTC.setScreen(null);
      if (notify) socket.emit('screen:stop');
    }
  }

  RTC.onScreenEnded = () => {
    stopShareLocal(true);
    renderStage();
  };

  /* видео- и аудио-дорожки трансляции приходят с разницей в миллисекунды:
     схлопываем события в одно подключение, иначе два параллельных
     перезапуска обрывали друг друга и зритель видел чёрный экран */
  let stageRefreshTimer = null;
  RTC.onScreen = (peerId, stream) => {
    remoteScreens.set(peerId, stream);
    if (state.screenSharerId !== peerId) return;
    clearTimeout(stageRefreshTimer);
    stageRefreshTimer = setTimeout(renderStage, 60);
  };

  RTC.onCam = (peerId, stream) => {
    if (stream) camStreams.set(peerId, stream);
    else camStreams.delete(peerId);
    renderMembers();
  };

  /* состояние соединения с участником — обновляем точку и предупреждаем */
  const warnedPeers = new Set();
  RTC.onPeerState = (id, st) => {
    peerConnState.set(id, st);
    // точечно перекрашиваем точку без полного перерендера
    const m = state.members.get(id);
    $$(`.member-row[data-id="${id}"] .conn-dot, .member-tile[data-id="${id}"] .conn-dot`).forEach((d) => {
      d.classList.remove('conn-ok', 'conn-bad', 'conn-pending');
      if (st === 'connected' || st === 'completed') d.classList.add('conn-ok');
      else if (st === 'failed' || st === 'disconnected' || st === 'closed') d.classList.add('conn-bad');
      else d.classList.add('conn-pending');
    });
    if (st === 'connected' || st === 'completed') { warnedPeers.delete(id); return; }
    if (st === 'failed' && !warnedPeers.has(id)) {
      warnedPeers.add(id);
      toast('Не удаётся соединиться с ' + (m ? m.name : 'участником') + ' — голос и видео могут не доходить', true);
      // если точки ещё нет в DOM — перерисуем список, чтобы показать красную
      renderMembers();
    }
  };

  RTC.onSpeaking = (id, on) => {
    if (on) speaking.add(id);
    else speaking.delete(id);
    const realId = id === 'self' ? state.selfId : id;
    // точечно обновляем кольца, без полного перерендера
    $$(`.member-row[data-id="${realId}"] .avatar-wrap`).forEach((w) => w.classList.toggle('speaking', on));
    $$(`.member-tile[data-id="${realId}"]`).forEach((t) => t.classList.toggle('speaking', on));
    $$(`.fs-tile[data-id="${realId}"]`).forEach((t) => t.classList.toggle('speaking', on));
  };

  /* ============================================================
     ПОЛНЫЙ ЭКРАН
     ============================================================ */

  function isFs() {
    return document.fullscreenElement === $('#stage') || pseudoFs;
  }
  App.isStageFullscreen = isFs;

  function enterFs() {
    const video = $('#stageVideo');
    // iPhone: нативный полноэкранный видеоплеер — поворачивается в ландшафт
    // и заполняет экран без огромных чёрных рамок. Звук переводим в видео.
    if (IS_IOS && video.webkitEnterFullscreen && video.srcObject) {
      routeStageAudio(true);
      try { video.webkitEnterFullscreen(); return; }
      catch { routeStageAudio(false); }
    }
    const stage = $('#stage');
    if (stage.requestFullscreen) {
      stage.requestFullscreen().catch(() => enablePseudoFs());
    } else {
      enablePseudoFs();
    }
    onFsChange();
  }

  /* ---------- Картинка в картинке (как в YouTube) ---------- */
  function pipActive() {
    const v = $('#stageVideo');
    return document.pictureInPictureElement === v ||
      (v && v.webkitPresentationMode === 'picture-in-picture');
  }
  async function togglePip() {
    const v = $('#stageVideo');
    if (!v.srcObject) return;
    try {
      if (v.webkitSetPresentationMode) { // iOS Safari
        const on = v.webkitPresentationMode === 'picture-in-picture';
        if (!on) routeStageAudio(true);
        v.webkitSetPresentationMode(on ? 'inline' : 'picture-in-picture');
        return;
      }
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (v.requestPictureInPicture) {
        routeStageAudio(true);
        await v.requestPictureInPicture();
      } else {
        toast('Этот браузер не поддерживает «картинку в картинке»', true);
      }
    } catch { routeStageAudio(false); }
  }

  function enablePseudoFs() {
    pseudoFs = true;
    $('#stage').classList.add('fs-fallback');
    onFsChange();
  }

  function exitFs() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (pseudoFs) {
      pseudoFs = false;
      $('#stage').classList.remove('fs-fallback');
    }
    onFsChange();
  }

  function onFsChange() {
    const fs = isFs();
    setBtnIcon($('#btnFullscreen'), fs ? 'close' : 'full');
    if (fs) renderFsStrip();
    else {
      $('#fsStrip').classList.add('hidden');
      $('#fsStrip').textContent = '';
    }
    showUi();
  }

  function renderFsStrip() {
    if (!isFs()) return;
    const strip = $('#fsStrip');
    strip.textContent = '';
    for (const m of state.members.values()) {
      const tile = el('div', 'fs-tile');
      tile.dataset.id = m.id;
      if (speaking.has(m.id === state.selfId ? 'self' : m.id)) tile.classList.add('speaking');
      const stream = streamFor(m);
      if (m.camOn && stream) {
        const v = document.createElement('video');
        v.autoplay = true;
        v.playsInline = true;
        v.muted = true;
        v.srcObject = stream;
        tile.appendChild(v);
      } else {
        const wrap = el('div', 'avatar-wrap');
        if (speaking.has(m.id === state.selfId ? 'self' : m.id)) wrap.classList.add('speaking');
        const av = avatarNode(m.avatar, m.name);
        av.style.width = '44px';
        av.style.height = '44px';
        av.style.fontSize = '17px';
        makeAvatarClickable(av, m.avatar, m.name);
        wrap.appendChild(av);
        tile.appendChild(wrap);
      }
      tile.appendChild(el('div', 'fs-name', m.name));
      strip.appendChild(tile);
    }
    /* мини-кнопки управления */
    const ctrl = el('div', 'fs-ctrl');
    const micBtn = el('button', 'round-btn' + (state.micOn ? ' on' : ''));
    micBtn.type = 'button';
    micBtn.appendChild(icon(state.micOn ? 'mic' : 'mic-off'));
    micBtn.addEventListener('click', () => { toggleMic(); popBtn(micBtn); });
    ctrl.appendChild(micBtn);
    const deafBtn = el('button', 'round-btn' + (state.deafened ? ' danger-on' : ''));
    deafBtn.type = 'button';
    deafBtn.appendChild(icon(state.deafened ? 'deafen-off' : 'deafen'));
    deafBtn.addEventListener('click', () => { toggleDeafen(); popBtn(deafBtn); });
    ctrl.appendChild(deafBtn);
    strip.appendChild(ctrl);
    showUi();
  }

  /* авто-скрытие интерфейса на сцене */
  function showUi() {
    $('#stage').classList.remove('hide-ui');
    if (isFs()) $('#fsStrip').classList.remove('hidden');
    scheduleUiHide();
  }

  function scheduleUiHide() {
    clearTimeout(uiHideTimer);
    const hasVideo = !!activeScreenStream();
    if (!hasVideo && !isFs()) return; // без видео панель видна всегда
    uiHideTimer = setTimeout(() => {
      $('#stage').classList.add('hide-ui');
      $('#fsStrip').classList.add('hidden');
    }, 2800);
  }

  /* ============================================================
     СОБЫТИЯ СЕРВЕРА
     ============================================================ */

  socket.on('member:joined', ({ member }) => {
    state.members.set(member.id, member);
    RTC.ensurePeer(member.id);
    const savedVol = state.volumes.get(member.uid);
    if (savedVol !== undefined) RTC.setVolume(member.id, savedVol);
    renderMembers();
  });

  socket.on('member:left', ({ id }) => {
    state.members.delete(id);
    RTC.closePeer(id);
    camStreams.delete(id);
    remoteScreens.delete(id);
    tileVideos.delete(id);
    peerConnState.delete(id);
    warnedPeers.delete(id);
    Chat.setTyping(id, false);
    renderMembers();
  });

  socket.on('member:update', ({ id, patch }) => {
    const m = state.members.get(id);
    if (!m) return;
    Object.assign(m, patch);
    renderMembers();
  });

  socket.on('roles:update', ({ hostId }) => {
    const wasHost = isSelfHost();
    state.hostId = hostId;
    renderMembers();
    renderStage();
    if (!wasHost && isSelfHost()) toast('Теперь вы админ комнаты');
  });

  socket.on('room:code', ({ code }) => {
    state.code = code;
    $('#codeText').textContent = code;
    history.replaceState(null, '', '?room=' + code);
    // текстовое уведомление о смене кода приходит отдельно через chat:system
  });

  socket.on('chat:new', ({ msg }) => Chat.add(msg));
  socket.on('chat:system', ({ text }) => Chat.addSystem(text));
  socket.on('chat:edit', (d) => Chat.applyEdit(d));
  socket.on('chat:delete', (d) => Chat.applyDelete(d));
  socket.on('chat:react', (d) => Chat.applyReacts(d));
  socket.on('chat:pin', ({ id }) => Chat.setPinned(id));
  socket.on('typing', ({ id, on }) => Chat.setTyping(id, on));

  socket.on('screen:state', ({ sharerId }) => {
    state.screenSharerId = sharerId;
    if (!sharerId && state.sharing) stopShareLocal(false);
    renderStage();
  });

  socket.on('kicked', () => resetToHome('Вас исключили из комнаты'));

  socket.on('rtc:signal', ({ from, data }) => RTC.handleSignal(from, data));

  socket.on('disconnect', () => {
    if (state.joined) toast('Связь потеряна, переподключение…', true);
  });

  socket.io.on('reconnect', () => {
    if (!state.joined || !state.code) return;
    RTC.closeAll();
    camStreams.clear();
    remoteScreens.clear();
    socket.emit('room:join', { ...profilePayload(), code: state.code }, (res) => {
      if (!res || res.error) {
        resetToHome(res && res.error ? res.error : 'Комната закрыта');
        return;
      }
      const wasSharing = state.sharing;
      enterRoom(res);
      socket.emit('media:state', { micOn: state.micOn, camOn: state.camOn, deafened: state.deafened });
      patchSelf({ micOn: state.micOn, camOn: state.camOn, deafened: state.deafened });
      if (wasSharing && screenStream) {
        socket.emit('screen:start', {}, (r) => {
          if (r && r.ok) {
            state.sharing = true;
            renderStage();
          } else {
            stopShareLocal(false);
          }
        });
      }
      renderMembers();
      toast('Соединение восстановлено');
    });
  });

  /* ============================================================
     ИНТЕРФЕЙС
     ============================================================ */

  function initHome() {
    document.body.classList.add('on-home');
    $('#homeName').value = state.name;
    const ver = $('#verTag');
    if (ver) ver.textContent = '· ' + APP_VERSION;
    Settings.refreshPreviews();

    /* клик по аватарке — перебор градиентов */
    $('#homeAvatar').addEventListener('click', () => {
      let idx = 0;
      if (state.avatar.startsWith('g:')) idx = (parseInt(state.avatar.slice(2), 10) + 1) % GRADIENTS.length;
      state.avatar = 'g:' + idx;
      Settings.commitProfile();
    });

    $('#homeName').addEventListener('input', () => {
      state.name = $('#homeName').value.trim().slice(0, 24);
      LS.set('name', state.name);
      Settings.refreshPreviews();
    });

    // код комнаты — только цифры
    $('#joinCode').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\D/g, '');
    });
    $('#btnCreate').addEventListener('click', () => join('create'));
    $('#joinForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = $('#joinCode').value.replace(/\D/g, '');
      if (code.length !== 6) return toast('Код комнаты — 6 цифр', true);
      join('join', code);
    });

    /* код из ссылки */
    const fromUrl = new URLSearchParams(location.search).get('room');
    if (fromUrl) {
      $('#joinCode').value = fromUrl.replace(/\D/g, '').slice(0, 6);
      $('#joinCode').focus();
    } else {
      $('#homeName').focus();
    }

    initLogo();
  }

  /* Поведение логотипа:
     • ПК (мышь) — плавный 3D-параллакс за курсором;
     • телефоны/планшеты — вместо параллакса вращение вокруг центра при
       скролле/свайпе по логотипу, с инерцией и доводкой до вертикали;
     • клик по логотипу на всех платформах — динамичный подскок с
       увеличением (как в браузере Arc). */
  function initLogo() {
    const home = $('#home');
    const wrap = $('#logoWrap');
    const img = $('#homeLogo');
    if (!home || !wrap) return;

    // клик — подскок с увеличением (анимируем сам логотип, чтобы не спорить
    // с трансформами параллакса/вращения на контейнере)
    wrap.addEventListener('click', () => {
      const t = img || wrap;
      t.classList.remove('logo-bounce');
      void t.offsetWidth;
      t.classList.add('logo-bounce');
    });

    if (window.matchMedia('(pointer: fine)').matches) {
      // ПК: 3D-параллакс за курсором
      let tx = 0, ty = 0, cx = 0, cy = 0, raf = null;
      const tick = () => {
        cx += (tx - cx) * 0.13;
        cy += (ty - cy) * 0.13;
        wrap.style.transform =
          `rotateY(${cx * 34}deg) rotateX(${-cy * 34}deg) translate3d(${cx * 30}px, ${cy * 30}px, ${(0.5 - Math.abs(cx) - Math.abs(cy)) * 26}px)`;
        if (Math.abs(tx - cx) > 0.0008 || Math.abs(ty - cy) > 0.0008) raf = requestAnimationFrame(tick);
        else raf = null;
      };
      const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };
      home.addEventListener('pointermove', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        const r = home.getBoundingClientRect();
        tx = (e.clientX - r.left) / r.width - 0.5;
        ty = (e.clientY - r.top) / r.height - 0.5;
        kick();
      });
      home.addEventListener('pointerleave', () => { tx = 0; ty = 0; kick(); });
      return;
    }

    // Телефоны/планшеты: вращение вокруг центра
    let angle = 0, vel = 0, raf = null;
    const spin = () => {
      angle += vel;
      vel *= 0.94; // трение
      if (Math.abs(vel) <= 0.05) {
        // плавно доводим до вертикали (ближайший полный оборот)
        const target = Math.round(angle / 360) * 360;
        angle += (target - angle) * 0.14;
        if (Math.abs(target - angle) < 0.08) {
          angle = target;
          wrap.style.transform = `rotate(${angle}deg)`;
          raf = null;
          return;
        }
      }
      wrap.style.transform = `rotate(${angle}deg)`;
      raf = requestAnimationFrame(spin);
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(spin); };
    const push = (d) => { vel = Math.max(-24, Math.min(24, vel + d)); kick(); };

    wrap.addEventListener('wheel', (e) => { e.preventDefault(); push(e.deltaY * 0.06); }, { passive: false });
    let sy = 0, dragging = false;
    wrap.addEventListener('touchstart', (e) => { sy = e.touches[0].clientY; dragging = true; }, { passive: true });
    wrap.addEventListener('touchmove', (e) => {
      if (!dragging) return;
      const y = e.touches[0].clientY;
      push((sy - y) * 0.5);
      sy = y;
    }, { passive: true });
    wrap.addEventListener('touchend', () => { dragging = false; });
  }

  /* ---------- Мобильные вкладки (телефоны) ---------- */
  let mobileTab = 'view';
  function setMobileTab(tab) {
    if (tab === 'settings') { Settings.open(); return; } // настройки — модалкой
    mobileTab = tab;
    $('#room').dataset.tab = tab;
    $$('#mobileTabs .mtab').forEach((b) => b.classList.toggle('active', b.dataset.mtab === tab));
    if (tab === 'chat') $('#chatTabDot').classList.add('hidden');
    if (tab === 'view') {
      // вернулись к просмотру — доиграть видео (на телефоне могло встать)
      const v = $('#stageVideo');
      if (v.srcObject) v.play().catch(() => {});
    }
  }
  // уведомление о новом сообщении, когда чат не открыт (телефон)
  App.notifyChat = () => {
    if (mobileTab !== 'chat') $('#chatTabDot').classList.remove('hidden');
  };

  function initRoomUi() {
    $$('#mobileTabs .mtab').forEach((b) =>
      b.addEventListener('click', () => setMobileTab(b.dataset.mtab)));

    $('#btnLeave').addEventListener('click', async () => {
      if (await confirmDlg('Выйти из комнаты?', 'Выйти')) {
        socket.emit('room:leave');
        resetToHome();
      }
    });

    $('#codeChip').addEventListener('click', async () => {
      await copyText(state.code);
      toast('Код скопирован');
    });
    $('#btnCopyLink').addEventListener('click', async () => {
      await copyText(location.origin + location.pathname + '?room=' + state.code);
      toast('Ссылка-приглашение скопирована');
    });
    $('#btnNewCode').addEventListener('click', async () => {
      const raw = await promptDlg('Новый код комнаты — 6 цифр. Старые ссылки перестанут работать.', {
        placeholder: 'Например: 123456',
        maxlength: 6,
        value: '',
        digits: true,
      });
      if (raw === null) return;
      const code = raw.replace(/\D/g, '');
      if (code.length !== 6) return toast('Код — ровно 6 цифр', true);
      socket.emit('room:setcode', { code }, (res) => {
        if (res && res.error) toast(res.error, true);
      });
    });

    $('#btnMic').addEventListener('click', toggleMic);
    $('#btnCam').addEventListener('click', toggleCam);
    $('#btnDeafen').addEventListener('click', toggleDeafen);

    /* личная громкость трансляции (зрители) */
    const stageRange = $('#stageVolRange');
    const stageVolVal = $('#stageVolVal');
    let stageVolBeforeMute = state.stageVolume > 0 ? state.stageVolume : 1;
    const setStageVolUi = () => {
      const pct = Math.round(state.stageVolume * 100);
      stageRange.value = String(pct);
      stageVolVal.textContent = pct + '%';
      const muted = state.stageVolume === 0;
      $('#stageVolIcon').setAttribute('href', muted ? '#i-volume-off' : '#i-volume');
      $('.stage-vol-chip').classList.toggle('muted', muted);
    };
    const applyStageVol = (v) => {
      state.stageVolume = Math.min(2, Math.max(0, v));
      LS.set('stageVolume', state.stageVolume);
      setStageVolUi();
      applyStageVolume();
    };
    setStageVolUi();
    // клик по значку — мгновенно выключить звук (0%) / вернуть прежний
    $('#stageMuteBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      RTC.warmup();
      if (state.stageVolume > 0) {
        stageVolBeforeMute = state.stageVolume;
        applyStageVol(0);
      } else {
        applyStageVol(stageVolBeforeMute > 0 ? stageVolBeforeMute : 1);
      }
      showUi();
    });
    // клик по проценту — открыть ползунок
    $('#btnStageVol').addEventListener('click', (e) => {
      e.stopPropagation();
      RTC.warmup();
      $('#stageVolPop').classList.toggle('hidden');
      showUi();
    });
    stageRange.addEventListener('input', () => {
      const v = parseInt(stageRange.value, 10) / 100;
      if (v > 0) stageVolBeforeMute = v;
      applyStageVol(v);
    });
    stageRange.addEventListener('dblclick', () => {
      stageRange.value = '100';
      stageRange.dispatchEvent(new Event('input'));
    });
    // клик мимо попапа — закрыть
    document.addEventListener('pointerdown', (e) => {
      const wrap = $('#stageVolWrap');
      if (wrap && !wrap.contains(e.target)) $('#stageVolPop').classList.add('hidden');
    });

    /* громкая связь — только на сенсорных устройствах
       (на iOS WebAudio глушит удалённые потоки, поэтому там скрыта) */
    const speakerBtn = $('#btnSpeaker');
    if (IS_TOUCH && !IS_IOS) {
      speakerBtn.classList.remove('hidden');
      let loud = !!LS.get('loud', false);
      const applyLoudUi = () => {
        speakerBtn.classList.toggle('on', loud);
        speakerBtn.title = loud ? 'Выключить громкую связь' : 'Громкая связь';
      };
      if (loud) RTC.setLoud(true);
      applyLoudUi();
      speakerBtn.addEventListener('click', () => {
        loud = !loud;
        LS.set('loud', loud);
        RTC.setLoud(loud);
        applyLoudUi();
        popBtn(speakerBtn);
        toast(loud ? 'Громкая связь включена' : 'Громкая связь выключена');
      });
    }

    /* трансляция */
    $('#btnShare').addEventListener('click', startShare);
    $('#btnStopShare').addEventListener('click', () => {
      stopShareLocal(true);
      renderStage();
    });

    /* полный экран */
    $('#btnFullscreen').addEventListener('click', () => (isFs() ? exitFs() : enterFs()));
    document.addEventListener('fullscreenchange', onFsChange);
    $('#stageVideo').addEventListener('dblclick', () => {
      if (state.sharing) return;
      isFs() ? exitFs() : enterFs();
    });

    /* картинка в картинке */
    $('#btnPip').addEventListener('click', togglePip);
    const sv = $('#stageVideo');
    // когда выходим из PiP / нативного полного экрана iOS — вернуть звук в <audio>
    sv.addEventListener('leavepictureinpicture', () => routeStageAudio(false));
    sv.addEventListener('webkitendfullscreen', () => routeStageAudio(false));
    sv.addEventListener('webkitpresentationmodechanged', () => {
      if (sv.webkitPresentationMode === 'inline') routeStageAudio(false);
    });

    /* движение мыши/касание — показать интерфейс */
    const stage = $('#stage');
    stage.addEventListener('mousemove', showUi);
    stage.addEventListener('touchstart', showUi, { passive: true });
    stage.addEventListener('click', showUi);

    /* любой жест — включаем звук и доигрываем видео (важно для телефонов) */
    ['pointerdown', 'touchstart', 'touchend', 'click'].forEach((ev) =>
      document.addEventListener(ev, stageGesture, { capture: true, passive: true }));

    /* горячая клавиша V — микрофон */
    document.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyV' || !state.joined) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      e.preventDefault();
      toggleMic();
    });

    $('#stageUnmute').addEventListener('click', () => {
      RTC.warmup();
      stageGesture();
    });

    /* просмотр аватара */
    $('#avClose').addEventListener('click', closeAvatarViewer);
    $('#avatarViewer').addEventListener('click', (e) => {
      if (e.target === $('#avatarViewer')) closeAvatarViewer();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#avatarViewer').classList.contains('hidden')) closeAvatarViewer();
    });
  }

  /* ============================================================
     СТАРТ
     ============================================================ */

  Settings.init();
  Chat.init();
  initHome();
  initRoomUi();
  updateControls();

  window.addEventListener('beforeunload', () => {
    if (state.joined) socket.emit('room:leave');
  });
})();
