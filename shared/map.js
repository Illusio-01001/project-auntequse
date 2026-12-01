// NEON YARD — 4방향 회전 대칭 아레나. 서버와 클라이언트가 같은 파일을 씁니다.
// box: { b:[minX,minY,minZ,maxX,maxY,maxZ], c: 색상키 } (c = -1 은 바닥)

const S = 32;
const WALL_H = 9;
const boxes = [];

function add(x0, y0, z0, x1, y1, z1, c = 0) {
  boxes.push({
    b: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)],
    c,
  });
}

// (x,z) -> (-z,x) 90도 회전을 4번 적용해서 대칭으로 배치
function add4(x0, y0, z0, x1, y1, z1, c) {
  let a = [x0, z0], b = [x1, z1];
  for (let r = 0; r < 4; r++) {
    add(a[0], y0, a[1], b[0], y1, b[1], c);
    a = [-a[1], a[0]];
    b = [-b[1], b[0]];
  }
}
function rot4(x, z) {
  const out = [];
  let p = [x, z];
  for (let r = 0; r < 4; r++) { out.push([p[0], p[1]]); p = [-p[1], p[0]]; }
  return out;
}

// 바닥 & 외벽
add(-S, -1, -S, S, 0, S, -1);
add(-S - 1, 0, -S - 1, S + 1, WALL_H, -S, 1);
add(-S - 1, 0, S, S + 1, WALL_H, S + 1, 1);
add(-S - 1, 0, -S, -S, WALL_H, S, 1);
add(S, 0, -S, S + 1, WALL_H, S, 1);

// 중앙 타워 + 양쪽 계단 (한 칸 0.5m)
add(-4, 0, -4, 4, 3, 4, 2);
for (let i = 1; i <= 5; i++) {
  const h = 3 - 0.5 * i;
  add(4 + i - 1, 0, -1.6, 4 + i, h, 1.6, 0);
  add(-4 - i + 1, 0, -1.6, -4 - i, h, 1.6, 0);
}

// 사분면 구조물
add4(10, 0, 10, 14, 3.2, 14, 1);     // 큰 블록
add4(18, 0, 4, 19, 2.4, 12, 0);      // 낮은 엄폐벽
add4(6, 0, 20, 8, 1.4, 22, 2);       // 상자
add4(8.4, 0, 20.4, 9.6, 1.1, 21.6, 2);
add4(22, 0, 20, 26, 4.2, 22, 1);     // ㄱ자 코너
add4(24, 0, 16, 26, 4.2, 20, 1);
add4(-1, 0, 14, 1, 5.5, 16, 0);      // 축 기둥
add4(13, 0, 26, 14.2, 2, 27.2, 2);

// 점프 패드: 밟으면 위로 쏘아 올림
const pads = [];
for (const [x, z] of rot4(15.6, 12)) pads.push({ x, z, r: 1.1, power: 14 });
for (const [x, z] of [[0, 6.2], [0, -6.2]]) pads.push({ x, z, r: 1.0, power: 12.5 });

const spawns = [...rot4(27, 27), ...rot4(0, 27)].map(([x, z]) => ({ x, z, yaw: Math.atan2(x, z) }));

const nav = [
  ...spawns.map((s) => [s.x, s.z]),
  ...rot4(20, 0), ...rot4(16, 18), ...rot4(5, 12), ...rot4(9, 26),
];

export const MAP = { name: 'NEON YARD', size: S, wallH: WALL_H, boxes, pads, spawns, nav };
export const BOXES = boxes.map((o) => o.b);
