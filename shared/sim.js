// Authoritative vehicle physics + race bookkeeping. Runs ONLY on the server.
import { nearest, gridSlot, headingFromDir, pointAt } from './track.js';

export const PHYS = {
  wheelbase: 2.7, engine: 15.5, vmax: 80, brake: 32, drag: 0.0008, roll: 0.5,
  lat: 25, latOff: 12, reverseMax: 8, reverseAccel: 6, radius: 1.05, carHalf: 1.25,
  steerSlew: 9,                    // max change of steering input per second (anti-teleport)
};

export function makeCar(track, slot) {
  const g = gridSlot(track, slot);
  const n = nearest(track, g.x, g.z, -1);
  return { x: g.x, z: g.z, yaw: g.yaw, v: 0, steer: 0, prog: g.prog, sPrev: n.s, near: n.i, off: n.off,
           lap: 0, lapStart: 0, last: 0, best: 0, finished: false, finishTime: 0, flags: 0, bumpCd: 0, slot,
           offTrack: false, braking: false, lapTimes: [] };
}

const wrapDiff = (d, L) => (d > L / 2 ? d - L : d < -L / 2 ? d + L : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Advance one car by dt seconds. `inp` = {th 0..1, br 0..1, st -1..1}. Returns lap event or null. */
export function stepCar(c, inp, dt, tr, raceTime, locked) {
  let th = clamp(+inp.th || 0, 0, 1), br = clamp(+inp.br || 0, 0, 1), st = clamp(+inp.st || 0, -1, 1);
  if (locked) { th = 0; br = 1; st = 0; }
  // limit how fast steering can change
  c.steer += clamp(st - c.steer, -PHYS.steerSlew * dt, PHYS.steerSlew * dt);

  // longitudinal
  let a = 0;
  if (br > 0.01) a = c.v > 0.3 ? -PHYS.brake * br : (c.v > -PHYS.reverseMax ? -PHYS.reverseAccel * br : 0);
  else if (th > 0) a = c.v >= 0 ? th * PHYS.engine * (1 - Math.pow(c.v / PHYS.vmax, 2)) : PHYS.brake * 0.5;
  a -= PHYS.drag * c.v * Math.abs(c.v);
  if (th === 0 && br < 0.01) a -= Math.sign(c.v) * PHYS.roll;
  const off = Math.abs(c.off);
  c.offTrack = off > tr.half + 1.0;
  if (c.offTrack && c.v > 18) a -= 14;                               // gravel / grass drag

  // lateral (understeer-limited bicycle model)
  const sp = Math.max(Math.abs(c.v), 0);
  const delta = c.steer * 0.55 / (1 + sp / 28);
  const want = (c.v * Math.tan(delta)) / PHYS.wheelbase;
  const limit = (c.offTrack ? PHYS.latOff : PHYS.lat) / Math.max(sp, 2.5);
  const yawRate = clamp(want, -limit, limit);
  const excess = Math.max(0, Math.abs(want) - limit);
  a -= excess * Math.abs(c.v) * 0.45;                                 // scrubbing speed when pushing too hard
  c.yaw += yawRate * dt;
  c.v += a * dt;
  if (br < 0.01 && th === 0 && Math.abs(c.v) < 0.15) c.v = 0;

  const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
  c.x += fx * c.v * dt; c.z += fz * c.v * dt;
  c.braking = br > 0.05 && c.v > 1;

  // track position + barrier
  let n = nearest(tr, c.x, c.z, c.near);
  if (Math.abs(n.off) > tr.barrier) {
    const side = Math.sign(n.off), over = Math.abs(n.off) - tr.barrier;
    c.x -= n.lx * side * over; c.z -= n.lz * side * over;             // push back inside
    const hx = headingFromDir(n.tx, n.tz);
    let dy = hx - c.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    if (c.bumpCd <= 0) { c.v *= 0.55; c.bumpCd = 0.25; }
    c.yaw += dy * 0.25;                                              // slide along the wall
    n = nearest(tr, c.x, c.z, n.i);
  }
  c.bumpCd -= dt;
  c.near = n.i; c.off = n.off;

  // progress & laps (unwrapped so wall slides / spins can't fake a lap)
  c.prog += wrapDiff(n.s - c.sPrev, tr.length); c.sPrev = n.s;
  let ev = null;
  const lapsDone = Math.max(0, Math.floor(c.prog / tr.length));
  if (lapsDone > c.lap && !c.finished) {
    const lt = raceTime - c.lapStart;
    c.last = lt; c.best = c.best ? Math.min(c.best, lt) : lt; c.lapTimes.push(lt);
    c.lap = lapsDone; c.lapStart = raceTime;
    ev = { type: 'lap', slot: c.slot, lap: c.lap, time: lt, best: c.best };
    if (c.lap >= tr.laps) { c.finished = true; c.finishTime = raceTime; ev.type = 'finish'; }
  }
  c.flags = (c.braking ? 1 : 0) | (c.offTrack ? 2 : 0) | (c.finished ? 4 : 0);
  return ev;
}

/** Simple circle-based car-to-car contact. */
export function resolveCollisions(cars) {
  const R = PHYS.radius, off = PHYS.carHalf;
  for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
    const a = cars[i], b = cars[j];
    if (Math.hypot(a.x - b.x, a.z - b.z) > 6) continue;
    const pts = (c) => { const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw); return [[c.x + fx * off, c.z + fz * off], [c.x - fx * off, c.z - fz * off]]; };
    const pa = pts(a), pb = pts(b);
    for (const p of pa) for (const q of pb) {
      let dx = q[0] - p[0], dz = q[1] - p[1], d = Math.hypot(dx, dz);
      if (d < 2 * R && d > 1e-4) {
        dx /= d; dz /= d; const push = (2 * R - d) / 2;
        a.x -= dx * push; a.z -= dz * push; b.x += dx * push; b.z += dz * push;
        // the car that is behind (lower progress) loses a bit of speed
        const slow = a.prog < b.prog ? a : b; slow.v *= 0.985;
      }
    }
  }
}

export function rankCars(cars) {
  return [...cars].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1; if (b.finished) return 1;
    return b.prog - a.prog;
  });
}
