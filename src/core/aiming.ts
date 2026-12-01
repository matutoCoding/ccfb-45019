import type { AimConfig, Heliostat, PlantConfig } from './types';
import type { Vec3 } from './vec';
import { clamp } from './vec';

/**
 * 瞄准策略 (multi-aiming)
 *
 * 定日镜瞄准的是**吸热器圆柱侧壁上的目标点**, 而不是圆柱轴线上的点。
 * 两者差别很大: 从 200~450 m 外的镜子看, 吸热器半径 5 m 对应约
 *   Δz = R · (H_mirror / r_horizontal) ≈ 5 × 180 / 300 ≈ 3 m
 * 的高度差, 若瞄准轴线点, 光斑会系统性下沉数米。
 *
 *   - center   : 全部镜子瞄准吸热器中心高度 z = H
 *   - vertical : 按镜场方位/距离分到 zones 个高度带, 光斑沿高度摊开
 *   - smart    : 在 vertical 基础上, 再让相邻镜在周向 (切向) 错开
 *
 * 返回: 吸热器侧壁上、朝向该镜的可见点 (半径 = R, 高度 = 目标高度)。
 */
export function aimPoint(h: Heliostat, plant: PlantConfig, cfg: AimConfig, sunAzimuth: number): Vec3 {
  void sunAzimuth;
  const R = plant.receiver.diameter / 2;
  const half = plant.receiver.height / 2;
  const r = Math.hypot(h.x, h.y);

  // 镜在场上的方位角 (atan2(x, y)); 吸热器外圆筒的吸光面朝外,
  // 因此镜子应瞄准"朝向自己"的那一侧: θ 就是镜子自身的方位角。
  const theta0 = Math.atan2(h.x, h.y);
  // 切向单位向量 (用于 smart 模式的周向铺开)
  const _tx = -Math.cos(theta0);
  const _ty = Math.sin(theta0);
  void _tx;
  void _ty;

  let zTarget = plant.towerHeight;
  let tangential = 0;

  if (cfg.mode !== 'center' && cfg.zones > 1) {
    const zones = clamp(Math.round(cfg.zones), 1, 9);
    const span = Math.abs(cfg.spread) <= 1 ? cfg.spread : 1;
    const az = Math.atan2(h.x, h.y);
    // 确定性的伪随机分带: 相邻镜落入不同瞄准带
    const seed = (Math.sin(az * 3.0 + r * 0.013) + 1) * 0.5;
    const k = Math.floor(seed * zones);
    const frac = (k + 0.5) / zones; // 0..1
    zTarget = plant.towerHeight + (frac - 0.5) * 2 * half * span;

    if (cfg.mode === 'smart') {
      // 周向错开: 相邻镜的瞄准点沿圆周方向偏移一段弧长 (限制在 ±45° 内,
      // 否则瞄准点会绕到背面而不可见)
      const lateral = (Math.sin(az * 5.0) + 1) * 0.5 - 0.5;
      tangential = lateral * R * 0.8;
    }
  }

  zTarget = clamp(zTarget, plant.towerHeight - half, plant.towerHeight + half);

  // 侧壁点: 以镜子自身方位角为基准, 沿圆周方向偏移 tangential / R 弧度
  const theta = theta0 + (r > 1e-9 ? tangential / R : 0);
  return {
    x: R * Math.sin(theta),
    y: R * Math.cos(theta),
    z: zTarget,
  };
}

/** 兼容旧接口: 现在 aimPoint 已直接返回侧壁点 */
export function visibleReceiverPoint(_h: Heliostat, _plant: PlantConfig, axisPoint: Vec3): Vec3 {
  return axisPoint;
}
