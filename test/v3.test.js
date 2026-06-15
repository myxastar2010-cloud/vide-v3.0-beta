/* Тест новых функций v3.0: передача прав админа и системные уведомления */
const { io } = require('socket.io-client');
const URL = 'http://localhost:3000';
let pass = 0, fail = 0;
function ok(c, l) { if (c) { pass++; console.log('  PASS', l); } else { fail++; console.log('  FAIL', l); } }
function connect() { return new Promise((r) => { const s = io(URL, { transports: ['websocket'] }); s.on('connect', () => r(s)); }); }
function emitAck(s, e, p) { return new Promise((r) => { s.emit(e, p, r); setTimeout(() => r({ error: 'TIMEOUT' }), 3000); }); }
function waitEvent(s, e, t = 3000) { return new Promise((r) => { const x = setTimeout(() => r(null), t); s.once(e, (d) => { clearTimeout(x); r(d === undefined ? '__fired__' : d); }); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const U = () => 'u' + Math.random().toString(36).slice(2);
  console.log('--- Системные уведомления ---');
  const a = await connect();
  const uidA = U();
  const created = await emitAck(a, 'room:create', { name: 'Аня', uid: uidA });
  const code = created.code;

  const b = await connect();
  const sysJoin = waitEvent(a, 'chat:system');
  const uidB = U();
  await emitAck(b, 'room:join', { code, name: 'Боря', uid: uidB });
  const sj = await sysJoin;
  ok(sj && /Боря вошёл/.test(sj.text), 'уведомление о входе участника: ' + (sj && sj.text));

  // трансляция
  const sysScreen = waitEvent(b, 'chat:system');
  await emitAck(a, 'screen:start', {});
  const ss = await sysScreen;
  ok(ss && /Аня запустил трансляцию/.test(ss.text), 'уведомление о старте трансляции: ' + (ss && ss.text));

  const sysStop = waitEvent(b, 'chat:system');
  a.emit('screen:stop');
  const sst = await sysStop;
  ok(sst && /Аня остановил трансляцию/.test(sst.text), 'уведомление об остановке: ' + (sst && sst.text));

  // смена кода
  const NEW = String(100000 + Math.floor(Math.random() * 900000));
  const sysCode = waitEvent(b, 'chat:system');
  await emitAck(a, 'room:setcode', { code: NEW });
  const sc = await sysCode;
  ok(sc && /Код комнаты изменён/.test(sc.text), 'уведомление о смене кода: ' + (sc && sc.text));

  console.log('--- Передача прав админа ---');
  // обычный участник не может передать права
  b.emit('admin:transfer', { id: a.id });
  await sleep(250);

  const rolesEvt = waitEvent(b, 'roles:update');
  const sysAdmin = waitEvent(b, 'chat:system');
  a.emit('admin:transfer', { id: b.id });
  const ru = await rolesEvt;
  ok(ru && ru.hostId === b.id, 'после передачи Боря стал админом');
  const sa = await sysAdmin;
  ok(sa && /Боря теперь администратор/.test(sa.text), 'уведомление о назначении админа: ' + (sa && sa.text));

  // теперь бывший админ (Аня) НЕ может транслировать, а Боря может
  const aCant = await emitAck(a, 'screen:start', {});
  ok(!!aCant.error, 'бывший админ больше не может транслировать');
  const bCan = await emitAck(b, 'screen:start', {});
  ok(bCan.ok, 'новый админ может транслировать');
  b.emit('screen:stop');

  a.disconnect(); b.disconnect();
  console.log(`\nИтог: ${pass} прошло, ${fail} провалено`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
