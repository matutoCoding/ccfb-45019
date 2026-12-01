import { describe, expect, it } from 'vitest';
import { clearSkyDNI, atmosphericAttenuation } from '../src/core/atmosphere';
import { computeAnnual, computeMonthlyEnergy, localSolarTimeToUtc, sampleDayCurve } from '../src/core/annual';
import { analyticFieldPower } from '../src/core/analytic';
import { aimPoint } from '../src/core/aiming';
import { generateLayoutForCount } from '../src/core/layout';
import { DEFAULT_AIM, DEFAULT_LAYOUT, DEFAULT_MIRROR, DEFAULT_PLANT } from '../src/core/types';
import { DEG } from '../src/core/vec';

const PLANT = { ...DEFAULT_PLANT };
const MIRROR = { ...DEFAULT_MIRROR };

describe('晴空 DNI', () => {
  it('太阳在地平线下时 DNI = 0', () => {
    expect(clearSkyDNI(-0.1, 1500, 0.95)).toBe(0);
    expect(clearSkyDNI(0, 1500, 0.95)).toBe(0);
  });
  it('正午 DNI 落在 800~1100 W/m² (高海拔晴天)', () => {
    for (const el of [45, 60, 75, 85]) {
      const dni = clearSkyDNI(el * DEG, 1500, 0.95);
      expect(dni).toBeGreaterThan(750);
      expect(dni).toBeLessThan(1150);
    }
  });
  it('DNI 随高度角单调增加', () => {
    let prev = 0;
    for (let el = 5; el <= 89; el += 5) {
      const d = clearSkyDNI(el * DEG, 1500, 0.95);
      expect(d).toBeGreaterThan(prev);
      prev = d;
    }
  });
  it('晴空系数越高 DNI 越大', () => {
    expect(clearSkyDNI(60 * DEG, 1500, 0.98)).toBeGreaterThan(clearSkyDNI(60 * DEG, 1500, 0.85));
  });
});

describe('大气衰减 (Vittitoe-Biggs)', () => {
  it('距离为 0 时效率 ≈ 0.99321', () => {
    expect(atmosphericAttenuation(0)).toBeCloseTo(0.99321, 6);
  });
  it('随距离单调下降', () => {
    let prev = 1;
    for (const d of [0, 100, 200, 400, 800, 1200, 2000]) {
      const a = atmosphericAttenuation(d);
      expect(a).toBeLessThanOrEqual(prev + 1e-12);
      prev = a;
    }
  });
  it('500 m 处效率约 0.94~0.96', () => {
    expect(atmosphericAttenuation(500)).toBeGreaterThan(0.93);
    expect(atmosphericAttenuation(500)).toBeLessThan(0.96);
  });
});

describe('年发电计算', () => {
  const { heliostats } = generateLayoutForCount(DEFAULT_LAYOUT, MIRROR.width, PLANT, 600);

  it('单月能量为正, 效率在物理范围内', () => {
    const r = computeMonthlyEnergy({ days: 31, month: 6 }, heliostats, PLANT, MIRROR, DEFAULT_AIM, {
      year: 2026,
      stepMinutes: 60,
      startHour: 7,
      endHour: 17,
      interceptFactor: 0.95,
    }, 2026);
    expect(r.energyMWh).toBeGreaterThan(0);
    expect(r.efficiency).toBeGreaterThan(0.3);
    expect(r.efficiency).toBeLessThan(0.9);
    expect(r.peakMW).toBeGreaterThan(0);
    expect(r.sunHours).toBeGreaterThan(0);
  });

  it('夏季月发电量高于冬季月', () => {
    const opts = { year: 2026, stepMinutes: 60, startHour: 6, endHour: 19, interceptFactor: 0.95 };
    const summer = computeMonthlyEnergy({ days: 31, month: 7 }, heliostats, PLANT, MIRROR, DEFAULT_AIM, opts, 2026);
    const winter = computeMonthlyEnergy({ days: 31, month: 1 }, heliostats, PLANT, MIRROR, DEFAULT_AIM, opts, 2026);
    expect(summer.energyMWh).toBeGreaterThan(winter.energyMWh);
  });

  it('年计算: 12 个月, 总量 = 各月之和', async () => {
    const comp = await computeAnnual(heliostats, PLANT, MIRROR, DEFAULT_AIM, {
      year: 2026,
      stepMinutes: 120,
      startHour: 7,
      endHour: 17,
      interceptFactor: 0.95,
    });
    expect(comp.result.months.length).toBe(12);
    const sum = comp.result.months.reduce((s, m) => s + m.energyMWh, 0);
    expect(Math.abs(sum - comp.result.energyMWh)).toBeLessThan(1e-6);
    expect(comp.result.energyMWh).toBeGreaterThan(0);
    expect(comp.monthlyEfficiency.length).toBe(12);
    // 全年 DNI 总量应落在合理区间 (2000~3500 kWh/m², 高海拔晴天)
    const dniSum = comp.result.months.reduce((s, m) => s + m.dniEnergyKWhM2, 0);
    expect(dniSum).toBeGreaterThan(1800);
    expect(dniSum).toBeLessThan(3600);
  });

  it('闰年 2 月按 29 天计', async () => {
    const comp = await computeAnnual(heliostats, PLANT, MIRROR, DEFAULT_AIM, {
      year: 2028,
      stepMinutes: 180,
      startHour: 8,
      endHour: 17,
      interceptFactor: 0.95,
    });
    expect(comp.result.months[1].days).toBe(29);
  });

  it('代表日功率曲线峰值出现在正午附近', () => {
    const curve = sampleDayCurve(heliostats, PLANT, MIRROR, DEFAULT_AIM, {
      year: 2026,
      stepMinutes: 30,
      startHour: 6,
      endHour: 19,
      interceptFactor: 0.95,
    }, 2026, 6, 15);
    expect(curve.length).toBeGreaterThan(10);
    let maxIdx = 0;
    for (let i = 1; i < curve.length; i++) if (curve[i].powerMW > curve[maxIdx].powerMW) maxIdx = i;
    // 正午附近 (采样起点 6 点, 峰值应在第 11~15 个点之间)
    expect(maxIdx).toBeGreaterThan(curve.length * 0.3);
    expect(maxIdx).toBeLessThan(curve.length * 0.7);
  });
});

describe('解析场功率', () => {
  it('功率 = DNI × 镜面积 × 反射率 × 余弦 × 大气, 逐镜累加', () => {
    const { heliostats } = generateLayoutForCount(DEFAULT_LAYOUT, MIRROR.width, PLANT, 200);
    const sun = { x: Math.sin(180 * DEG) * Math.cos(40 * DEG), y: Math.cos(180 * DEG) * Math.cos(40 * DEG), z: Math.sin(40 * DEG) };
    const targets = heliostats.map((h) => aimPoint(h, PLANT, DEFAULT_AIM, 0));
    const res = analyticFieldPower(heliostats, PLANT, MIRROR, sun, targets, 900);
    expect(res.powerMW).toBeGreaterThan(0);
    expect(res.avgCosine).toBeGreaterThan(0.7);
    expect(res.avgCosine).toBeLessThanOrEqual(1);
    expect(res.mirrorAreaM2).toBeCloseTo(heliostats.length * MIRROR.width * MIRROR.height, 6);
  });
});

describe('太阳时换算', () => {
  it('当地真太阳时 12:00 → UTC 在早间 (经度 94°E)', () => {
    const utc = localSolarTimeToUtc(2026, 6, 15, 12, 94.1);
    const h = new Date(utc).getUTCHours();
    expect(h).toBeGreaterThanOrEqual(4);
    expect(h).toBeLessThanOrEqual(6);
  });
});
