import type { Vec3 } from './vec';
import { DEG, add, dot, normalize, sub } from './vec';

/** ------------------------------------------------------------------
 * 太阳几何 (NREL SPA 的简化版本, 精度 < 0.05°, 对光热仿真足够)
 * 坐标系约定 —— 对全项目生效:
 *   X: 东 (East)   Y: 北 (North)   Z: 天顶 (Up)
 *   azimuth 从正北起算, 顺时针 (北=0, 东=90, 南=180, 西=270)
 * ---------------------------------------------------------------- */

const J2000 = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;

export function julianDay(utcMs: number): number {
  return utcMs / 86400000 + UNIX_EPOCH_JD;
}

export interface SunPosition {
  /** 太阳高度角 (rad) */
  elevation: number;
  /** 太阳方位角 (rad), 北=0, 顺时针 */
  azimuth: number;
  /** 单位向量: 从地面指向太阳 */
  vector: Vec3;
  /** 太阳-地球距离修正因子 (无量纲, 用于 DNI 修正) */
  earthSunDistanceFactor: number;
  /** 赤纬 (rad) */
  declination: number;
  /** 时角 (rad) */
  hourAngle: number;
}

/**
 * 计算太阳位置 (NREL SPA 主体项 + 常用简化太阳轨迹公式)。
 * 对 1900-2100 年, 高度角误差约 0.01°, 远优于光热仿真的需求。
 */
export function sunPosition(utcMs: number, latitudeDeg: number, longitudeDeg: number): SunPosition {
  const jd = julianDay(utcMs);
  const n = jd - J2000; // days from J2000
  const t = n / 36525.0; // Julian centuries
  const d = n; // days from J2000 by definition

  // 平黄经 / 平近点角 (deg)
  const L0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const M = (357.52911 + t * (35999.05029 - t * 0.0001537)) % 360;
  const Mr = M * DEG;
  const e = 0.016708634 - t * (0.000042037 + t * 0.0000001267);
  // 中心差 (deg)
  const C =
    Math.sin(Mr) * (1.914602 - t * (0.004817 + t * 0.000014)) +
    Math.sin(2 * Mr) * (0.019993 - t * 0.000101) +
    Math.sin(3 * Mr) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * t; // deg
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG); // apparent longitude

  // 黄赤交角 (deg)
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * DEG);

  // 赤纬 (rad)
  const sinDec = Math.sin(eps * DEG) * Math.sin(lambda * DEG);
  const declination = Math.asin(sinDec);

  // 均时差 (minutes)
  const y = Math.tan((eps / 2) * DEG) ** 2;
  const L0r = L0 * DEG;
  const eqTime =
    (4 *
      (y * Math.sin(2 * L0r) -
        2 * e * Math.sin(Mr) +
        4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) -
        0.5 * y * y * Math.sin(4 * L0r) -
        1.25 * e * e * Math.sin(2 * Mr))) /
    DEG;

  // UTC 当日 0 点
  const now = new Date(utcMs);
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const minutesOfDay =
    (utcMs - utcMidnightMs) / 60000;

  // 真太阳时 (minutes)
  const trueSolarTime = minutesOfDay + eqTime + 4 * longitudeDeg;
  let hourAngle = (trueSolarTime / 4 - 180) * DEG; // rad
  if (hourAngle < -Math.PI) hourAngle += 2 * Math.PI;

  const lat = latitudeDeg * DEG;
  const sinEl = Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle);
  const elevation = Math.asin(Math.max(-1, Math.min(1, sinEl)));

  // 方位角 (从北起算, 顺时针)
  const cosAz =
    (Math.sin(declination) - Math.sin(elevation) * Math.sin(lat)) / (Math.cos(elevation) * Math.cos(lat) + 1e-12);
  let azimuth = Math.acos(Math.max(-1, Math.min(1, cosAz)));
  if (hourAngle > 0) azimuth = 2 * Math.PI - azimuth;

  const vector: Vec3 = {
    x: Math.sin(azimuth) * Math.cos(elevation),
    y: Math.cos(azimuth) * Math.cos(elevation),
    z: Math.sin(elevation),
  };

  const earthSunDistanceFactor = 1 - 0.0334 * Math.cos(2 * Math.PI * (d / 365.25));

  return {
    elevation,
    azimuth,
    vector,
    earthSunDistanceFactor,
    declination,
    hourAngle,
  };
}

/** 太阳单位向量 (从地面指向太阳) */
export function sunVector(sun: SunPosition): Vec3 {
  return sun.vector;
}

/** 单面镜的跟踪法线: 平分太阳方向与目标点方向 */
export function trackingNormal(sunDir: Vec3, target: Vec3, mirrorPos: Vec3): Vec3 {
  const toTarget = normalize(sub(target, mirrorPos));
  return normalize(add(normalize(sunDir), toTarget));
}

/** 余弦效率: 入射光线与镜面法线夹角的余弦 */
export function cosineEfficiency(sunDir: Vec3, normal: Vec3): number {
  return Math.max(0, dot(normalize(sunDir), normalize(normal)));
}

/**
 * 解析单镜光学效率 (无阴影遮挡、无面形/跟踪误差时):
 *   eta = rho * cos(theta_i) * (1 - 单镜自身无遮挡) * atmo
 * 这里只算到达吸热器前的几何部分, 由调用方乘反射率/大气。
 */
export function analyticMirrorEfficiency(
  mirrorPos: Vec3,
  target: Vec3,
  sunDir: Vec3,
): { cosine: number; incidence: number; distance: number } {
  const n = trackingNormal(sunDir, target, mirrorPos);
  const sunN = normalize(sunDir);
  const incidence = Math.acos(Math.max(-1, Math.min(1, dot(n, sunN))));
  const cosine = Math.max(0, Math.cos(incidence));
  const distance = Math.sqrt(dot(sub(target, mirrorPos), sub(target, mirrorPos)));
  return { cosine, incidence, distance };
}

/**
 * 镜面反射后光束与目标方向的夹角 (镜面法线指向偏差时)。
 * 用于把面形误差/跟踪误差折算为反射光束的发散角。
 */
export function reflectedConeAngle(errorAngle: number): number {
  // 法线误差 delta 会产生 2*delta 的反射角偏差
  return 2 * errorAngle;
}
