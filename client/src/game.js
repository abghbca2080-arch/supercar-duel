// 3D scene + rendering of the race exactly as the server reports it.
import * as THREE from 'three';
import { Atmosphere } from './lib/atmosphere.js';
import { Car } from './lib/car.js';
import { buildCircuit } from './lib/circuit.js';
import { clamp, damp } from './lib/util.js';
import { TRACK, buildTrack, gridSlot, nearest, MAX_PLAYERS } from '../../shared/track.js';
import { makeCar, stepCar } from '../../shared/sim.js';
import { CAR_COLORS } from './colors.js';

const QUAL = {
  low:    { scale: 0.8, maxDpr: 1,    maxPixels: 2.3e6, shadowMap: 1024, shadowExtent: 44, trees: 350,  treeShadows: false, aniso: 2, clouds: 6,  barrierStep: 8 },
  medium: { scale: 1,   maxDpr: 1.25, maxPixels: 4.6e6, shadowMap: 2048, shadowExtent: 52, trees: 900,  treeShadows: false, aniso: 4, clouds: 9,  barrierStep: 6 },
  high:   { scale: 1,   maxDpr: 2,    maxPixels: 8.5e6, shadowMap: 4096, shadowExtent: 56, trees: 1600, treeShadows: true,  aniso: 8, clouds: 12, barrierStep: 4 },
};
const angLerp = (a, b, f) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * f;
const angDamp = (a, b, l, dt) => angLerp(a, b, 1 - Math.exp(-l * dt));

function makeTag(no, name, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
  g.fillStyle = 'rgba(8,10,14,0.75)'; g.beginPath(); g.roundRect(2, 6, 252, 52, 14); g.fill();
  g.fillStyle = color; g.beginPath(); g.roundRect(2, 6, 54, 52, 14); g.fill();
  g.fillStyle = '#fff'; g.font = '700 30px "Segoe UI",Arial,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(no), 29, 33);
  g.textAlign = 'left'; g.font = '600 25px "Segoe UI",Arial,sans-serif'; g.fillText(name.slice(0, 13), 66, 33);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class Game {
  constructor(canvas, { send }) {
    const p = new URLSearchParams(location.search);
    const px = screen.width * screen.height * Math.pow(devicePixelRatio || 1, 2);
    this.q = QUAL[p.get('q')] || (px > 5.5e6 ? QUAL.medium : QUAL.high);
    this.minInterval = p.get('fps') ? 1000 / +p.get('fps') : 0;
    this.send = send; this.mode = 'attract'; this.role = -1; this.room = null; this.inputOn = false; this.solo = null;
    this.keys = { up: false, down: false, left: false, right: false, handbrake: false }; this.steer = 0;
    this.snaps = []; this.off = 0; this.haveOff = false; this.delay = 0.09; this.latest = null; this.last = 0; this.raf = 0; this.fps = 0; this.fc = 0; this.ft = 0;
    this.view = Array.from({ length: MAX_PLAYERS }, (_, i) => ({ slot: i, active: false, x: 0, z: 0, yaw: 0, v: 0, steer: 0, prog: 0, flags: 0, lap: 0 }));
    this.dyn = this.view.map(() => ({ v: 0, yaw: 0, acc: 0, yr: 0 }));
    this.track = buildTrack(TRACK);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, stencil: false, powerPreference: 'high-performance' });
    const r = this.renderer; r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => location.reload());
    this.scene = new THREE.Scene(); this.camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.4, 5200);
    this.atmo = new Atmosphere(r, this.scene); this.atmo.setShadow(this.q.shadowMap, this.q.shadowExtent); this.atmo.setCloudCount(this.q.clouds);
    this.circuit = buildCircuit(this.track, this.q); this.scene.add(this.circuit.group);
    this.cars = []; this.tags = [];
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const car = new Car(); car.setPaint(CAR_COLORS[i].hex); this.scene.add(car.root); this.cars.push(car);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: false })); sp.scale.set(4.2, 1.05, 1); sp.renderOrder = 50; sp.visible = false; this.scene.add(sp); this.tags.push({ sp, key: '' });
    }
    this.atmo.onEnvironment = (tex) => this.cars.forEach((c) => c.setEnvironment(tex));
    this.atmo.apply('day');
    this.placeOnGrid(); this.resize();
    this.rel = new THREE.Vector3(0, 3, 8); this.relLook = new THREE.Vector3(0, 1, -3); this.smYaw = 0; this.orbit = 0; this.focus = new THREE.Vector3(); this.fov = 55;

    window.addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => this.updateRunning());
    const MAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
    const key = (e, down) => { const a = MAP[e.code]; if (!a || !this.inputOn || e.ctrlKey || e.metaKey || e.altKey) return; this.keys[a] = down; e.preventDefault(); };
    window.addEventListener('keydown', (e) => key(e, true)); window.addEventListener('keyup', (e) => key(e, false));
    window.addEventListener('blur', () => { for (const k in this.keys) this.keys[k] = false; });
    this.inputTimer = setInterval(() => this.sendInput(1 / 30), 33);     // independent of rendering, so a slow GPU never blocks steering
    this.updateRunning();
  }

  /* ---------- room / data ---------- */
  placeOnGrid() { for (let i = 0; i < MAX_PLAYERS; i++) { const g = gridSlot(this.track, i); Object.assign(this.view[i], { x: g.x, z: g.z, yaw: g.yaw, v: 0 }); this.cars[i].root.position.set(g.x, 0, g.z); this.cars[i].root.rotation.y = g.yaw; } }
  setRoom(room, slot) {
    this.room = room; if (slot !== undefined) this.role = slot;
    if (room && room.laps && room.laps !== this.track.laps) this.track.laps = room.laps;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const p = room ? room.players[i] : { color: i, name: '' }, car = this.cars[i], tag = this.tags[i];
      this.view[i].active = !!p; car.root.visible = !!p;
      if (p) {
        const col = CAR_COLORS[p.color].hex; car.setPaint(col);
        const key = `${p.name}|${col}`; tag.sp.visible = !!(room && p.name);
        if (room && tag.key !== key) { tag.key = key; if (tag.sp.material.map) tag.sp.material.map.dispose(); tag.sp.material.map = makeTag(i + 1, p.name, col); tag.sp.material.needsUpdate = true; }
      }
    }
  }
  clearRoom() { this.room = null; this.role = -1; this.mode = 'attract'; this.inputOn = false; this.snaps.length = 0; this.latest = null; this.placeOnGrid(); this.setRoom(null); }
  startSolo(name, color) {
    this.solo = { car: makeCar(this.track, 0), name, color, state: 'countdown', countdown: 4, time: 0, snapAcc: 0 };
    this.role = 0; this.room = { state: 'countdown', laps: this.track.laps, players: [{ name, color }, null] };
    this.snaps.length = 0; this.haveOff = false; this.latest = null; this.setRoom(this.room, 0); this.setMode('play'); this.inputOn = true;
    this.soloStep(0);
  }
  soloStep(dt) {
    const s = this.solo; if (!s) return;
    if (s.state === 'countdown') { s.countdown = Math.max(0, s.countdown - dt); if (!s.countdown) s.state = 'racing'; }
    else if (s.state === 'racing') {
      s.time += dt;
      const ev = stepCar(s.car, { th: this.keys.up ? 1 : 0, br: this.keys.down || this.keys.handbrake ? 1 : 0, st: (this.keys.left ? 1 : 0) - (this.keys.right ? 1 : 0) }, dt, this.track, s.time, false);
      if (ev?.type === 'finish') { s.state = 'finished'; this.inputOn = false; for (const k in this.keys) this.keys[k] = false; }
    }
    const c = s.car, st = { T: performance.now() / 1000, st: ({ countdown: 1, racing: 2, finished: 3 })[s.state], cd: s.countdown, rt: s.time, rk: [0], cars: { 0: { x: c.x, z: c.z, yaw: c.yaw, v: c.v, steer: c.steer, prog: c.prog, flags: c.flags, lap: c.lap } }, arrive: performance.now() / 1000 };
    this.latest = st; this.view[0].active = true;
    Object.assign(this.view[0], st.cars[0]);
  }
  setMode(m) { this.mode = m; this.inputOn = m === 'play'; if (m === 'play') { this.smYaw = this.view[Math.max(0, this.role)].yaw; this.camSnap = true; } else for (const k in this.keys) this.keys[k] = false; }
  onSnap(m) {
    const cars = {}; for (const a of m.c) cars[a[0]] = { x: a[1], z: a[2], yaw: a[3], v: a[4], steer: a[5], prog: a[6], flags: a[7], lap: a[8] };
    const d = m.T - performance.now() / 1000;
    if (!this.haveOff) { this.off = d; this.haveOff = true; } else if (d > this.off) this.off = d; else this.off += (d - this.off) * 0.02;
    const s = { T: m.T, st: m.st, cd: m.cd, rt: m.rt, rk: m.rk, cars, arrive: performance.now() / 1000 };
    this.snaps.push(s); if (this.snaps.length > 60) this.snaps.shift(); this.latest = s;
  }
  sample() {
    const sn = this.snaps; if (!sn.length) return;
    const now = performance.now() / 1000, newest = sn[sn.length - 1];
    const rT = now + this.off - this.delay;
    let a = sn[0], b = sn[0], ex = 0;
    if (rT >= newest.T) { a = b = newest; ex = Math.min(0.2, rT - newest.T); }
    else if (rT > sn[0].T) { for (let i = sn.length - 1; i >= 0; i--) if (sn[i].T <= rT) { a = sn[i]; b = sn[i + 1]; break; } }
    const f = a === b ? 0 : clamp((rT - a.T) / (b.T - a.T), 0, 1);
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const A = a.cars[i], B = b.cars[i] || A, V = this.view[i]; if (!A) continue;
      V.x = A.x + (B.x - A.x) * f; V.z = A.z + (B.z - A.z) * f; V.yaw = angLerp(A.yaw, B.yaw, f); V.v = A.v + (B.v - A.v) * f; V.steer = A.steer + (B.steer - A.steer) * f; V.prog = A.prog + (B.prog - A.prog) * f; V.flags = B.flags; V.lap = B.lap;
      if (ex > 0) { V.x += -Math.sin(V.yaw) * V.v * ex; V.z += -Math.cos(V.yaw) * V.v * ex; }
    }
    // The local car is rendered at the newest authoritative state and predicted
    // through the interpolation window. Remote cars retain delayed interpolation.
    const mine = newest.cars[this.role];
    if (mine && this.inputOn) {
      const V = this.view[this.role], elapsed = clamp(now - newest.arrive, 0, 0.12);
      const target = (this.keys.left ? 1 : 0) - (this.keys.right ? 1 : 0);
      const steer = target || 0;
      const yawRate = V.v * Math.tan(steer * 0.55 / (1 + Math.abs(V.v) / 28)) / 2.7;
      V.yaw = angLerp(mine.yaw, mine.yaw + yawRate * (this.delay + elapsed), 1);
      const travel = mine.v * (this.delay + elapsed);
      V.x = mine.x - Math.sin(V.yaw) * travel; V.z = mine.z - Math.cos(V.yaw) * travel;
      V.steer = steer;
    }
  }
  sendInput(dt) {
    if (this.solo) { this.soloStep(dt); return; }
    if (!this.inputOn || !this.room) return;
    const k = this.keys, target = (k.left ? 1 : 0) - (k.right ? 1 : 0);
    this.steer = target;
    this.send({ t: 'input', th: k.up ? 1 : 0, br: k.down || k.handbrake ? 1 : 0, st: this.steer });
  }

  /* ---------- view ---------- */
  resize() {
    const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight), q = this.q;
    let pr = Math.min(devicePixelRatio || 1, q.maxDpr) * q.scale; const px = w * h * pr * pr; if (px > q.maxPixels) pr *= Math.sqrt(q.maxPixels / px);
    this.renderer.setPixelRatio(Math.max(0.5, pr)); this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }
  updateRunning() { const run = !document.hidden && !this.lost; if (run && !this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.tick); } else if (!run && this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; } }
  tick = (t) => {
    this.raf = requestAnimationFrame(this.tick);
    const el = t - this.last; if (el < this.minInterval - 2) return; this.last = t;
    try { this.step(Math.min(el / 1000, 0.1)); this.renderer.render(this.scene, this.camera); } catch (e) { console.error('frame error', e); }
    this.fc++; this.ft += el; if (this.ft > 1000) { this.fps = Math.round((this.fc * 1000) / this.ft); this.fc = 0; this.ft = 0; }
  };
  step(dt) {
    this.sample();
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const V = this.view[i], car = this.cars[i], D = this.dyn[i]; if (!V.active) continue;
      const acc = dt > 0 ? (V.v - D.v) / dt : 0, yr = dt > 0 ? Math.atan2(Math.sin(V.yaw - D.yaw), Math.cos(V.yaw - D.yaw)) / dt : 0;
      D.acc = damp(D.acc, clamp(acc, -40, 40), 8, dt); D.yr = damp(D.yr, clamp(yr, -2, 2), 8, dt); D.v = V.v; D.yaw = V.yaw;
      car.update(dt, { v: Math.abs(V.v), wheelAngle: V.steer * (0.52 - 0.28 * clamp(V.v / 60, 0, 1)), pitch: clamp(D.acc * 0.0026, -0.04, 0.04), roll: clamp(-V.v * D.yr * 0.0032, -0.07, 0.07), brake: V.flags & 1 ? 1 : 0, x: V.x, yaw: V.yaw });
      car.root.position.z = V.z;
      const tag = this.tags[i].sp; tag.position.set(V.x, 2.35, V.z); tag.material.opacity = V.flags & 8 ? 0.45 : 1;
      tag.visible = !!(this.room && this.room.players[i]) && tag.position.distanceTo(this.camera.position) < 260 && !(this.mode === 'play' && i === this.role);
    }
    const cam = this.camera;
    if (this.mode === 'play' && this.view[this.role] && this.view[this.role].active) this.chase(dt, this.view[this.role]);
    else this.orbitCam(dt);
    cam.lookAt(this.look || (this.look = new THREE.Vector3()));
    if (cam.position.y < 0.45) cam.position.y = 0.45;
    this.atmo.update(cam, this.focus, dt);
    const L = this.latest;
    if (L) { if (L.st === 1) this.circuit.setLights(clamp(5 - Math.floor(L.cd), 0, 5), false); else if (L.st === 2 && L.rt < 1.8) this.circuit.setLights(5, true); else this.circuit.setLights(0, false); }
  }
  chase(dt, c) {
    this.smYaw = this.camSnap ? c.yaw : angDamp(this.smYaw, c.yaw, 4.5, dt);
    const a = this.smYaw, el = 0.17, d = 7.6, wr = new THREE.Vector3(d * Math.sin(a) * Math.cos(el), 0.9 + d * Math.sin(el), d * Math.cos(a) * Math.cos(el));
    const wl = new THREE.Vector3(-Math.sin(c.yaw) * 3.5, 0.95, -Math.cos(c.yaw) * 3.5);
    if (this.camSnap) { this.rel.copy(wr); this.relLook.copy(wl); this.camSnap = false; }
    this.rel.x = damp(this.rel.x, wr.x, 10, dt); this.rel.y = damp(this.rel.y, wr.y, 10, dt); this.rel.z = damp(this.rel.z, wr.z, 10, dt);
    this.relLook.x = damp(this.relLook.x, wl.x, 10, dt); this.relLook.y = damp(this.relLook.y, wl.y, 10, dt); this.relLook.z = damp(this.relLook.z, wl.z, 10, dt);
    this.camera.position.set(c.x + this.rel.x, this.rel.y, c.z + this.rel.z);
    (this.look || (this.look = new THREE.Vector3())).set(c.x + this.relLook.x, this.relLook.y, c.z + this.relLook.z);
    this.focus.set(c.x, 0, c.z);
    const f = 54 + 14 * Math.pow(clamp(c.v / 70, 0, 1), 2); this.fov = damp(this.fov, f, 4, dt); if (Math.abs(this.camera.fov - this.fov) > 0.05) { this.camera.fov = this.fov; this.camera.updateProjectionMatrix(); }
  }
  orbitCam(dt) {                                                 // home + lobby: slow cinematic orbit around the grid
    this.orbit += dt * 0.16; const a = this.view[0], b = this.view[1], cx = (a.x + (b.active ? b.x : a.x)) / 2, cz = (a.z + (b.active ? b.z : a.z)) / 2, r = 10.5;
    this.camera.position.set(cx + Math.cos(this.orbit) * r, 2.6 + Math.sin(this.orbit * 0.7) * 0.7, cz + Math.sin(this.orbit) * r);
    (this.look || (this.look = new THREE.Vector3())).set(cx, 0.9, cz); this.focus.set(cx, 0, cz);
    if (Math.abs(this.camera.fov - 48) > 0.05) { this.camera.fov = 48; this.camera.updateProjectionMatrix(); }
  }
  /** Data for the HUD. */
  hud() {
    const L = this.latest, me = this.view[this.role], now = performance.now() / 1000;
    const rank = L && L.rk ? L.rk.indexOf(this.role) + 1 : 0;
    return { st: L ? L.st : 0, cd: L ? Math.max(0, L.cd - (now - L.arrive)) : 0, rt: L ? (L.st === 2 ? L.rt + (now - L.arrive) : L.rt) : 0,
      speed: me ? Math.round(Math.abs(me.v) * 3.6) : 0, lap: me ? Math.min(this.track.laps, me.lap + 1) : 1, laps: this.track.laps, pos: this.solo ? 1 : rank,
      gap: L && L.rk && L.rk.length === 2 && me ? Math.abs(this.view[0].prog - this.view[1].prog) : 0 };
  }
}
