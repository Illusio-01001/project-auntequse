// NEON YARD — 멀티플레이 FPS 서버 (권위 서버 판정 + 래그 보상 + 봇)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { MAP, BOXES } from './shared/map.js';
import { PLAYER, WEAPON, stepMove, raycastBoxes, rayBox, hitboxes, collides } from './shared/physics.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const BOT_FILL = Number(process.env.BOTS ?? 5);   // 사람이 적으면 봇으로 이 인원까지 채움
const TICK = 30;
const DT = 1 / TICK;
const RESPAWN_MS = 3000;
const HISTORY = TICK; // 1초치 위치 기록 (래그 보상)

// ───────────── 정적 파일 ─────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  let base = path.join(ROOT, 'public');
  let rel = url === '/' ? '/index.html' : url;
  if (rel.startsWith('/shared/')) { base = path.join(ROOT, 'shared'); rel = rel.slice('/shared'.length); }
  else if (rel.startsWith('/vendor/three/')) { base = path.join(ROOT, 'node_modules', 'three'); rel = rel.slice('/vendor/three'.length); }
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

// ───────────── 상태 ─────────────
const players = new Map();
let nextId = 1;
let tick = 0;
const history = []; // [{k, pos: Map<id,[x,y,z]>}]

const COLORS = ['#38f6ff', '#ff3df2', '#ffd23f', '#7dff6b', '#ff7a3d', '#9b7bff', '#ff4f6d', '#3dffb8', '#5aa9ff', '#ffa3f5'];
const BOT_NAMES = ['VEX', 'NYX', 'ORBIT', 'KAIRO', 'ZENITH', 'RIFT', 'HALCYON', 'MOTH', 'ECHO', 'GLINT'];

const now = () => performance.now();
const r2 = (n) => Math.round(n * 100) / 100;

function pickColor() {
  const used = new Set([...players.values()].map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)];
}

function createPlayer(name, ws) {
  const p = {
    id: nextId++, name, ws, bot: !ws, color: pickColor(),
    p: [0, 0, 0], v: [0, 0, 0], ground: false, dashT: 0,
    yaw: 0, pitch: 0, hp: 100, alive: false, respawnAt: 0,
    k: 0, d: 0, streak: 0, lastShot: 0, lastDamage: 0, lastState: now(), ping: 0,
    ai: null,
  };
  players.set(p.id, p);
  return p;
}

function spawn(pl) {
  const enemies = [...players.values()].filter((o) => o !== pl && o.alive);
  let best = MAP.spawns[0], bestScore = -1;
  for (const s of MAP.spawns) {
    let minD = 999;
    for (const e of enemies) minD = Math.min(minD, Math.hypot(e.p[0] - s.x, e.p[2] - s.z));
    const score = minD + Math.random() * 6;
    if (score > bestScore) { bestScore = score; best = s; }
  }
  pl.p = [best.x, 0.01, best.z];
  pl.v = [0, 0, 0];
  pl.yaw = best.yaw; pl.pitch = 0;
  pl.hp = 100; pl.alive = true; pl.streak = 0;
  pl.lastState = now();
  send(pl, { t: 'spawn', p: pl.p, yaw: pl.yaw });
}

function send(pl, msg) {
  if (pl.ws && pl.ws.readyState === 1) pl.ws.send(JSON.stringify(msg));
}
function broadcast(msg, except) {
  const s = JSON.stringify(msg);
  for (const pl of players.values()) if (pl !== except && pl.ws && pl.ws.readyState === 1) pl.ws.send(s);
}

function roster() {
  broadcast({ t: 'roster', list: [...players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, bot: p.bot, k: p.k, d: p.d, ping: p.ping })) });
}

// ───────────── 사격 판정 ─────────────
function positionsAt(renderTick) {
  if (renderTick == null || !history.length) return null;
  const rt = Math.max(tick - HISTORY + 1, Math.min(tick, renderTick));
  let a = null, b = null;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].k <= rt) { a = history[i]; b = history[i + 1] || history[i]; break; }
  }
  if (!a) return null;
  const f = b.k === a.k ? 0 : (rt - a.k) / (b.k - a.k);
  const out = new Map();
  for (const [id, pa] of a.pos) {
    const pb = b.pos.get(id) || pa;
    out.set(id, [pa[0] + (pb[0] - pa[0]) * f, pa[1] + (pb[1] - pa[1]) * f, pa[2] + (pb[2] - pa[2]) * f]);
  }
  return out;
}

function fire(shooter, o, d, renderTick) {
  shooter.lastShot = now();
  const wallT = raycastBoxes(o, d, WEAPON.range, BOXES);
  const rewound = positionsAt(renderTick);
  let best = wallT, target = null, head = false;
  for (const t of players.values()) {
    if (t === shooter || !t.alive) continue;
    const pos = (rewound && rewound.get(t.id)) || t.p;
    const hb = hitboxes(pos);
    const th = rayBox(o, d, hb.head, best);
    if (th < best) { best = th; target = t; head = true; }
    const tb = rayBox(o, d, hb.body, best);
    if (tb < best) { best = tb; target = t; head = false; }
  }
  const end = [o[0] + d[0] * best, o[1] + d[1] * best, o[2] + d[2] * best];
  broadcast({ t: 'shot', id: shooter.id, o: o.map(r2), e: end.map(r2), h: target ? 1 : 0 }, shooter);
  if (target) damage(target, head ? WEAPON.head : WEAPON.body, shooter, head);
}

function damage(target, amount, attacker, head) {
  target.hp -= amount;
  target.lastDamage = now();
  const killed = target.hp <= 0;
  send(target, { t: 'hurt', from: attacker.p.map(r2), dmg: amount, hp: Math.max(0, target.hp) });
  send(attacker, { t: 'hit', head, kill: killed, id: target.id });
  if (killed) {
    target.hp = 0; target.alive = false; target.respawnAt = now() + RESPAWN_MS;
    target.d++; target.streak = 0;
    attacker.k++; attacker.streak++;
    broadcast({ t: 'kill', killer: attacker.id, victim: target.id, head, streak: attacker.streak, p: target.p.map(r2) });
    roster();
  }
}

// ───────────── 봇 AI ─────────────
function hasLOS(a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  return raycastBoxes(a, d.map((x) => x / len), len, BOXES) >= len - 0.05;
}
const rnd = (a, b) => a + Math.random() * (b - a);
function angDiff(a, b) { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }

function updateBot(b, t) {
  const ai = b.ai || (b.ai = { target: null, react: 0, nextShot: 0, wp: null, strafe: 1, strafeAt: 0, stuck: 0, burst: 0, skill: rnd(0.75, 1.15) });
  const eye = [b.p[0], b.p[1] + PLAYER.eye, b.p[2]];

  // 표적 찾기
  let target = null, td = 1e9;
  for (const o of players.values()) {
    if (o === b || !o.alive) continue;
    const dist = Math.hypot(o.p[0] - b.p[0], o.p[2] - b.p[2]);
    if (dist > 48 || dist >= td) continue;
    if (hasLOS(eye, [o.p[0], o.p[1] + 1.3, o.p[2]])) { target = o; td = dist; }
  }
  if (target !== ai.target) { ai.target = target; ai.react = t + rnd(380, 750) / ai.skill; }

  let wx = 0, wz = 0, jump = false;
  if (target) {
    const dx = target.p[0] - b.p[0], dz = target.p[2] - b.p[2];
    const dy = (target.p[1] + 1.25) - eye[1];
    const wantYaw = Math.atan2(-dx, -dz);
    const wantPitch = Math.atan2(dy, td);
    b.yaw += angDiff(b.yaw, wantYaw) * Math.min(1, 7 * DT * ai.skill);
    b.pitch += (wantPitch - b.pitch) * Math.min(1, 7 * DT);
    if (t > ai.strafeAt) { ai.strafe = Math.random() < 0.5 ? -1 : 1; ai.strafeAt = t + rnd(500, 1400); }
    const fx = -Math.sin(b.yaw), fz = -Math.cos(b.yaw);
    const fwd = td > 20 ? 1 : td < 8 ? -0.6 : 0;
    wx = fx * fwd + fz * ai.strafe * 0.9;
    wz = fz * fwd - fx * ai.strafe * 0.9;
    if (Math.random() < 0.006) jump = true;

    const aimErr = Math.abs(angDiff(b.yaw, wantYaw));
    if (t > ai.react && t > ai.nextShot && aimErr < 0.12) {
      const spread = (0.03 + td * 0.0011 + Math.hypot(target.v[0], target.v[2]) * 0.0035) / ai.skill;
      const aimY = Math.random() < 0.18 ? 1.66 : 1.1;
      const to = [target.p[0], target.p[1] + aimY, target.p[2]];
      let d = [to[0] - eye[0] + rnd(-1, 1) * spread * td, to[1] - eye[1] + rnd(-1, 1) * spread * td, to[2] - eye[2] + rnd(-1, 1) * spread * td];
      const L = Math.hypot(...d); d = d.map((x) => x / L);
      fire(b, eye, d, null);
      ai.burst++;
      if (ai.burst >= 3 + Math.floor(Math.random() * 4)) { ai.burst = 0; ai.nextShot = t + rnd(380, 800); }
      else ai.nextShot = t + WEAPON.interval * 1000 + rnd(20, 90);
    }
  } else {
    if (!ai.wp || Math.hypot(ai.wp[0] - b.p[0], ai.wp[1] - b.p[2]) < 1.5 || ai.stuck > 1.2) {
      ai.wp = MAP.nav[Math.floor(Math.random() * MAP.nav.length)];
      ai.stuck = 0;
    }
    const dx = ai.wp[0] - b.p[0], dz = ai.wp[1] - b.p[2];
    const L = Math.hypot(dx, dz) || 1;
    wx = dx / L; wz = dz / L;
    b.yaw += angDiff(b.yaw, Math.atan2(-dx, -dz)) * Math.min(1, 5 * DT);
    b.pitch *= 0.9;
  }
  const L = Math.hypot(wx, wz);
  if (L > 1) { wx /= L; wz /= L; }

  const before = [b.p[0], b.p[2]];
  stepMove(b, { wx, wz, jump }, DT, BOXES, MAP.pads);
  const moved = Math.hypot(b.p[0] - before[0], b.p[2] - before[1]);
  if (L > 0.3 && moved < PLAYER.speed * DT * 0.25) {
    ai.stuck += DT;
    if (b.ground && ai.stuck > 0.25) stepMove(b, { wx, wz, jump: true }, 0, BOXES, MAP.pads);
    if (target) ai.strafe *= -1;
  } else ai.stuck = Math.max(0, ai.stuck - DT);
}

function balanceBots() {
  const humans = [...players.values()].filter((p) => !p.bot).length;
  const bots = [...players.values()].filter((p) => p.bot);
  const want = humans === 0 ? 0 : Math.max(0, BOT_FILL - humans);
  while (bots.length < want) {
    const used = new Set(bots.map((b) => b.name));
    const name = BOT_NAMES.find((n) => !used.has('◆' + n)) || 'BOT';
    const b = createPlayer('◆' + name, null);
    spawn(b);
    bots.push(b);
    broadcast({ t: 'feed', text: `${b.name} 입장` });
  }
  while (bots.length > want) {
    const b = bots.pop();
    players.delete(b.id);
  }
  roster();
}

// ───────────── 루프 ─────────────
setInterval(() => {
  tick++;
  const t = now();
  for (const pl of players.values()) {
    if (!pl.alive) {
      if (pl.respawnAt && t >= pl.respawnAt) spawn(pl);
      continue;
    }
    if (pl.bot) updateBot(pl, t);
    if (t - pl.lastDamage > 4500 && pl.hp < 100) pl.hp = Math.min(100, pl.hp + 25 * DT);
    if (pl.p[1] < -20) damage(pl, 999, pl, false);
  }

  const pos = new Map();
  for (const pl of players.values()) if (pl.alive) pos.set(pl.id, [...pl.p]);
  history.push({ k: tick, pos });
  while (history.length > HISTORY) history.shift();

  const snap = [];
  for (const pl of players.values()) {
    snap.push([pl.id, r2(pl.p[0]), r2(pl.p[1]), r2(pl.p[2]), r2(pl.yaw), r2(pl.pitch), Math.ceil(pl.hp), pl.alive ? 1 : 0]);
  }
  broadcast({ t: 'snap', k: tick, pl: snap });
  if (tick % (TICK * 2) === 0) roster();
}, 1000 / TICK);

// ───────────── 네트워크 ─────────────
const wss = new WebSocketServer({ server, maxPayload: 4096 });

wss.on('connection', (ws) => {
  let me = null;
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    if (m.t === 'join' && !me) {
      const name = String(m.name || '').replace(/[^\p{L}\p{N}_\- ]/gu, '').trim().slice(0, 14) || 'PLAYER';
      me = createPlayer(name, ws);
      send(me, { t: 'welcome', id: me.id, tick: TICK, k: tick });
      spawn(me);
      broadcast({ t: 'feed', text: `${me.name} 입장` });
      balanceBots();
      return;
    }
    if (!me) return;

    switch (m.t) {
      case 's': { // 클라이언트 상태 (예측 이동 결과)
        const t = now();
        if (typeof m.y === 'number') me.yaw = m.y;
        if (typeof m.x === 'number') me.pitch = Math.max(-1.6, Math.min(1.6, m.x));
        if (!me.alive || !Array.isArray(m.p) || m.p.length !== 3 || !m.p.every(Number.isFinite)) break;
        const dt = Math.min(0.5, (t - me.lastState) / 1000);
        me.lastState = t;
        const dist = Math.hypot(m.p[0] - me.p[0], m.p[1] - me.p[1], m.p[2] - me.p[2]);
        const lim = MAP.size + 0.5;
        const bad = dist > 26 * Math.max(dt, 0.05) + 0.6 || Math.abs(m.p[0]) > lim || Math.abs(m.p[2]) > lim || m.p[1] < -25 || m.p[1] > 40
          || collides(m.p[0], m.p[1] + 0.05, m.p[2], BOXES);
        if (bad) { send(me, { t: 'correct', p: me.p.map(r2) }); break; }
        me.v = [(m.p[0] - me.p[0]) / Math.max(dt, 0.016), 0, (m.p[2] - me.p[2]) / Math.max(dt, 0.016)];
        me.p = m.p;
        break;
      }
      case 'f': { // 발사
        if (!me.alive) break;
        if (now() - me.lastShot < WEAPON.interval * 1000 * 0.85) break;
        const { o, d } = m;
        if (!Array.isArray(o) || !Array.isArray(d) || o.length !== 3 || d.length !== 3 || ![...o, ...d].every(Number.isFinite)) break;
        const eye = [me.p[0], me.p[1] + PLAYER.eye, me.p[2]];
        if (Math.hypot(o[0] - eye[0], o[1] - eye[1], o[2] - eye[2]) > 1.6) break;
        const L = Math.hypot(...d); if (L < 0.5) break;
        fire(me, o, d.map((x) => x / L), typeof m.k === 'number' ? m.k : null);
        break;
      }
      case 'p':
        send(me, { t: 'p', c: m.c });
        if (typeof m.ping === 'number') me.ping = Math.round(Math.min(999, m.ping));
        break;
    }
  });
  ws.on('close', () => {
    if (!me) return;
    players.delete(me.id);
    broadcast({ t: 'feed', text: `${me.name} 퇴장` });
    balanceBots();
  });
});

server.listen(PORT, () => {
  console.log(`\n  ◢◤ NEON YARD FPS server\n  → http://localhost:${PORT}\n  봇 채움 인원: ${BOT_FILL}\n`);
});
