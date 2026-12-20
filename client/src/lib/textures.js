// All textures are generated procedurally on <canvas> - no image files, no network.
import * as THREE from 'three';
import { mulberry32 } from './util.js';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function toTexture(c, { aniso = 4, srgb = true, repeat = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso;
  return t;
}
function addGrain(g, w, h, rnd, amount) {
  const img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rnd() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}

/** Road: 28 m wide x 24 m long tile. Asphalt, wear, lane lines, gravel and verge. */
export function makeRoadTexture(aniso) {
  const W = 1024, H = 1024, c = makeCanvas(W, H), g = c.getContext('2d'), rnd = mulberry32(7);
  const mx = (x) => ((x + 14) / 28) * W, my = (y) => (y / 24) * H, mw = (w) => (w / 28) * W;

  const grad = g.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0.0, '#4b6633'); grad.addColorStop(0.07, '#58683a');
  grad.addColorStop(0.125, '#6f6a5a'); grad.addColorStop(0.5, '#6f6a5a');
  grad.addColorStop(0.875, '#6f6a5a'); grad.addColorStop(0.93, '#58683a'); grad.addColorStop(1.0, '#4b6633');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);

  // asphalt
  g.fillStyle = '#2c2e33';
  g.fillRect(mx(-9.65), 0, mw(19.3), H);
  // large soft tonal patches (tileable vertically)
  for (let i = 0; i < 46; i++) {
    const x = mx(-9.4 + rnd() * 18.8), y = rnd() * H, w = mw(1 + rnd() * 5), h = 40 + rnd() * 160;
    g.fillStyle = rnd() < 0.5 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.035)';
    for (const o of [0, -H, H]) g.fillRect(x, y + o, w, h);
  }
  // tyre wear tracks
  for (const cx of [-5.65, -2.05, 2.05, 5.65]) for (const o of [-0.85, 0.85]) {
    const x0 = mx(cx + o - 0.55), x1 = mx(cx + o + 0.55);
    const gr = g.createLinearGradient(x0, 0, x1, 0);
    gr.addColorStop(0, 'rgba(8,8,10,0)'); gr.addColorStop(0.5, 'rgba(8,8,10,0.30)'); gr.addColorStop(1, 'rgba(8,8,10,0)');
    g.fillStyle = gr; g.fillRect(x0, 0, x1 - x0, H);
  }
  // kerb edge
  g.fillStyle = '#4a4b4e'; g.fillRect(mx(-9.65) - 3, 0, 6, H); g.fillRect(mx(9.65) - 3, 0, 6, H);

  // markings
  const stripe = (x, w, y0, y1, col) => { g.fillStyle = col; g.fillRect(mx(x - w / 2), my(y0), mw(w), my(y1) - my(y0)); };
  stripe(-0.12, 0.12, 0, 24, '#d6a21d'); stripe(0.12, 0.12, 0, 24, '#d6a21d');
  stripe(-7.45, 0.16, 0, 24, '#e8e8e1'); stripe(7.45, 0.16, 0, 24, '#e8e8e1');
  for (const x of [-3.85, 3.85]) for (const y of [0, 12]) stripe(x, 0.14, y, y + 3, '#ebebe5');

  // cracks / tar seams
  g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1.2;
  for (let i = 0; i < 26; i++) {
    let x = mx(-9 + rnd() * 18), y = rnd() * H;
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 5; k++) { x += (rnd() - 0.5) * 30; y += rnd() * 26; g.lineTo(x, y); }
    g.stroke();
  }
  addGrain(g, W, H, rnd, 20);
  // gravel specks
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgba(210,210,205,0.20)' : 'rgba(0,0,0,0.22)';
    g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 1.5, 1 + rnd() * 1.5);
  }
  return toTexture(c, { aniso });
}

/** Tileable grass. */
export function makeGrassTexture(aniso) {
  const S = 512, c = makeCanvas(S, S), g = c.getContext('2d'), rnd = mulberry32(21);
  g.fillStyle = '#48632f'; g.fillRect(0, 0, S, S);
  const wrap = (fn) => { for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) fn(ox, oy); };
  const pal = ['#3d5a2a', '#527439', '#63843f', '#44612c', '#6b8a47', '#566f36'];
  for (let i = 0; i < 150; i++) {
    const x = rnd() * S, y = rnd() * S, r = 18 + rnd() * 60;
    const col = pal[(rnd() * pal.length) | 0];
    wrap((ox, oy) => {
      const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      gr.addColorStop(0, col + 'aa'); gr.addColorStop(1, col + '00');
      g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
    });
  }
  g.lineWidth = 1;
  for (let i = 0; i < 6500; i++) {
    const x = rnd() * S, y = rnd() * S, l = 2 + rnd() * 5, a = -1.9 + rnd() * 0.6;
    g.strokeStyle = pal[(rnd() * pal.length) | 0]; g.globalAlpha = 0.55;
    wrap((ox, oy) => { g.beginPath(); g.moveTo(x + ox, y + oy); g.lineTo(x + ox + Math.cos(a) * l, y + oy + Math.sin(a) * l); g.stroke(); });
  }
  g.globalAlpha = 1;
  return toTexture(c, { aniso });
}

/** Facade: 4x4 windows. Wall is white so instance colour tints it. Cell size 3.2m x 3.6m. */
export function makeWindowTexture(aniso) {
  const S = 256, c = makeCanvas(S, S), g = c.getContext('2d'), rnd = mulberry32(5);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, S, S);
  const cell = S / 4;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const x = i * cell, y = j * cell;
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(x, y, cell, 2); g.fillRect(x, y, 2, cell); // faint panel seams
    const gr = g.createLinearGradient(0, y + 12, 0, y + cell - 10);
    const lit = rnd() < 0.2;
    gr.addColorStop(0, lit ? '#7d97ad' : '#4a6580'); gr.addColorStop(1, lit ? '#41576c' : '#1f2e3f');
    g.fillStyle = gr; g.fillRect(x + 9, y + 12, cell - 18, cell - 24);
    g.fillStyle = 'rgba(255,255,255,0.22)';
    g.beginPath(); g.moveTo(x + 9, y + 12); g.lineTo(x + 30, y + 12); g.lineTo(x + 9, y + 40); g.fill();
  }
  return toTexture(c, { aniso });
}

/** Soft cloud puff (alpha). */
export function makeCloudTexture() {
  const W = 256, H = 128, c = makeCanvas(W, H), g = c.getContext('2d'), rnd = mulberry32(99);
  for (let i = 0; i < 22; i++) {
    const x = W * (0.2 + rnd() * 0.6), y = H * (0.45 + rnd() * 0.25), r = 16 + rnd() * 34;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return toTexture(c, { srgb: true, repeat: false });
}

/** Soft elliptical contact shadow for under the car. */
export function makeContactShadowTexture() {
  const S = 128, c = makeCanvas(S, S), g = c.getContext('2d');
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(0,0,0,0.85)'); gr.addColorStop(0.55, 'rgba(0,0,0,0.45)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  return toTexture(c, { srgb: false, repeat: false });
}

/** Headlight beam on the road (additive). */
export function makeBeamTexture() {
  const W = 64, H = 128, c = makeCanvas(W, H), g = c.getContext('2d');
  const img = g.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = y / (H - 1);                       // 0 = far end, 1 = at the car
    const half = 0.18 + (1 - t) * 0.32;           // cone widens with distance
    const dx = Math.abs(x / (W - 1) - 0.5) / half;
    const a = Math.max(0, 1 - dx * dx) * Math.pow(t, 1.6) * Math.min(1, (1 - t) * 6 + 0.0) ;
    const i = (y * W + x) * 4;
    img.data[i] = 255; img.data[i + 1] = 240; img.data[i + 2] = 205; img.data[i + 3] = a * 255;
  }
  g.putImageData(img, 0, 0);
  return toTexture(c, { srgb: true, repeat: false });
}
