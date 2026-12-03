const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'data');
const SAVE_FILE = path.join(DATA_DIR, 'rooms.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const rooms = new Map();

function loadRooms() {
  try {
    if (!fs.existsSync(SAVE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8'));
    Object.entries(raw).forEach(([code, rData]) => {
      const players = new Map();
      (rData.players || []).forEach(p => {
        p.online = false;
        players.set(p.name.toLowerCase(), p);
      });
      rooms.set(code, { code, topic: rData.topic || 'all', players });
    });
  } catch (e) {
    console.error('Failed to load rooms:', e.message);
  }
}

function saveRooms() {
  try {
    const out = {};
    rooms.forEach((room, code) => {
      out[code] = {
        code: room.code,
        topic: room.topic,
        players: Array.from(room.players.values())
      };
    });
    fs.writeFileSync(SAVE_FILE, JSON.stringify(out, null, 2));
  } catch (e) {
    console.error('Failed to save rooms:', e.message);
  }
}

loadRooms();

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 4; i++) c += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(c) ? makeCode() : c;
}

const DEFAULT_VILLAGERS = [
  { name: 'The Rosy Cougar', icon: '🐆', role: 'Flower Basket Courier', quip: 'Delivering diamond-grade flower baskets 💐' },
  { name: 'Detective Clumsy', icon: '🕵️‍♂️', role: 'Lab Safety Inspector', quip: 'Un, deux, trois, quatre... *click*' },
  { name: 'Officer Poutine', icon: '👮‍♂️', role: 'Loyal Sidekick', quip: 'Right behind you, Inspector—with extra gravy & moles!' },
  { name: 'Chief Dryfuss', icon: '😤', role: 'Sig Fig Enforcer', quip: 'One wrong trailing zero and my eye twitches!' },
  { name: 'Kato-San', icon: '🥋', role: 'Sushi & Mill Guard', quip: 'Ambush! Time to balance an equation!' }
];

function defaultVillage(name) {
  return {
    id: name.toLowerCase(),
    name: String(name || 'Chemist').slice(0, 14),
    online: true,
    gold: 400,
    elixir: 400,
    sushi: 6,
    trophies: 100,
    thLevel: 1,
    troops: { archer: 4, knight: 2, golem: 0 },
    villagers: DEFAULT_VILLAGERS,
    buildings: [
      { id: 'b1', type: 'townhall', level: 1, r: 4, c: 4 },
      { id: 'b2', type: 'mill', level: 1, r: 1, c: 1 },
      { id: 'b3', type: 'reactor', level: 1, r: 1, c: 4 },
      { id: 'b4', type: 'sushi', level: 1, r: 2, c: 4 },
      { id: 'b5', type: 'cannon', level: 1, r: 3, c: 1 },
      { id: 'b6', type: 'tower', level: 1, r: 3, c: 4 }
    ],
    raidLog: []
  };
}

function getRoomSnapshot(room) {
  return {
    code: room.code,
    topic: room.topic,
    players: Array.from(room.players.values())
  };
}

io.on('connection', (socket) => {
  let currentRoom = null;
  let myKey = null;

  socket.on('createRoom', ({ name, topic }, cb) => {
    const cleanName = String(name || 'Chemist').trim().slice(0, 14) || 'Chemist';
    const code = makeCode();
    const room = { code, topic: topic || 'all', players: new Map() };
    rooms.set(code, room);
    const v = defaultVillage(cleanName);
    myKey = v.id;
    room.players.set(myKey, v);
    socket.join(code);
    currentRoom = room;
    saveRooms();
    cb({ ok: true, code, playerId: myKey, room: getRoomSnapshot(room) });
  });

  socket.on('joinRoom', ({ code, name }, cb) => {
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || 'Chemist').trim().slice(0, 14) || 'Chemist';
    const room = rooms.get(cleanCode);
    if (!room) return cb({ ok: false, error: `Room "${cleanCode}" not found.` });

    myKey = cleanName.toLowerCase();
    let v = room.players.get(myKey);
    if (!v) {
      v = defaultVillage(cleanName);
      room.players.set(myKey, v);
    } else {
      v.online = true;
      if (typeof v.sushi !== 'number') v.sushi = 6;
      if (!v.villagers) v.villagers = DEFAULT_VILLAGERS;
    }
    socket.join(cleanCode);
    currentRoom = room;
    saveRooms();
    io.to(cleanCode).emit('roomUpdate', getRoomSnapshot(room));
    cb({ ok: true, code: cleanCode, playerId: myKey, room: getRoomSnapshot(room) });
  });

  socket.on('syncVillage', (villageData) => {
    if (!currentRoom || !myKey) return;
    const p = currentRoom.players.get(myKey);
    if (!p) return;
    p.gold = villageData.gold;
    p.elixir = villageData.elixir;
    p.sushi = villageData.sushi;
    p.thLevel = villageData.thLevel;
    p.troops = villageData.troops;
    p.buildings = villageData.buildings;
    p.xp = villageData.xp ?? p.xp ?? 0;
    p.level = villageData.level ?? p.level ?? 1;
    p.prestige = villageData.prestige ?? p.prestige ?? 0;
    saveRooms();
    io.to(currentRoom.code).emit('roomUpdate', getRoomSnapshot(currentRoom));
  });

  socket.on('sendGift', ({ targetId, gold, elixir, sushi, troops }) => {
    if (!currentRoom || !myKey) return;
    const sender = currentRoom.players.get(myKey);
    const receiver = currentRoom.players.get(targetId);
    if (!sender || !receiver) return;

    const g = Math.min(sender.gold, Math.max(0, Number(gold) || 0));
    const e = Math.min(sender.elixir, Math.max(0, Number(elixir) || 0));
    const s = Math.min(sender.sushi, Math.max(0, Number(sushi) || 0));
    const tArch = Math.min(sender.troops.archer, Math.max(0, Number(troops?.archer) || 0));

    sender.gold -= g;
    sender.elixir -= e;
    sender.sushi -= s;
    sender.troops.archer -= tArch;

    receiver.gold += g;
    receiver.elixir += e;
    receiver.sushi += s;
    receiver.troops.archer += tArch;

    const parts = [];
    if (g > 0) parts.push(`${g}G`);
    if (e > 0) parts.push(`${e}E`);
    if (s > 0) parts.push(`${s}🍣`);
    if (tArch > 0) parts.push(`${tArch}🏹`);
    const entry = `💐🐆 The Rosy Cougar delivered a flower basket from ${sender.name} to ${receiver.name}: ${parts.join(', ')}`;
    receiver.raidLog.unshift(entry);
    receiver.raidLog = receiver.raidLog.slice(0, 8);
    sender.raidLog.unshift(entry);
    sender.raidLog = sender.raidLog.slice(0, 8);

    saveRooms();
    io.to(currentRoom.code).emit('roomUpdate', getRoomSnapshot(currentRoom));
  });

  socket.on('helpNeighbor', ({ targetId }) => {
    if (!currentRoom || !myKey) return;
    const helper = currentRoom.players.get(myKey);
    const neighbor = currentRoom.players.get(targetId);
    if (!helper || !neighbor) return;

    neighbor.gold += 60;
    neighbor.elixir += 60;
    neighbor.sushi += 2;
    helper.gold += 30;
    helper.sushi += 1;

    const entry = `💐🐆 The Rosy Cougar dropped off a flower basket from ${helper.name} at ${neighbor.name}'s town (+60G, +60E, +2🍣)`;
    neighbor.raidLog.unshift(entry);
    neighbor.raidLog = neighbor.raidLog.slice(0, 8);

    saveRooms();
    io.to(currentRoom.code).emit('roomUpdate', getRoomSnapshot(currentRoom));
  });

  socket.on('reportRaid', ({ targetId, stars, stolenGold, stolenElixir, trophyDelta }) => {
    if (!currentRoom || !myKey) return;
    const attacker = currentRoom.players.get(myKey);
    const defender = currentRoom.players.get(targetId);
    if (!attacker || !defender) return;

    const gLoot = Math.min(defender.gold, Math.max(0, stolenGold));
    const eLoot = Math.min(defender.elixir, Math.max(0, stolenElixir));
    defender.gold -= gLoot;
    defender.elixir -= eLoot;
    defender.trophies = Math.max(0, defender.trophies - Math.round(trophyDelta / 2));
    attacker.gold += gLoot;
    attacker.elixir += eLoot;
    attacker.trophies += trophyDelta;

    const entry = `⚔️ ${attacker.name} raided ${defender.name} for ${stars}★ (+${gLoot}G, +${eLoot}E)`;
    defender.raidLog.unshift(entry);
    defender.raidLog = defender.raidLog.slice(0, 8);

    saveRooms();
    io.to(currentRoom.code).emit('roomUpdate', getRoomSnapshot(currentRoom));
  });

  socket.on('disconnect', () => {
    if (!currentRoom || !myKey) return;
    const p = currentRoom.players.get(myKey);
    if (p) p.online = false;
    saveRooms();
    io.to(currentRoom.code).emit('roomUpdate', getRoomSnapshot(currentRoom));
  });
});

server.listen(PORT, () => {
  console.log(`ChemClash Online running at http://localhost:${PORT}`);
});
