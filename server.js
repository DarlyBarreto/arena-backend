const http = require('http');
const { WebSocketServer } = require('ws');

// Lee el origen permitido desde variable de entorno (se configura en OpenShift)
// En local acepta cualquier origen
const ALLOWED_ORIGIN = process.env.FRONTEND_URL || '*';

const server = http.createServer((req, res) => {
  // Health check endpoint — OpenShift lo usa para saber si el pod está vivo
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', players: Object.keys(players).length }));
    return;
  }
  res.writeHead(404); res.end();
});

const wss = new WebSocketServer({
  server,
  verifyClient: ({ origin }) => {
    if (ALLOWED_ORIGIN === '*') return true;
    return origin === ALLOWED_ORIGIN;
  }
});

// ── Constantes del juego ──
const ARENA_W          = 1200;
const ARENA_H          = 700;
const PLAYER_SIZE      = 28;
const SPEED            = 4;
const ATTACK_RANGE     = 60;
const ATTACK_COOLDOWN  = 600;
const INVULNERABLE_TIME = 5000;
const RESPAWN_DELAY    = 2000;

const COLORS = [
  '#FF4757','#2ED573','#1E90FF','#FFD700','#FF6B81',
  '#00D2D3','#A29BFE','#FD9644','#26de81','#FC5C65'
];

const EMOJIS = [
  '😀','😄','😁','🤩','😎','🥳','😜','🤪',
  '🤠','😈','👿','😤','🥸','🤡','👻','💀',
  '🐱','🐯','🦊','🐺','🐸','🐙','👽','🤖',
  '😶‍🌫️','🫠','😭','🤯','🥵','😡','😳','🤢',
  '🤒','💩','😇','🙂','😊','😉','😏','🤓',
  '🧐','😬','😴','🥶','😱','😅','😆','🙃',
  '😋','🤤','🥴','🤫','🤥','😌',
];

let players    = {};
let colorIndex = 0;
let emojiIndex = 0;

function getColor() { return COLORS[(colorIndex++) % COLORS.length]; }
function getEmoji() {
  return EMOJIS[Math.floor(Math.random() * EMOJIS.length)];
}

function broadcast(data, excludeId = null) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(c => {
    if (c.readyState === 1 && c.playerId !== excludeId) c.send(msg);
  });
}

function broadcastAll(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(c => { if (c.readyState === 1) c.send(msg); });
}

function getState() {
  return Object.values(players).map(p => ({
    id: p.id, name: p.name, x: p.x, y: p.y,
    color: p.color, emoji: p.emoji, hp: p.hp,
    dead: p.dead, invulnerable: p.invulnerable,
    kills: p.kills, deaths: p.deaths
  }));
}

function spawnPosition() {
  return {
    x: 80 + Math.random() * (ARENA_W - 160),
    y: 80 + Math.random() * (ARENA_H - 160)
  };
}

// ── WebSocket ──
wss.on('connection', (ws) => {
  ws.playerId = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'join') {
      const name = String(msg.name || 'Player').slice(0, 16).trim() || 'Player';
      const id   = Date.now() + Math.random().toString(36).slice(2);
      ws.playerId = id;
      const pos = spawnPosition();
      players[id] = {
        id, name,
        color: getColor(), emoji: getEmoji(),
        x: pos.x, y: pos.y,
        hp: 100, dead: false, invulnerable: true,
        kills: 0, deaths: 0,
        lastAttack: 0, keys: {}
      };
      setTimeout(() => { if (players[id]) players[id].invulnerable = false; }, INVULNERABLE_TIME);
      ws.send(JSON.stringify({ type: 'init', id, state: getState() }));
      broadcast({ type: 'playerJoined', player: players[id] }, id);
    }

    if (msg.type === 'keys' && ws.playerId && players[ws.playerId]) {
      players[ws.playerId].keys = msg.keys || {};
    }

    if (msg.type === 'attack' && ws.playerId && players[ws.playerId]) {
      const attacker = players[ws.playerId];
      if (attacker.dead) return;
      const now = Date.now();
      if (now - attacker.lastAttack < ATTACK_COOLDOWN) return;
      attacker.lastAttack = now;

      let hit = false;
      Object.values(players).forEach(target => {
        if (target.id === ws.playerId || target.dead || target.invulnerable) return;
        const dx = target.x - attacker.x;
        const dy = target.y - attacker.y;
        if (Math.sqrt(dx*dx + dy*dy) < ATTACK_RANGE + PLAYER_SIZE) {
          target.hp -= 34; hit = true;
          if (target.hp <= 0) {
            target.hp = 0; target.dead = true;
            target.deaths++; attacker.kills++;
            broadcastAll({ type: 'playerDied', killerId: attacker.id, deadId: target.id });
            setTimeout(() => {
              if (!players[target.id]) return;
              const pos = spawnPosition();
              target.x = pos.x; target.y = pos.y;
              target.hp = 100; target.dead = false; target.invulnerable = true;
              broadcastAll({ type: 'playerRespawned', id: target.id, x: target.x, y: target.y });
              setTimeout(() => { if (players[target.id]) players[target.id].invulnerable = false; }, INVULNERABLE_TIME);
            }, RESPAWN_DELAY);
          } else {
            broadcastAll({ type: 'playerHit', id: target.id, hp: target.hp });
          }
        }
      });
      broadcastAll({ type: 'attackAnim', id: attacker.id, hit });
    }
  });

  ws.on('close', () => {
    if (ws.playerId && players[ws.playerId]) {
      delete players[ws.playerId];
      broadcastAll({ type: 'playerLeft', id: ws.playerId });
    }
  });
});

// ── Game loop ──
setInterval(() => {
  let changed = false;
  Object.values(players).forEach(p => {
    if (p.dead) return;
    const k = p.keys; let moved = false;
    if (k.ArrowUp    || k.w) { p.y = Math.max(PLAYER_SIZE, p.y - SPEED); moved = true; }
    if (k.ArrowDown  || k.s) { p.y = Math.min(ARENA_H - PLAYER_SIZE, p.y + SPEED); moved = true; }
    if (k.ArrowLeft  || k.a) { p.x = Math.max(PLAYER_SIZE, p.x - SPEED); moved = true; }
    if (k.ArrowRight || k.d) { p.x = Math.min(ARENA_W - PLAYER_SIZE, p.x + SPEED); moved = true; }
    if (moved) changed = true;
  });
  if (changed) broadcastAll({ type: 'positions', players: Object.values(players).map(p => ({ id: p.id, x: p.x, y: p.y, dead: p.dead })) });
}, 1000 / 60);

// ── Scoreboard sync ──
setInterval(() => {
  broadcastAll({ type: 'scoreboard', players: Object.values(players).map(p => ({ id: p.id, name: p.name, kills: p.kills, deaths: p.deaths, hp: p.hp })) });
}, 2000);

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => console.log(`[BACKEND] Arena WebSocket corriendo en puerto ${PORT}`));
