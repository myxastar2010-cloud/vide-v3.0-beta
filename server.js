'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const SERVER_VERSION = '3.0';

const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), {
  // короткий кэш: после деплоя обновления доходят максимум за 10 минут,
  // а ссылки с ?v=N в index.html обновляют файлы мгновенно
  maxAge: '10m',
  setHeaders(res, filePath) {
    // html всегда свежий, чтобы обновления сайта подхватывались сразу
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.get('/healthz', (req, res) => res.send('ok ' + SERVER_VERSION));
// ICE-серверы. Несколько STUN для надёжного определения внешнего адреса.
// TURN-ретранслятор ОБЯЗАТЕЛЕН, когда участники в разных сетях (разные
// города, мобильный интернет, строгий NAT): без него голос и демка не
// доходят, хотя чат работает. Свой надёжный TURN задаётся через переменные
// окружения TURN_URL / TURN_USER / TURN_PASS (см. README). Ненадёжный
// публичный TURN намеренно НЕ хардкодим, чтобы не создавать ложного
// ощущения «всё уже настроено».
app.get('/ice', (req, res) => {
  const ice = [
    { urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
      'stun:stun3.l.google.com:19302',
    ] },
  ];
  if (process.env.TURN_URL && process.env.TURN_USER && process.env.TURN_PASS) {
    ice.push({
      urls: process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean),
      username: process.env.TURN_USER,
      credential: process.env.TURN_PASS,
    });
  }
  res.json({ iceServers: ice });
});
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 9 * 1024 * 1024,
  pingInterval: 20000,
  pingTimeout: 25000,
});

/* ---------------- Комнаты ---------------- */

const rooms = new Map(); // code -> room
// uid -> secret: подтверждение личности, чтобы по чужому uid (он виден
// другим участникам) нельзя было выдать себя за другого и угнать админа
const identities = new Map();
function identityOk(uid, secret) {
  if (!uid) return true;            // пустой uid → сервер выдаст случайный
  const known = identities.get(uid);
  if (known === undefined) { identities.set(uid, secret); return true; }
  return known === secret;
}
const CODE_CHARS = '0123456789';
const CODE_RE = /^[0-9]{6}$/; // ровно 6 цифр
const MAX_MESSAGES = 150;
const MAX_MEDIA_CHARS = 30 * 1024 * 1024; // суммарный бюджет фото и файлов в истории
const MAX_MEMBERS = 12;
const HOST_GRACE_MS = 8000;     // время на возврат админа после обрыва связи
const EMPTY_ROOM_TTL = 10 * 60 * 1000; // пустая комната живёт 10 минут

function genCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function makeRoom() {
  const code = genCode();
  const room = {
    code,
    hostUid: null,
    members: new Map(), // socketId -> member
    messages: [],
    mediaBytes: 0,
    pinnedId: null,
    screenSharerId: null,
    hostGraceTimer: null,
    emptyTimer: null,
    counter: 0,
    // отложенные уведомления о выходе: чтобы переподключение телефона
    // (обрыв связи на пару секунд) не сыпало «вышел / вошёл»
    pendingLeave: new Map(), // uid -> { name, timer }
  };
  rooms.set(code, room);
  return room;
}

function cleanStr(v, max) {
  if (typeof v !== 'string') return '';
  // убираем управляющие символы; режем по символам, не по код-юнитам (эмодзи)
  const chars = Array.from(v).filter((ch) => {
    const d = ch.codePointAt(0);
    return d === 10 || (d >= 32 && d !== 127);
  });
  return chars.slice(0, max).join('').trim();
}

function validAvatar(v) {
  if (typeof v !== 'string') return 'g:0';
  if (/^g:\d{1,2}$/.test(v)) return v;
  if (v.startsWith('data:image/') && v.length <= 90000) return v;
  return 'g:0';
}

function validImage(v) {
  if (typeof v !== 'string' || !v.startsWith('data:image/')) return null;
  if (v.length > 4 * 1024 * 1024) return null;
  return v;
}

function validFile(v) {
  if (!v || typeof v !== 'object') return null;
  if (typeof v.data !== 'string' || !v.data.startsWith('data:')) return null;
  if (v.data.length > 7 * 1024 * 1024) return null; // ~5 МБ файла
  return {
    name: cleanStr(v.name, 64) || 'файл',
    mime: cleanStr(v.mime, 64),
    size: Math.max(0, Math.min(Number(v.size) || 0, 1e9)),
    data: v.data,
  };
}

function mediaSize(m) {
  return (m.image ? m.image.length : 0) + (m.file ? m.file.data.length : 0);
}

// бегущая сумма веса медиа в истории — без O(n) пересчёта на каждое сообщение
function pushMessage(room, msg) {
  room.messages.push(msg);
  room.mediaBytes = (room.mediaBytes || 0) + mediaSize(msg);
  while (room.messages.length > MAX_MESSAGES ||
        (room.mediaBytes > MAX_MEDIA_CHARS && room.messages.length > 1)) {
    const dropped = room.messages.shift();
    room.mediaBytes -= mediaSize(dropped);
    if (room.pinnedId === dropped.id) room.pinnedId = null;
  }
}

function publicMember(m) {
  return {
    id: m.id, uid: m.uid, name: m.name, avatar: m.avatar, tag: m.tag,
    micOn: m.micOn, camOn: m.camOn, deafened: m.deafened,
  };
}

function rolesPayload(room) {
  let hostId = null;
  for (const m of room.members.values()) {
    if (m.uid === room.hostUid) { hostId = m.id; break; }
  }
  return { hostId };
}

function isHost(room, m) { return m && m.uid === room.hostUid; }

function transferHost(room) {
  // админом становится участник, который зашёл раньше всех
  let next = null;
  for (const m of room.members.values()) {
    if (!next || m.joinedAt < next.joinedAt) next = m;
  }
  if (next) room.hostUid = next.uid;
}

function broadcastRoles(room) {
  io.to(room.code).emit('roles:update', rolesPayload(room));
}

/* «надпись-уведомление» в чате о действии в комнате (живое событие,
   в историю не пишем, чтобы не засорять её) */
function sysMsg(room, text) {
  io.to(room.code).emit('chat:system', { text, time: Date.now() });
}

function destroyRoom(room) {
  clearTimeout(room.hostGraceTimer);
  clearTimeout(room.emptyTimer);
  for (const p of room.pendingLeave.values()) clearTimeout(p.timer);
  room.pendingLeave.clear();
  rooms.delete(room.code);
}

function scheduleEmptyCheck(room) {
  clearTimeout(room.emptyTimer);
  room.emptyTimer = setTimeout(() => {
    if (room.members.size === 0) destroyRoom(room);
  }, EMPTY_ROOM_TTL);
}

/* простой лимитер: не больше n событий за окно win мс */
function makeLimiter(n, win) {
  let stamps = [];
  return () => {
    const now = Date.now();
    stamps = stamps.filter((t) => now - t < win);
    if (stamps.length >= n) return false;
    stamps.push(now);
    return true;
  };
}

/* ---------------- Соединения ---------------- */

io.on('connection', (socket) => {
  const chatLimit = makeLimiter(8, 10000);
  const reactLimit = makeLimiter(25, 10000);
  const typingLimit = makeLimiter(40, 10000);
  const pinLimit = makeLimiter(10, 10000);
  const joinLimit = makeLimiter(12, 10000); // защита от спама создания/входа

  const getRoom = () => rooms.get(socket.data.code);
  const getSelf = () => {
    const room = getRoom();
    return room ? room.members.get(socket.id) : null;
  };

  function joinRoom(room, { name, avatar, uid, tag, secret }, ack) {
    if (room.members.size >= MAX_MEMBERS) {
      return ack && ack({ error: 'Комната заполнена (максимум ' + MAX_MEMBERS + ' человек)' });
    }
    const uidClean = cleanStr(uid, 40);
    if (uidClean && !identityOk(uidClean, cleanStr(secret, 64))) {
      return ack && ack({ error: 'Этот профиль уже используется на сервере. Обновите страницу.' });
    }
    const member = {
      id: socket.id,
      uid: uidClean || crypto.randomUUID(),
      name: cleanStr(name, 24) || 'Гость',
      avatar: validAvatar(avatar),
      tag: cleanStr(tag, 12),
      micOn: false, camOn: false, deafened: false,
      joinedAt: ++room.counter,
    };
    // реконнект (а не новый человек)? тогда не показываем «вошёл/вышел»
    let reconnect = false;
    const pend = room.pendingLeave.get(member.uid);
    if (pend) { clearTimeout(pend.timer); room.pendingLeave.delete(member.uid); reconnect = true; }

    // убираем «призрака»: прошлую сессию того же пользователя. При обрыве
    // связи на телефоне сокет отваливается не сразу (до pingTimeout), а
    // клиент успевает переподключиться с новым socket.id — без этой чистки
    // один человек висел бы в списке дважды.
    for (const [sid, old] of room.members) {
      if (old.uid === member.uid && sid !== socket.id) {
        reconnect = true;
        const oldSock = io.sockets.sockets.get(sid);
        if (oldSock) { oldSock.leave(room.code); oldSock.data.code = null; }
        room.members.delete(sid);
        if (room.screenSharerId === sid) {
          room.screenSharerId = null;
          io.to(room.code).emit('screen:state', { sharerId: null });
        }
        io.to(room.code).emit('member:left', { id: sid });
      }
    }
    if (!room.hostUid) room.hostUid = member.uid;
    if (member.uid === room.hostUid) {
      clearTimeout(room.hostGraceTimer);
      room.hostGraceTimer = null;
    }
    clearTimeout(room.emptyTimer);

    room.members.set(socket.id, member);
    socket.data.code = room.code;
    socket.join(room.code);

    socket.to(room.code).emit('member:joined', { member: publicMember(member) });
    broadcastRoles(room);
    // уведомление о входе — только остальным участникам, не самому вошедшему
    if (!reconnect) socket.to(room.code).emit('chat:system', { text: member.name + ' вошёл в комнату', time: Date.now() });

    const snapshot = {
      ok: true,
      code: room.code,
      selfId: socket.id,
      members: Array.from(room.members.values(), publicMember),
      messages: room.messages,
      pinnedId: room.pinnedId,
      screenSharerId: room.screenSharerId,
      ...rolesPayload(room),
    };
    if (ack) ack(snapshot);
  }

  function leaveRoom() {
    const room = getRoom();
    if (!room) return;
    const member = room.members.get(socket.id);
    room.members.delete(socket.id);
    socket.leave(room.code);
    socket.data.code = null;
    if (!member) return;

    if (room.screenSharerId === socket.id) {
      room.screenSharerId = null;
      io.to(room.code).emit('screen:state', { sharerId: null });
    }
    io.to(room.code).emit('member:left', { id: socket.id });
    io.to(room.code).emit('typing', { id: socket.id, on: false });

    // отложенное уведомление «вышел» — отменяется быстрым реконнектом
    if (member.uid) {
      const prev = room.pendingLeave.get(member.uid);
      if (prev) clearTimeout(prev.timer);
      const name = member.name;
      const uid = member.uid;
      const timer = setTimeout(() => {
        room.pendingLeave.delete(uid);
        const back = Array.from(room.members.values()).some((m) => m.uid === uid);
        if (!back && room.members.size > 0) sysMsg(room, name + ' вышел из комнаты');
      }, 3000);
      room.pendingLeave.set(uid, { name, timer });
    }

    if (room.members.size === 0) {
      scheduleEmptyCheck(room);
      return;
    }
    if (member.uid === room.hostUid) {
      const stillHere = Array.from(room.members.values()).some((m) => m.uid === room.hostUid);
      if (!stillHere) {
        // пауза, чтобы админ успел вернуться после перезагрузки страницы
        clearTimeout(room.hostGraceTimer);
        room.hostGraceTimer = setTimeout(() => {
          const back = Array.from(room.members.values()).some((m) => m.uid === room.hostUid);
          if (!back && room.members.size > 0) {
            transferHost(room);
            broadcastRoles(room);
          }
        }, HOST_GRACE_MS);
      }
    }
    broadcastRoles(room);
  }

  socket.on('room:create', (data, ack) => {
    if (typeof ack !== 'function') return;
    if (!joinLimit()) return ack({ error: 'Слишком часто. Подождите немного.' });
    if (socket.data.code) leaveRoom();
    const room = makeRoom();
    joinRoom(room, data || {}, ack);
  });

  socket.on('room:join', (data, ack) => {
    if (typeof ack !== 'function') return;
    if (!joinLimit()) return ack({ error: 'Слишком часто. Подождите немного.' });
    const code = cleanStr(data && data.code, 12).toUpperCase();
    const room = rooms.get(code);
    if (!room) return ack({ error: 'Комната не найдена. Проверьте код.' });
    if (socket.data.code) leaveRoom();
    joinRoom(room, data || {}, ack);
  });

  socket.on('room:leave', () => leaveRoom());
  socket.on('disconnect', () => leaveRoom());

  // эхо для измерения пинга до сервера (свой пинг участника)
  socket.on('rtt', (cb) => { if (typeof cb === 'function') cb(); });

  socket.on('profile:update', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data) return;
    const patch = {};
    const name = cleanStr(data.name, 24);
    if (name) { me.name = name; patch.name = name; }
    if (data.avatar !== undefined) { me.avatar = validAvatar(data.avatar); patch.avatar = me.avatar; }
    if (data.tag !== undefined) { me.tag = cleanStr(data.tag, 12); patch.tag = me.tag; }
    if (Object.keys(patch).length) io.to(room.code).emit('member:update', { id: socket.id, patch });
  });

  socket.on('media:state', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data) return;
    const patch = {};
    for (const k of ['micOn', 'camOn', 'deafened']) {
      if (typeof data[k] === 'boolean') { me[k] = data[k]; patch[k] = data[k]; }
    }
    if (Object.keys(patch).length) socket.to(room.code).emit('member:update', { id: socket.id, patch });
  });

  /* индикатор «печатает» */
  socket.on('typing', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data || !typingLimit()) return;
    socket.to(room.code).emit('typing', { id: socket.id, on: !!data.on });
  });

  /* ---------------- Чат ---------------- */

  socket.on('chat:send', (data, ack) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data) return;
    if (!chatLimit()) return ack && ack({ error: 'Слишком часто. Подождите немного.' });
    const text = cleanStr(data.text, 2000);
    const image = validImage(data.image);
    const file = image ? null : validFile(data.file);
    if (!text && !image && !file) {
      return ack && ack({ error: 'Не удалось отправить: файл слишком большой или пустой' });
    }
    // «ответ»: денормализуем краткую цитату, чтобы она показывалась даже
    // если оригинал уже вытеснен из истории или удалён
    let reply = null;
    if (data.replyTo) {
      const orig = room.messages.find((m) => m.id === data.replyTo);
      if (orig) {
        const preview = orig.text || (orig.image ? '📷 Фото' : (orig.file ? '📎 ' + orig.file.name : ''));
        reply = { id: orig.id, author: orig.authorName, text: preview.slice(0, 140) };
      }
    }
    const msg = {
      id: crypto.randomUUID(),
      authorUid: me.uid,
      authorName: me.name,
      text,
      image,
      file,
      reply,
      time: Date.now(),
      edited: false,
      reactions: {}, // emoji -> [{uid, name}]
    };
    pushMessage(room, msg);
    io.to(room.code).emit('chat:new', { msg });
    socket.to(room.code).emit('typing', { id: socket.id, on: false });
    if (ack) ack({ ok: true, id: msg.id });
  });

  socket.on('chat:edit', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data) return;
    const msg = room.messages.find((m) => m.id === data.id);
    if (!msg || msg.authorUid !== me.uid) return;
    const text = cleanStr(data.text, 2000);
    if (!text && !msg.image && !msg.file) return;
    msg.text = text;
    msg.edited = true;
    io.to(room.code).emit('chat:edit', { id: msg.id, text: msg.text, edited: true });
  });

  socket.on('chat:delete', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data) return;
    const idx = room.messages.findIndex((m) => m.id === data.id);
    if (idx === -1) return;
    const msg = room.messages[idx];
    if (msg.authorUid !== me.uid && !isHost(room, me)) return;
    room.messages.splice(idx, 1);
    io.to(room.code).emit('chat:delete', { id: data.id });
    if (room.pinnedId === data.id) {
      room.pinnedId = null;
      io.to(room.code).emit('chat:pin', { id: null });
    }
  });

  /* закрепление сообщения — как в Telegram, может любой участник */
  socket.on('chat:pin', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data || !pinLimit()) return;
    if (data.id === null) {
      room.pinnedId = null;
    } else {
      const msg = room.messages.find((m) => m.id === data.id);
      if (!msg) return;
      room.pinnedId = msg.id;
    }
    io.to(room.code).emit('chat:pin', { id: room.pinnedId });
  });

  socket.on('chat:react', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data || !reactLimit()) return;
    const msg = room.messages.find((m) => m.id === data.id);
    if (!msg) return;
    const emoji = typeof data.emoji === 'string' ? data.emoji.slice(0, 16) : null;

    let had = null;
    for (const [e, users] of Object.entries(msg.reactions)) {
      const i = users.findIndex((u) => u.uid === me.uid);
      if (i !== -1) { had = e; users.splice(i, 1); }
      if (users.length === 0) delete msg.reactions[e];
    }
    // повторный клик той же реакцией снимает её; одна реакция на человека
    if (emoji && emoji !== had) {
      if (!msg.reactions[emoji]) msg.reactions[emoji] = [];
      msg.reactions[emoji].push({ uid: me.uid, name: me.name });
    }
    io.to(room.code).emit('chat:react', { id: msg.id, reactions: msg.reactions });
  });

  /* ---------------- Управление (только админ) ---------------- */

  socket.on('admin:kick', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data || !isHost(room, me)) return;
    const target = room.members.get(data.id);
    if (!target || target.id === socket.id) return;
    const targetSocket = io.sockets.sockets.get(target.id);
    if (targetSocket) {
      targetSocket.emit('kicked');
      targetSocket.leave(room.code);
      targetSocket.data.code = null;
    }
    room.members.delete(target.id);
    if (room.screenSharerId === target.id) {
      room.screenSharerId = null;
      io.to(room.code).emit('screen:state', { sharerId: null });
    }
    io.to(room.code).emit('member:left', { id: target.id });
    broadcastRoles(room);
    sysMsg(room, target.name + ' исключён(а) из комнаты администратором');
  });

  /* ---------------- Передача прав админа (только админ) ---------------- */

  socket.on('admin:transfer', (data) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me || !data || !isHost(room, me)) return;
    const target = room.members.get(data.id);
    if (!target || target.id === socket.id || target.uid === room.hostUid) return;
    room.hostUid = target.uid;
    clearTimeout(room.hostGraceTimer);
    room.hostGraceTimer = null;
    // бывший админ больше не может транслировать — если он в эфире, гасим
    if (room.screenSharerId === socket.id) {
      room.screenSharerId = null;
      io.to(room.code).emit('screen:state', { sharerId: null });
    }
    broadcastRoles(room);
    sysMsg(room, target.name + ' теперь администратор комнаты');
  });

  socket.on('room:setcode', (data, ack) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me) return;
    if (!isHost(room, me)) return ack && ack({ error: 'Код может менять только админ' });
    let newCode;
    const wanted = cleanStr(data && data.code, 12).toUpperCase();
    if (wanted) {
      if (!CODE_RE.test(wanted)) {
        return ack && ack({ error: 'Код — ровно 6 цифр' });
      }
      if (rooms.has(wanted) && rooms.get(wanted) !== room) {
        return ack && ack({ error: 'Такой код уже занят' });
      }
      newCode = wanted;
    } else {
      newCode = genCode();
    }
    const oldCode = room.code;
    if (newCode === oldCode) return ack && ack({ ok: true, code: newCode });
    rooms.delete(oldCode);
    room.code = newCode;
    rooms.set(newCode, room);
    // переносим всех в новую socket.io-комнату
    for (const id of room.members.keys()) {
      const s = io.sockets.sockets.get(id);
      if (s) { s.leave(oldCode); s.join(newCode); s.data.code = newCode; }
    }
    io.to(newCode).emit('room:code', { code: newCode });
    sysMsg(room, 'Код комнаты изменён: ' + newCode);
    if (typeof ack === 'function') ack({ ok: true, code: newCode });
  });

  /* ---------------- Трансляция экрана (только админ) ---------------- */

  socket.on('screen:start', (data, ack) => {
    const room = getRoom(); const me = getSelf();
    if (!room || !me) return;
    if (!isHost(room, me)) return ack && ack({ error: 'Транслировать может только админ' });
    const wasSharing = room.screenSharerId === socket.id;
    room.screenSharerId = socket.id;
    io.to(room.code).emit('screen:state', { sharerId: socket.id });
    if (!wasSharing) sysMsg(room, me.name + ' запустил трансляцию');
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('screen:stop', () => {
    const room = getRoom(); const me = getSelf();
    if (!room || room.screenSharerId !== socket.id) return;
    room.screenSharerId = null;
    io.to(room.code).emit('screen:state', { sharerId: null });
    if (me) sysMsg(room, me.name + ' остановил трансляцию');
  });

  /* ---------------- WebRTC сигналинг ---------------- */

  socket.on('rtc:signal', (data) => {
    const room = getRoom();
    if (!room || !data || typeof data.to !== 'string') return;
    if (!room.members.has(data.to)) return;
    io.to(data.to).emit('rtc:signal', { from: socket.id, data: data.data });
  });
});

server.listen(PORT, () => {
  console.log('Vibe запущен на порту ' + PORT);
});
