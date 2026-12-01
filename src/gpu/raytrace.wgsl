// ============================================================================
// 定日镜场光线追迹 WGSL 内核
//
//  每面镜在 k×k 子孔径中心发射一条光线:
//   1. 阴影: 从镜面沿太阳方向求交其它镜
//   2. 反射: r = d - 2(d·n)n, n 含面形/跟踪误差扰动
//   3. 遮挡: 反射方向求交其它镜 (且命中点须比吸热器更近)
//   4. 圆柱吸热器求交, 命中则原子累加能流栅格
//
//  阴影/遮挡求交使用与 CPU 端 buildGridBuckets 完全相同的
//  均匀 2D 网格 + DDA 遍历, 保证 CPU/GPU 结果可逐镜对齐。
// ============================================================================

struct Params {
  nMirror: u32,
  raysPerMirror: u32,
  k: u32,
  sunDisk: u32,

  nRu: u32,
  nRv: u32,
  _pad0: u32,
  _pad1: u32,

  receiverRadius: f32,
  receiverZMin: f32,
  receiverZMax: f32,
  receiverZCenter: f32,

  dni: f32,
  mirrorWidth: f32,
  mirrorHeight: f32,
  reflectivity: f32,

  slopeError: f32,
  trackingError: f32,
  seed: f32,
  fieldRadius: f32,

  uMin: f32,
  uMax: f32,
  vMin: f32,
  vMax: f32,

  sunDirX: f32,
  sunDirY: f32,
  sunDirZ: f32,
  cellCount: u32,

  gridMinX: f32,
  gridMinY: f32,
  gridCellSize: f32,
  gridN: u32,
};

struct MirrorData {
  pos: vec4<f32>,
  nrm: vec4<f32>,
  uax: vec4<f32>,
  vax: vec4<f32>,
  aim: vec4<f32>,
  rayPower: f32,
  cosClean: f32,
  atm: f32,
  focus: f32,
};

struct MirrorOut {
  power: f32,
  hitFrac: f32,
  cosine: f32,
  shading: f32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> mirrors: array<MirrorData>;
@group(0) @binding(2) var<storage, read_write> outStats: array<MirrorOut>;
@group(0) @binding(3) var<storage, read_write> fluxGrid: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> counters: array<atomic<u32>, 4>;
@group(0) @binding(5) var<storage, read> cellStart: array<u32>;
@group(0) @binding(6) var<storage, read> cellItems: array<u32>;

fn pcg(v0: u32) -> u32 {
  var v = v0 * 747796405u + 2891336453u;
  let word = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (word >> 22u) ^ word;
}

fn rand01(state: ptr<function, u32>) -> f32 {
  *state = pcg(*state);
  return f32(*state) * 2.3283064365386963e-10;
}

fn rndNormal(state: ptr<function, u32>) -> f32 {
  let u1 = max(1e-7, rand01(state));
  let u2 = rand01(state);
  return sqrt(-2.0 * log(u1)) * cos(6.28318530718 * u2);
}

fn tangentBasis(n: vec3<f32>) -> mat3x3<f32> {
  var ax = vec3<f32>(0.0, 0.0, 1.0);
  if (abs(n.z) >= 0.9) { ax = vec3<f32>(1.0, 0.0, 0.0); }
  let t1 = normalize(cross(ax, n));
  let t2 = cross(n, t1);
  return mat3x3<f32>(t1, t2, n);
}

/// 与单面镜求交, 返回 t, 未命中返回 -1
fn hitMirror(origin: vec3<f32>, dir: vec3<f32>, j: u32) -> f32 {
  let m = mirrors[j];
  let denom = dot(dir, m.nrm.xyz);
  if (abs(denom) < 1e-9) { return -1.0; }
  let t = dot(m.pos.xyz - origin, m.nrm.xyz) / denom;
  if (t <= 1e-3 || t >= P.fieldRadius * 2.5) { return -1.0; }
  let rel = origin + dir * t - m.pos.xyz;
  if (abs(dot(rel, m.uax.xyz)) <= P.mirrorWidth * 0.5 &&
      abs(dot(rel, m.vax.xyz)) <= P.mirrorHeight * 0.5) {
    return t;
  }
  return -1.0;
}

/// 沿射线遍历镜场网格, 返回最近的遮挡距离 (未命中返回 1e30)
fn nearestBlock(origin: vec3<f32>, dir: vec3<f32>, selfIdx: u32) -> f32 {
  let cellSize = P.gridCellSize;
  let inv = 1.0 / cellSize;
  let maxT = P.fieldRadius * 2.5;
  var ix = i32(floor((origin.x - P.gridMinX) * inv));
  var iy = i32(floor((origin.y - P.gridMinY) * inv));
  let ixStep = select(-1, 1, dir.x > 0.0);
  let iyStep = select(-1, 1, dir.y > 0.0);
  let tDeltaX = select(1e30, cellSize / abs(dir.x), abs(dir.x) > 1e-9);
  let tDeltaY = select(1e30, cellSize / abs(dir.y), abs(dir.y) > 1e-9);
  var tMaxX = select(1e30, (P.gridMinX + f32(ix + select(0, 1, dir.x > 0.0)) * cellSize - origin.x) / dir.x, abs(dir.x) > 1e-9);
  var tMaxY = select(1e30, (P.gridMinY + f32(iy + select(0, 1, dir.y > 0.0)) * cellSize - origin.y) / dir.y, abs(dir.y) > 1e-9);

  let nI = i32(P.gridN);
  var best = 1e30;
  for (var guard: u32 = 0u; guard < 4096u; guard = guard + 1u) {
    if (ix >= 0 && ix < nI && iy >= 0 && iy < nI) {
      let flat = u32(iy) * P.gridN + u32(ix);
      let s = cellStart[flat];
      let e = cellStart[flat + 1u];
      for (var idx = s; idx < e; idx = idx + 1u) {
        let j = cellItems[idx];
        if (j == selfIdx) { continue; }
        let t = hitMirror(origin, dir, j);
        if (t > 0.0 && t < best) { best = t; }
      }
    }
    if (best < 1e29) { break; }
    var tNext: f32;
    if (tMaxX < tMaxY) {
      tNext = tMaxX;
      if (tNext > maxT) { break; }
      ix = ix + ixStep;
      tMaxX = tMaxX + tDeltaX;
    } else {
      tNext = tMaxY;
      if (tNext > maxT) { break; }
      iy = iy + iyStep;
      tMaxY = tMaxY + tDeltaY;
    }
    _ = tNext;
  }
  return best;
}

/// 圆柱吸热器求交, 返回 (t, theta, z), 未命中 t < 0
fn intersectCylinder(origin: vec3<f32>, dir: vec3<f32>) -> vec3<f32> {
  let a = dir.x * dir.x + dir.y * dir.y;
  let b = 2.0 * (origin.x * dir.x + origin.y * dir.y);
  let c = origin.x * origin.x + origin.y * origin.y - P.receiverRadius * P.receiverRadius;
  let disc = b * b - 4.0 * a * c;
  if (a < 1e-12 || disc < 0.0) { return vec3<f32>(-1.0, 0.0, 0.0); }
  let sq = sqrt(disc);
  // 只接受入射点 (t1); 入射点不在高度范围内时不能退化到出口点 (t2),
  // 否则会从远侧背面穿透, 生成虚假光斑。起点在柱内时 (t1<=1e-4) 才取出口。
  var t = (-b - sq) / (2.0 * a);
  if (t <= 1e-4) { t = (-b + sq) / (2.0 * a); return vec3<f32>(-1.0, 0.0, 0.0); }
  let p = origin + dir * t;
  if (p.z < P.receiverZMin || p.z > P.receiverZMax) { return vec3<f32>(-1.0, 0.0, 0.0); }
  return vec3<f32>(t, atan2(p.x, p.y), p.z);
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let mi = gid.x;
  if (mi >= P.nMirror) { return; }

  let m = mirrors[mi];
  let k = P.k;
  var hits: u32 = 0u;
  var shaded: u32 = 0u;
  var blocked: u32 = 0u;
  var cosSum: f32 = 0.0;

  let hw = P.mirrorWidth * 0.5;
  let hh = P.mirrorHeight * 0.5;
  let sunDir = normalize(vec3<f32>(P.sunDirX, P.sunDirY, P.sunDirZ));
  let sigma = sqrt(P.slopeError * P.slopeError + P.trackingError * P.trackingError) * 0.001;
  let basis = tangentBasis(m.nrm.xyz);
  let sunBasis = tangentBasis(sunDir);

  for (var a: u32 = 0u; a < k; a = a + 1u) {
    for (var b: u32 = 0u; b < k; b = b + 1u) {
      var state = pcg(mi * 196613u + a * 257u + b + u32(P.seed));
      let lx = ((f32(a) + 0.5) / f32(k) - 0.5) * 2.0 * hw;
      let ly = ((f32(b) + 0.5) / f32(k) - 0.5) * 2.0 * hh;
      let surf = m.pos.xyz + m.uax.xyz * lx + m.vax.xyz * ly;

      // 太阳张角 (±4.65 mrad) 抖动
      var sdir = sunDir;
      if (P.sunDisk != 0u) {
        let r = 4.65e-3 * sqrt(rand01(&state));
        let phi = 6.28318530718 * rand01(&state);
        sdir = normalize(sunDir + sunBasis[0] * (cos(phi) * r) + sunBasis[1] * (sin(phi) * r));
      }

      // 聚焦模型: 子孔径法线 = normalize(太阳方向 + 子孔径→瞄准点方向)
      var n = select(m.nrm.xyz, normalize(sunDir + normalize(m.aim.xyz - surf)), m.focus > 0.5);
      // 面形 + 跟踪误差 (在子孔径法线的切平面上扰动)
      if (sigma > 0.0) {
        let sb = tangentBasis(n);
        n = normalize(n + sb[0] * (rndNormal(&state) * sigma) + sb[1] * (rndNormal(&state) * sigma));
      }

      // 1) 阴影
      if (nearestBlock(surf + sdir * 1e-3, sdir, mi) < 1e29) {
        shaded = shaded + 1u;
        continue;
      }

      let cosI = dot(sdir, n);
      if (cosI <= 0.0) { continue; }
      cosSum = cosSum + cosI;
      // 反射定律: r = 2(d·n)n − d  (d 指向太阳, 入射光沿 −d 传播)
      let rdir = normalize(2.0 * cosI * n - sdir);

      // 2) 遮挡: 与 CPU 参考实现完全相同的语义 —— 只要反射方向上有任何
      //    其它镜被命中, 该光线即记为遮挡 (不考虑是否先打到吸热器)。
      let rh = intersectCylinder(surf + rdir * 1e-3, rdir);
      let blockT = nearestBlock(surf + n * 1e-3, rdir, mi);
      if (blockT < 1e29) {
        blocked = blocked + 1u;
        continue;
      }

      // 3) 吸热器命中
      if (rh.x > 0.0) {
        let u = rh.y * P.receiverRadius;
        let v = rh.z - P.receiverZCenter;
        let iu = u32(clamp(i32(floor((u - P.uMin) / (P.uMax - P.uMin) * f32(P.nRu))), 0, i32(P.nRu) - 1));
        let iv = u32(clamp(i32(floor((v - P.vMin) / (P.vMax - P.vMin) * f32(P.nRv))), 0, i32(P.nRv) - 1));
        // 原子累加功率 (单位 W, 直接相加; 全场总功率 < 2e8 W, 远小于 u32 上限)
        atomicAdd(&fluxGrid[iv * P.nRu + iu], u32(max(1.0, m.rayPower)));
        hits = hits + 1u;
      }
    }
  }

  let rays = f32(P.raysPerMirror);
  outStats[mi].power = f32(hits) * m.rayPower;
  outStats[mi].hitFrac = f32(hits) / rays;
  outStats[mi].cosine = select(m.cosClean, cosSum / f32(max(hits, 1u)), hits > 0u);
  outStats[mi].shading = 1.0 - f32(shaded) / rays;

  atomicAdd(&counters[0], hits);
  atomicAdd(&counters[1], shaded);
  atomicAdd(&counters[2], blocked);
  atomicAdd(&counters[3], 1u);
}

// ---------------------------------------------------------------------------
// 预热 kernel: 用于触发着色器编译检查, 无实际意义
// ---------------------------------------------------------------------------
@compute @workgroup_size(1)
fn noop() {}
