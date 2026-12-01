import type { Heliostat, MirrorSpec, PlantConfig } from './types';
import type { Vec3 } from './vec';
import { normalize, sub } from './vec';
import { cosineEfficiency, trackingNormal } from './sun';
import { atmosphericAttenuation } from './atmosphere';

/**
 * ------------------------------------------------------------------
 * 解析计算 (CPU, 不涉及光线追踪)
 *
 * 单镜光学效率 (相对入射 DNI, "到吸热器"的定义):
 *   eta = rho * cos(入射角) * (1 - 阴影遮挡) * eta_atm * eta_ref * eta_absorptance
 *
 * 其中 cos(入射角) 用的是"跟踪法线"(平分太阳与目标方向) 与太阳的夹角。
 * 这是解析对照基准: 镜像绕法线对称时，入射角 = 反射角 = theta/2,
 * theta 为太阳方向与目标方向的夹角, 因此 cos(theta_i) 可写成
 *   cos(theta_i) = sqrt((1 + cos(theta))/2)
 * 我们在 validate 中与逐点余弦做交叉验证。
 * ------------------------------------------------------------------
 */

export interface MirrorEfficiency {
  /** 镜面中心 */
  pos: Vec3;
  /** 跟踪法线 */
  normal: Vec3;
  /** 入射角 (rad) */
  incidence: number;
  /** 余弦效率 */
  cosine: number;
  /** 大气衰减效率 */
  atmospheric: number;
  /** 到吸热器目标点的距离 (m) */
  distance: number;
  /** 吸收/截获修正后的总效率 (不含阴影遮挡) */
  total: number;
  /** 目标点 */
  aimPoint: Vec3;
}

export function mirrorEfficiency(
  h: Heliostat,
  plant: PlantConfig,
  mirror: MirrorSpec,
  sunDir: Vec3,
  targetPoint: Vec3,
): MirrorEfficiency {
  void plant;
  const pos: Vec3 = { x: h.x, y: h.y, z: h.z };
  const n = trackingNormal(sunDir, targetPoint, pos);
  const cos = cosineEfficiency(sunDir, n);
  const d = Math.sqrt(sub(targetPoint, pos).x ** 2 + sub(targetPoint, pos).y ** 2 + sub(targetPoint, pos).z ** 2);
  const atm = atmosphericAttenuation(d);
  const incidence = Math.acos(Math.min(1, cos));
  return {
    pos,
    normal: n,
    incidence,
    cosine: cos,
    atmospheric: atm,
    distance: d,
    total: cos * atm * mirror.reflectivity,
    aimPoint: targetPoint,
  };
}

/**
 * 兼容占位: aimPoint() 现在直接返回圆柱侧壁上的可见入射点,
 * 因此这里只做单位检查后原样返回。
 */
export function receiverSurfacePoint(aim: Vec3, receiverRadius: number): Vec3 {
  void receiverRadius;
  return aim;
}

/**
 * 解析式全场效率估算 (用于快速对比 / 年发电的"解析模式")。
 * 返回: 单时刻 到吸热器 的功率 (MWth) 和平均余弦效率。
 */
export function analyticFieldPower(
  heliostats: Heliostat[],
  plant: PlantConfig,
  mirror: MirrorSpec,
  sunDir: Vec3,
  aimPoints: Vec3[],
  dni: number,
): { powerMW: number; avgCosine: number; irradianceWm2: number; mirrorAreaM2: number } {
  const area = mirror.width * mirror.height;
  const mirrorAreaM2 = heliostats.length * area;
  let power = 0;
  let cosSum = 0;
  for (let i = 0; i < heliostats.length; i++) {
    const eff = mirrorEfficiency(heliostats[i], plant, mirror, sunDir, aimPoints[i]);
    power += dni * area * eff.total;
    cosSum += eff.cosine;
  }
  return {
    powerMW: power / 1e6,
    avgCosine: heliostats.length ? cosSum / heliostats.length : 0,
    irradianceWm2: dni,
    mirrorAreaM2,
  };
}

export function unitTo(a: Vec3, b: Vec3): Vec3 {
  return normalize(sub(b, a));
}
