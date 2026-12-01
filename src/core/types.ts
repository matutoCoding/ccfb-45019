/** 项目公共数据类型与默认参数 */

export interface ReceiverConfig {
  /** 外圆筒吸热器: 直径 (m) */
  diameter: number;
  /** 吸热器高度 (m) */
  height: number;
  /** 峰值能流报警阈值 (kW/m²) */
  fluxLimit: number;
}

export interface PlantConfig {
  id: string;
  name: string;
  /** 纬度 (°, 北正) */
  latitude: number;
  /** 经度 (°, 东正) */
  longitude: number;
  /** 时区偏移 (h, 中国为 +8) */
  timezoneOffsetHours: number;
  /** 吸热器中心离地高度 (m) */
  towerHeight: number;
  receiver: ReceiverConfig;
  /** 晴空系数 0~1, 用于 DNI 计算 */
  clearness: number;
  /** 定日镜中心离地高度 (m) */
  mirrorCenterHeight: number;
}

export interface MirrorSpec {
  /** 镜面宽度 (m), 水平方向 */
  width: number;
  /** 镜面高度 (m) */
  height: number;
  /** 反射率 0~1 */
  reflectivity: number;
  /** 面形误差 (mrad, 法线角偏差标准差) */
  slopeErrorMrad: number;
  /** 跟踪误差 (mrad) */
  trackingErrorMrad: number;
}

export type LayoutKind = 'radial-staggered' | 'custom';

export interface LayoutConfig {
  kind: LayoutKind;
  /** 镜场内圈半径 (m) */
  innerRadius: number;
  /** 镜场外圈半径 (m) */
  outerRadius: number;
  /** 径向环间距 (m) */
  radialSpacing: number;
  /** 同环相邻镜中心弧长间距 (m) */
  azimuthSpacing: number;
  /** 首环方位角偏移 (°) */
  azimuthOffsetDeg: number;
  /** 是否隔环交错半个角间距 */
  stagger: boolean;
}

export interface Heliostat {
  id: number;
  x: number;
  y: number;
  /** 镜面中心高度 (m) */
  z: number;
}

export type AimMode = 'center' | 'vertical' | 'smart';

export interface AimConfig {
  mode: AimMode;
  /** 竖直方向瞄准点数量 (1~9) */
  zones: number;
  /** 瞄准点铺开范围占吸热器半高的比例 0~1 */
  spread: number;
}

export type SunDisk = 'point' | 'disk';

export interface RayTraceOptions {
  /** 每面镜发射的光线数 (平方数: 1,4,16,36,64,100) */
  raysPerMirror: number;
  /** 是否考虑太阳张角 */
  sunDisk: SunDisk;
}

export interface MonthlyEnergy {
  month: number;
  days: number;
  energyMWh: number;
  peakMW: number;
  efficiency: number;
  sunHours: number;
  dniEnergyKWhM2: number;
}

export interface AnnualResult {
  year: number;
  months: MonthlyEnergy[];
  energyMWh: number;
  capacityFactor: number;
  avgEfficiency: number;
  peakMW: number;
  runs: number;
  timeMs: number;
  raysPerMirror: number;
  stepMinutes: number;
}

export interface ScenarioSnapshot {
  id: string;
  name: string;
  createdAt: number;
  plant: PlantConfig;
  mirror: MirrorSpec;
  layout: LayoutConfig;
  aim: AimConfig;
  heliostats?: Heliostat[];
  summary?: {
    mirrorCount: number;
    fieldArea: number;
    designPowerMW: number;
    designEfficiency: number;
    peakFluxKWm2: number;
    annualEnergyGWh: number;
  };
  monthly?: MonthlyEnergy[];
}

export const DEFAULT_PLANT: PlantConfig = {
  id: 'plant-dunhuang-50mwt',
  name: '敦煌 50MWt 试验电站',
  latitude: 38.0,
  longitude: 94.1,
  timezoneOffsetHours: 8,
  towerHeight: 180,
  receiver: { diameter: 10, height: 14, fluxLimit: 1000 },
  clearness: 0.95,
  mirrorCenterHeight: 2.6,
};

export const DEFAULT_MIRROR: MirrorSpec = {
  width: 6,
  height: 6,
  reflectivity: 0.93,
  slopeErrorMrad: 2.5,
  trackingErrorMrad: 1.0,
};

export const DEFAULT_LAYOUT: LayoutConfig = {
  kind: 'radial-staggered',
  innerRadius: 110,
  outerRadius: 450,
  radialSpacing: 10,
  azimuthSpacing: 12,
  azimuthOffsetDeg: 0,
  stagger: true,
};

export const DEFAULT_AIM: AimConfig = {
  mode: 'center',
  zones: 5,
  spread: 0.7,
};

export const DEFAULT_RAYTRACE: RayTraceOptions = {
  raysPerMirror: 64,
  sunDisk: 'disk',
};

export const TOTAL_MIRROR_AREA = (m: MirrorSpec) => m.width * m.height;

/** 总面积 (m²) */
export const totalMirrorArea = TOTAL_MIRROR_AREA;
