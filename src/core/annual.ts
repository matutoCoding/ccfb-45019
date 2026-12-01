import type {
  AimConfig,
  AnnualResult,
  Heliostat,
  MirrorSpec,
  MonthlyEnergy,
  PlantConfig,
} from './types';
import type { Vec3 } from './vec';
import { DEG } from './vec';
import { sunPosition } from './sun';
import { clearSkyDNI } from './atmosphere';
import { aimPoint } from './aiming';
import { analyticFieldPower, receiverSurfacePoint, mirrorEfficiency } from './analytic';

/**
 * 年度发电量计算:
 *  - 默认按"每月 15 日, 全天每 20 分钟"共 12 × 36 个时刻快速扫描 (可在 UI 调整)
 *  - 每个时刻计算解析效率 (余弦 × 大气 × 反射率), 不计光线追踪 (光线追踪很贵,
 *    年发电量扫描用解析效率 × 平均截获率校正 —— 截获率在"吸热器望远镜"页标定)
 *  - 结果按"设计容量 MWth"折算, 并给出逐月效率
 */
export interface AnnualOptions {
  year: number;
  /** 采样步长 (分钟) */
  stepMinutes: number;
  /** 计算时段 (真太阳时小时) */
  startHour: number;
  endHour: number;
  /** 是否每天只取一个时刻 (快速预览) */
  fastPreview?: boolean;
  /** 截获率 (光线追踪在该时刻的命中率), 默认 0.95 */
  interceptFactor?: number;
  /** 是否用已算好的固定截获率替代 (年扫描不重新追踪) */
  useAnalyticOnly?: boolean;
  onProgress?: (frac: number, label: string) => void;
}

export interface AnnualComputation {
  result: AnnualResult;
  /** 逐月镜场效率 */
  monthlyEfficiency: number[];
  /**
   * 每个采样时刻的功率 (MWth), 供曲线图使用。
   * solarHour 为该月的真太阳时 (小时, 含小数), month 为 1~12。
   * 注意: 对凌晨/傍晚的采样, 由真太阳时换算出的 UTC 时间戳可能落到
   * 前一日/次日, 因此绘图不能按 UTC 日期分组, 必须用这里显式的 month。
   */
  samples: { t: number; powerMW: number; dni: number; efficiency: number; sunEl: number; solarHour: number; month: number }[];
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** 把指定年月的真太阳时转换为 UTC 毫秒 (近似: 忽略均时差对采样时刻的偏移) */
export function localSolarTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number, // 真太阳时
  longitudeDeg: number,
): number {
  // 真太阳时 = UTC + 经度/15 + EoT/60; 这里按标准时角反推, 忽略 EoT ≈ ±16min
  const utcHours = hour - longitudeDeg / 15;
  return Date.UTC(year, month - 1, day) + utcHours * 3600_000;
}

export function computeMonthlyEnergy(
  plantMonth: { days: number; month: number },
  heliostats: Heliostat[],
  plant: PlantConfig,
  mirror: MirrorSpec,
  aim: AimConfig,
  opts: AnnualOptions,
  year: number,
): { energyMWh: number; peakMW: number; efficiency: number; sunHours: number; dniEnergyKWhM2: number } {
  const area = mirror.width * mirror.height;
  const totalArea = heliostats.length * area;
  const intercept = opts.interceptFactor ?? 0.95;
  const step = opts.stepMinutes;
  const stepHours = step / 60;

  let energyWh = 0;
  let peakW = 0;
  let dniSum = 0; // W/m² × h
  let sunHours = 0;
  let idealWh = 0;

  const day = 15;
  const dayMs = Date.UTC(year, plantMonth.month - 1, day);

  for (let h = opts.startHour; h <= opts.endHour; h += stepHours) {
    const utcMs = localSolarTimeToUtc(year, plantMonth.month, day, h, plant.longitude);
    const sun = sunPosition(utcMs, plant.latitude, plant.longitude);
    void dayMs;
    if (sun.elevation <= 0.017) continue;

    const dni = clearSkyDNI(sun.elevation, 1500, plant.clearness);
    if (dni <= 0) continue;

    // 瞄准点
    const targets: Vec3[] = new Array(heliostats.length);
    for (let i = 0; i < heliostats.length; i++) {
      const t = aimPoint(heliostats[i], plant, aim, sun.azimuth);
      targets[i] = receiverSurfacePoint(t, plant.receiver.diameter / 2);
    }
    const res = analyticFieldPower(heliostats, plant, mirror, sun.vector, targets, dni);
    const powerW = res.powerMW * 1e6 * intercept;

    energyWh += powerW * stepHours;
    peakW = Math.max(peakW, powerW);
    sunHours += stepHours;

    // DNI 直射能量 (水平投影后用 DNI×cos(zenith) 才是地面, 这里统计法向)
    dniSum += dni * stepHours;
    idealWh += dni * totalArea * stepHours;
  }

  const energyMWh = energyWh / 1e6;
  return {
    energyMWh,
    peakMW: peakW / 1e6,
    efficiency: idealWh > 0 ? energyWh / idealWh : 0,
    sunHours,
    dniEnergyKWhM2: dniSum / 1000,
  };
}

export async function computeAnnual(
  heliostats: Heliostat[],
  plant: PlantConfig,
  mirror: MirrorSpec,
  aim: AimConfig,
  opts: AnnualOptions,
): Promise<AnnualComputation> {
  const months: MonthlyEnergy[] = [];
  const monthlyEfficiency: number[] = [];
  const samples: AnnualComputation['samples'] = [];
  const t0 = performance.now();
  let runs = 0;

  for (let m = 1; m <= 12; m++) {
    opts.onProgress?.((m - 1) / 12, `计算 ${m} 月…`);
    const days = MONTH_DAYS[m - 1] + (m === 2 && isLeap(opts.year) ? 1 : 0);
    const r = computeMonthlyEnergy({ days, month: m }, heliostats, plant, mirror, aim, opts, opts.year);
    runs += Math.ceil((opts.endHour - opts.startHour) / (opts.stepMinutes / 60));
    months.push({
      month: m,
      days,
      energyMWh: r.energyMWh * days,
      peakMW: r.peakMW,
      efficiency: r.efficiency,
      sunHours: r.sunHours * days,
      dniEnergyKWhM2: r.dniEnergyKWhM2 * days,
    });
    monthlyEfficiency.push(r.efficiency);
    // 给出该月代表日的功率曲线 (再算一遍, 用于采样曲线)
    const curve = sampleDayCurve(heliostats, plant, mirror, aim, opts, opts.year, m, 15);
    samples.push(...curve);
  }

  const totalMWh = months.reduce((s, m) => s + m.energyMWh, 0);
  const annualEfficiency = months.reduce((s, m) => s + m.efficiency, 0) / 12;

  const result: AnnualResult = {
    year: opts.year,
    months,
    energyMWh: totalMWh,
    capacityFactor: 0, // 由 UI 依据额定功率折算
    avgEfficiency: annualEfficiency,
    peakMW: Math.max(...months.map((m) => m.peakMW), 0),
    runs,
    timeMs: performance.now() - t0,
    raysPerMirror: 0,
    stepMinutes: opts.stepMinutes,
  };
  return { result, monthlyEfficiency, samples };
}

/** 单日功率曲线 (用于图表) */
export function sampleDayCurve(
  heliostats: Heliostat[],
  plant: PlantConfig,
  mirror: MirrorSpec,
  aim: AimConfig,
  opts: AnnualOptions,
  year: number,
  month: number,
  day: number,
): AnnualComputation['samples'] {
  const out: AnnualComputation['samples'] = [];
  const stepHours = opts.stepMinutes / 60;
  const intercept = opts.interceptFactor ?? 0.95;
  for (let h = opts.startHour; h <= opts.endHour; h += stepHours) {
    const utcMs = localSolarTimeToUtc(year, month, day, h, plant.longitude);
    const sun = sunPosition(utcMs, plant.latitude, plant.longitude);
    if (sun.elevation <= 0.017) continue;
    const dni = clearSkyDNI(sun.elevation, 1500, plant.clearness);
    if (dni <= 0) continue;
    const targets: Vec3[] = new Array(heliostats.length);
    for (let i = 0; i < heliostats.length; i++) {
      targets[i] = receiverSurfacePoint(aimPoint(heliostats[i], plant, aim, sun.azimuth), plant.receiver.diameter / 2);
    }
    const res = analyticFieldPower(heliostats, plant, mirror, sun.vector, targets, dni);
    let sumEff = 0;
    for (let i = 0; i < heliostats.length; i++) {
      sumEff += mirrorEfficiency(heliostats[i], plant, mirror, sun.vector, targets[i]).total;
    }
    const eff = heliostats.length ? (sumEff / heliostats.length) * intercept : 0;
    out.push({
      t: utcMs,
      powerMW: res.powerMW * intercept,
      dni,
      efficiency: eff,
      sunEl: sun.elevation / DEG,
      solarHour: h,
      month,
    });
  }
  return out;
}
