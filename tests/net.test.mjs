// Integration test: starts the real server and talks to it over real WebSockets.
// Scripted "drivers" send ordinary input messages (exactly what a keyboard produces) to exercise the server.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import WebSocket from 'ws';
import { TRACK, buildTrack, nearest, pointAt } from '../shared/track.js';

const PORT = 8098, WS_URL = `ws://127.0.0.1:${PORT}`, root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srv = spawn('node', ['server/server.js'], { cwd: root, env: { ...process.env, PORT, LAPS: '1', COUNTDOWN: '2', RECONNECT_GRACE: '3' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('Race server') && r()));
const results = []; const check = (n, ok, info = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', n, info); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const track = buildTrack({ ...TRACK, laps: 1 });

class P {
  constructor(name) { this.name = name; this.room = null; this.slot = -1; this.snap = null; this.errors = []; this.events = []; this.results = null; this.w = []; }
  async connect(token) { this.ws = new WebSocket(WS_URL); this.ws.on('message', (d) => this.on(JSON.parse(d))); await new Promise((r) => this.ws.on('open', r)); this.send({ t: 'hello', name: this.name, token }); await this.wait((m) => m.t === 'welcome'); }
  on(m) {
    if (m.t === 'welcome') { this.token = m.token; this.resumed = m.resumed; }
    if (m.t === 'joined') { this.slot = m.slot; this.room = m.room; this.resumedJoin = !!m.resumed; }
    if (m.t === 'room') this.room = m.room; if (m.t === 'snap') this.snap = m; if (m.t === 'error') this.errors.push(m); if (m.t === 'event') this.events.push(m); if (m.t === 'results') this.results = m.results; if (m.t === 'left') { this.room = null; this.slot = -1; }
    this.w.slice().forEach((f) => f(m));
  }
  wait(pred, ms = 8000) { return new Promise((res, rej) => { const to = setTimeout(() => rej(new Error('timeout ' + this.name)), ms); const f = (m) => { if (pred(m)) { clearTimeout(to); this.w = this.w.filter((x) => x !== f); res(m); } }; this.w.push(f); }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  req(o, pred) { const p = this.wait(pred); this.send(o); return p; }
  drive(skill) {
    this.hint = -1; clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.snap || this.snap.st !== 2) return; const c = this.snap.c.find((a) => a[0] === this.slot); if (!c) return;
      const [, x, z, yaw, v] = c, n = nearest(track, x, z, this.hint); this.hint = n.i;
      const tp = pointAt(track, n.s + Math.max(14, v * 0.55), 0), fx = -Math.sin(yaw), fz = -Math.cos(yaw), lx = fz, lz = -fx;
      const err = Math.atan2((tp.x - x) * lx + (tp.z - z) * lz, (tp.x - x) * fx + (tp.z - z) * fz);
      let maxK = 0; for (let k = 0; k < 90; k += 6) maxK = Math.max(maxK, Math.abs(track.curv[(n.i + Math.round((v * 0.6 + k) / track.step)) % track.N]));
      const vt = Math.min(skill, Math.sqrt(17 / Math.max(maxK, 1e-3)));
      this.send({ t: 'input', th: v < vt ? 1 : 0, br: v > vt + 3 ? Math.min(1, (v - vt) / 12) : 0, st: Math.max(-1, Math.min(1, err * 2.2)) });
    }, 33);
  }
  stop() { clearInterval(this.timer); }
}
const mk = async (n) => { const p = new P(n); await p.connect(); return p; };

try {
  const A = await mk('Alice'), B = await mk('Bob'), C = await mk('Carl');
  const j = await A.req({ t: 'create', name: 'Alice', color: 0 }, (m) => m.t === 'joined');
  const code = j.room.code;
  check('Player 1 creates room, gets 5-char code', /^[A-Z2-9]{5}$/.test(code), code);
  check('room shows Player 1 only, as host', j.slot === 0 && j.room.players[0].host && !j.room.players[1]);
  A.send({ t: 'start' }); await sleep(120);
  check('cannot start alone', A.errors.some((e) => e.code === 'need_two'));
  const bad = await C.req({ t: 'join', code: 'QQQQQ', name: 'Carl' }, (m) => m.t === 'error'); check('wrong code rejected', bad.code === 'no_room');
  const jb = await B.req({ t: 'join', code: code.toLowerCase(), name: 'Bob', color: 0 }, (m) => m.t === 'joined');
  check('Player 2 joins with the code (case-insensitive)', jb.slot === 1 && jb.room.players[0] && jb.room.players[1]);
  check('colour clash resolved (Bob did not get Alice\'s colour)', jb.room.players[1].color !== jb.room.players[0].color, `${jb.room.players[0].color}/${jb.room.players[1].color}`);
  await A.wait((m) => m.t === 'room' && m.room.players[1]).catch(() => {}); 
  check('Player 1 sees Player 2 arrive', A.room.players[1] && A.room.players[1].name === 'Bob');
  const full = await C.req({ t: 'join', code, name: 'Carl' }, (m) => m.t === 'error' || m.t === 'joined');
  check('THIRD player refused: room full', full.t === 'error' && full.code === 'room_full', full.code);
  B.send({ t: 'color', c: A.room.players[0].color }); await sleep(120); check('cannot take the other player\'s colour', B.room.players[1].color !== A.room.players[0].color);
  B.send({ t: 'color', c: 4 }); await sleep(150); check('colour change reaches the other player', A.room.players[1].color === 4);
  A.send({ t: 'ready', v: true }); await sleep(100); A.send({ t: 'start' }); await sleep(150);
  check('Start refused until BOTH ready', A.errors.some((e) => e.code === 'not_ready'));
  B.send({ t: 'ready', v: true }); await sleep(150); B.send({ t: 'start' }); await sleep(150);
  check('only the creator can start', B.errors.some((e) => e.code === 'not_host'));
  A.drive(66); B.drive(62);
  A.send({ t: 'start' });
  await A.wait((m) => m.t === 'room' && m.room.state === 'countdown'); await B.wait((m) => m.t === 'snap' && m.st === 2, 8000);
  check('countdown then green flag for both', true);
  await sleep(3500);
  const sa = A.snap.c, sb = B.snap.c;
  check('both cars move (server physics) and both clients agree', sa.length === 2 && sa.every((c) => c[4] > 10) && Math.abs(sa[0][1] - sb[0][1]) < 15, sa.map((c) => c[4]).join(','));
  check('snapshot includes race order', Array.isArray(A.snap.rk) && A.snap.rk.length === 2);
  const resA = await A.wait((m) => m.t === 'results', 90000);
  await B.wait((m) => m.t === 'results', 5000);
  check('winner decided at the finish line', resA.results.reason === 'finished' && [0, 1].includes(resA.results.winner), `${resA.results.winnerName} wins`);
  check('both players get identical results', JSON.stringify(A.results) === JSON.stringify(B.results));
  A.stop(); B.stop();
  B.send({ t: 'rematch' }); await sleep(300);
  check('rematch returns both to lobby, ready reset', A.room.state === 'lobby' && !A.room.players[0].ready && !A.room.players[1].ready);

  // ---- forfeit: B's connection dies mid-race and never returns
  A.send({ t: 'ready', v: true }); B.send({ t: 'ready', v: true }); await sleep(200); A.send({ t: 'start' });
  await B.wait((m) => m.t === 'snap' && m.st === 2, 8000); A.drive(60);
  B.stop(); B.ws.terminate(); await sleep(800);
  check('opponent disconnect flagged to the other player', A.room.players[1] && A.room.players[1].connected === false);
  const ff = await A.wait((m) => m.t === 'results', 10000);
  check('disconnected player forfeits after grace period', ff.results.reason === 'forfeit' && ff.results.winner === 0, `${ff.results.winnerName} wins by forfeit`);
  A.stop(); A.send({ t: 'leave' }); await sleep(200);

  // ---- reconnect within grace
  const D = await mk('Dora'), E = await mk('Eve'); const jd = await D.req({ t: 'create', name: 'Dora' }, (m) => m.t === 'joined'); await E.req({ t: 'join', code: jd.room.code, name: 'Eve' }, (m) => m.t === 'joined');
  D.send({ t: 'ready', v: true }); E.send({ t: 'ready', v: true }); await sleep(200); D.send({ t: 'start' }); await E.wait((m) => m.t === 'snap' && m.st === 2, 8000);
  const tok = E.token; E.ws.terminate(); await sleep(700);
  const E2 = new P('Eve'); await E2.connect(tok);
  await sleep(500);
  check('dropped player resumes the same car/seat in time', E2.resumed === true && E2.slot === 1 && E2.resumedJoin, `slot ${E2.slot}`);
  check('opponent sees them reconnected', D.room.players[1].connected === true);
  const F = await mk('Frank'); const ff2 = await F.req({ t: 'join', code: jd.room.code, name: 'Frank' }, (m) => m.t === 'error' || m.t === 'joined'); check('cannot join a room whose race already started', ff2.t === 'error', ff2.code);

  // ---- quick match
  const Q1 = await mk('Q1'), Q2 = await mk('Q2'), Q3 = await mk('Q3');
  const q1 = await Q1.req({ t: 'quick', name: 'Q1' }, (m) => m.t === 'joined'); const q2 = await Q2.req({ t: 'quick', name: 'Q2' }, (m) => m.t === 'joined'); const q3 = await Q3.req({ t: 'quick', name: 'Q3' }, (m) => m.t === 'joined');
  check('Play Online pairs two waiting players into one room', q1.room.code === q2.room.code && q2.slot === 1);
  check('a third quick player starts a new waiting room', q3.room.code !== q1.room.code && q3.slot === 0);
  // ---- no input without a room
  const Z = await mk('Zed'); Z.send({ t: 'input', th: 1, br: 0, st: 0 }); await sleep(120); check('input outside a room is rejected', Z.errors.some((e) => e.code === 'no_room'));
} catch (e) { console.error('TEST ERROR', e); results.push(false); }
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
srv.kill(); process.exit(results.every(Boolean) ? 0 : 1);
