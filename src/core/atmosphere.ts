import type { PlantConfig } from './types';

/**
 * 晴空 DNI 模型 (Hottel 晴空模型简化版, 中国西北高海拔晴天年均值可到 900+ W/m²)。
 * 返回 W/m² (法向直射辐照度)。
 */
export function clearSkyDNI(sunElevation: number, elevationM: number, clearness: number): number {
  if (sunElevation <= 0.017) return 0; // 太阳低于 ~1°
  const sinEl = Math.sin(sunElevation);
  // 大气质量
  const airMass = 1 / (sinEl + 0.50572 * Math.pow(sunElevation * (180 / Math.PI) + 6.07995, -1.6364));
  // 高海拔修正
  const altitudeFactor = 1 + 0.00014 * (elevationM - 100);
  // 基本 DNI (超过大气层的太阳辐照度 ~1361 W/m²)
  const extraterrestrial = 1361 * altitudeFactor;
  const dni = extraterrestrial * Math.pow(0.7, Math.pow(airMass, 0.678)) * (0.75 + 0.25 * clearness);
  return Math.max(0, dni);
}

/**
 * 大气衰减效率 (对镜-目标光程):
 * 采用 Sandia/Vittitoe-Biggs 模型:
 *   eta_atm = 0.99321 - 0.0001176*S + 1.97e-8*S²   (S: 镜-目标距离, m; 晴天)
 * 这是光热领域最常用的单参数经验式, 已与实测吻合良好。
 */
export function atmosphericAttenuation(distanceM: number, visibilityKm = 23, _elevationM = 1500): number {
  // 可见度修正: 能见度越低衰减越快 (相对 23km 基准)
  const visFactor = Math.pow(visibilityKm / 23, -1.0);
  const eta = 0.99321 - 0.0001176 * distanceM * visFactor + 1.97e-8 * distanceM * distanceM * visFactor;
  return Math.max(0.5, Math.min(1, eta));
}

export function solarZenithAltitude(plant: PlantConfig): number {
  // 电站海拔 (m), 默认 1500 (河西走廊/甘肃)
  void plant;
  return 1500;
}
