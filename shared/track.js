// Circuit definitions + geometry helpers. Shared by the server (physics) and the client (rendering),
// so both sides always agree on exactly where the track is.
export const MAX_PLAYERS = 2;

export const TRACK = {
  id: 'harbour', name: 'Harbour Circuit', laps: 3, width: 14, runoff: 7,
  blurb: 'Fast, flowing loop with a long main straight.',
  pts: [[0, 0], [220, 0], [420, 10], [560, 90], [600, 220], [520, 330], [380, 360], [300, 430], [180, 470], [40, 440], [-60, 340], [-70, 200], [-40, 80]],
};

const STEP = 2.0;                                    // metres between centre-line samples

function crPoint(p0, p1, p2, p3, t) {                // centripetal Catmull-Rom
  const d = (a, b) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]), 0.5) || 1e-3;
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3), tt = t1 + (t2 - t1) * t;
  const lerp = (a, b, ta, tb) => [a[0] + (b[0] - a[0]) * ((tt - ta) / (tb - ta)), a[1] + (b[1] - a[1]) * ((tt - ta) / (tb - ta))];
  const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
  const B1 = lerp(A1, A2, t0, t2), B2 = lerp(A2, A3, t1, t3);
  return lerp(B1, B2, t1, t2);
}

export function buildTrack(def) {
  const P = def.pts, n = P.length, dense = [];
  for (let i = 0; i < n; i++) for (let k = 0; k < 48; k++) dense.push(crPoint(P[(i + n - 1) % n], P[i], P[(i + 1) % n], P[(i + 2) % n], k / 48));
  // cumulative length, then resample uniformly
  const m = dense.length, cum = [0];
  for (let i = 1; i <= m; i++) { const a = dense[i - 1], b = dense[i % m]; cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const total = cum[m], N = Math.round(total / STEP), step = total / N;
  const x = new Float32Array(N), z = new Float32Array(N);
  let j = 0;
  for (let i = 0; i < N; i++) {
    const s = i * step;
    while (cum[j + 1] < s) j++;
    const f = (s - cum[j]) / (cum[j + 1] - cum[j] || 1), a = dense[j], b = dense[(j + 1) % m];
    x[i] = a[0] + (b[0] - a[0]) * f; z[i] = a[1] + (b[1] - a[1]) * f;
  }
  const tx = new Float32Array(N), tz = new Float32Array(N), lx = new Float32Array(N), lz = new Float32Array(N), curv = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = (i + N - 1) % N, b = (i + 1) % N, dx = x[b] - x[a], dz = z[b] - z[a], l = Math.hypot(dx, dz);
    tx[i] = dx / l; tz[i] = dz / l;
    lx[i] = tz[i]; lz[i] = -tx[i];                    // "left" of the direction of travel (matches car convention)
  }
  for (let i = 0; i < N; i++) {
    const b = (i + 1) % N, a = (i + N - 1) % N;
    const cr = tx[a] * tz[b] - tz[a] * tx[b], dot = tx[a] * tx[b] + tz[a] * tz[b];
    curv[i] = Math.atan2(cr, dot) / (2 * step);
  }
  const half = def.width / 2;
  return { id: def.id, name: def.name, laps: def.laps, width: def.width, half, runoff: def.runoff, barrier: half + def.runoff,
           N, step, length: N * step, x, z, tx, tz, lx, lz, curv, blurb: def.blurb };
}

/** Closest centre-line sample (searched near `hint` for speed). */
export function nearest(tr, px, pz, hint = -1) {
  const N = tr.N; let best = 1e18, bi = 0;
  const test = (i) => { const dx = px - tr.x[i], dz = pz - tr.z[i], d = dx * dx + dz * dz; if (d < best) { best = d; bi = i; } };
  if (hint >= 0) { for (let k = -25; k <= 25; k++) test((hint + k + N) % N); if (best > 60 * 60) { best = 1e18; for (let i = 0; i < N; i++) test(i); } }
  else for (let i = 0; i < N; i++) test(i);
  // refine along the segment i..i+1 (or i-1..i) for sub-sample s
  const i0 = bi, i1 = (bi + 1) % N, i2 = (bi + N - 1) % N;
  let seg = i1, base = i0, sign = 1;
  const proj = (a, b) => ((px - tr.x[a]) * (tr.x[b] - tr.x[a]) + (pz - tr.z[a]) * (tr.z[b] - tr.z[a])) / (tr.step * tr.step);
  let u = proj(i0, i1);
  if (u < 0) { u = proj(i2, i0); base = i2; seg = i0; if (u < 0) u = 0; if (u > 1) u = 1; } else if (u > 1) u = 1;
  const s = (base + u) * tr.step;
  const cx = tr.x[base] + (tr.x[seg] - tr.x[base]) * u, cz = tr.z[base] + (tr.z[seg] - tr.z[base]) * u;
  const off = (px - cx) * tr.lx[i0] + (pz - cz) * tr.lz[i0];
  return { i: i0, s: ((s % tr.length) + tr.length) % tr.length, off, cx, cz, lx: tr.lx[i0], lz: tr.lz[i0], tx: tr.tx[i0], tz: tr.tz[i0] };
}

/** World position + tangent at arc length s and lateral offset (+ = left). */
export function pointAt(tr, s, off = 0) {
  const f = (((s / tr.step) % tr.N) + tr.N) % tr.N, i = Math.floor(f), u = f - i, j = (i + 1) % tr.N;
  const cx = tr.x[i] + (tr.x[j] - tr.x[i]) * u, cz = tr.z[i] + (tr.z[j] - tr.z[i]) * u;
  const tx = tr.tx[i] + (tr.tx[j] - tr.tx[i]) * u, tz = tr.tz[i] + (tr.tz[j] - tr.tz[i]) * u, tl = Math.hypot(tx, tz) || 1;
  const nx = tz / tl, nz = -tx / tl;
  return { x: cx + nx * off, z: cz + nz * off, tx: tx / tl, tz: tz / tl, lx: nx, lz: nz };
}

/** Heading angle for the car convention: forward = (-sin(yaw), -cos(yaw)). */
export const headingFromDir = (dx, dz) => Math.atan2(-dx, -dz);

/** Starting grid: 2-wide staggered, behind the line (negative progress). */
export function gridSlot(tr, slot) {
  const s = -(8 + slot * 8), off = slot % 2 === 0 ? 3.0 : -3.0;
  const p = pointAt(tr, s, off);
  return { x: p.x, z: p.z, yaw: headingFromDir(p.tx, p.tz), prog: s };
}
