/* Боты для визуального теста: заходят в комнату, пишут в чат, ставят реакции */
const { io } = require('socket.io-client');
const code = process.argv[2];
if (!code) { console.error('usage: node _test_bots.js CODE'); process.exit(1); }

function bot(name, uid, avatar) {
  return new Promise((resolve) => {
    const s = io('http://localhost:3000', { transports: ['websocket'] });
    s.on('connect', () => {
      s.emit('room:join', { code, name, avatar, uid }, (res) => resolve({ s, res }));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { s: anna, res: r1 } = await bot('Анна', 'uid-anna', 'g:5');
  console.log('Анна:', r1.ok ? 'в комнате' : r1.error);
  const { s: boris, res: r2 } = await bot('Борис', 'uid-boris', 'g:2');
  console.log('Борис:', r2.ok ? 'в комнате' : r2.error);

  await sleep(300);
  anna.emit('chat:send', { text: 'Привет всем! Что смотрим сегодня?' });
  await sleep(300);

  let lastId = null;
  anna.on('chat:new', ({ msg }) => { lastId = msg.id; });
  boris.emit('chat:send', { text: 'Я за комедию 😄' }, (res) => { lastId = res.id; });
  await sleep(400);
  if (lastId) {
    anna.emit('chat:react', { id: lastId, emoji: '❤️' });
    boris.emit('chat:react', { id: lastId, emoji: '🔥' });
  }
  // Анна «включает микрофон», Борис глушит всех
  anna.emit('media:state', { micOn: true });
  boris.emit('media:state', { deafened: true });
  console.log('боты в комнате, живут 60 секунд');
  await sleep(60000);
  anna.disconnect(); boris.disconnect();
  process.exit(0);
})();
