// 서버(봇, 검증)와 클라이언트(예측 이동)가 함께 쓰는 물리.
export const PLAYER = {
  r: 0.35,        // 반지름 (AABB 반폭)
  h: 1.8,         // 키
  eye: 1.62,      // 눈 높이
  speed: 7.4,
  groundLerp: 14,
  airLerp: 2.2,
  jump: 7.8,
  gravity: 23,
  step: 0.56,
  dash: 19,
  dashCooldown: 2.6,
};

export const WEAPON = {
  name: 'VX-9 PULSE RIFLE',
  mag: 30,
  interval: 0.1,     // 초
  reload: 1.55,
  body: 24,
  head: 62,
  range: 200,
};

const EPS = 1e-4;
const R = PLAYER.r, H = PLAYER.h;

function overlap(x, y, z, b) {
  return x + R > b[0] && x - R < b[3] && y + H > b[1] && y < b[4] && z + R > b[2] && z - R < b[5];
}

export function collides(x, y, z, boxes) {
  for (let i = 0; i < boxes.length; i++) if (overlap(x, y, z, boxes[i])) return boxes[i];
  return null;
}

function resolveAxis(p, v, axis, boxes) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!overlap(p[0], p[1], p[2], b)) continue;
    if (axis === 1) {
      if (v[1] <= 0) p[1] = b[4] + EPS; else p[1] = b[1] - H - EPS;
    } else {
      const lo = axis === 0 ? b[0] : b[2], hi = axis === 0 ? b[3] : b[5];
      const c = p[axis];
      // 들어온 방향 기준으로 밀어냄 (속도 0이면 가까운 면)
      const toLo = c - (lo - R), toHi = (hi + R) - c;
      if (v[axis] > 0 || (v[axis] === 0 && toLo < toHi)) p[axis] = lo - R - EPS;
      else p[axis] = hi + R + EPS;
    }
    return true;
  }
  return false;
}

function tryStep(p, axis, delta, boxes) {
  // 낮은 턱은 걸어 올라감
  const ny = p[1] + PLAYER.step;
  const t = [p[0], ny, p[2]];
  t[axis] += delta;
  if (collides(t[0], t[1], t[2], boxes)) return false;
  let top = p[1];
  for (const b of boxes) {
    if (t[0] + R > b[0] && t[0] - R < b[3] && t[2] + R > b[2] && t[2] - R < b[5] && b[4] <= ny + EPS && b[4] > top) top = b[4];
  }
  p[axis] = t[axis];
  p[1] = top + EPS;
  return true;
}

/**
 * e = { p:[x,y,z], v:[x,y,z], ground:boolean }
 * input = { wx, wz (정규화된 방향), jump:boolean }
 */
export function stepMove(e, input, dt, boxes, pads) {
  const p = e.p, v = e.v;
  const tx = input.wx * PLAYER.speed, tz = input.wz * PLAYER.speed;
  if (e.dashT > 0) {
    e.dashT -= dt; // 대시 중에는 감속하지 않음
  } else {
    const k = Math.min(1, (e.ground ? PLAYER.groundLerp : PLAYER.airLerp) * dt);
    v[0] += (tx - v[0]) * k;
    v[2] += (tz - v[2]) * k;
  }

  let padded = false;
  if (e.ground) {
    if (pads) {
      for (const pd of pads) {
        const dx = p[0] - pd.x, dz = p[2] - pd.z;
        if (p[1] < 0.3 && dx * dx + dz * dz < pd.r * pd.r) { v[1] = pd.power; padded = true; break; }
      }
    }
    if (!padded && input.jump) v[1] = PLAYER.jump;
  }
  v[1] -= PLAYER.gravity * dt;

  const maxV = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));
  const n = Math.max(1, Math.ceil((maxV * dt) / 0.2));
  const sdt = dt / n;
  const wasGround = e.ground;
  let ground = false;
  for (let s = 0; s < n; s++) {
    for (const axis of [0, 2]) {
      const d = v[axis] * sdt;
      if (d === 0) continue;
      p[axis] += d;
      if (collides(p[0], p[1], p[2], boxes)) {
        p[axis] -= d;
        if ((wasGround || ground) && tryStep(p, axis, d, boxes)) continue;
        p[axis] += d;
        resolveAxis(p, v, axis, boxes);
        v[axis] = 0;
      }
    }
    p[1] += v[1] * sdt;
    if (collides(p[0], p[1], p[2], boxes)) {
      if (v[1] <= 0) ground = true;
      resolveAxis(p, v, 1, boxes);
      v[1] = 0;
    }
  }
  e.ground = ground;
  return padded;
}

export function rayBox(o, d, b, maxT = Infinity) {
  let tmin = 0, tmax = maxT;
  for (let a = 0; a < 3; a++) {
    const lo = b[a], hi = b[a + 3];
    if (Math.abs(d[a]) < 1e-9) {
      if (o[a] < lo || o[a] > hi) return Infinity;
    } else {
      let t1 = (lo - o[a]) / d[a], t2 = (hi - o[a]) / d[a];
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return Infinity;
    }
  }
  return tmin;
}

export function raycastBoxes(o, d, maxT, boxes) {
  let best = maxT;
  for (let i = 0; i < boxes.length; i++) {
    const t = rayBox(o, d, boxes[i], best);
    if (t < best) best = t;
  }
  return best;
}

export function hitboxes(p) {
  const [x, y, z] = p;
  return {
    body: [x - 0.4, y, z - 0.4, x + 0.4, y + 1.42, z + 0.4],
    head: [x - 0.25, y + 1.42, z - 0.25, x + 0.25, y + 1.9, z + 0.25],
  };
}

export function forward(yaw, pitch) {
  const c = Math.cos(pitch);
  return [-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
}
