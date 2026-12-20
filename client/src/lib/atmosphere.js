// Sky, sun, fog, clouds and the procedural reflection environment.
import * as THREE from 'three';
import { makeCloudTexture } from './textures.js';
import { mulberry32 } from './util.js';

export const TIMES = {
  day: {
    zenith: '#1f5fb8', horizon: '#b4d3f0', sunDir: [-0.62, 0.52, -0.58], sunColor: '#fff2dc', sunIntensity: 3.4,
    hemiSky: '#bfd8ff', hemiGround: '#5a6b3e', hemiIntensity: 0.75, envIntensity: 0.65, exposure: 1.0,
    fogDensity: 0.00062, cloud: '#ffffff', ground: '#ffffff', lamps: false, envGround: '#6c7a52', softbox: 3.5,
  },
  sunset: {
    zenith: '#1b3260', horizon: '#f6a56b', sunDir: [-0.45, 0.10, -0.89], sunColor: '#ff9a4d', sunIntensity: 3.0,
    hemiSky: '#8fa4d8', hemiGround: '#46372c', hemiIntensity: 0.55, envIntensity: 0.6, exposure: 1.0,
    fogDensity: 0.0008, cloud: '#ffc79b', ground: '#d8b79c', lamps: true, envGround: '#4b4234', softbox: 1.2,
  },
};

const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main(){
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const SKY_FRAG = /* glsl */`
uniform vec3 zenith; uniform vec3 horizon; uniform vec3 sunDir; uniform vec3 sunColor;
varying vec3 vDir;
void main(){
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  vec3 col = mix(horizon, zenith, smoothstep(0.0, 1.0, pow(h, 0.5)));
  float sd = max(dot(d, sunDir), 0.0);
  col += sunColor * (pow(sd, 5.0) * 0.20 + pow(sd, 40.0) * 0.35 + pow(sd, 1800.0) * 14.0);
  col = mix(col, horizon, exp(-h * 22.0) * 0.45);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Atmosphere {
  constructor(renderer, scene) {
    this.renderer = renderer; this.scene = scene;
    this.timeKey = 'day';

    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide,
      depthWrite: false, depthTest: false, fog: false,
      uniforms: {
        zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3() }, sunColor: { value: new THREE.Color() },
      },
    });
    this.skyGeo = new THREE.SphereGeometry(1, 40, 20);
    this.sky = new THREE.Mesh(this.skyGeo, this.skyMat);
    this.sky.scale.setScalar(3400); this.sky.renderOrder = -100; this.sky.frustumCulled = false;
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.camera.near = 1; this.sun.shadow.camera.far = 260;
    scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.6);
    scene.add(this.hemi);

    scene.fog = new THREE.FogExp2(0xffffff, 0.0011);

    // clouds follow the camera horizontally (they are "infinitely" far)
    this.cloudGroup = new THREE.Group(); scene.add(this.cloudGroup);
    this.cloudTex = makeCloudTexture();
    this.cloudSprites = [];

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envTarget = null;
    this.envTexture = null;
    this.cfg = TIMES.day;
    this.sunDir = new THREE.Vector3();
  }

  setCloudCount(n) {
    for (const s of this.cloudSprites) { this.cloudGroup.remove(s); s.material.dispose(); }
    this.cloudSprites = [];
    const rnd = mulberry32(1234);
    for (let i = 0; i < n; i++) {
      const mat = new THREE.SpriteMaterial({ map: this.cloudTex, transparent: true, depthWrite: false, fog: false, opacity: 0.55 + rnd() * 0.35 });
      const s = new THREE.Sprite(mat);
      const a = rnd() * Math.PI * 2, r = 1500 + rnd() * 1300;
      s.position.set(Math.cos(a) * r, 260 + rnd() * 380, Math.sin(a) * r);
      const w = 900 + rnd() * 1100; s.scale.set(w, w * 0.42, 1);
      s.renderOrder = -90;
      this.cloudGroup.add(s); this.cloudSprites.push(s);
    }
    this.applyCloudColor();
  }
  applyCloudColor() { for (const s of this.cloudSprites) s.material.color.set(this.cfg.cloud); }

  /** Switch time of day. Rebuilds the reflection environment. */
  apply(timeKey) {
    const c = TIMES[timeKey] || TIMES.day;
    this.timeKey = timeKey; this.cfg = c;
    const u = this.skyMat.uniforms;
    u.zenith.value.set(c.zenith); u.horizon.value.set(c.horizon);
    this.sunDir.set(...c.sunDir).normalize();
    u.sunDir.value.copy(this.sunDir); u.sunColor.value.set(c.sunColor);
    this.sun.color.set(c.sunColor); this.sun.intensity = c.sunIntensity;
    this.hemi.color.set(c.hemiSky); this.hemi.groundColor.set(c.hemiGround); this.hemi.intensity = c.hemiIntensity;
    this.scene.fog.color.set(c.horizon); this.scene.fog.density = c.fogDensity;
    this.renderer.toneMappingExposure = c.exposure;
    this.applyCloudColor();
    this.buildEnvironment();
  }

  buildEnvironment() {
    const c = this.cfg, env = new THREE.Scene();
    const sky = new THREE.Mesh(this.skyGeo, this.skyMat); sky.scale.setScalar(90); env.add(sky);

    const ground = new THREE.Mesh(new THREE.CircleGeometry(88, 32), new THREE.MeshBasicMaterial({ color: c.envGround }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -3; env.add(ground);

    const sunDisc = new THREE.Mesh(new THREE.SphereGeometry(5.5, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(c.sunColor).multiplyScalar(45) }));
    sunDisc.position.copy(this.sunDir).multiplyScalar(80); env.add(sunDisc);

    // long overhead softboxes: they give the paint those clean studio highlight streaks
    const boxMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(c.softbox), side: THREE.DoubleSide });
    for (const x of [-16, 16]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(5, 120), boxMat);
      m.rotation.x = Math.PI / 2; m.position.set(x, 26, 0); env.add(m);
    }
    const top = new THREE.Mesh(new THREE.PlaneGeometry(26, 26), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(c.softbox * 0.55), side: THREE.DoubleSide }));
    top.rotation.x = Math.PI / 2; top.position.y = 40; env.add(top);

    const old = this.envTarget;
    this.envTarget = this.pmrem.fromScene(env, 0.015, 0.1, 200);
    this.envTexture = this.envTarget.texture;
    this.scene.environment = this.envTexture;
    this.scene.environmentIntensity = c.envIntensity;
    if (old) old.dispose();
    ground.geometry.dispose(); ground.material.dispose(); sunDisc.geometry.dispose(); sunDisc.material.dispose();
    boxMat.dispose(); top.material.dispose();
    if (this.onEnvironment) this.onEnvironment(this.envTexture);
  }

  /** Keep sky/clouds centred on the camera and the sun's shadow box centred on the target. */
  update(camera, focus, dt) {
    this.sky.position.copy(camera.position);
    this.cloudGroup.position.set(camera.position.x, 0, camera.position.z);
    this.cloudGroup.rotation.y += dt * 0.004;
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 120);
    this.sun.target.position.copy(focus);
    this.sun.target.updateMatrixWorld();
  }

  setShadow(mapSize, extent) {
    const s = this.sun.shadow;
    if (s.mapSize.x !== mapSize) { s.mapSize.set(mapSize, mapSize); if (s.map) { s.map.dispose(); s.map = null; } }
    const cam = s.camera; cam.left = -extent; cam.right = extent; cam.top = extent; cam.bottom = -extent;
    cam.updateProjectionMatrix();
  }
}
