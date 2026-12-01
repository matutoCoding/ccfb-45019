import type { Heliostat, MirrorSpec, PlantConfig } from './types';
import type { Vec3 } from './vec';
import { add, clamp, cross, dot, length, mirrorAxes, normalize, scale, sub, v3 } from './vec';
import { atmosphericAttenuation } from './atmosphere';

/** 圆柱吸热器的光线-表面求交 */
export function intersectCylinder(
  origin: Vec3,
  dir: Vec3,
  radius: number,
  zMin: number,
  zMax: number,
): { t: number; p: Vec3 } | null {
  const a = dir.x * dir.x + dir.y * dir.y;
  const b = 2 * (origin.x * dir.x + origin.y * dir.y);
  const c = origin.x * origin.x + origin.y * origin.y - radius * radius;
  if (a < 1e-12) return null;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t1 = (-b - sq) / (2 * a);
  const t2 = (-b + sq) / (2 * a);
  // 只接受"入射点" (t1) 落在有效高度内的命中。
  // 若入射点在高度范围外 (从吸热器顶/底掠过), 不能退而用出口点 t2 ——
  // 否则光线会从远侧"背面"穿出, 造成光斑虚幻地绕满半个圆周。
  if (t1 > 1e-4) {
    const p = add(origin, scale(dir, t1));
    if (p.z >= zMin && p.z <= zMax) return { t: t1, p };
    return null;
  }
  // 起点位于圆柱内部时 (罕见), 取出口点
  if (t2 > 1e-4) {
    const p = add(origin, scale(dir, t2));
    if (p.z >= zMin && p.z <= zMax) return { t: t2, p };
  }
  return null;
}

/** 吸热器表面点 → 展开坐标: u = 方位角×R, v = z 偏移 */
export function surfaceUV(p: Vec3, radius: number, zCenter: number): { u: number; v: number } {
  const theta = Math.atan2(p.x, p.y);
  return { u: theta * radius, v: p.z - zCenter };
}

export interface RTResult {
  /** 每面镜已截获功率 (W) */
  mirrorPowerW: Float64Array;
  /** 每面镜命中光线比例 (0..1, 已扣除阴影遮挡) */
  mirrorHitFraction: Float64Array;
  /** 每面镜余弦效率 */
  mirrorCosine: Float64Array;
  /** 每面镜大气衰减 */
  mirrorAtmospheric: Float64Array;
  /** 每面镜无阴影遮挡时的余弦效率 (解析) */
  mirrorCosineClean: Float64Array;
  /** 总截获功率 (W) */
  totalPowerW: number;
  /** 能流栅格 [nRv*nRu], kW/m² */
  fluxGrid: Float64Array;
  nRu: number;
  nRv: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  peakFlux: number;
  meanFlux: number;
  /** 吸热器接收面总面积 (m²) */
  receiverArea: number;
  raysCast: number;
  raysHit: number;
  raysShaded: number;
  raysBlocked: number;
  timeMs: number;
}

/**
 * 确定性随机数: PCG32 hash —— 与 WGSL 端 pcg()/rand01() 逐位一致。
 * 每条光线的种子由 (镜索引, 子孔径 a, 子孔径 b, 全局 seed) 决定,
 * 因此 CPU 与 GPU 在同一条光线上使用完全相同的采样序列,
 * 逐镜结果可一一对齐 (而非仅统计意义上一致)。
 */
export function pcg(v0: number): number {
  let v = (Math.imul(v0 >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((v >>> ((v >>> 28) + 4)) ^ v) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

/**
 * 内联的逐光线随机状态 (避免每光线分配闭包 —— 性能关键路径)。
 * `state` 放在调用方循环外, 每次子孔径重置为 raySeed(...)。
 */
let _rngState = 0;
function nextRand01(): number {
  _rngState = pcg(_rngState);
  return _rngState / 4294967296;
}
function nextNormal(): number {
  const u1 = Math.max(1e-7, nextRand01());
  const u2 = nextRand01();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(6.28318530718 * u2);
}

/** 光线种子 (与 WGSL 主循环完全一致) */
export function raySeed(mirrorIndex: number, a: number, b: number, globalSeed: number): number {
  return pcg((Math.imul(mirrorIndex, 196613) + a * 257 + b + globalSeed) >>> 0);
}

function tangentBasis(n: Vec3): { t1: Vec3; t2: Vec3 } {
  const ax = Math.abs(n.z) < 0.9 ? v3(0, 0, 1) : v3(1, 0, 0);
  const t1 = normalize(cross(ax, n));
  const t2 = cross(n, t1);
  return { t1, t2 };
}

/** 太阳张角 ±4.65 mrad 内的方向抖动 */
function jitterSunDirection(dir: Vec3, rnd: () => number, sunDisk: boolean): Vec3 {
  if (!sunDisk) return dir;
  const R = 4.65e-3;
  const r = R * Math.sqrt(rnd());
  const phi = 2 * Math.PI * rnd();
  const { t1, t2 } = tangentBasis(dir);
  return normalize(add(dir, add(scale(t1, Math.cos(phi) * r), scale(t2, Math.sin(phi) * r))));
}

/** 镜面法线扰动 (面形误差 + 跟踪误差, mrad) */
function jitterNormal(n: Vec3, sigma: number, rndNormal: () => number): Vec3 {
  if (sigma <= 0) return n;
  // 顺序与 WGSL 一致: 先沿 t1 再沿 t2
  const g1 = rndNormal();
  const g2 = rndNormal();
  const { t1, t2 } = tangentBasis(n);
  return normalize(add(n, add(scale(t1, g1 * sigma), scale(t2, g2 * sigma))));
}

/**
 * 子孔径跟踪法线 (聚焦定日镜模型)。
 *
 * 真实定日镜的每块小镜面各自指向瞄准点: 子孔径法线不是整镜法线,
 * 而是"太阳方向"与"子孔径→瞄准点方向"的角平分线。等价于把
 * cos(入射角) 在每个子孔径上局部满足反射定律, 从而把光斑聚焦到
 * 瞄准点 (像差 = 镜面离轴, 即所谓的 astigmatic / off-axis aberration)。
 *
 * 若 mirrorFocus = false, 则退化为整镜刚性指向 (flat 模型, 光斑被斜切拉长)。
 */
function subApertureNormal(sunDir: Vec3, surf: Vec3, target: Vec3): Vec3 {
  const toT = normalize(sub(target, surf));
  return normalize(add(sunDir, toT));
}

export function gridSizeFor(n: number): { k: number; total: number } {
  const k = Math.max(1, Math.round(Math.sqrt(n)));
  return { k, total: k * k };
}

/** 镜场空间索引: 均匀 2D 网格, 便于 CPU 端快速剔除 */
class MirrorGrid {
  cell: number;
  x0: number;
  y0: number;
  nx: number;
  ny: number;
  bins: number[][];
  constructor(pos: Vec3[], hw: number, hh: number) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pos) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    const cell = Math.max(8, Math.hypot(hw, hh) * 2.2);
    this.cell = cell;
    this.x0 = minX - cell;
    this.y0 = minY - cell;
    this.nx = Math.ceil((maxX - minX + 2 * cell) / cell) + 1;
    this.ny = Math.ceil((maxY - minY + 2 * cell) / cell) + 1;
    this.bins = Array.from({ length: this.nx * this.ny }, () => []);
    const ext = Math.hypot(hw, hh) + 0.5;
    for (let i = 0; i < pos.length; i++) {
      const p = pos[i];
      const ix0 = this.clampIx(Math.floor((p.x - ext - this.x0) / cell));
      const ix1 = this.clampIx(Math.floor((p.x + ext - this.x0) / cell));
      const iy0 = this.clampIy(Math.floor((p.y - ext - this.y0) / cell));
      const iy1 = this.clampIy(Math.floor((p.y + ext - this.y0) / cell));
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) this.bins[iy * this.nx + ix].push(i);
      }
    }
  }
  private clampIx(v: number) {
    return v < 0 ? 0 : v >= this.nx ? this.nx - 1 : v;
  }
  private clampIy(v: number) {
    return v < 0 ? 0 : v >= this.ny ? this.ny - 1 : v;
  }
  cellOf(x: number, y: number): number {
    return this.clampIy(Math.floor((y - this.y0) / this.cell)) * this.nx + this.clampIx(Math.floor((x - this.x0) / this.cell));
  }
  /** 射线与镜场求交 (2D DDA), 返回最近命中的镜索引 */
  firstHit(
    origin: Vec3,
    dir: Vec3,
    self: number,
    pos: Vec3[],
    nrm: Vec3[],
    axesU: Vec3[],
    axesV: Vec3[],
    hw: number,
    hh: number,
    tMax: number,
  ): number {
    const o2x = origin.x;
    const o2y = origin.y;
    let ix = this.clampIx(Math.floor((o2x - this.x0) / this.cell));
    let iy = this.clampIy(Math.floor((o2y - this.y0) / this.cell));
    const stepX = dir.x > 0 ? 1 : -1;
    const stepY = dir.y > 0 ? 1 : -1;
    const nextX = this.x0 + (ix + (dir.x > 0 ? 1 : 0)) * this.cell;
    const nextY = this.y0 + (iy + (dir.y > 0 ? 1 : 0)) * this.cell;
    const tDeltaX = Math.abs(dir.x) > 1e-12 ? this.cell / Math.abs(dir.x) : Infinity;
    const tDeltaY = Math.abs(dir.y) > 1e-12 ? this.cell / Math.abs(dir.y) : Infinity;
    let tMaxX = Math.abs(dir.x) > 1e-12 ? (nextX - o2x) / dir.x : Infinity;
    let tMaxY = Math.abs(dir.y) > 1e-12 ? (nextY - o2y) / dir.y : Infinity;

    let best = tMax;
    let bestIdx = -1;
    let tEnter = 0;
    for (let guard = 0; guard < this.nx + this.ny + 4; guard++) {
      const bin = this.bins[iy * this.nx + ix];
      if (bin.length) {
        for (const j of bin) {
          if (j === self) continue;
          const pc = pos[j];
          const n = nrm[j];
          const denom = dot(dir, n);
          if (Math.abs(denom) < 1e-9) continue;
          const t = dot(sub(pc, origin), n) / denom;
          if (t <= 1e-3 + tEnter || t >= best) continue;
          const p = add(origin, scale(dir, t));
          const rel = sub(p, pc);
          if (Math.abs(dot(rel, axesU[j])) <= hw && Math.abs(dot(rel, axesV[j])) <= hh) {
            best = t;
            bestIdx = j;
          }
        }
      }
      // 走到下一格
      if (tMaxX < tMaxY) {
        tEnter = tMaxX;
        ix += stepX;
        tMaxX += tDeltaX;
        if (ix < 0 || ix >= this.nx) break;
      } else {
        tEnter = tMaxY;
        iy += stepY;
        tMaxY += tDeltaY;
        if (iy < 0 || iy >= this.ny) break;
      }
      if (tEnter >= best) break;
    }
    return bestIdx;
  }
}

export interface TraceOptions {
  raysPerMirror: number;
  sunDisk: boolean;
  nRu?: number;
  nRv?: number;
  /** 吸热器方位角覆盖范围 (rad), 默认 2π 全周 */
  receiverWrap?: number;
  /** 镜面是否聚焦 (逐子孔径跟踪)。默认 true; false 用于对照"平面整镜"模型 */
  mirrorFocus?: boolean;
  /** 全局随机种子 (CPU/GPU 需一致) */
  seed?: number;
}

/**
 * CPU 参考光线追迹器 —— 与 WGSL 内核采用同一算法:
 *  镜像 k×k 网格采样 → 阴影(太阳方向) → 镜面反射 → 遮挡(反射方向) → 圆柱求交 → 能流栅格。
 * 在 WGSL 中阴影/遮挡用 BVH 加速; 这里用 2D 均匀网格 + DDA。
 */
export function traceFieldCPU(
  heliostats: Heliostat[],
  plant: PlantConfig,
  mirror: MirrorSpec,
  sunDir: Vec3,
  aimPoints: Vec3[],
  dni: number,
  opts: TraceOptions,
): RTResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const N = heliostats.length;
  const area = mirror.width * mirror.height;
  const R = plant.receiver.diameter / 2;
  const Hz = plant.receiver.height;
  const zMin = plant.towerHeight - Hz / 2;
  const zMax = plant.towerHeight + Hz / 2;

  const { k } = gridSizeFor(opts.raysPerMirror);
  const rays = k * k;

  const mirrorPowerW = new Float64Array(N);
  const mirrorHitFraction = new Float64Array(N);
  const mirrorCosine = new Float64Array(N);
  const mirrorCosineClean = new Float64Array(N);
  const mirrorAtmospheric = new Float64Array(N);
  const fluxW = new Float64Array(opts.nRv ? opts.nRu! * opts.nRv : 0);

  const nRu = opts.nRu ?? 96;
  const nRv = opts.nRv ?? 32;
  const uMin = -Math.PI * R;
  const uMax = Math.PI * R;
  const vMin = -Hz / 2;
  const vMax = Hz / 2;
  const du = (uMax - uMin) / nRu;
  const dv = (vMax - vMin) / nRv;
  const cellArea = du * dv;

  const pos: Vec3[] = new Array(N);
  const nrm: Vec3[] = new Array(N);
  const axesU: Vec3[] = new Array(N);
  const axesV: Vec3[] = new Array(N);
  for (let i = 0; i < N; i++) {
    const h = heliostats[i];
    const p = v3(h.x, h.y, h.z);
    const target = aimPoints[i];
    const n = normalize(add(sunDir, normalize(sub(target, p))));
    pos[i] = p;
    nrm[i] = n;
    const { u, v } = mirrorAxes(n);
    axesU[i] = u;
    axesV[i] = v;
  }

  const hw = mirror.width / 2;
  const hh = mirror.height / 2;
  const grid = new MirrorGrid(pos, hw, hh);
  const globalSeed = opts.seed ?? 1;
  const sigma = Math.hypot(mirror.slopeErrorMrad, mirror.trackingErrorMrad) * 1e-3;

  // 阴影/遮挡射线最大距离: 覆盖全镜场即可
  let fieldR = 0;
  for (const p of pos) fieldR = Math.max(fieldR, Math.hypot(p.x, p.y));
  const tShadow = fieldR * 1.5;
  // 预计算每镜到目标的水平方向, 用于遮挡判定的 tMax 截断 (遮挡只可能发生在
  // 吸热器之前; 但为保持与 GPU 一致的语义, 这里仍用全场 tMax)

  let raysHit = 0;
  let raysShaded = 0;
  let raysBlocked = 0;

  for (let i = 0; i < N; i++) {
    const p = pos[i];
    const n0 = nrm[i];
    const uAxis = axesU[i];
    const vAxis = axesV[i];
    const target = aimPoints[i];
    const dist = length(sub(target, p));
    const atm = atmosphericAttenuation(dist);
    const cosClean = Math.max(0, dot(n0, sunDir));
    mirrorCosineClean[i] = cosClean;
    mirrorAtmospheric[i] = atm;

    // 单条光线的"镜面入射功率" (W) —— 每个子孔径 1 条光线
    const rayPower = (dni * area * mirror.reflectivity * cosClean * atm) / rays;

    let hits = 0;
    let cosSum = 0;
    for (let a = 0; a < k; a++) {
      for (let b = 0; b < k; b++) {
        const lx = ((a + 0.5) / k - 0.5) * 2 * hw;
        const ly = ((b + 0.5) / k - 0.5) * 2 * hh;
        const surf = add(p, add(scale(uAxis, lx), scale(vAxis, ly)));
        // 与 WGSL 完全相同的采样顺序: 太阳张角 → 子孔径法线扰动
        _rngState = raySeed(i, a, b, globalSeed);
        const sdir = jitterSunDirection(sunDir, nextRand01, opts.sunDisk);
        // 聚焦模型: 每个子孔径的法线各自平分"太阳方向"与"子孔径→瞄准点"
        const n = opts.mirrorFocus === false
          ? jitterNormal(n0, sigma, nextNormal)
          : jitterNormal(subApertureNormal(sunDir, surf, target), sigma, nextNormal);

        // 阴影: 从镜面朝太阳方向, 被其它镜挡住
        const shadeIdx = grid.firstHit(add(surf, scale(sdir, 1e-3)), sdir, i, pos, nrm, axesU, axesV, hw, hh, tShadow);
        if (shadeIdx >= 0) {
          raysShaded++;
          continue;
        }

        const cosI = dot(sdir, n);
        if (cosI <= 0) continue; // 背光 (理论上不发生)
        // 反射定律: 反射方向 = 2(d·n)n − d。注意 d 是"指向太阳"的方向,
        // 入射光实际沿 −d 传播, 展开后即得 2(d·n)n − d, 与跟踪法线的
        // 平分性质一致 (n ∝ d + toTarget ⇒ r = toTarget)。
        const rdir = normalize(sub(scale(n, 2 * cosI), sdir));
        cosSum += cosI;

        // 遮挡: 反射后被其它镜挡住
        const blockIdx = grid.firstHit(add(surf, scale(n, 1e-3)), rdir, i, pos, nrm, axesU, axesV, hw, hh, tShadow);
        // 是否打到吸热器
        const hit = intersectCylinder(add(surf, scale(rdir, 1e-3)), rdir, R, zMin, zMax);
        if (blockIdx >= 0) {
          raysBlocked++;
          continue;
        }
        if (hit) {
          const { u, v } = surfaceUV(hit.p, R, plant.towerHeight);
          const iu = clamp(Math.floor((u - uMin) / du), 0, nRu - 1);
          const iv = clamp(Math.floor((v - vMin) / dv), 0, nRv - 1);
          fluxW[iv * nRu + iu] += rayPower;
          hits++;
          raysHit++;
        }
      }
    }

    const valid = rays - 0; // 每镜都发射 rays 条
    const hitFrac = hits / valid;
    mirrorHitFraction[i] = hitFrac;
    mirrorCosine[i] = rays > 0 ? cosSum / Math.max(1, hits) : 0;
    mirrorPowerW[i] = hits * rayPower;
  }

  const fluxGrid = new Float64Array(nRu * nRv);
  let peak = 0;
  let sum = 0;
  const recvArea = 2 * Math.PI * R * Hz;
  for (let i = 0; i < fluxW.length; i++) {
    const f = fluxW[i] / cellArea / 1000; // kW/m²
    fluxGrid[i] = f;
    if (f > peak) peak = f;
    sum += f * cellArea;
  }

  let totalPowerW = 0;
  for (let i = 0; i < N; i++) totalPowerW += mirrorPowerW[i];

  return {
    mirrorPowerW,
    mirrorHitFraction,
    mirrorCosine,
    mirrorAtmospheric,
    mirrorCosineClean,
    totalPowerW,
    fluxGrid,
    nRu,
    nRv,
    uMin,
    uMax,
    vMin,
    vMax,
    peakFlux: peak,
    meanFlux: recvArea > 0 ? sum / recvArea : 0,
    receiverArea: recvArea,
    raysCast: N * rays,
    raysHit,
    raysShaded,
    raysBlocked,
    timeMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  };
}
