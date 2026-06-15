/* Функциональный тест протокола сервера: комнаты, чат, админ, код, «печатает» */
const { io } = require('socket.io-client');

const URL = 'http://localhost:3000';
let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label); }
}

function connect() {
  return new Promise((resolve) => {
    const s = io(URL, { transports: ['websocket'] });
    s.on('connect', () => resolve(s));
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
    setTimeout(() => resolve({ error: 'ACK TIMEOUT' }), 3000);
  });
}

function waitEvent(socket, event, timeout = 3000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), timeout);
    socket.once(event, (d) => { clearTimeout(t); resolve(d === undefined ? '__fired__' : d); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('--- Создание и вход ---');
  const a = await connect();
  const created = await emitAck(a, 'room:create', { name: 'Анна', avatar: 'g:1', uid: 'uid-anna' });
  ok(created.ok && created.code && created.hostId === a.id, 'комната создана, Анна — админ');
  const code = created.code;

  const bad = await emitAck(a, 'room:join', { code: 'ZZZZZZ', name: 'X', uid: 'x' });
  ok(!!bad.error, 'вход с неверным кодом отклонён');

  const b = await connect();
  const joinedEvt = waitEvent(a, 'member:joined');
  const joinedB = await emitAck(b, 'room:join', { code, name: 'Борис', avatar: 'g:2', uid: 'uid-boris', tag: 'игнор-тега' });
  ok(joinedB.ok && joinedB.members.length === 2, 'Борис вошёл, видит двоих');
  const evt = await joinedEvt;
  ok(evt && evt.member.name === 'Борис', 'Анна получила событие о входе Бориса');

  console.log('--- Чат ---');
  const msgEvtB = waitEvent(b, 'chat:new');
  const sent = await emitAck(a, 'chat:send', { text: 'Привет, Борис!' });
  ok(sent.ok, 'сообщение отправлено');
  const got = await msgEvtB;
  ok(got && got.msg.text === 'Привет, Борис!' && got.msg.authorName === 'Анна', 'Борис получил сообщение');
  const msgId = got.msg.id;

  // реакции: одна на человека, замена и снятие
  let reactEvt = waitEvent(a, 'chat:react');
  b.emit('chat:react', { id: msgId, emoji: '❤️‍🔥' });
  let r = await reactEvt;
  ok(r && r.reactions['❤️‍🔥'] && r.reactions['❤️‍🔥'][0].uid === 'uid-boris', 'составная эмодзи-реакция работает');
  reactEvt = waitEvent(a, 'chat:react');
  b.emit('chat:react', { id: msgId, emoji: '💅' });
  r = await reactEvt;
  ok(r && !r.reactions['❤️‍🔥'] && r.reactions['💅'], 'реакция заменилась (одна на человека)');
  reactEvt = waitEvent(a, 'chat:react');
  b.emit('chat:react', { id: msgId, emoji: '💅' });
  r = await reactEvt;
  ok(r && Object.keys(r.reactions).length === 0, 'повторная реакция снимает её');

  // редактирование и удаление
  b.emit('chat:edit', { id: msgId, text: 'взлом' });
  await sleep(300);
  const editEvt = waitEvent(b, 'chat:edit');
  a.emit('chat:edit', { id: msgId, text: 'Привет! (изм)' });
  const e = await editEvt;
  ok(e && e.text === 'Привет! (изм)' && e.edited, 'автор отредактировал сообщение');

  b.emit('chat:delete', { id: msgId });
  await sleep(300);
  const delEvt = waitEvent(b, 'chat:delete');
  a.emit('chat:delete', { id: msgId });
  ok(!!(await delEvt), 'автор удалил сообщение');

  console.log('--- Файлы и закрепление ---');
  const fileEvt = waitEvent(b, 'chat:new');
  const fileSent = await emitAck(a, 'chat:send', {
    text: 'подпись под файлом',
    file: { name: 'список.txt', mime: 'text/plain', size: 9, data: 'data:text/plain;base64,0YTQuNC70YzQvA==' },
  });
  ok(fileSent.ok, 'файл с подписью отправлен');
  const fileMsg = await fileEvt;
  ok(fileMsg && fileMsg.msg.file && fileMsg.msg.file.name === 'список.txt' && fileMsg.msg.text === 'подпись под файлом',
    'файл и подпись дошли до участников');

  let pinEvt = waitEvent(b, 'chat:pin');
  a.emit('chat:pin', { id: fileMsg.msg.id });
  let pin = await pinEvt;
  ok(pin && pin.id === fileMsg.msg.id, 'сообщение закреплено');

  // вход после закрепления — закреп в снапшоте
  const peek = await connect();
  const peekJoin = await emitAck(peek, 'room:join', { code, name: 'Гость', uid: 'uid-peek' });
  ok(peekJoin.ok && peekJoin.pinnedId === fileMsg.msg.id, 'новичок видит закреп');
  peek.disconnect();

  // удаление закреплённого снимает закреп
  pinEvt = waitEvent(b, 'chat:pin');
  a.emit('chat:delete', { id: fileMsg.msg.id });
  pin = await pinEvt;
  ok(pin && pin.id === null, 'удаление закреплённого снимает закреп');

  console.log('--- «Печатает» ---');
  const typingEvt = waitEvent(a, 'typing');
  b.emit('typing', { on: true });
  const ty = await typingEvt;
  ok(ty && ty.id === b.id && ty.on === true, 'индикатор «печатает» доставлен');

  console.log('--- Профиль и тег ---');
  const updEvt = waitEvent(a, 'member:update');
  b.emit('profile:update', { tag: 'королева' });
  const upd = await updEvt;
  ok(upd && upd.patch.tag === 'королева', 'тег обновился у участников');

  console.log('--- Права (только админ) ---');
  const scr2 = await emitAck(b, 'screen:start', {});
  ok(!!scr2.error, 'обычный участник не может транслировать');
  const codeFail = await emitAck(b, 'room:setcode', { code: '424242' });
  ok(!!codeFail.error, 'обычный участник не может сменить код');

  const scr = await emitAck(a, 'screen:start', {});
  ok(scr.ok, 'админ может начать трансляцию');
  a.emit('screen:stop');

  console.log('--- Смена кода на конкретный (только цифры) ---');
  // случайный код за прогон — чтобы тест переживал повторные запуски на одном сервере
  const NEWCODE = String(100000 + Math.floor(Math.random() * 900000));
  const badShort = await emitAck(a, 'room:setcode', { code: '12' });
  ok(!!badShort.error, 'короткий код отклонён');
  const badLetters = await emitAck(a, 'room:setcode', { code: 'KINO42' });
  ok(!!badLetters.error, 'код с буквами отклонён');
  const codeEvt = waitEvent(b, 'room:code');
  const newCodeRes = await emitAck(a, 'room:setcode', { code: NEWCODE });
  ok(newCodeRes.ok && newCodeRes.code === NEWCODE, 'код изменён на ' + NEWCODE);
  const ce = await codeEvt;
  ok(ce && ce.code === NEWCODE, 'участники узнали новый код');

  // занятый код
  const other = await connect();
  const created2 = await emitAck(other, 'room:create', { name: 'Чужой', uid: 'uid-x' });
  const taken = await emitAck(a, 'room:setcode', { code: created2.code });
  ok(!!taken.error, 'занятый код отклонён');
  other.disconnect();

  console.log('--- Исключение ---');
  const c = await connect();
  const joinedC = await emitAck(c, 'room:join', { code: NEWCODE, name: 'Вера', avatar: 'g:3', uid: 'uid-vera' });
  ok(joinedC.ok, 'Вера вошла по новому коду');
  // Борис (не админ) не может выгнать
  b.emit('admin:kick', { id: c.id });
  await sleep(300);
  const kickedEvt = waitEvent(c, 'kicked');
  a.emit('admin:kick', { id: c.id });
  ok(!!(await kickedEvt), 'админ исключил Веру');

  console.log('--- Передача прав при выходе админа ---');
  const rolesB = waitEvent(b, 'roles:update', 12000);
  a.disconnect();
  let newRoles = await rolesB;
  const deadline = Date.now() + 12000;
  while ((!newRoles || newRoles.hostId !== b.id) && Date.now() < deadline) {
    newRoles = await waitEvent(b, 'roles:update', 11000);
  }
  ok(newRoles && newRoles.hostId === b.id, 'после выхода админа Борис стал админом');

  b.disconnect(); c.disconnect();
  console.log(`\nИтог: ${pass} прошло, ${fail} провалено`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
