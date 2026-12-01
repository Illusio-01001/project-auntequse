import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { MAP, BOXES } from '/shared/map.js';
import { PLAYER, WEAPON, stepMove, raycastBoxes, rayBox, hitboxes, forward } from '/shared/physics.js';

const $ = (id) => document.getElementById(id);
const TICK = 30;
const INTERP = 3.5; // 렌더 지연(틱) ≈ 117ms
const NEON = [0x38f6ff, 0xff3df2, 0xffd23f];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);
const angLerp = (a, b, t) => { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return a + d * t; };

// ════════════════ 렌더러 ════════════════
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const FOG = new THREE.Color(0x05060e);
scene.background = FOG;
scene.fog = new THREE.FogExp2(FOG, 0.0125);

const camera = new THREE.PerspectiveCamera(80, innerWidth / innerHeight, 0.03, 400);
camera.rotation.order = 'YXZ';
scene.add(camera);

scene.add(new THREE.HemisphereLight(0x6f8cff, 0x1a0f24, 1.1));
const sun = new THREE.DirectionalLight(0xc8d8ff, 1.3);
sun.position.set(20, 40, 12);
scene.add(sun);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.85, 0.55, 0.62);
composer.addPass(bloom);
composer.addPass(new OutputPass());

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});

// ════════════════ 월드 ════════════════
const clock = { t: 0 };
const floorMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, cA: { value: new THREE.Color(0x38f6ff) }, cB: { value: new THREE.Color(0xff3df2) }, fogC: { value: FOG } },
  vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
  fragmentShader: `
    uniform float uTime; uniform vec3 cA; uniform vec3 cB; uniform vec3 fogC; varying vec3 vW;
    float grid(vec2 p, float s, float w){ vec2 q = p/s; vec2 g = abs(fract(q-0.5)-0.5)/(fwidth(q)*w); return 1.0-min(min(g.x,g.y),1.0); }
    void main(){
      float d = length(vW.xz);
      float g1 = grid(vW.xz, 1.0, 1.0);
      float g2 = grid(vW.xz, 8.0, 1.6);
      float wave = 0.5 + 0.5*sin(d*0.22 - uTime*1.6);
      vec3 col = vec3(0.012,0.016,0.032);
      col += cA*g1*0.07;
      col += mix(cA, cB, wave)*g2*(0.55 + 0.6*pow(wave, 6.0));
      float f = 1.0 - exp(-pow(0.0125*length(vW - cameraPosition), 2.0));
      gl_FragColor = vec4(mix(col, fogC, f), 1.0);
    }`,
});
const floor = new THREE.Mesh(new THREE.PlaneGeometry(MAP.size * 2, MAP.size * 2), floorMat);
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

const boxMats = [0x0c1122, 0x120c22, 0x16120a].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0.35 }));
const edgeMats = NEON.map((c) => new THREE.LineBasicMaterial({ color: new THREE.Color(c).multiplyScalar(1.6) }));
for (const { b, c } of MAP.boxes) {
  if (c < 0) continue;
  const sx = b[3] - b[0], sy = b[4] - b[1], sz = b[5] - b[2];
  const geo = new THREE.BoxGeometry(sx, sy, sz);
  const m = new THREE.Mesh(geo, boxMats[c]);
  m.position.set((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
  scene.add(m);
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMats[c]);
  e.position.copy(m.position);
  scene.add(e);
  // 바닥과 맞닿는 곳에 은은한 띠
  if (b[1] <= 0.01 && sy > 1) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.02, 0.06, sz + 0.02), new THREE.MeshBasicMaterial({ color: NEON[c], transparent: true, opacity: 0.55 }));
    band.position.set(m.position.x, 0.35, m.position.z);
    scene.add(band);
  }
}

// 점프 패드
const pads = [];
for (const pd of MAP.pads) {
  const g = new THREE.Group();
  g.position.set(pd.x, 0.02, pd.z);
  const ring = new THREE.Mesh(new THREE.RingGeometry(pd.r * 0.78, pd.r, 40), new THREE.MeshBasicMaterial({ color: 0xffd23f, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(pd.r * 0.7, 40), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.25 }));
  disc.rotation.x = -Math.PI / 2;
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(pd.r * 0.8, pd.r, 5, 32, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  beam.position.y = 2.5;
  g.add(ring, disc, beam);
  scene.add(g);
  pads.push({ g, disc, beam, ring });
}

// 바깥 스카이라인 (장식)
{
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const egeo = new THREE.EdgesGeometry(geo);
  const mat = new THREE.MeshBasicMaterial({ color: 0x070912 });
  for (let i = 0; i < 90; i++) {
    const a = rnd(0, Math.PI * 2), r = rnd(52, 130);
    const w = rnd(4, 12), h = rnd(12, 70), d = rnd(4, 12);
    const m = new THREE.Mesh(geo, mat);
    m.scale.set(w, h, d);
    m.position.set(Math.cos(a) * r, h / 2 - 2, Math.sin(a) * r);
    m.rotation.y = rnd(0, Math.PI);
    scene.add(m);
    const e = new THREE.LineSegments(egeo, new THREE.LineBasicMaterial({ color: new THREE.Color(NEON[i % 3]).multiplyScalar(rnd(0.3, 0.9)) }));
    e.scale.copy(m.scale); e.position.copy(m.position); e.rotation.copy(m.rotation);
    scene.add(e);
  }
}

// 떠다니는 먼지
const dust = (() => {
  const n = 600, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pos[i * 3] = rnd(-MAP.size, MAP.size); pos[i * 3 + 1] = rnd(0, 14); pos[i * 3 + 2] = rnd(-MAP.size, MAP.size); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color: 0x9fdcff, size: 0.05, transparent: true, opacity: 0.55, depthWrite: false }));
  scene.add(p);
  return p;
})();

// ════════════════ 이펙트 ════════════════
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,240,200,.8)'); gr.addColorStop(1, 'rgba(255,200,120,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
const GLOW = glowTexture();

const tracers = [];
const tracerGeo = new THREE.BoxGeometry(1, 1, 1);
tracerGeo.translate(0, 0, 0.5);
function tracer(from, to, color) {
  const len = from.distanceTo(to);
  if (len < 0.05) return;
  const m = new THREE.Mesh(tracerGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false }));
  m.position.copy(from);
  m.lookAt(to);
  m.scale.set(0.022, 0.022, len);
  scene.add(m);
  tracers.push({ m, life: 0.09, max: 0.09 });
}

const SPARKS = 900;
const sparkPos = new Float32Array(SPARKS * 3), sparkCol = new Float32Array(SPARKS * 3);
const sparkVel = new Float32Array(SPARKS * 3), sparkLife = new Float32Array(SPARKS);
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
sparkGeo.setAttribute('color', new THREE.BufferAttribute(sparkCol, 3));
const sparkPts = new THREE.Points(sparkGeo, new THREE.PointsMaterial({ size: 0.09, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
sparkPts.frustumCulled = false;
scene.add(sparkPts);
let sparkIdx = 0;
function sparks(p, color, n = 12, speed = 4, up = 1) {
  const c = new THREE.Color(color);
  for (let i = 0; i < n; i++) {
    const k = sparkIdx = (sparkIdx + 1) % SPARKS;
    sparkPos[k * 3] = p.x; sparkPos[k * 3 + 1] = p.y; sparkPos[k * 3 + 2] = p.z;
    sparkVel[k * 3] = rnd(-1, 1) * speed; sparkVel[k * 3 + 1] = rnd(0, 1.4) * speed * up; sparkVel[k * 3 + 2] = rnd(-1, 1) * speed;
    sparkLife[k] = rnd(0.25, 0.6);
    sparkCol[k * 3] = c.r * 2; sparkCol[k * 3 + 1] = c.g * 2; sparkCol[k * 3 + 2] = c.b * 2;
  }
}
function updateSparks(dt) {
  for (let k = 0; k < SPARKS; k++) {
    if (sparkLife[k] <= 0) continue;
    sparkLife[k] -= dt;
    sparkVel[k * 3 + 1] -= 14 * dt;
    sparkPos[k * 3] += sparkVel[k * 3] * dt; sparkPos[k * 3 + 1] += sparkVel[k * 3 + 1] * dt; sparkPos[k * 3 + 2] += sparkVel[k * 3 + 2] * dt;
    if (sparkPos[k * 3 + 1] < 0.02) { sparkPos[k * 3 + 1] = 0.02; sparkVel[k * 3 + 1] *= -0.35; }
    const f = sparkLife[k] <= 0 ? 0 : 0.92;
    sparkCol[k * 3] *= f; sparkCol[k * 3 + 1] *= f; sparkCol[k * 3 + 2] *= f;
    if (sparkLife[k] <= 0) sparkPos[k * 3 + 1] = -999;
  }
  sparkGeo.attributes.position.needsUpdate = true;
  sparkGeo.attributes.color.needsUpdate = true;
}

const flashes = [];
function muzzleFlash(pos, parent, color = 0xffe0a0, scale = 0.35) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  s.scale.setScalar(scale);
  s.material.rotation = rnd(0, Math.PI);
  s.position.copy(pos);
  (parent || scene).add(s);
  const light = new THREE.PointLight(color, 6, 7, 2);
  light.position.copy(pos);
  (parent || scene).add(light);
  flashes.push({ s, light, life: 0.05 });
}

// ════════════════ 오디오 ════════════════
const Audio = {
  ctx: null, master: null, noise: null,
  init() {
    if (this.ctx) return;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain(); this.master.gain.value = 0.55;
    const comp = this.ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  },
  out(pan) {
    const p = this.ctx.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); p.connect(this.master); return p;
  },
  shot(vol = 1, pan = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, o = this.out(pan);
    const n = this.ctx.createBufferSource(); n.buffer = this.noise; n.playbackRate.value = rnd(0.9, 1.1);
    const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.6;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.9 * vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    n.connect(bp).connect(g).connect(o); n.start(t, rnd(0, 0.5)); n.stop(t + 0.15);
    const os = this.ctx.createOscillator(); os.type = 'square';
    os.frequency.setValueAtTime(220, t); os.frequency.exponentialRampToValueAtTime(45, t + 0.09);
    const g2 = this.ctx.createGain(); g2.gain.setValueAtTime(0.35 * vol, t); g2.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    os.connect(g2).connect(o); os.start(t); os.stop(t + 0.11);
  },
  tone(freq, dur, vol = 0.2, type = 'sine', slide = 1, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const os = this.ctx.createOscillator(); os.type = type;
    os.frequency.setValueAtTime(freq, t); os.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    os.connect(g).connect(this.master); os.start(t); os.stop(t + dur + 0.02);
  },
  whoosh(dur = 0.3, from = 400, to = 2400, vol = 0.4) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const n = this.ctx.createBufferSource(); n.buffer = this.noise;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f).connect(g).connect(this.master); n.start(t); n.stop(t + dur);
  },
  hit(head) { this.tone(head ? 2400 : 1700, 0.06, 0.18, 'triangle'); },
  kill() { this.tone(880, 0.12, 0.22, 'triangle'); this.tone(1320, 0.18, 0.22, 'triangle', 1, 0.08); },
  hurt() { this.tone(160, 0.18, 0.4, 'sawtooth', 0.5); },
  click() { this.tone(3200, 0.02, 0.1, 'square'); },
  reload() { this.tone(900, 0.04, 0.12, 'square', 0.6); this.tone(600, 0.05, 0.12, 'square', 0.7, 0.55); this.tone(1400, 0.05, 0.14, 'square', 0.8, 1.35); },
  spawn() { this.tone(300, 0.4, 0.18, 'sine', 4); },
};

// ════════════════ 아바타 ════════════════
function nameSprite(name, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = '700 30px Rajdhani, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = color; g.shadowBlur = 10; g.fillStyle = color; g.fillText(name, 128, 32);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
  s.scale.set(1.6, 0.4, 1);
  return s;
}

const armorMat = new THREE.MeshStandardMaterial({ color: 0x1a2032, roughness: 0.35, metalness: 0.7 });
function makeAvatar(info) {
  const color = new THREE.Color(info.color);
  const glow = new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1.8) });
  const g = new THREE.Group();
  const body = new THREE.Group(); g.add(body);
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.33, 0.7, 4, 12), armorMat); torso.position.y = 0.95; body.add(torso);
  const belt = new THREE.Mesh(new THREE.TorusGeometry(0.345, 0.03, 6, 24), glow); belt.rotation.x = Math.PI / 2; belt.position.y = 0.9; body.add(belt);
  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 0.04), glow); chest.position.set(0, 1.18, -0.33); body.add(chest);
  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.6, 0.18), armorMat); legL.position.set(-0.14, 0.3, 0); body.add(legL);
  const legR = legL.clone(); legR.position.x = 0.14; body.add(legR);
  const head = new THREE.Group(); head.position.y = 1.62; body.add(head);
  const helm = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.4, 0.44), armorMat); head.add(helm);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.1, 0.04), glow); visor.position.set(0, 0.02, -0.225); head.add(visor);
  const gun = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.11, 0.62), armorMat); gun.position.set(0.24, -0.3, -0.38); head.add(gun);
  const gunGlow = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.02, 0.5), glow); gunGlow.position.set(0.24, -0.27, -0.38); head.add(gunGlow);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0.24, -0.3, -0.72); head.add(muzzle);
  const tag = nameSprite(info.name, info.color); tag.position.y = 2.25; g.add(tag);
  scene.add(g);
  return { g, body, head, legL, legR, muzzle, tag, color: info.color, name: info.name, walk: 0, last: new THREE.Vector3() };
}

// ════════════════ 뷰모델 (1인칭 총) ════════════════
const vm = new THREE.Group();
camera.add(vm);
const vmBase = new THREE.Vector3(0.16, -0.17, -0.5);
vm.position.copy(vmBase);
const muzzleLocal = new THREE.Object3D();
{
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a3348, roughness: 0.35, metalness: 0.6, emissive: 0x0a1020 });
  const mid = new THREE.MeshStandardMaterial({ color: 0x46506e, roughness: 0.45, metalness: 0.4, emissive: 0x0c1226 });
  const neon = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x38f6ff).multiplyScalar(2) });
  const neon2 = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3df2).multiplyScalar(2) });
  const add = (geo, mat, x, y, z, rx = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.x = rx; vm.add(m); return m; };
  add(new THREE.BoxGeometry(0.07, 0.09, 0.34), dark, 0, 0, -0.05);
  add(new THREE.BoxGeometry(0.06, 0.05, 0.2), mid, 0, -0.01, -0.3);
  const barrel = add(new THREE.CylinderGeometry(0.014, 0.016, 0.16, 12), dark, 0, 0.005, -0.46, Math.PI / 2);
  barrel.rotation.x = Math.PI / 2;
  add(new THREE.BoxGeometry(0.04, 0.09, 0.05), mid, 0, -0.075, -0.06, 0.25);  // 탄창
  add(new THREE.BoxGeometry(0.035, 0.07, 0.04), dark, 0, -0.07, 0.07, -0.3);   // 손잡이
  add(new THREE.BoxGeometry(0.035, 0.035, 0.1), dark, 0, 0.065, -0.06);     // 조준경
  add(new THREE.BoxGeometry(0.004, 0.012, 0.28), neon, 0.037, 0.015, -0.12);
  add(new THREE.BoxGeometry(0.004, 0.012, 0.28), neon, -0.037, 0.015, -0.12);
  add(new THREE.BoxGeometry(0.02, 0.008, 0.02), neon2, 0, 0.085, -0.02);
  add(new THREE.BoxGeometry(0.075, 0.01, 0.12), neon2, 0, -0.035, -0.3);
  muzzleLocal.position.set(0, 0.005, -0.56);
  vm.add(muzzleLocal);
}

// ════════════════ 게임 상태 ════════════════
const me = {
  id: 0, p: [0, 0, 0], v: [0, 0, 0], ground: false, dashT: 0,
  yaw: 0, pitch: 0, alive: false, hp: 100,
  ammo: WEAPON.mag, reloadEnd: 0, lastShot: 0, dashReady: 0, bloomS: 0,
  kick: { p: 0, y: 0, z: 0 }, killer: null, respawnAt: 0, streak: 0,
};
const roster = new Map();
const avatars = new Map();
const snaps = [];
let clockOff = null;
let joined = false, locked = false;
let ping = 0;
const keys = new Set();
let mouseDown = false, zoom = false;
let sens = parseFloat(localStorage.getItem('ny.sens') || '1');

// ════════════════ 네트워크 ════════════════
let ws;
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = () => { $('status').textContent = '서버 연결됨 · 준비 완료'; $('status').className = 'status ok'; $('play').disabled = false; };
  ws.onclose = () => {
    $('status').textContent = '서버 연결 끊김 — 새로고침 하세요'; $('status').className = 'status err'; $('play').disabled = true;
    joined = false; document.exitPointerLock?.(); $('menu').classList.remove('hidden'); $('hud').classList.add('hidden'); $('pause').classList.add('hidden');
  };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
}
const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

function onMessage(m) {
  switch (m.t) {
    case 'welcome':
      me.id = m.id;
      clockOff = m.k - performance.now() * TICK / 1000;
      break;
    case 'spawn':
      me.p = [...m.p]; me.v = [0, 0, 0]; me.yaw = m.yaw; me.pitch = 0;
      me.alive = true; me.hp = 100; me.ammo = WEAPON.mag; me.reloadEnd = 0; me.streak = 0;
      $('death').classList.add('hidden');
      $('vignette').style.opacity = '0';
      Audio.spawn();
      break;
    case 'correct':
      me.p = [...m.p]; me.v = [0, 0, 0];
      break;
    case 'snap': {
      const est = performance.now() * TICK / 1000;
      const target = m.k - est;
      if (clockOff == null || Math.abs(target - clockOff) > 8) clockOff = target;
      else clockOff += (target - clockOff) * 0.05;
      const map = new Map();
      for (const a of m.pl) {
        map.set(a[0], a);
        if (a[0] === me.id) me.hp = a[6];
      }
      snaps.push({ k: m.k, map });
      while (snaps.length > 60) snaps.shift();
      break;
    }
    case 'roster':
      roster.clear();
      for (const r of m.list) roster.set(r.id, r);
      for (const [id, av] of avatars) {
        const r = roster.get(id);
        if (!r || r.color !== av.color || r.name !== av.name) { scene.remove(av.g); avatars.delete(id); }
      }
      refreshBoards();
      break;
    case 'shot': {
      const av = avatars.get(m.id);
      const from = av ? av.muzzle.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(...m.o);
      const to = new THREE.Vector3(...m.e);
      const col = roster.get(m.id)?.color || '#ffffff';
      tracer(from, to, new THREE.Color(col).multiplyScalar(2));
      muzzleFlash(from, null, new THREE.Color(col), 0.5);
      sparks(to, m.h ? 0xff4f6d : col, m.h ? 10 : 6, 3);
      const camPos = camera.getWorldPosition(new THREE.Vector3());
      const d = from.distanceTo(camPos);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      const pan = from.clone().sub(camPos).normalize().dot(right);
      Audio.shot(0.7 / (1 + d * 0.09), pan * 0.8);
      break;
    }
    case 'hit':
      showHitmarker(m.head, m.kill);
      if (m.kill) Audio.kill(); else Audio.hit(m.head);
      break;
    case 'hurt': {
      me.hp = m.hp;
      Audio.hurt();
      const vg = $('vignette'); vg.style.transition = 'none'; vg.style.opacity = '1';
      requestAnimationFrame(() => { vg.style.transition = 'opacity .7s'; vg.style.opacity = me.hp < 35 ? '0.45' : '0'; });
      const dx = m.from[0] - me.p[0], dz = m.from[2] - me.p[2];
      const rel = Math.atan2(-dx, -dz) - me.yaw;
      const arc = document.createElement('div'); arc.className = 'dmgarc'; arc.style.transform = `rotate(${-rel}rad)`;
      $('dmgdir').appendChild(arc); setTimeout(() => arc.remove(), 1100);
      me.kick.p += 0.02; me.kick.y += rnd(-0.02, 0.02);
      break;
    }
    case 'kill': {
      const killer = roster.get(m.killer), victim = roster.get(m.victim);
      addFeed(killer, victim, m.head);
      sparks(new THREE.Vector3(m.p[0], m.p[1] + 1, m.p[2]), victim?.color || '#fff', 60, 6);
      sparks(new THREE.Vector3(m.p[0], m.p[1] + 1.6, m.p[2]), 0xffffff, 20, 3);
      if (m.victim === me.id) {
        me.alive = false; me.killer = m.killer; me.respawnAt = performance.now() + 3000;
        $('killer').textContent = m.killer === me.id ? '자기 자신' : killer?.name || '???';
        $('killer').style.color = killer?.color || '#fff';
        $('death').classList.remove('hidden');
        keys.clear(); mouseDown = false;
      } else if (m.killer === me.id) {
        announce(m.streak, victim?.name, m.head);
      }
      break;
    }
    case 'feed':
      addFeed(null, null, false, m.text);
      break;
    case 'p':
      ping = performance.now() - m.c;
      $('ping').textContent = `${Math.round(ping)} ms`;
      break;
  }
}

// ════════════════ UI ════════════════
const STREAK = { 2: 'DOUBLE KILL', 3: 'TRIPLE KILL', 4: 'QUAD KILL', 5: 'RAMPAGE', 7: 'UNSTOPPABLE', 10: 'GODLIKE' };
function announce(streak, victim, head) {
  const el = $('announce');
  const title = STREAK[streak] || (head ? 'HEADSHOT' : 'ELIMINATED');
  el.innerHTML = `${title}<small>${head && STREAK[streak] ? 'HEADSHOT · ' : ''}${esc(victim || '')}</small>`;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  if (STREAK[streak]) Audio.tone(520, 0.5, 0.18, 'sawtooth', 2, 0.15);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function addFeed(killer, victim, head, text) {
  const el = document.createElement('div');
  if (text) { el.className = 'fe sys'; el.textContent = text; }
  else {
    el.className = 'fe' + (killer?.id === me.id || victim?.id === me.id ? ' me' : '');
    el.innerHTML = `<span style="color:${killer?.color}">${esc(killer?.name || '?')}</span><span class="w">${head ? '<b class="hs">◎</b>' : '━╾'}</span><span style="color:${victim?.color}">${esc(victim?.name || '?')}</span>`;
  }
  const feed = $('feed');
  feed.prepend(el);
  while (feed.children.length > 6) feed.lastChild.remove();
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 600); }, 5000);
}
function showHitmarker(head, kill) {
  const el = $('hitmarker');
  el.className = ''; void el.offsetWidth;
  el.className = 'show' + (kill ? ' kill' : head ? ' head' : '');
}
function refreshBoards() {
  const list = [...roster.values()].sort((a, b) => b.k - a.k || a.d - b.d);
  $('boardrows').innerHTML = list.map((r) => `<tr class="${r.id === me.id ? 'me' : ''}"><td><i class="sw" style="color:${r.color};background:${r.color}"></i></td><td>${esc(r.name)}${r.bot ? ' <small style="color:#7f8ba3">BOT</small>' : ''}</td><td>${r.k}</td><td>${r.d}</td><td>${(r.k / Math.max(1, r.d)).toFixed(2)}</td><td>${r.bot ? '—' : r.ping}</td></tr>`).join('');
  $('leader').innerHTML = list.slice(0, 5).map((r) => `<div class="lb ${r.id === me.id ? 'me' : ''}" style="border-color:${r.color}">${r.k}<small>${esc(r.name)}</small></div>`).join('');
}

// ════════════════ 입력 ════════════════
$('name').value = localStorage.getItem('ny.name') || '';
$('sens').value = sens; $('sensv').textContent = sens.toFixed(2);
$('sens').addEventListener('input', (e) => { sens = parseFloat(e.target.value); $('sensv').textContent = sens.toFixed(2); localStorage.setItem('ny.sens', sens); });
$('play').disabled = true;
$('play').addEventListener('click', () => {
  Audio.init(); Audio.ctx.resume();
  if (!joined) {
    const name = $('name').value.trim() || `RUNNER-${Math.floor(Math.random() * 900 + 100)}`;
    localStorage.setItem('ny.name', name);
    send({ t: 'join', name });
    joined = true;
  }
  lock();
});
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('play').click(); });
$('resume').addEventListener('click', lock);
$('pause').addEventListener('click', (e) => { if (e.target === $('pause')) lock(); });
function lock() {
  const r = canvas.requestPointerLock?.({ unadjustedMovement: true });
  if (r && r.catch) r.catch(() => canvas.requestPointerLock());
}
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  $('menu').classList.add('hidden');
  $('hud').classList.toggle('hidden', !joined);
  $('pause').classList.toggle('hidden', locked || !joined);
  if (!locked) { keys.clear(); mouseDown = false; zoom = false; }
});
document.addEventListener('mousemove', (e) => {
  if (!locked || !me.alive) return;
  const z = camera.fov / 80;
  const k = 0.0022 * sens * z;
  me.yaw -= e.movementX * k;
  me.pitch = clamp(me.pitch - e.movementY * k, -1.55, 1.55);
  swayX += e.movementX * 0.00025; swayY += e.movementY * 0.00025;
});
document.addEventListener('mousedown', (e) => {
  if (!locked) return;
  if (e.button === 0) mouseDown = true;
  if (e.button === 2) zoom = true;
});
document.addEventListener('mouseup', (e) => { if (e.button === 0) mouseDown = false; if (e.button === 2) zoom = false; });
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if (e.code === 'Tab') { e.preventDefault(); if (joined) $('board').classList.remove('hidden'); }
  if (!locked) return;
  keys.add(e.code);
  if (e.code === 'KeyR') startReload();
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') dash();
});
document.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'Tab') $('board').classList.add('hidden');
});
let swayX = 0, swayY = 0;

function wishDir() {
  let f = 0, s = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
  const sy = Math.sin(me.yaw), cy = Math.cos(me.yaw);
  let wx = -sy * f + cy * s, wz = -cy * f - sy * s;
  const L = Math.hypot(wx, wz);
  if (L > 0) { wx /= L; wz /= L; }
  return { wx, wz, moving: L > 0 };
}

function startReload() {
  if (!me.alive || me.reloadEnd || me.ammo >= WEAPON.mag) return;
  me.reloadEnd = performance.now() + WEAPON.reload * 1000;
  Audio.reload();
}

function dash() {
  const t = performance.now();
  if (!me.alive || t < me.dashReady) return;
  let { wx, wz, moving } = wishDir();
  if (!moving) { wx = -Math.sin(me.yaw); wz = -Math.cos(me.yaw); }
  me.v[0] = wx * PLAYER.dash; me.v[2] = wz * PLAYER.dash; me.v[1] = Math.max(me.v[1], 2.2);
  me.dashT = 0.17;
  me.dashReady = t + PLAYER.dashCooldown * 1000;
  fovKick = 12;
  Audio.whoosh(0.28, 300, 2600, 0.35);
}
let fovKick = 0;

// ════════════════ 보간 ════════════════
function renderTick() { return performance.now() * TICK / 1000 + (clockOff || 0) - INTERP; }

function interpolated() {
  const out = new Map();
  if (!snaps.length) return out;
  const rt = renderTick();
  let a = snaps[0], b = snaps[0];
  for (let i = snaps.length - 1; i >= 0; i--) {
    if (snaps[i].k <= rt) { a = snaps[i]; b = snaps[i + 1] || snaps[i]; break; }
  }
  const f = b.k === a.k ? 0 : clamp((rt - a.k) / (b.k - a.k), 0, 1);
  for (const [id, sb] of b.map) {
    const sa = a.map.get(id) || sb;
    out.set(id, {
      p: [sa[1] + (sb[1] - sa[1]) * f, sa[2] + (sb[2] - sa[2]) * f, sa[3] + (sb[3] - sa[3]) * f],
      yaw: angLerp(sa[4], sb[4], f), pitch: sa[5] + (sb[5] - sa[5]) * f,
      alive: sa[7] && sb[7], hp: sb[6],
    });
  }
  return out;
}

// ════════════════ 사격 ════════════════
const _v = new THREE.Vector3();
function tryFire(t, view) {
  if (!mouseDown || !me.alive || me.reloadEnd) return;
  if (t - me.lastShot < WEAPON.interval * 1000) return;
  if (me.ammo <= 0) { Audio.click(); me.lastShot = t; startReload(); return; }
  me.lastShot = t;
  me.ammo--;

  const speed = Math.hypot(me.v[0], me.v[2]) / PLAYER.speed;
  const spread = (zoom ? 0.001 : 0.005) + speed * (zoom ? 0.01 : 0.022) + (me.ground ? 0 : 0.035) + me.bloomS;
  me.bloomS = Math.min(0.03, me.bloomS + (zoom ? 0.002 : 0.0045));

  const dir = forward(me.yaw + me.kick.y, me.pitch + me.kick.p);
  const fw = new THREE.Vector3(...dir);
  const right = new THREE.Vector3().crossVectors(fw, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, fw).normalize();
  const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * spread;
  fw.addScaledVector(right, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
  const o = [me.p[0], me.p[1] + PLAYER.eye, me.p[2]];
  const d = [fw.x, fw.y, fw.z];
  send({ t: 'f', o, d, k: renderTick() });

  // 로컬 연출용 예측 판정
  let best = raycastBoxes(o, d, WEAPON.range, BOXES), hitP = null;
  for (const [id, s] of view) {
    if (id === me.id || !s.alive) continue;
    const hb = hitboxes(s.p);
    const th = Math.min(rayBox(o, d, hb.head, best), rayBox(o, d, hb.body, best));
    if (th < best) { best = th; hitP = roster.get(id)?.color; }
  }
  const end = new THREE.Vector3(o[0] + d[0] * best, o[1] + d[1] * best, o[2] + d[2] * best);
  const from = muzzleLocal.getWorldPosition(_v.clone());
  tracer(from, end, new THREE.Color(0x9ffcff).multiplyScalar(2));
  muzzleFlash(muzzleLocal.position.clone(), vm, 0xbff8ff, 0.32);
  if (best < WEAPON.range) sparks(end, hitP || 0x9ffcff, hitP ? 14 : 8, hitP ? 4 : 3);
  Audio.shot(0.8, 0);

  me.kick.p += zoom ? 0.008 : 0.016;
  me.kick.y += rnd(-0.006, 0.006);
  me.kick.z = 0.06;
  me.pitch = clamp(me.pitch + (zoom ? 0.002 : 0.004), -1.55, 1.55);
}

// ════════════════ 메인 루프 ════════════════
let last = performance.now(), lastSend = 0, lastPing = 0, fpsAcc = 0, fpsN = 0, bobT = 0;
const hud = { hp: -1, ammo: -1 };

function frame() {
  requestAnimationFrame(frame);
  const t = performance.now();
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  clock.t += dt;
  floorMat.uniforms.uTime.value = clock.t;

  // 내 이동
  const view = interpolated();
  if (me.alive && joined) {
    const w = locked ? wishDir() : { wx: 0, wz: 0 };
    const padded = stepMove(me, { wx: w.wx, wz: w.wz, jump: locked && keys.has('Space') }, dt, BOXES, MAP.pads);
    if (padded) { Audio.whoosh(0.5, 200, 1800, 0.4); fovKick = 10; }
    if (me.reloadEnd && t >= me.reloadEnd) { me.reloadEnd = 0; me.ammo = WEAPON.mag; }
    tryFire(t, view);
    if (t - lastSend > 33) {
      lastSend = t;
      send({ t: 's', p: me.p.map((x) => Math.round(x * 1000) / 1000), y: me.yaw, x: me.pitch });
    }
  }
  if (joined && t - lastPing > 2000) { lastPing = t; send({ t: 'p', c: t, ping }); }

  // 반동 회복
  const rec = Math.exp(-dt * 9);
  me.kick.p *= rec; me.kick.y *= rec; me.kick.z *= Math.exp(-dt * 18);
  me.bloomS *= Math.exp(-dt * 5);
  fovKick *= Math.exp(-dt * 6);

  // 카메라
  if (!joined) me.yaw += dt * 0.06;
  if (me.alive || !joined) {
    camera.position.set(me.p[0], me.p[1] + PLAYER.eye, me.p[2]);
    camera.rotation.set(me.pitch + me.kick.p, me.yaw + me.kick.y, 0);
    vm.visible = true;
  } else {
    // 사망 시: 위로 떠오르며 킬러를 바라봄
    const target = new THREE.Vector3(me.p[0], me.p[1] + 4.5, me.p[2]);
    camera.position.lerp(target, 1 - Math.exp(-dt * 2.5));
    const kv = view.get(me.killer);
    if (kv && me.killer !== me.id) {
      const look = new THREE.Vector3(kv.p[0], kv.p[1] + 1.2, kv.p[2]);
      const m = new THREE.Matrix4().lookAt(camera.position, look, new THREE.Vector3(0, 1, 0));
      camera.quaternion.slerp(new THREE.Quaternion().setFromRotationMatrix(m), 1 - Math.exp(-dt * 4));
    }
    vm.visible = false;
    $('respawn').textContent = Math.max(0, Math.ceil((me.respawnAt - t) / 1000));
  }
  const targetFov = (zoom && me.alive ? 50 : 80) + fovKick;
  camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-dt * 14));
  camera.updateProjectionMatrix();

  // 뷰모델 애니메이션
  const sp = Math.hypot(me.v[0], me.v[2]) / PLAYER.speed;
  if (me.ground) bobT += dt * (6 + sp * 6) * Math.min(1, sp);
  swayX *= Math.exp(-dt * 10); swayY *= Math.exp(-dt * 10);
  const bob = me.ground ? sp : 0;
  const ads = zoom ? 1 : 0;
  vm.position.set(
    THREE.MathUtils.lerp(vmBase.x, 0, ads * 0.85) + Math.sin(bobT) * 0.012 * bob - swayX * 2,
    THREE.MathUtils.lerp(vmBase.y, -0.13, ads * 0.85) - Math.abs(Math.cos(bobT)) * 0.01 * bob + swayY * 2 + (me.ground ? 0 : 0.015),
    vmBase.z + me.kick.z + (zoom ? 0.04 : 0),
  );
  let reloadRot = 0;
  if (me.reloadEnd) {
    const k = 1 - (me.reloadEnd - t) / (WEAPON.reload * 1000);
    reloadRot = Math.sin(clamp(k, 0, 1) * Math.PI);
  }
  vm.rotation.set(me.kick.z * 1.5 - reloadRot * 0.6, -swayX * 4, reloadRot * 0.5);

  // 다른 플레이어
  const seen = new Set();
  for (const [id, s] of view) {
    if (id === me.id) continue;
    const info = roster.get(id);
    if (!info) continue;
    seen.add(id);
    let av = avatars.get(id);
    if (!av) { av = makeAvatar(info); avatars.set(id, av); av.g.position.set(...s.p); }
    av.g.visible = !!s.alive;
    if (!s.alive) continue;
    av.g.position.set(s.p[0], s.p[1], s.p[2]);
    av.g.rotation.y = s.yaw;
    av.head.rotation.x = s.pitch;
    const moved = av.g.position.distanceTo(av.last) / Math.max(dt, 1e-3);
    av.last.copy(av.g.position);
    const k = clamp(moved / PLAYER.speed, 0, 1.5);
    av.walk += dt * 11 * k;
    av.legL.rotation.x = Math.sin(av.walk) * 0.6 * k;
    av.legR.rotation.x = -Math.sin(av.walk) * 0.6 * k;
    av.body.position.y = Math.abs(Math.sin(av.walk)) * 0.04 * k;
  }
  for (const [id, av] of avatars) if (!seen.has(id)) av.g.visible = false;

  // 이펙트
  for (let i = tracers.length - 1; i >= 0; i--) {
    const tr = tracers[i]; tr.life -= dt;
    tr.m.material.opacity = Math.max(0, tr.life / tr.max);
    if (tr.life <= 0) { scene.remove(tr.m); tr.m.material.dispose(); tracers.splice(i, 1); }
  }
  for (let i = flashes.length - 1; i >= 0; i--) {
    const f = flashes[i]; f.life -= dt;
    if (f.life <= 0) { f.s.parent?.remove(f.s); f.light.parent?.remove(f.light); f.s.material.dispose(); flashes.splice(i, 1); }
  }
  updateSparks(dt);
  for (const pd of pads) {
    pd.disc.material.opacity = 0.18 + 0.12 * Math.sin(clock.t * 4);
    pd.beam.material.opacity = 0.06 + 0.04 * Math.sin(clock.t * 3 + 1);
    pd.ring.rotation.z += dt;
  }
  dust.rotation.y += dt * 0.01;

  updateHUD(t, view, sp);
  composer.render();

  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { $('fps').textContent = `${Math.round(fpsN / fpsAcc)} fps`; fpsAcc = 0; fpsN = 0; }
}

function updateHUD(t, view, sp) {
  if (!joined) return;
  const hp = Math.max(0, Math.round(me.hp));
  if (hp !== hud.hp) {
    hud.hp = hp;
    $('hp').textContent = hp;
    $('hpbar').style.width = hp + '%';
    $('hpbar').classList.toggle('low', hp < 35);
    if (hp >= 35) $('vignette').style.opacity = '0';
  }
  if (me.ammo !== hud.ammo) {
    hud.ammo = me.ammo;
    $('mag').textContent = me.ammo;
    $('mag').classList.toggle('low', me.ammo <= 6);
  }
  const rb = $('reloadbar');
  if (me.reloadEnd) {
    rb.style.opacity = 1;
    rb.firstElementChild.style.width = (100 * (1 - (me.reloadEnd - t) / (WEAPON.reload * 1000))) + '%';
  } else rb.style.opacity = 0;
  $('dashbar').style.width = (100 * clamp(1 - (me.dashReady - t) / (PLAYER.dashCooldown * 1000), 0, 1)) + '%';
  const spread = (zoom ? 0.001 : 0.005) + sp * (zoom ? 0.01 : 0.022) + (me.ground ? 0 : 0.035) + me.bloomS;
  $('crosshair').style.setProperty('--g', `${(3 + spread * 420).toFixed(1)}px`);
}

$('wname').textContent = WEAPON.name;
$('mapname').textContent = MAP.name;
me.p = [MAP.spawns[0].x * 0.4, 6, MAP.spawns[0].z * 0.4];
me.yaw = MAP.spawns[0].yaw; me.pitch = -0.25;
connect();
frame();
