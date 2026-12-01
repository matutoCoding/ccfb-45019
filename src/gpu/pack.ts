/**
 * WGSL 内核的参数/数据打包 (与 raytrace.wgsl 的 struct 逐字段对齐)
 */
import type { MirrorSpec, PlantConfig } from '../core/types';
import type { Vec3 } from '../core/vec';
import { gridSizeFor } from '../core/raytrace-cpu';
import { buildGridBuckets, type GridBuckets } from '../core/grid';
import { add, dot, length, mirrorAxes, normalize, sub, v3 } from '../core/vec';
import { atmosphericAttenuation } from '../core/atmosphere';

/** Params 结构体: 21 × vec4 = 336 bytes */
export const PARAMS_FLOATS = 84;
export const PARAMS_BYTES = PARAMS_FLOATS * 4;

export interface GPUTraceInput {
  heliostats: { x: number; y: number; z: number }[];
  plant: PlantConfig;
  mirror: MirrorSpec;
  sunDir: Vec3;
  aimPoints: Vec3[];
  dni: number;
  raysPerMirror: number;
  sunDisk: boolean;
  nRu: number;
  nRv: number;
  seed?: number;
  /** 镜面是否聚焦 (默认 true) */
  mirrorFocus?: boolean;
}

export interface PackedTrace {
  params: Float32Array;
  mirrors: Float32Array; // 8 floats per mirror
  grid: GridBuckets;
  fieldRadius: number;
  nRu: number;
  nRv: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  rayPowerPerMirror: Float32Array;
  /** 镜心解析余弦 (与 WGSL 内逐光线平均区分) */
  cleanCosine: Float32Array;
  /** 镜心大气衰减 */
  cleanAtm: Float32Array;
}

export function packTrace(input: GPUTraceInput): PackedTrace {
  const { heliostats, plant, mirror, sunDir, aimPoints, dni, raysPerMirror, sunDisk, nRu, nRv } = input;
  const N = heliostats.length;
  const R = plant.receiver.diameter / 2;
  const Hz = plant.receiver.height;
  const zMin = plant.towerHeight - Hz / 2;
  const zMax = plant.towerHeight + Hz / 2;
  const area = mirror.width * mirror.height;
  const { k } = gridSizeFor(raysPerMirror);
  const rays = k * k;

  const pos: Vec3[] = [];
  const nrm: Vec3[] = [];
  const axes: { u: Vec3; v: Vec3 }[] = [];
  let fieldRadius = 0;
  for (let i = 0; i < N; i++) {
    const h = heliostats[i];
    const p = v3(h.x, h.y, h.z);
    const n = normalize(add(sunDir, normalize(sub(aimPoints[i], p))));
    pos.push(p);
    nrm.push(n);
    axes.push(mirrorAxes(n));
    fieldRadius = Math.max(fieldRadius, Math.hypot(h.x, h.y));
  }

  const mirrors = new Float32Array(N * 8);
  const rayPowerPerMirror = new Float32Array(N);
  const cleanCosine = new Float32Array(N);
  const cleanAtm = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const p = pos[i];
    const n = nrm[i];
    const cosClean = Math.max(0, dot(n, sunDir));
    const dist = length(sub(aimPoints[i], p));
    const atm = atmosphericAttenuation(dist);
    const rp = (dni * area * mirror.reflectivity * cosClean * atm) / rays;
    rayPowerPerMirror[i] = rp;
    mirrors[i * 8 + 0] = p.x;
    mirrors[i * 8 + 1] = p.y;
    mirrors[i * 8 + 2] = p.z;
    mirrors[i * 8 + 3] = 0;
    mirrors[i * 8 + 4] = n.x;
    mirrors[i * 8 + 5] = n.y;
    mirrors[i * 8 + 6] = n.z;
    mirrors[i * 8 + 7] = 0;
    mirrors[i * 8 + 8] = axes[i].u.x;
    mirrors[i * 8 + 9] = axes[i].u.y;
    mirrors[i * 8 + 10] = axes[i].u.z;
    mirrors[i * 8 + 11] = 0;
    mirrors[i * 8 + 12] = axes[i].v.x;
    mirrors[i * 8 + 13] = axes[i].v.y;
    mirrors[i * 8 + 14] = axes[i].v.z;
    mirrors[i * 8 + 15] = 0;
    // 后 4 个 float 走单独的镜像结构? 这里用 16 floats + 4 floats 会被 padding 打乱,
    // 因此改为 每镜 20 floats 的紧凑格式, 由 buffer layout 拆成两个 storage array 访问。
  }

  // 每镜 24 floats (6 × vec4, 与 WGSL MirrorData 逐字段对齐):
  //   pos(4) nrm(4) uax(4) vax(4) aim(4) [rayPower, cosClean, atm, focus]
  const mirrorFloats = new Float32Array(N * 24);
  for (let i = 0; i < N; i++) {
    const p = pos[i];
    const n = nrm[i];
    const cosClean = Math.max(0, dot(n, sunDir));
    const dist = length(sub(aimPoints[i], p));
    const atm = atmosphericAttenuation(dist);
    const rp = (dni * area * mirror.reflectivity * cosClean * atm) / rays;
    cleanCosine[i] = cosClean;
    cleanAtm[i] = atm;
    mirrorFloats.set(
      [
        p.x, p.y, p.z, 0,
        n.x, n.y, n.z, 0,
        axes[i].u.x, axes[i].u.y, axes[i].u.z, 0,
        axes[i].v.x, axes[i].v.y, axes[i].v.z, 0,
        aimPoints[i].x, aimPoints[i].y, aimPoints[i].z, 0,
        rp, cosClean, atm, input.mirrorFocus === false ? 0 : 1,
      ],
      i * 24,
    );
  }

  const grid = buildGridBuckets(pos, mirror.width, mirror.height, fieldRadius);

  const params = new Float32Array(PARAMS_FLOATS);
  const u32 = new Uint32Array(params.buffer);
  u32[0] = N;
  u32[1] = rays;
  u32[2] = k;
  u32[3] = sunDisk ? 1 : 0;
  u32[4] = nRu;
  u32[5] = nRv;
  u32[6] = 0;
  u32[7] = 0;
  params[8] = R;
  params[9] = zMin;
  params[10] = zMax;
  params[11] = plant.towerHeight;
  params[12] = dni;
  params[13] = mirror.width;
  params[14] = mirror.height;
  params[15] = mirror.reflectivity;
  params[16] = mirror.slopeErrorMrad;
  params[17] = mirror.trackingErrorMrad;
  params[18] = input.seed ?? 0;
  params[19] = fieldRadius;
  params[20] = -Math.PI * R;
  params[21] = Math.PI * R;
  params[22] = -Hz / 2;
  params[23] = Hz / 2;
  params[24] = sunDir.x;
  params[25] = sunDir.y;
  params[26] = sunDir.z;
  u32[27] = grid.cellCount;
  params[28] = grid.layout.minX;
  params[29] = grid.layout.minY;
  params[30] = grid.layout.cellSize;
  u32[31] = grid.layout.n;

  return {
    params,
    mirrors: mirrorFloats,
    grid,
    fieldRadius,
    nRu,
    nRv,
    uMin: -Math.PI * R,
    uMax: Math.PI * R,
    vMin: -Hz / 2,
    vMax: Hz / 2,
    rayPowerPerMirror,
    cleanCosine,
    cleanAtm,
  };
}
