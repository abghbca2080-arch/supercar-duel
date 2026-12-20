// Endless highway world. The car stays near the origin; the world scrolls towards +Z.
//  - road + grass: static planes whose texture scrolls (cheap, perfectly seamless)
//  - mountains: periodic ridge meshes that wrap around
//  - chunks: pooled 100 m slices holding instanced trees, buildings and guard rails
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, smoothstep, clamp } from './util.js';
import { makeRoadTexture, makeGrassTexture, makeWindowTexture } from './textures.js';

export const ROAD = { half: 9.65, lanes: [2.05, 5.65], tile: 24, grassTile: 32, minX: 1.25, maxX: 8.5 };
const CHUNK = 100;

/* ---------- geometry helpers ---------- */
export function colorize(geo, hex) {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
export function clean(geo) {                    // -> indexed, position+normal only
  geo.deleteAttribute('uv');
  if (!geo.index) { geo.deleteAttribute('normal'); geo = mergeVertices(geo); geo.computeVertexNormals(); }
  return geo;
}
export const part = (geo, hex) => colorize(clean(geo), hex);

export function makePineGeometry() {
  const p = [];
  p.push(part(new THREE.CylinderGeometry(0.16, 0.26, 2.4, 6).translate(0, 1.2, 0), '#4a3626'));
  const tiers = [[2.0, 2.9, 1.5, '#1f4a2c'], [1.6, 2.6, 3.0, '#235232'], [1.2, 2.3, 4.4, '#285a38'], [0.75, 1.9, 5.7, '#2d6440']];
  for (const [r, h, y, col] of tiers) p.push(part(new THREE.ConeGeometry(r, h, 9).translate(0, y + h / 2, 0), col));
  return mergeGeometries(p);
}
export function makeBroadleafGeometry() {
  const p = [];
  p.push(part(new THREE.CylinderGeometry(0.2, 0.32, 3.2, 6).translate(0, 1.6, 0), '#5a4330'));
  const blobs = [[0, 4.5, 0, 2.2, '#3f7a35'], [1.3, 3.8, 0.4, 1.6, '#4b8a3a'], [-1.2, 4.0, -0.5, 1.7, '#376f31'], [0.2, 5.5, -0.2, 1.4, '#559641']];
  for (const [x, y, z, r, col] of blobs) p.push(part(new THREE.IcosahedronGeometry(r, 1).translate(x, y, z), col));
  return mergeGeometries(p);
}
function makeFurnitureGeometry() {
  const p = [], B = (w, h, d, x, y, z, col) => p.push(part(new THREE.BoxGeometry(w, h, d).translate(x, y, z), col));
  for (const s of [-1, 1]) {
    const x = s * 10.5;
    B(0.07, 0.32, CHUNK, x, 0.62, 0, '#a7adb3');                    // W-beam rail
    B(0.05, 0.12, CHUNK, x, 0.42, 0, '#8a9097');
    for (let z = -CHUNK / 2 + 2; z < CHUNK / 2; z += 4) B(0.12, 0.8, 0.12, x + s * 0.08, 0.4, z, '#5f656c');
    for (let z = -CHUNK / 2 + 10; z < CHUNK / 2; z += 20) B(0.1, 0.22, 0.04, x - s * 0.04, 0.82, z, '#f3f1e6'); // reflectors
    for (const z of [-25, 25]) {                                    // street lamps
      const px = s * 11.9;
      p.push(part(new THREE.CylinderGeometry(0.08, 0.13, 10.2, 8).translate(px, 5.1, z), '#8d949a'));
      B(3.4, 0.1, 0.12, px - s * 1.7, 10.1, z, '#8d949a');
      B(1.0, 0.16, 0.38, px - s * 3.3, 10.0, z, '#e4e8ea');
    }
  }
  return mergeGeometries(p);
}

/* ---------- building material with procedural facade windows ---------- */
export function makeBuildingMaterial(winTex) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.12 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.winMap = { value: winTex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWinUv; varying float vSide;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 isc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vec3 pp = position * isc; vec3 an = abs(normal);
        vSide = 1.0 - step(0.5, an.y);
        vWinUv = an.x > 0.5 ? vec2(pp.z, pp.y) : vec2(pp.x, pp.y);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D winMap; varying vec2 vWinUv; varying float vSide;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec3 wt = texture2D(winMap, vWinUv / vec2(12.8, 14.4)).rgb;
        diffuseColor.rgb *= mix(vec3(1.0), wt, vSide);
        float isWin = vSide * (1.0 - smoothstep(0.35, 0.6, dot(wt, vec3(0.3333))));`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.12, isWin);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.7, isWin);`);
  };
  m.customProgramCacheKey = () => 'building-windows';
  return m;
}

/* ---------- mountains: periodic in Z so they wrap seamlessly ---------- */
export function makeRidge({ side, xIn, xOut, L, maxH, seed, nx, nz }) {
  const rnd = mulberry32(seed);
  const ks = [2, 3, 5, 7, 11, 16, 23, 31];
  const waves = ks.map((k, i) => ({ k, a: Math.pow(1 / (i + 1), 0.85), ph: rnd() * 6.283, sx: (rnd() - 0.5) * 5.0 }));
  const norm = waves.reduce((s, w) => s + w.a, 0);
  const h = (x, z) => {
    const u = (Math.abs(x) - xIn) / (xOut - xIn);
    let r = 0;
    for (const w of waves) r += w.a * Math.sin((w.k * z / L) * 6.28318 + w.ph + w.sx * u);
    r = clamp(0.5 + (r / norm) * 0.95, 0, 1);
    const env = smoothstep(0.0, 0.4, u) * (1 - 0.55 * smoothstep(0.75, 1.0, u));
    return env * maxH * (0.12 + 0.88 * Math.pow(r, 1.7));
  };
  const pos = [], col = [], nor = [], idx = [];
  const grass = new THREE.Color('#4d6338'), rock = new THREE.Color('#756f69'), dark = new THREE.Color('#4a4743'), snow = new THREE.Color('#f1f4f8'), c = new THREE.Color();
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
    const x = side * (xIn + (i / nx) * (xOut - xIn)), z = (j / nz) * L, y = h(x, z), e = 1.5;
    const hx = (h(x + e, z) - h(x - e, z)) / (2 * e), hz = (h(x, z + e) - h(x, z - e)) / (2 * e);
    const n = new THREE.Vector3(-hx, 1, -hz).normalize();
    pos.push(x, y, z); nor.push(n.x, n.y, n.z);
    const f = y / maxH, slope = 1 - n.y;
    c.copy(grass).lerp(rock, smoothstep(0.08, 0.34, f + slope * 0.6));
    c.lerp(dark, smoothstep(0.35, 0.9, slope) * 0.6);
    c.lerp(snow, smoothstep(0.52, 0.64, f - slope * 0.35 + Math.sin(z * 0.05 + x * 0.03) * 0.03));
    col.push(c.r, c.g, c.b);
  }
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const a = i * (nz + 1) + j, b = a + 1, d = (i + 1) * (nz + 1) + j, e2 = d + 1;
    if (side > 0) idx.push(a, b, d, b, e2, d); else idx.push(a, d, b, b, d, e2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/* ---------- the world ---------- */
export class World {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group(); scene.add(this.group);
    this.dist = 0;
    this.q = null;
    this.chunks = [];
    this.seedCounter = 1;
    this.ridges = [];

    this.pine = makePineGeometry();
    this.broad = makeBroadleafGeometry();
    this.furniture = makeFurnitureGeometry();
    this.boxGeo = clean(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));

    this.roadTex = makeRoadTexture(8);
    this.grassTex = makeGrassTexture(8);
    this.winTex = makeWindowTexture(8);

    this.treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
    this.furnMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.6 });
    this.bldMat = makeBuildingMaterial(this.winTex);
    this.mtnMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });

    this.groundMat = new THREE.MeshStandardMaterial({ map: this.grassTex, roughness: 1, metalness: 0 });
    this.grassTex.repeat.set(3600 / ROAD.grassTile, 3600 / ROAD.grassTile);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(3600, 3600).rotateX(-Math.PI / 2), this.groundMat);
    this.ground.position.y = -0.3; this.ground.receiveShadow = true;
    this.group.add(this.ground);

    this.roadTex.repeat.set(1, 3600 / ROAD.tile);
    this.road = new THREE.Mesh(new THREE.PlaneGeometry(28, 3600).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: this.roadTex, roughness: 0.86, metalness: 0 }));
    this.road.position.y = 0; this.road.receiveShadow = true;
    this.group.add(this.road);

    this.buildMountains();
  }

  buildMountains() {
    const layers = [
      { xIn: 230, xOut: 950,  L: 1200, maxH: 190, nx: 18, nz: 150, seed: 11 },
      { xIn: 420, xOut: 1900, L: 1800, maxH: 560, nx: 22, nz: 180, seed: 23 },
    ];
    this.ridges = [];
    for (const lay of layers) for (const side of [-1, 1]) {
      const geo = makeRidge({ ...lay, side, seed: lay.seed + (side > 0 ? 100 : 0) });
      const meshes = [];
      for (let k = 0; k < 4; k++) {
        const m = new THREE.Mesh(geo, this.mtnMat); m.position.y = -0.3; m.frustumCulled = true;
        this.group.add(m); meshes.push(m);
      }
      this.ridges.push({ L: lay.L, meshes, geo });
    }
  }

  setQuality(q) {
    this.q = q;
    for (const t of [this.roadTex, this.grassTex, this.winTex]) { t.anisotropy = q.aniso; t.needsUpdate = true; }
    this.rebuildChunks();
  }

  rebuildChunks() {
    for (const ch of this.chunks) this.disposeChunk(ch);
    this.chunks = [];
    const q = this.q, N = Math.ceil((q.view * 2) / CHUNK) + 2;
    this.chunkCount = N;
    for (let i = 0; i < N; i++) {
      const ch = this.createChunk(q);
      ch.group.position.z = (i - N / 2) * CHUNK;
      this.populate(ch, this.seedCounter++);
      this.chunks.push(ch);
    }
  }

  createChunk(q) {
    const group = new THREE.Group();
    const capTree = Math.ceil(70 * q.trees) + 4, capBld = 12;
    const mk = (geo, mat, cap, cast) => {
      const m = new THREE.InstancedMesh(geo, mat, cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.castShadow = cast; m.receiveShadow = true; m.count = 0;
      group.add(m); return m;
    };
    const ch = {
      group,
      pines: mk(this.pine, this.treeMat, capTree, true),
      broads: mk(this.broad, this.treeMat, capTree, true),
      blds: mk(this.boxGeo, this.bldMat, capBld, true),
    };
    ch.pines.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capTree * 3), 3);
    ch.broads.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capTree * 3), 3);
    ch.blds.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capBld * 3), 3);
    const fur = new THREE.Mesh(this.furniture, this.furnMat); fur.castShadow = true; fur.receiveShadow = true;
    group.add(fur);
    this.group.add(group);
    return ch;
  }

  disposeChunk(ch) {
    this.group.remove(ch.group);
    ch.pines.dispose(); ch.broads.dispose(); ch.blds.dispose();
  }

  populate(ch, seed) {
    const q = this.q, rnd = mulberry32(seed * 7919 + 13), m = new THREE.Matrix4(), qt = new THREE.Quaternion(), e = new THREE.Euler();
    const pos = new THREE.Vector3(), scl = new THREE.Vector3(), col = new THREE.Color();
    let np = 0, nb = 0;
    const capP = ch.pines.instanceMatrix.count, capB = ch.broads.instanceMatrix.count;
    const forest = 0.35 + rnd() * 0.9;                     // how wooded this stretch is

    const addTree = (x, z) => {
      const s = 0.8 + rnd() * 0.9, pine = rnd() < 0.55;
      const mesh = pine ? ch.pines : ch.broads, n = pine ? np : nb;
      if (n >= (pine ? capP : capB)) return;
      e.set(0, rnd() * 6.283, 0); qt.setFromEuler(e);
      pos.set(x, -0.3, z); scl.set(s * (0.9 + rnd() * 0.25), s, s * (0.9 + rnd() * 0.25));
      m.compose(pos, qt, scl); mesh.setMatrixAt(n, m);
      const t = 0.72 + rnd() * 0.38; col.setRGB(t * (0.95 + rnd() * 0.1), t, t * (0.88 + rnd() * 0.2));
      mesh.setColorAt(n, col);
      if (pine) np++; else nb++;
    };

    // tree lines along the verge + scattered woodland behind them
    for (const s of [-1, 1]) {
      for (let z = -CHUNK / 2 + rnd() * 10; z < CHUNK / 2; z += 9 + rnd() * 14 / Math.max(0.4, forest)) {
        if (rnd() < 0.8 * q.trees + 0.1) addTree(s * (17 + rnd() * 5), z);
      }
      const scatter = Math.floor(26 * q.trees * forest);
      for (let i = 0; i < scatter; i++) addTree(s * (22 + Math.pow(rnd(), 1.3) * 52), (rnd() - 0.5) * CHUNK);
    }
    ch.pines.count = np; ch.broads.count = nb;
    ch.pines.instanceMatrix.needsUpdate = true; ch.broads.instanceMatrix.needsUpdate = true;
    if (ch.pines.instanceColor) ch.pines.instanceColor.needsUpdate = true;
    if (ch.broads.instanceColor) ch.broads.instanceColor.needsUpdate = true;
    ch.pines.computeBoundingSphere(); ch.broads.computeBoundingSphere();

    // buildings (a district only some of the time)
    const palette = ['#cfd3d8', '#b9c2cc', '#e1d8c8', '#9fb2c4', '#d7c9b8', '#a8b6a6', '#c4c7cd', '#8aa3bd'];
    let nbld = 0;
    const district = rnd() < 0.62;
    const want = district ? Math.round((3 + rnd() * 7) * q.buildings) : Math.round(rnd() * 2 * q.buildings);
    for (let i = 0; i < want && nbld < 12; i++) {
      const side = rnd() < 0.5 ? -1 : 1, w = 18 + rnd() * 30, d = 18 + rnd() * 30;
      const tall = rnd() < 0.18, h = tall ? 70 + rnd() * 70 : 16 + rnd() * 48;
      pos.set(side * (82 + w / 2 + rnd() * 110), -0.3, (rnd() - 0.5) * CHUNK);
      qt.identity(); scl.set(w, h, d); m.compose(pos, qt, scl); ch.blds.setMatrixAt(nbld, m);
      col.set(palette[(rnd() * palette.length) | 0]).multiplyScalar(0.85 + rnd() * 0.2); ch.blds.setColorAt(nbld, col);
      nbld++;
    }
    ch.blds.count = nbld; ch.blds.instanceMatrix.needsUpdate = true;
    if (ch.blds.instanceColor) ch.blds.instanceColor.needsUpdate = true;
    ch.blds.computeBoundingSphere();
  }

  /** Advance the world by dz metres towards the camera. */
  scroll(dz) {
    this.dist += dz;
    this.roadTex.offset.y = (this.dist / ROAD.tile) % 1;
    this.grassTex.offset.y = (this.dist / ROAD.grassTile) % 1;
    const half = (this.chunkCount * CHUNK) / 2, span = this.chunkCount * CHUNK;
    for (const ch of this.chunks) {
      ch.group.position.z += dz;
      if (ch.group.position.z > half) { ch.group.position.z -= span; this.populate(ch, this.seedCounter++); }
    }
    for (const r of this.ridges) {
      const s = ((this.dist * 1.0) % r.L + r.L) % r.L;
      for (let k = 0; k < 4; k++) r.meshes[k].position.z = s + (k - 3) * r.L;
    }
  }

  setTint(cfg) { this.groundMat.color.set(cfg.ground); }
}
