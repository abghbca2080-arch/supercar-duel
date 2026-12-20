// Builds the 3D scenery for a circuit from the shared track definition (visual only - the server owns the physics).
import * as THREE from 'three';
import { makePineGeometry, makeBroadleafGeometry, makeBuildingMaterial, makeRidge } from './world.js';
import { makeGrassTexture, makeWindowTexture } from './textures.js';
import { mulberry32 } from './util.js';
import { pointAt } from '../../../shared/track.js';

const cv = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
function tex(c, aniso, repeat = true) { const t = new THREE.CanvasTexture(c); if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; return t; }

function asphaltTexture(aniso) {                       // 14 m wide x 28 m long tile
  const W = 512, H = 1024, c = cv(W, H), g = c.getContext('2d'), rnd = mulberry32(3);
  g.fillStyle = '#2b2d32'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 40; i++) { g.fillStyle = rnd() < 0.5 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.03)'; const y = rnd() * H, h = 40 + rnd() * 160, x = rnd() * W * 0.8; for (const o of [0, -H, H]) g.fillRect(x, y + o, W * (0.2 + rnd() * 0.5), h); }
  for (const u of [0.3, 0.7]) { const gr = g.createLinearGradient((u - 0.12) * W, 0, (u + 0.12) * W, 0); gr.addColorStop(0, 'rgba(5,5,6,0)'); gr.addColorStop(0.5, 'rgba(5,5,6,0.38)'); gr.addColorStop(1, 'rgba(5,5,6,0)'); g.fillStyle = gr; g.fillRect((u - 0.12) * W, 0, 0.24 * W, H); }
  g.fillStyle = '#e9e9e2'; g.fillRect(W * 0.018, 0, W * 0.02, H); g.fillRect(W * 0.962, 0, W * 0.02, H);   // edge lines
  const img = g.getImageData(0, 0, W, H), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (rnd() - 0.5) * 22; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  g.putImageData(img, 0, 0);
  for (let i = 0; i < 5000; i++) { g.fillStyle = rnd() < 0.5 ? 'rgba(215,215,210,0.18)' : 'rgba(0,0,0,0.2)'; g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 1.5, 1 + rnd() * 1.5); }
  return tex(c, aniso);
}
function kerbTexture(aniso) {
  const c = cv(64, 128), g = c.getContext('2d'); g.fillStyle = '#d7d9dc'; g.fillRect(0, 0, 64, 128); g.fillStyle = '#c4161c'; g.fillRect(0, 0, 64, 64);
  return tex(c, aniso);
}
function gravelTexture(aniso) {
  const c = cv(256, 256), g = c.getContext('2d'), rnd = mulberry32(8); g.fillStyle = '#8c7f66'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(${rnd() < 0.5 ? '255,245,220' : '60,50,35'},${0.12 + rnd() * 0.2})`; g.fillRect(rnd() * 256, rnd() * 256, 1 + rnd() * 2, 1 + rnd() * 2); }
  return tex(c, aniso);
}
function checkerTexture() {
  const c = cv(128, 32), g = c.getContext('2d'); for (let i = 0; i < 16; i++) for (let j = 0; j < 4; j++) { g.fillStyle = (i + j) % 2 ? '#101010' : '#f4f4f4'; g.fillRect(i * 8, j * 8, 8, 8); }
  const t = tex(c, 4, false); t.wrapS = THREE.RepeatWrapping; return t;
}
function crowdTexture() {
  const c = cv(256, 64), g = c.getContext('2d'), rnd = mulberry32(5); g.fillStyle = '#4b4f57'; g.fillRect(0, 0, 256, 64);
  const pal = ['#d6362d', '#e9b72f', '#2f6fd0', '#f2f2f2', '#2fa968', '#e06fb0', '#222']; 
  for (let i = 0; i < 1400; i++) { g.fillStyle = pal[(rnd() * pal.length) | 0]; g.fillRect(rnd() * 256, rnd() * 64, 3, 3); }
  const t = tex(c, 4); return t;
}

function ribbonGeometry(tr, o0, o1, y, vTile) {
  const N = tr.N, pos = new Float32Array((N + 1) * 6), uv = new Float32Array((N + 1) * 4), nor = new Float32Array((N + 1) * 6), idx = [];
  for (let i = 0; i <= N; i++) {
    const k = i % N, v = (i * tr.step) / vTile;
    pos.set([tr.x[k] + tr.lx[k] * o0, y, tr.z[k] + tr.lz[k] * o0, tr.x[k] + tr.lx[k] * o1, y, tr.z[k] + tr.lz[k] * o1], i * 6);
    uv.set([0, v, 1, v], i * 4); nor.set([0, 1, 0, 0, 1, 0], i * 6);
    if (i < N) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

export function buildCircuit(tr, q) {
  const group = new THREE.Group(), disposables = [];
  const own = (o) => { disposables.push(o); return o; };
  const aniso = q.aniso;

  // ---- ground
  const grass = own(makeGrassTexture(aniso)); grass.repeat.set(250, 250);
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < tr.N; i++) { minX = Math.min(minX, tr.x[i]); maxX = Math.max(maxX, tr.x[i]); minZ = Math.min(minZ, tr.z[i]); maxZ = Math.max(maxZ, tr.z[i]); }
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2, R = Math.max(maxX - minX, maxZ - minZ) / 2;
  const ground = new THREE.Mesh(own(new THREE.PlaneGeometry(8000, 8000).rotateX(-Math.PI / 2)), own(new THREE.MeshStandardMaterial({ map: grass, roughness: 1 })));
  ground.position.set(cx, -0.08, cz); ground.receiveShadow = true; group.add(ground);

  // ---- surfaces
  const roadTile = tr.length / Math.round(tr.length / 28);
  const asphalt = own(asphaltTexture(aniso));
  const road = new THREE.Mesh(own(ribbonGeometry(tr, -tr.half, tr.half, 0.02, roadTile)), own(new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.84, metalness: 0 })));
  road.receiveShadow = true; group.add(road);
  const kerbMat = own(new THREE.MeshStandardMaterial({ map: own(kerbTexture(aniso)), roughness: 0.7 }));
  const kerbTile = tr.length / Math.round(tr.length / 4);
  for (const [a, b] of [[tr.half, tr.half + 1.1], [-tr.half - 1.1, -tr.half]]) {
    const m = new THREE.Mesh(own(ribbonGeometry(tr, a, b, 0.035, kerbTile)), kerbMat); m.receiveShadow = true; group.add(m);
  }
  const gravel = own(gravelTexture(aniso));
  const gravMat = own(new THREE.MeshStandardMaterial({ map: gravel, roughness: 1 }));
  const gTile = tr.length / Math.round(tr.length / 8);
  for (const [a, b] of [[tr.half + 1.1, tr.barrier + 4], [-tr.barrier - 4, -tr.half - 1.1]]) {
    const m = new THREE.Mesh(own(ribbonGeometry(tr, a, b, 0.0, gTile)), gravMat); m.receiveShadow = true; group.add(m);
  }

  // ---- barriers (instanced)
  const step = q.barrierStep, count = Math.floor(tr.length / step) * 2, bm = new THREE.InstancedMesh(own(new THREE.BoxGeometry(step + 0.15, 0.95, 0.35).translate(0, 0.475, 0)), own(new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.1 })), count);
  const m4 = new THREE.Matrix4(), qt = new THREE.Quaternion(), pv = new THREE.Vector3(), sv = new THREE.Vector3(1, 1, 1), col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
  let bi = 0;
  for (const side of [1, -1]) for (let k = 0; k < count / 2; k++) {
    const s = (k + 0.5) * step, p = pointAt(tr, s, side * (tr.barrier + 0.25));
    qt.setFromAxisAngle(up, Math.atan2(-p.tz, p.tx)); pv.set(p.x, 0, p.z); m4.compose(pv, qt, sv); bm.setMatrixAt(bi, m4);
    bm.setColorAt(bi, col.set(k % 2 ? '#f1f1f1' : '#c8171e')); bi++;
  }
  bm.castShadow = true; bm.receiveShadow = true; group.add(bm);

  // ---- start / finish line + gantry with lights
  const checker = own(checkerTexture());
  const sl = pointAt(tr, 0, 0), yaw = Math.atan2(-sl.tz, sl.tx);
  const line = new THREE.Mesh(own(new THREE.PlaneGeometry(2.2, tr.width).rotateX(-Math.PI / 2)), own(new THREE.MeshStandardMaterial({ map: checker, roughness: 0.8 })));
  checker.repeat.set(1, 1);
  line.rotation.y = yaw; line.position.set(sl.x, 0.045, sl.z); line.receiveShadow = true; group.add(line);
  const gantry = new THREE.Group(); gantry.position.set(sl.x, 0, sl.z); gantry.rotation.y = yaw; group.add(gantry);
  const steel = own(new THREE.MeshStandardMaterial({ color: '#7c838b', metalness: 0.8, roughness: 0.4 }));
  const span = tr.width + 4;
  for (const s of [-1, 1]) { const p = new THREE.Mesh(own(new THREE.BoxGeometry(0.7, 8, 0.7)), steel); p.position.set(0, 4, s * span / 2); p.castShadow = true; gantry.add(p); }
  const beamMat = own(new THREE.MeshStandardMaterial({ map: checker, roughness: 0.6 })); const beam = new THREE.Mesh(own(new THREE.BoxGeometry(1.6, 1.6, span + 0.7)), beamMat); beam.position.y = 8; beam.castShadow = true; gantry.add(beam);
  const lights = [], lightMat = [];
  for (let i = 0; i < 5; i++) { const m = new THREE.MeshBasicMaterial({ color: '#2a0505' }); lightMat.push(m); const s = new THREE.Mesh(own(new THREE.SphereGeometry(0.34, 14, 10)), m); s.position.set(-0.95, 8, (i - 2) * 1.9); gantry.add(s); lights.push(s); }
  own(beamMat); lightMat.forEach(own);

  // ---- grandstand along the main straight
  const stand = new THREE.Group(); const sp = pointAt(tr, 80, tr.barrier + 14);
  const crowd = own(crowdTexture()); crowd.repeat.set(2, 1);
  for (let t = 0; t < 5; t++) {
    const b = new THREE.Mesh(own(new THREE.BoxGeometry(90, 1.4, 3)), own(new THREE.MeshStandardMaterial({ map: crowd, roughness: 0.9 })));
    b.position.set(0, 0.7 + t * 1.4, t * 3 + 1.5); b.castShadow = true; b.receiveShadow = true; stand.add(b);
  }
  const roof = new THREE.Mesh(own(new THREE.BoxGeometry(92, 0.3, 18)), own(new THREE.MeshStandardMaterial({ color: '#d8dde2', roughness: 0.5 }))); roof.position.set(0, 9.2, 7.5); roof.castShadow = true; stand.add(roof);
  for (const x of [-44, 0, 44]) { const pl = new THREE.Mesh(own(new THREE.BoxGeometry(0.4, 9, 0.4)), steel); pl.position.set(x, 4.5, 15); stand.add(pl); }
  stand.position.set(sp.x, 0, sp.z); stand.rotation.y = Math.atan2(sp.lx, sp.lz);   // back of the stand points away from the track
  group.add(stand);

  // ---- vegetation (spatial grid keeps frustum culling effective)
  const rnd = mulberry32(2024), cell = 40, hash = new Map();
  for (let i = 0; i < tr.N; i += 2) { const k = Math.floor(tr.x[i] / cell) + ',' + Math.floor(tr.z[i] / cell); (hash.get(k) || hash.set(k, []).get(k)).push(i); }
  const distToTrack = (x, z) => { let best = 1e9; const gx = Math.floor(x / cell), gz = Math.floor(z / cell); for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) { const arr = hash.get((gx + a) + ',' + (gz + b)); if (arr) for (const i of arr) { const d = Math.hypot(x - tr.x[i], z - tr.z[i]); if (d < best) best = d; } } return best; };
  const pine = own(makePineGeometry()), broad = own(makeBroadleafGeometry());
  const treeMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
  const cellsT = new Map(), CS = 320, span2 = R + 380;
  let placed = 0, tries = 0;
  while (placed < q.trees && tries < q.trees * 14) {
    tries++;
    const x = cx + (rnd() - 0.5) * 2 * span2, z = cz + (rnd() - 0.5) * 2 * span2;
    const d = distToTrack(x, z); if (d < tr.barrier + 9) continue;
    const density = Math.max(0.12, 1 - d / (span2 * 0.85)); if (rnd() > density * 1.6) continue;
    const key = Math.floor(x / CS) + ',' + Math.floor(z / CS), pineT = rnd() < 0.55;
    (cellsT.get(key) || cellsT.set(key, { p: [], b: [] }).get(key))[pineT ? 'p' : 'b'].push([x, z, 0.8 + rnd() * 0.9, rnd() * 6.28, 0.72 + rnd() * 0.38]); placed++;
  }
  for (const c of cellsT.values()) for (const [arr, geo] of [[c.p, pine], [c.b, broad]]) {
    if (!arr.length) continue;
    const im = new THREE.InstancedMesh(geo, treeMat, arr.length); arr.forEach(([x, z, s, r, t], i) => { qt.setFromAxisAngle(up, r); pv.set(x, -0.08, z); sv.set(s, s, s); m4.compose(pv, qt, sv); im.setMatrixAt(i, m4); im.setColorAt(i, col.setRGB(t, t, t * 0.95)); });
    sv.set(1, 1, 1); im.castShadow = q.treeShadows; im.receiveShadow = true; im.computeBoundingSphere(); group.add(im);
  }

  // ---- distant buildings + mountains
  const win = own(makeWindowTexture(aniso)), bMat = own(makeBuildingMaterial(win));
  const bGeo = own(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)); bGeo.deleteAttribute('uv');
  const bl = []; for (let i = 0; i < 46; i++) { const ang = rnd() * 6.283, rad = R * 1.45 + 320 + rnd() * 520; bl.push([cx + Math.cos(ang) * rad, cz + Math.sin(ang) * rad]); }
  const bim = new THREE.InstancedMesh(bGeo, bMat, bl.length); const pal = ['#cfd3d8', '#b9c2cc', '#e1d8c8', '#9fb2c4', '#8aa3bd'];
  bl.forEach(([x, z], i) => { const w = 25 + rnd() * 35, d = 25 + rnd() * 35, h = 25 + rnd() * 90; qt.identity(); pv.set(x, -0.08, z); sv.set(w, h, d); m4.compose(pv, qt, sv); bim.setMatrixAt(i, m4); bim.setColorAt(i, col.set(pal[(rnd() * pal.length) | 0])); });
  bim.castShadow = false; bim.receiveShadow = false; group.add(bim);

  const mtnMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  const L = 1200, mtnGeo = own(makeRidge({ side: 1, xIn: R + 650, xOut: R + 1900, L, maxH: 420, nx: 20, nz: 130, seed: 31 }));
  for (let rot = 0; rot < 4; rot++) for (let k = 0; k < 3; k++) {
    const m = new THREE.Mesh(mtnGeo, mtnMat); const holder = new THREE.Group(); holder.position.set(cx, -0.3, cz); holder.rotation.y = (rot * Math.PI) / 2;
    m.position.z = -1.5 * L + k * L; holder.add(m); group.add(holder);
  }

  return {
    group, center: new THREE.Vector3(cx, 0, cz),
    /** n = number of red lights lit (0-5); green = all green */
    setLights(n, green) { lightMat.forEach((m, i) => m.color.set(green ? '#18e04a' : i < n ? '#ff1a14' : '#2a0505')); },
    dispose() { group.parent && group.parent.remove(group); bm.dispose(); disposables.forEach((o) => { try { o.dispose && o.dispose(); } catch (e) { /* ignore */ } }); },
  };
}
