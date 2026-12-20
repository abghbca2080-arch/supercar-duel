// Two-player online racing server (WebSocket, server-authoritative).
//  - Exactly 2 players per room; a third connection is refused ("Room full").
//  - Players send only driving inputs; the server simulates both cars and broadcasts the true state.
//  - Disconnects: 20 s to come back (automatic resume); otherwise the opponent wins by forfeit.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { TRACK, buildTrack, MAX_PLAYERS } from '../shared/track.js';
import { makeCar, stepCar, resolveCollisions, rankCars } from '../shared/sim.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const CFG = {
  port: +env.PORT || 8080, host: env.HOST || '0.0.0.0',
  laps: +env.LAPS || 3, countdown: +env.COUNTDOWN || 4,
  maxRooms: +env.MAX_ROOMS || 200, maxClients: +env.MAX_CLIENTS || 500,
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),   // empty = allow any origin
  staticDir: path.resolve(env.STATIC_DIR || path.join(__dirname, '..', 'client', 'dist')),
  tickHz: 60, snapHz: 30, reconnectGrace: +env.RECONNECT_GRACE || 20, lobbyGrace: 15, resultsMaxAge: 600,
};
const COLORS = 6;
const track = buildTrack({ ...TRACK, laps: CFG.laps });
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const now = () => Number(process.hrtime.bigint() / 1000n) / 1e6;
const r2 = (v) => Math.round(v * 100) / 100;
const cleanName = (s, fb) => { s = String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 14); return s || fb; };
const clamp = (v, a, b, d = 0) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);

class Client {
  constructor(ws) {
    this.id = crypto.randomBytes(4).toString('hex'); this.token = crypto.randomBytes(16).toString('hex');
    this.ws = ws; this.name = 'Player'; this.room = null; this.slot = -1; this.connected = true; this.detachedAt = 0;
    this.tokens = 120; this.tokensAt = Date.now(); this.lastPong = Date.now(); this.lastPing = 0;
  }
  send(o) { if (this.connected && this.ws.readyState === 1) this.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); }
}
class Room {
  constructor(code, quick) {
    this.code = code; this.quick = quick; this.players = [null, null]; this.hostSlot = 0;
    this.state = 'lobby'; this.countdown = 0; this.raceTime = 0; this.snapAcc = 0; this.results = null; this.createdAt = Date.now(); this.finishedAt = 0;
  }
  info() {
    return { code: this.code, state: this.state, laps: track.laps, track: track.name, host: this.hostSlot,
      players: this.players.map((p, i) => p && { slot: i, name: p.name, color: p.color, ready: p.ready, connected: !!(p.client && p.client.connected), host: i === this.hostSlot }) };
  }
  count() { return this.players.filter(Boolean).length; }
}

const clients = new Map(), byToken = new Map(), rooms = new Map();
const newCode = () => { for (;;) { let c = ''; for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]; if (!rooms.has(c)) return c; } };
const broadcast = (room, o) => { const s = typeof o === 'string' ? o : JSON.stringify(o); for (const p of room.players) if (p && p.client) p.client.send(s); };
const pushRoom = (room) => broadcast(room, { t: 'room', room: room.info() });
const err = (c, code, message) => c.send({ t: 'error', code, message });

function freeColor(room, want) {
  const taken = new Set(room.players.filter(Boolean).map((p) => p.color));
  want = clamp(want, 0, COLORS - 1, 0) | 0;
  if (!taken.has(want)) return want;
  for (let i = 0; i < COLORS; i++) if (!taken.has(i)) return i;
  return 0;
}
function seat(room, client, color) {
  const slot = room.players.findIndex((p) => !p);
  if (slot < 0) return -1;
  room.players[slot] = { client, name: client.name, color: freeColor(room, color), ready: false, car: makeCar(track, slot), input: { th: 0, br: 0, st: 0 } };
  client.room = room; client.slot = slot;
  if (!room.players[room.hostSlot] || room.hostSlot === slot && room.count() === 1) room.hostSlot = slot;
  return slot;
}
function resetRoom(room) {
  room.state = 'lobby'; room.raceTime = 0; room.results = null; room.countdown = 0;
  room.players.forEach((p, i) => { if (p) { p.car = makeCar(track, i); p.input = { th: 0, br: 0, st: 0 }; p.ready = false; } });
}
function leaveRoom(client, why = 'left') {
  const room = client.room; if (!room) return;
  const p = room.players[client.slot];
  client.room = null; const slot = client.slot; client.slot = -1;
  if (!p || p.client !== client) return;
  if ((room.state === 'racing' || room.state === 'countdown') && room.count() === 2) {
    room.players[slot] = null; finishRace(room, 1 - slot, 'forfeit', p.name);       // quitting mid-race = the other player wins
  } else room.players[slot] = null;
  if (room.hostSlot === slot) room.hostSlot = room.players.findIndex(Boolean);
  if (room.count() === 0) { rooms.delete(room.code); log('room closed', room.code); return; }
  if (room.state === 'finished' || room.state === 'countdown') { /* keep results for the remaining player */ }
  if (room.state === 'lobby') resetRoom(room);
  pushRoom(room); broadcastSnap(room);
}

/* ---------------- messages ---------------- */
function handle(client, m) {
  switch (m.t) {
    case 'ping': return client.send({ t: 'pong', c: m.c, T: r2(now()) });
    case 'name': client.name = cleanName(m.name, client.name); return;
    case 'create': {
      if (client.room) return err(client, 'in_room', 'Leave your current room first.');
      if (rooms.size >= CFG.maxRooms) return err(client, 'busy', 'The server is busy. Try again in a minute.');
      client.name = cleanName(m.name, 'Player 1');
      const room = new Room(newCode(), false); rooms.set(room.code, room); seat(room, client, m.color);
      log('room created', room.code, client.name); return client.send({ t: 'joined', slot: client.slot, room: room.info() });
    }
    case 'join': {
      if (client.room) return err(client, 'in_room', 'Leave your current room first.');
      client.name = cleanName(m.name, 'Player 2');
      const room = rooms.get(String(m.code || '').toUpperCase().trim());
      if (!room) return err(client, 'no_room', 'Room not found. Check the code and try again.');
      if (room.count() >= MAX_PLAYERS) return err(client, 'room_full', 'This room is full (2 players).');
      if (room.state !== 'lobby') return err(client, 'in_progress', 'That race has already started.');
      seat(room, client, m.color); client.send({ t: 'joined', slot: client.slot, room: room.info() });
      pushRoom(room); broadcastSnap(room); return;
    }
    case 'quick': {                                                  // "Play Online": pair with whoever is waiting
      if (client.room) return err(client, 'in_room', 'Leave your current room first.');
      client.name = cleanName(m.name, 'Player');
      let room = [...rooms.values()].find((r) => r.quick && r.state === 'lobby' && r.count() === 1 && r.players.some((p) => p && p.client && p.client.connected));
      if (!room) { if (rooms.size >= CFG.maxRooms) return err(client, 'busy', 'The server is busy.'); room = new Room(newCode(), true); rooms.set(room.code, room); }
      seat(room, client, m.color); client.send({ t: 'joined', slot: client.slot, room: room.info(), quick: true });
      pushRoom(room); broadcastSnap(room); return;
    }
    case 'leave': leaveRoom(client); return client.send({ t: 'left' });
    default: break;
  }
  const room = client.room; if (!room) return err(client, 'no_room', 'You are not in a room.');
  const me = room.players[client.slot]; if (!me) return;
  switch (m.t) {
    case 'input': me.input = { th: clamp(m.th, 0, 1), br: clamp(m.br, 0, 1), st: clamp(m.st, -1, 1) }; return;
    case 'color': if (room.state === 'lobby') { const want = clamp(m.c, 0, COLORS - 1) | 0; if (!room.players.some((p, i) => p && i !== client.slot && p.color === want)) { me.color = want; pushRoom(room); } } return;
    case 'ready': if (room.state === 'lobby') { me.ready = !!m.v; pushRoom(room); } return;
    case 'start': {
      if (client.slot !== room.hostSlot) return err(client, 'not_host', 'Only the room creator can start the race.');
      if (room.state !== 'lobby') return;
      const ps = room.players;
      if (room.count() < 2) return err(client, 'need_two', 'Waiting for a second player.');
      if (!ps.every((p) => p.ready && p.client && p.client.connected)) return err(client, 'not_ready', 'Both players must be ready.');
      resetRoom(room); ps.forEach((p) => (p.ready = true)); room.state = 'countdown'; room.countdown = CFG.countdown;
      log('race start', room.code, ps.map((p) => p.name).join(' vs ')); pushRoom(room); return;
    }
    case 'rematch': if (room.state === 'finished') { resetRoom(room); pushRoom(room); broadcastSnap(room); } return;
    default: return err(client, 'unknown', 'Unknown message.');
  }
}

/* ---------------- simulation ---------------- */
function finishRace(room, winnerSlot, reason, quitter) {
  if (room.state === 'finished') return;
  room.state = 'finished'; room.finishedAt = Date.now();
  const rows = room.players.map((p, i) => p && ({ slot: i, name: p.name, color: p.color, laps: p.car.lap, finished: p.car.finished, time: r2(p.car.finishTime), best: r2(p.car.best) })).filter(Boolean);
  room.results = { winner: winnerSlot, winnerName: (room.players[winnerSlot] || {}).name || (rows.find((r) => r.slot === winnerSlot) || {}).name || 'Player', reason, quitter: quitter || null, rows };
  log('race finished', room.code, 'winner', room.results.winnerName, reason);
  broadcast(room, { t: 'results', results: room.results }); pushRoom(room);
}
function stepRoom(room, dt) {
  if (room.state === 'lobby') return;
  const ps = room.players.filter(Boolean);
  if (room.state === 'countdown') { room.countdown -= dt; if (room.countdown <= 0) { room.state = 'racing'; room.raceTime = 0; pushRoom(room); } }
  const locked = room.state === 'countdown';
  if (room.state === 'racing' || locked) {
    if (!locked) room.raceTime += dt;
    for (const p of ps) {
      const ev = stepCar(p.car, p.car.finished ? { th: 0, br: 0.5, st: 0 } : p.input, dt, track, room.raceTime, locked);
      if (ev) { broadcast(room, { t: 'event', ...ev, name: p.name }); if (ev.type === 'finish' && room.state === 'racing') finishRace(room, p.car.slot, 'finished'); }
    }
    resolveCollisions(ps.map((p) => p.car));
  } else if (room.state === 'finished') for (const p of ps) stepCar(p.car, { th: 0, br: 0.6, st: 0 }, dt, track, room.raceTime, false);
}
function snapPayload(room) {
  const code = { lobby: 0, countdown: 1, racing: 2, finished: 3 }[room.state], cars = [];
  room.players.forEach((p, i) => { if (p) { const c = p.car; cars.push([i, r2(c.x), r2(c.z), Math.round(c.yaw * 1000) / 1000, r2(c.v), r2(c.steer), r2(c.prog), c.flags | (p.client && p.client.connected ? 0 : 8), c.lap]); } });
  const rank = rankCars(room.players.filter(Boolean).map((p) => p.car)).map((c) => c.slot);
  return JSON.stringify({ t: 'snap', T: r2(now()), st: code, cd: r2(Math.max(0, room.countdown)), rt: r2(room.raceTime), rk: rank, c: cars });
}
const broadcastSnap = (room) => broadcast(room, snapPayload(room));

let last = now(), acc = 0;
setInterval(() => {
  const t = now(); acc += Math.min(0.25, t - last); last = t; const dt = 1 / CFG.tickHz;
  while (acc >= dt) {
    acc -= dt;
    for (const room of rooms.values()) {
      stepRoom(room, dt); room.snapAcc += dt;
      if (room.snapAcc >= 1 / (room.state === 'lobby' ? 4 : CFG.snapHz)) { room.snapAcc = 0; broadcastSnap(room); }
    }
  }
}, 8);

setInterval(() => {                                                // housekeeping: heartbeat, reconnect grace, stale rooms
  const t = Date.now();
  for (const c of clients.values()) {
    if (c.connected) {
      if (t - c.lastPong > 30000) { c.ws.terminate(); continue; }
      if (t - c.lastPing > 10000) { c.lastPing = t; try { c.ws.ping(); } catch { /* ignore */ } }
    } else {
      const inRace = c.room && (c.room.state === 'racing' || c.room.state === 'countdown');
      if (t - c.detachedAt > (inRace ? CFG.reconnectGrace : CFG.lobbyGrace) * 1000) { leaveRoom(c, 'timeout'); clients.delete(c.id); byToken.delete(c.token); }
    }
  }
  for (const r of rooms.values()) if (r.state === 'finished' && t - r.finishedAt > CFG.resultsMaxAge * 1000) { for (const p of r.players) if (p && p.client) { p.client.room = null; p.client.slot = -1; p.client.send({ t: 'left' }); } rooms.delete(r.code); }
}, 1000);

/* ---------------- http + websocket ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ ok: true, rooms: rooms.size, clients: [...clients.values()].filter((c) => c.connected).length, uptime: Math.round(process.uptime()) })); }
  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.resolve(CFG.staticDir, rel);
  if (!file.startsWith(CFG.staticDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    if (fs.existsSync(path.join(CFG.staticDir, 'index.html')) && !path.extname(rel)) { res.writeHead(200, { 'content-type': MIME['.html'] }); return fs.createReadStream(path.join(CFG.staticDir, 'index.html')).pipe(res); }
    res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Race server is running. (No client files found here - deploy the client separately or run "npm run build".)');
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': path.extname(file) === '.html' ? 'no-cache' : 'public, max-age=300' });
  fs.createReadStream(file).pipe(res);
});
const wss = new WebSocketServer({ server, maxPayload: 2048, perMessageDeflate: false });
wss.on('connection', (ws, req) => {
  const origin = req.headers.origin || '';
  if (CFG.allowedOrigins.length && !CFG.allowedOrigins.includes(origin)) { ws.close(1008, 'origin not allowed'); return; }
  if (clients.size >= CFG.maxClients) { ws.close(1013, 'server full'); return; }
  let client = null;
  ws.on('pong', () => { if (client) client.lastPong = Date.now(); });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m; try { m = JSON.parse(data.toString()); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (!client) {
      if (m.t !== 'hello') return;
      const old = m.token && byToken.get(String(m.token));
      if (old) {                                                     // ---- resume after a dropped connection
        if (old.connected && old.ws !== ws) { try { old.ws.close(4000, 'replaced'); } catch { /* ignore */ } }
        client = old; client.ws = ws; client.connected = true; client.lastPong = Date.now(); client.detachedAt = 0;
        ws.on('close', () => onClose(client, ws));
        client.send({ t: 'welcome', token: client.token, resumed: true, T: r2(now()) });
        if (client.room) { const room = client.room; client.send({ t: 'joined', slot: client.slot, room: room.info(), resumed: true }); if (room.results) client.send({ t: 'results', results: room.results }); pushRoom(room); broadcastSnap(room); log('resumed', client.name, room.code); }
        return;
      }
      client = new Client(ws); client.name = cleanName(m.name, 'Player'); clients.set(client.id, client); byToken.set(client.token, client);
      ws.on('close', () => onClose(client, ws));
      client.send({ t: 'welcome', token: client.token, resumed: false, T: r2(now()), laps: track.laps });
      return;
    }
    const t = Date.now(); client.tokens = Math.min(120, client.tokens + ((t - client.tokensAt) / 1000) * 90); client.tokensAt = t;
    if (client.tokens < 1) return; client.tokens -= 1;
    try { handle(client, m); } catch (e) { console.error('handler error', e); }
  });
  ws.on('error', () => {});
});
function onClose(client, ws) {
  if (client.ws !== ws) return;
  client.connected = false; client.detachedAt = Date.now();
  if (client.room) { const p = client.room.players[client.slot]; if (p) p.input = { th: 0, br: 0.15, st: 0 }; pushRoom(client.room); }
}
server.listen(CFG.port, CFG.host, () => { log(`Race server on http://${CFG.host}:${CFG.port}  (WebSocket + static client: ${fs.existsSync(CFG.staticDir) ? CFG.staticDir : 'none'})`); });
