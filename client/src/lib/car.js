// Procedural sports car built entirely from Three.js geometry (no external models, no brand marks).
// Orientation: nose points to -Z, +X is the driver's right-hand side, units are metres.
import * as THREE from 'three';
import { curve, sgnpow, clamp, damp } from './util.js';
import { makeContactShadowTexture, makeBeamTexture } from './textures.js';

const Z0 = -2.3, LEN = 4.6;              // nose z, overall length
const WHEEL_R = 0.34, AXLE_F = -1.35, AXLE_R = 1.35, ARCH_R = 0.395;

/* --- body profile along the length (u = 0 nose ... 1 tail) --- */
const W  = curve([[0, .60], [.02, .76], [.08, .88], [.18, .95], [.30, .96], [.45, .97], [.60, .99], [.74, 1.0], [.80, 1.01], [.90, .97], [.97, .87], [1, .75]]);
const YT = curve([[0, .50], [.04, .53], [.10, .62], [.21, .86], [.32, .89], [.42, .91], [.55, .93], [.70, .96], [.80, .97], [.90, .95], [.97, .90], [1, .82]]);
const YB = curve([[0, .21], [.05, .20], [.15, .24], [.50, .26], [.88, .27], [1, .33]]);
const archFloor = (z, axle) => { const dz = Math.abs(z - axle); return dz < ARCH_R ? WHEEL_R + Math.sqrt(ARCH_R * ARCH_R - dz * dz) : 0; };

export function bodyAt(z) {
  const u = (z - Z0) / LEN;
  const yb = Math.max(YB(u), archFloor(z, AXLE_F), archFloor(z, AXLE_R));
  return { w: W(u), yb: Math.min(yb, YT(u) - 0.07), yt: YT(u) };
}
/** Height of the body's upper surface at (x, z). */
export function surfaceY(x, z) {
  const b = bodyAt(z), yc = (b.yb + b.yt) / 2, h = (b.yb - b.yt) / -2;
  const r = clamp(Math.abs(x) / b.w, 0, 0.999);
  return yc + h * Math.pow(1 - Math.pow(r, 3), 1 / 3);
}

/** Lofts superellipse cross sections along Z into a closed, capped mesh. */
function loft(secs, M, matFn) {
  const S = secs.length, pos = [];
  for (const s of secs) {
    const yc = (s.yb + s.yt) / 2, h = (s.yt - s.yb) / 2, e = 2 / s.n;
    for (let j = 0; j < M; j++) {
      const a = (j / M) * Math.PI * 2;
      pos.push((s.cx || 0) + s.w * sgnpow(Math.cos(a), e), yc + h * sgnpow(Math.sin(a), e), s.z);
    }
  }
  const sides = [[], []];
  for (let i = 0; i < S - 1; i++) for (let j = 0; j < M; j++) {
    const a = i * M + j, b = i * M + ((j + 1) % M), c = (i + 1) * M + j, d = (i + 1) * M + ((j + 1) % M);
    sides[matFn ? matFn(i, j, secs) : 0].push(a, b, c, b, d, c);
  }
  // caps (duplicated rings so the cap normals stay flat)
  const cap = (ring, front) => {
    const base = pos.length / 3; let cx = 0, cy = 0;
    for (let j = 0; j < M; j++) { const k = (ring * M + j) * 3; pos.push(pos[k], pos[k + 1], pos[k + 2]); cx += pos[k]; cy += pos[k + 1]; }
    pos.push(cx / M, cy / M, secs[ring].z);
    const c = base + M, out = [];
    for (let j = 0; j < M; j++) { const v0 = base + j, v1 = base + ((j + 1) % M); out.push(...(front ? [c, v1, v0] : [c, v0, v1])); }
    return out;
  };
  const capIdx = [...cap(0, true), ...cap(S - 1, false)];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const idx = [...sides[0], ...capIdx, ...sides[1]];
  g.setIndex(idx);
  g.addGroup(0, sides[0].length + capIdx.length, 0);
  if (sides[1].length) g.addGroup(sides[0].length + capIdx.length, sides[1].length, 1);
  g.computeVertexNormals();
  return g;
}

function buildBodyGeometry() {
  const n = 120, secs = [];
  for (let i = 0; i < n; i++) {
    const z = Z0 + (LEN * i) / (n - 1), b = bodyAt(z);
    secs.push({ z, w: b.w, yb: b.yb, yt: b.yt, n: 3.1 });
  }
  return loft(secs, 56);
}
function buildCabinGeometry() {
  const wK = curve([[.40, .78], [.44, .75], [.50, .73], [.58, .71], [.66, .69], [.73, .67], [.80, .62]]);
  const tK = curve([[.40, .90], [.43, 1.03], [.48, 1.14], [.55, 1.235], [.62, 1.245], [.69, 1.19], [.75, 1.06], [.80, .96]]);
  const n = 44, secs = [];
  for (let i = 0; i < n; i++) {
    const u = 0.40 + (0.40 * i) / (n - 1), z = Z0 + LEN * u;
    secs.push({ z, w: wK(u), yb: 0.76, yt: tK(u), n: 2.5, u });
  }
  // roof panel (paint) on the upper arc between the pillars, glass elsewhere
  const matFn = (i, j, s) => {
    const u = s[i].u, a = ((j + 0.5) / 44) * Math.PI * 2;
    return (u > 0.47 && u < 0.70 && Math.sin(a) > 0.55) ? 1 : 0;
  };
  // 44 ring points so matFn's divisor matches
  return loft(secs, 44, matFn);
}

function wheelGeometry() {
  // Everything built around the local Y axis; +Y points outwards from the car.
  const tire = [];
  const prof = [[0.205, -0.125], [0.255, -0.138], [0.315, -0.128], [0.340, -0.092], [0.347, -0.03], [0.347, 0.03], [0.340, 0.092], [0.315, 0.128], [0.255, 0.138], [0.205, 0.125]];
  const tireGeo = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 48);
  return { tireGeo };
}

export class Car {
  constructor() {
    this.root = new THREE.Group();            // world position + yaw
    this.body = new THREE.Group();            // pitch / roll
    this.root.add(this.body);
    this.wheels = [];
    this.brake = 0;
    this.time = 0;
    this._build();
  }

  _build() {
    const paint = this.paint = new THREE.MeshPhysicalMaterial({ color: '#b3121f', metalness: 0.55, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.035, envMapIntensity: 1.35 });
    const glass = this.glass = new THREE.MeshPhysicalMaterial({ color: '#070b10', metalness: 0.0, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.8 });
    const carbon = this.carbon = new THREE.MeshStandardMaterial({ color: '#111214', metalness: 0.5, roughness: 0.38, envMapIntensity: 1.0 });
    const black = new THREE.MeshStandardMaterial({ color: '#050506', metalness: 0.1, roughness: 0.9 });
    const rubber = new THREE.MeshStandardMaterial({ color: '#0d0d0e', metalness: 0.0, roughness: 0.82, side: THREE.DoubleSide });
    const chrome = new THREE.MeshStandardMaterial({ color: '#d7dade', metalness: 1.0, roughness: 0.12, envMapIntensity: 1.5 });
    const rimMat = this.rimMat = new THREE.MeshStandardMaterial({ color: '#2a2d33', metalness: 0.95, roughness: 0.22, envMapIntensity: 1.5 });
    const steel = new THREE.MeshStandardMaterial({ color: '#8f949a', metalness: 0.9, roughness: 0.4 });
    const caliper = new THREE.MeshStandardMaterial({ color: '#c8161c', metalness: 0.3, roughness: 0.4 });
    this.headMat = new THREE.MeshStandardMaterial({ color: '#f4f7ff', emissive: '#dfe9ff', emissiveIntensity: 2.2, roughness: 0.2 });
    this.tailMat = new THREE.MeshStandardMaterial({ color: '#7a0008', emissive: '#ff1020', emissiveIntensity: 1.2, roughness: 0.3 });
    const interior = new THREE.MeshStandardMaterial({ color: '#16171a', roughness: 0.7, metalness: 0.1 });
    this.envMats = [paint, glass, carbon, chrome, rimMat];

    const add = (geo, mat, x, y, z, parent = this.body, cast = true) => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = cast; parent.add(m); return m;
    };
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);

    // body shell and glasshouse
    const body = new THREE.Mesh(buildBodyGeometry(), paint); body.castShadow = true; body.receiveShadow = false; this.body.add(body);
    const cabin = new THREE.Mesh(buildCabinGeometry(), [glass, paint]); cabin.castShadow = true; this.body.add(cabin);

    // interior seen through the glass
    add(box(1.25, 0.26, 0.5), interior, 0, 0.86, -0.28);                   // dash
    add(box(0.42, 0.38, 0.5), interior, -0.34, 0.9, 0.38); add(box(0.42, 0.38, 0.5), interior, 0.34, 0.9, 0.38); // seats
    add(box(0.42, 0.30, 0.1), interior, -0.34, 1.12, 0.64); add(box(0.42, 0.30, 0.1), interior, 0.34, 1.12, 0.64);
    const wheelSteer = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.017, 8, 20), interior);
    wheelSteer.position.set(-0.34, 0.98, -0.02); wheelSteer.rotation.x = -1.1; this.body.add(wheelSteer);

    // front: splitter, intakes, headlights
    add(box(1.78, 0.03, 0.42), carbon, 0, 0.19, -2.06);
    add(box(1.05, 0.11, 0.05), black, 0, 0.36, -2.285);
    for (const s of [-1, 1]) {
      const intake = add(box(0.3, 0.1, 0.05), black, s * 0.74, 0.36, -2.17); intake.rotation.y = s * 0.45;
      const hl = add(new THREE.SphereGeometry(1, 20, 10), this.headMat, s * 0.62, surfaceY(s * 0.62, -1.92) - 0.012, -1.92);
      hl.scale.set(0.19, 0.03, 0.095); hl.rotation.set(-0.22, -s * 0.38, s * 0.1); hl.castShadow = false;
      const drl = add(box(0.3, 0.014, 0.022), this.headMat, s * 0.58, surfaceY(s * 0.58, -2.02) - 0.004, -2.02);
      drl.rotation.set(-0.2, -s * 0.38, 0); drl.castShadow = false;
    }
    // hood vents
    for (const s of [-1, 1]) { const v = add(box(0.2, 0.012, 0.5), black, s * 0.26, surfaceY(s * 0.26, -1.0) + 0.004, -1.0); v.rotation.x = -0.08; v.castShadow = false; }

    // mirrors
    for (const s of [-1, 1]) {
      add(box(0.15, 0.018, 0.04), carbon, s * 0.8, 0.92, -0.46);
      const mir = add(box(0.07, 0.09, 0.16), paint, s * 0.9, 0.95, -0.44); mir.rotation.y = -s * 0.15;
    }
    // side blades & skirts
    for (const s of [-1, 1]) {
      add(box(0.03, 0.08, 1.9), carbon, s * 0.935, 0.255, 0.0).castShadow = false;
      const blade = add(box(0.02, 0.15, 0.55), black, s * 0.985, 0.68, 0.7); blade.rotation.y = s * 0.04; blade.castShadow = false;
    }

    // rear: wing, lights, diffuser, exhausts
    const wing = add(box(1.6, 0.035, 0.36), carbon, 0, 1.14, 2.0); wing.rotation.x = 0.07;
    for (const s of [-1, 1]) {
      add(box(0.03, 0.17, 0.4), carbon, s * 0.8, 1.1, 2.0);
      add(box(0.05, 0.2, 0.1), carbon, s * 0.42, 1.03, 1.98);
    }
    add(box(1.3, 0.055, 0.04), this.tailMat, 0, 0.67, 2.285).castShadow = false;
    for (const s of [-1, 1]) { const t = add(box(0.3, 0.07, 0.04), this.tailMat, s * 0.52, 0.58, 2.28); t.rotation.y = s * 0.2; t.castShadow = false; }
    add(box(1.15, 0.1, 0.24), black, 0, 0.3, 2.2);
    for (const x of [-0.5, -0.3, 0.3, 0.5]) { const p = add(new THREE.CylinderGeometry(0.048, 0.048, 0.16, 14), chrome, x, 0.42, 2.27); p.rotation.x = Math.PI / 2; }

    // wheel arch liners
    const linerGeo = new THREE.CylinderGeometry(ARCH_R - 0.006, ARCH_R - 0.006, 0.30, 28, 1, true, -0.1, Math.PI + 0.2);
    const linerMat = new THREE.MeshStandardMaterial({ color: '#08080a', roughness: 0.95, side: THREE.DoubleSide });

    // wheels
    const { tireGeo } = wheelGeometry();
    const spokeGeo = box(0.028, 0.012, 0.19);
    const discGeo = new THREE.CylinderGeometry(0.155, 0.155, 0.022, 40);
    const barrelGeo = new THREE.CylinderGeometry(0.212, 0.205, 0.215, 40, 1, true);
    const lipGeo = new THREE.TorusGeometry(0.205, 0.012, 8, 40);
    const wheelDefs = [[-1, AXLE_F, true], [1, AXLE_F, true], [-1, AXLE_R, false], [1, AXLE_R, false]];
    for (const [side, az, front] of wheelDefs) {
      const x = side * (front ? 0.805 : 0.82);
      const pivot = new THREE.Group(); pivot.position.set(x, WHEEL_R, az); this.root.add(pivot);
      const orient = new THREE.Group(); orient.rotation.z = -side * Math.PI / 2; pivot.add(orient);   // +Y -> outwards
      const spin = new THREE.Group(); orient.add(spin);

      const tire = new THREE.Mesh(tireGeo, rubber); tire.castShadow = true; tire.scale.set(1, front ? 1 : 1.12, 1); spin.add(tire);
      const barrel = new THREE.Mesh(barrelGeo, rimMat); barrel.material.side = THREE.DoubleSide; spin.add(barrel);
      const lip = new THREE.Mesh(lipGeo, chrome); lip.rotation.x = Math.PI / 2; lip.position.y = (front ? 0.107 : 0.12); spin.add(lip);
      for (let k = 0; k < 10; k++) {
        const sp = new THREE.Mesh(spokeGeo, rimMat); const a = (k / 10) * Math.PI * 2;
        sp.position.set(Math.sin(a) * 0.105, 0.075, Math.cos(a) * 0.105); sp.rotation.y = a; spin.add(sp);
      }
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.03, 20), chrome); hub.position.y = 0.09; spin.add(hub);
      const disc = new THREE.Mesh(discGeo, steel); disc.position.y = -0.01; spin.add(disc);

      // brake caliper: does not spin with the wheel (but follows steering)
      const calHold = new THREE.Group(); orient.add(calHold);
      const calMesh = new THREE.Mesh(box(0.14, 0.07, 0.075), caliper); calMesh.position.set(0, -0.012, -0.165); calHold.add(calMesh);
      // dark wheel-arch liner, mounted on the body
      const liner = new THREE.Mesh(linerGeo, linerMat); liner.rotation.z = Math.PI / 2; liner.position.set(x - side * 0.03, WHEEL_R, az); this.body.add(liner);

      this.wheels.push({ pivot, spin, side, front, radius: WHEEL_R * (front ? 1 : 1.0) });
    }

    // contact shadow + headlight beam on the road (not tilted with the body)
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 5.7), new THREE.MeshBasicMaterial({ map: makeContactShadowTexture(), transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    sh.rotation.x = -Math.PI / 2; sh.position.y = 0.012; sh.renderOrder = 2; this.root.add(sh); this.contact = sh;

    this.beam = new THREE.Mesh(new THREE.PlaneGeometry(9, 34), new THREE.MeshBasicMaterial({ map: makeBeamTexture(), transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.beam.rotation.x = -Math.PI / 2; this.beam.position.set(0, 0.03, -19.5); this.beam.renderOrder = 3; this.beam.visible = false; this.root.add(this.beam);

    this.body.traverse((o) => { if (o.isMesh) o.receiveShadow = false; });
    this.body.position.y = 0;
  }

  setEnvironment(tex) { for (const m of this.envMats) { m.envMap = tex; m.needsUpdate = true; } }
  setPaint(hex) { this.paint.color.set(hex); }
  setLights(night) {
    this.headMat.emissiveIntensity = night ? 4.0 : 2.2;
    this.beam.visible = night; this.beam.material.opacity = night ? 0.55 : 0;
  }

  /**
   * @param v speed m/s, steer wheel angle (rad), pitch/roll (rad), brake 0..1
   */
  update(dt, { v, wheelAngle, pitch, roll, brake, x, yaw }) {
    this.time += dt;
    this.root.position.x = x; this.root.rotation.y = yaw;
    this.brake = damp(this.brake, brake, 18, dt);
    this.tailMat.emissiveIntensity = 1.1 + this.brake * 5.0;
    this.tailMat.color.setRGB(0.48 + this.brake * 0.45, 0.0, 0.03);

    // body motion: pitch/roll plus a tiny speed-dependent vibration
    const buzz = Math.min(v / 60, 1) * 0.0022;
    this.body.rotation.set(pitch, 0, roll);
    this.body.position.y = Math.sin(this.time * 31) * buzz + Math.sin(this.time * 13.7) * buzz * 0.7;

    for (const w of this.wheels) {
      w.pivot.rotation.y = w.front ? wheelAngle : 0;
      // rolling forward (-Z): world angular velocity about +X is negative -> spin.rotation.y changes by side
      w.spin.rotation.y += (w.side > 0 ? -1 : 1) * (v / w.radius) * dt;
    }
  }
}
