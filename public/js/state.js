'use strict';

/* Глобальное состояние приложения */

const APP_VERSION = '3.0';
console.info('Vibe ' + APP_VERSION);

const App = { socket: null };

const LS = {
  get(key, def) {
    try {
      const v = localStorage.getItem('vibe:' + key);
      return v === null ? def : JSON.parse(v);
    } catch { return def; }
  },
  set(key, val) {
    try { localStorage.setItem('vibe:' + key, JSON.stringify(val)); } catch {}
  },
};

/* Аватарки — сложные «нарисованные» mesh-градиенты: пятна разных форм,
   цветов и положений поверх базовой диагонали. 18 штук. Каждый элемент —
   готовая CSS-строка background. */
const GRADIENTS = [
  'radial-gradient(60% 70% at 22% 26%, #ff8fb0 0%, transparent 55%), radial-gradient(55% 60% at 80% 22%, #ffd36b 0%, transparent 52%), radial-gradient(70% 75% at 62% 84%, #7b6bff 0%, transparent 60%), linear-gradient(135deg, #8a5bff, #ff5b9d)',
  'radial-gradient(58% 66% at 26% 24%, #5fe0ff 0%, transparent 54%), radial-gradient(60% 62% at 82% 30%, #7c8bff 0%, transparent 52%), radial-gradient(66% 72% at 58% 86%, #2fd6a8 0%, transparent 58%), linear-gradient(135deg, #3b8cff, #2fd6c0)',
  'radial-gradient(56% 64% at 24% 28%, #b6ff6b 0%, transparent 52%), radial-gradient(58% 60% at 80% 24%, #2fe0b0 0%, transparent 52%), radial-gradient(68% 72% at 60% 84%, #1f9e7a 0%, transparent 58%), linear-gradient(135deg, #2fc98a, #8fe04f)',
  'radial-gradient(60% 68% at 22% 26%, #ff7ad6 0%, transparent 55%), radial-gradient(56% 60% at 82% 26%, #b06bff 0%, transparent 52%), radial-gradient(70% 74% at 60% 85%, #ff5b8f 0%, transparent 60%), linear-gradient(135deg, #c24dff, #ff4d9d)',
  'radial-gradient(58% 66% at 24% 24%, #ffd36b 0%, transparent 54%), radial-gradient(56% 60% at 82% 28%, #ff8e5b 0%, transparent 52%), radial-gradient(68% 72% at 58% 86%, #ff5b6b 0%, transparent 58%), linear-gradient(135deg, #ff9e3b, #ff5b6b)',
  'radial-gradient(58% 66% at 24% 26%, #8f9bff 0%, transparent 54%), radial-gradient(56% 62% at 82% 24%, #c06bff 0%, transparent 52%), radial-gradient(70% 74% at 60% 86%, #5b6bff 0%, transparent 60%), linear-gradient(135deg, #6b5bff, #b06bff)',
  'radial-gradient(58% 64% at 24% 26%, #5fe0d0 0%, transparent 54%), radial-gradient(56% 60% at 82% 26%, #38b6ff 0%, transparent 52%), radial-gradient(68% 74% at 60% 85%, #2f8fe0 0%, transparent 58%), linear-gradient(135deg, #2fb6d6, #3b7aff)',
  'radial-gradient(60% 66% at 22% 26%, #ff9eb0 0%, transparent 55%), radial-gradient(56% 60% at 82% 26%, #ff6b8f 0%, transparent 52%), radial-gradient(70% 74% at 60% 86%, #ff8e6b 0%, transparent 60%), linear-gradient(135deg, #ff6b8f, #ff9e5b)',
  'radial-gradient(58% 66% at 24% 26%, #c08fff 0%, transparent 54%), radial-gradient(56% 60% at 82% 26%, #ff7ad6 0%, transparent 52%), radial-gradient(68% 74% at 60% 86%, #6b8fff 0%, transparent 58%), linear-gradient(135deg, #8f6bff, #e06bd6)',
  'radial-gradient(58% 64% at 24% 26%, #8fd6ff 0%, transparent 54%), radial-gradient(56% 60% at 82% 26%, #b0e06b 0%, transparent 52%), radial-gradient(68% 74% at 60% 86%, #c0a8ff 0%, transparent 58%), linear-gradient(135deg, #5fb6e0, #9fd66b)',
  'radial-gradient(60% 68% at 22% 26%, #ffb06b 0%, transparent 55%), radial-gradient(56% 60% at 82% 26%, #ff6bb0 0%, transparent 52%), radial-gradient(70% 74% at 60% 86%, #b06bff 0%, transparent 60%), linear-gradient(135deg, #ff7a6b, #c24db0)',
  'radial-gradient(56% 64% at 24% 28%, #ffe06b 0%, transparent 52%), radial-gradient(58% 60% at 80% 24%, #2fd6a8 0%, transparent 52%), radial-gradient(68% 72% at 60% 84%, #2f9e8f 0%, transparent 58%), linear-gradient(135deg, #3fc98f, #d6e04f)',
  'radial-gradient(60% 66% at 22% 26%, #ff8e6b 0%, transparent 55%), radial-gradient(56% 60% at 82% 26%, #ff4d6b 0%, transparent 52%), radial-gradient(70% 74% at 60% 86%, #c2306b 0%, transparent 60%), linear-gradient(135deg, #ff6b4d, #c2306b)',
  'radial-gradient(58% 64% at 24% 26%, #5fb6ff 0%, transparent 54%), radial-gradient(56% 60% at 82% 26%, #2fd6e0 0%, transparent 52%), radial-gradient(68% 74% at 60% 86%, #3b6bff 0%, transparent 58%), linear-gradient(135deg, #2f6be0, #2fc9d6)',
  'radial-gradient(58% 66% at 24% 26%, #d68fff 0%, transparent 54%), radial-gradient(56% 60% at 82% 26%, #ff6bd6 0%, transparent 52%), radial-gradient(70% 74% at 60% 86%, #8f5bff 0%, transparent 60%), linear-gradient(135deg, #a04dff, #e04dc2)',
  'radial-gradient(58% 66% at 24% 26%, #ffd68f 0%, transparent 54%), radial-gradient(56% 60% at 82% 26%, #e0a85b 0%, transparent 52%), radial-gradient(68% 74% at 60% 86%, #c2853b 0%, transparent 58%), linear-gradient(135deg, #f0b85f, #c2853b)',
  'radial-gradient(58% 64% at 24% 26%, #6bffe0 0%, transparent 54%), radial-gradient(56% 60% at 82% 26%, #2fb6d6 0%, transparent 52%), radial-gradient(68% 74% at 60% 86%, #2f8fc2 0%, transparent 58%), linear-gradient(135deg, #2fc9b6, #2f8fd6)',
  'radial-gradient(60% 68% at 22% 26%, #ff6ba8 0%, transparent 55%), radial-gradient(56% 60% at 82% 26%, #a04dff 0%, transparent 52%), radial-gradient(70% 74% at 60% 86%, #e04d8f 0%, transparent 60%), linear-gradient(135deg, #c24db0, #ff4d8f)',
];

/* тайная пасхалка: изменяемый тег у человека с этим именем */
const EASTER_NAMES = ['вероника', 'веронися'];
function hasEasterTag(name) {
  return EASTER_NAMES.includes((name || '').trim().toLowerCase());
}

function makeUid() {
  try { return crypto.randomUUID(); }
  catch { return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
}

/* при каждом заходе — случайная тема (для главной и комнаты) */
const THEME_IDS = ['graphite', 'midnight', 'aurora', 'sunset', 'neon', 'ocean', 'cherry', 'cosmos', 'amber'];
function randomTheme() { return THEME_IDS[Math.floor(Math.random() * THEME_IDS.length)]; }

const state = {
  uid: LS.get('uid', null) || (() => { const u = makeUid(); LS.set('uid', u); return u; })(),
  // приватный секрет личности (не виден другим участникам) — подтверждает,
  // что под нашим uid не выдаёт себя кто-то другой
  secret: LS.get('secret', null) || (() => { const s = makeUid(); LS.set('secret', s); return s; })(),
  name: LS.get('name', ''),
  avatar: LS.get('avatar', 'g:' + Math.floor(Math.random() * GRADIENTS.length)),
  tag: LS.get('tag', ''),
  theme: randomTheme(), // новая случайная тема на каждый заход
  devices: LS.get('devices', { micId: null, camId: null }),

  joined: false,
  code: null,
  selfId: null,
  hostId: null,
  members: new Map(),   // socketId -> member
  msgs: new Map(),      // msgId -> msg
  msgOrder: [],
  pinnedId: null,

  micOn: false,
  camOn: false,
  deafened: false,
  screenSharerId: null,
  sharing: false,

  editingId: null,
  volumes: new Map(),   // uid -> 0..2 (личная громкость каждого участника)
  stageVolume: LS.get('stageVolume', 1), // личная громкость демонстрации, 0..2
};

function memberByUid(uid) {
  for (const m of state.members.values()) if (m.uid === uid) return m;
  return null;
}

function isSelfHost() { return state.hostId === state.selfId; }
