import { describe, expect, it } from 'vitest';
import { sunPosition, trackingNormal, cosineEfficiency, analyticMirrorEfficiency } from '../src/core/sun';
import { aimPoint } from '../src/core/aiming';
import { receiverSurfacePoint, mirrorEfficiency } from '../src/core/analytic';
import { DEFAULT_AIM, DEFAULT_MIRROR, DEFAULT_PLANT } from '../src/core/types';
import { dot, normalize, sub, DEG } from '../src/core/vec';

const PLANT = { ...DEFAULT_PLANT };
const MIRROR = { ...DEFAULT_MIRROR };
const lat = PLANT.latitude;
const lon = PLANT.longitude;

describe('太阳位置 (NREL 简化)', () => {
  /** 在给定 UTC 日内搜索最大高度角时刻 (真太阳时正午) */
  const trueNoon = (utcDayMs: number): { ms: number; elDeg: number } => {
    let best = { ms: utcDayMs, elDeg: -90 };
    for (let min = 0; min < 24 * 60; min += 1) {
      const ms = utcDayMs + min * 60_000;
      const s = sunPosition(ms, lat, lon);
      const el = s.elevation / DEG;
      if (el > best.elDeg) best = { ms, elDeg: el };
    }
    return best;
  };

  it('春分正午: 高度角 ≈ 90° - 纬度', () => {
    const noon = trueNoon(Date.UTC(2026, 2, 20));
    expect(Math.abs(noon.elDeg - (90 - lat))).toBeLessThan(0.5);
  });

  it('夏至正午高度角 ≈ 90 - 纬度 + 23.44', () => {
    const noon = trueNoon(Date.UTC(2026, 5, 21));
    expect(Math.abs(noon.elDeg - (90 - lat + 23.44))).toBeLessThan(0.35);
  });

  it('冬至正午高度角 ≈ 90 - 纬度 - 23.44', () => {
    const noon = trueNoon(Date.UTC(2026, 11, 21));
    expect(Math.abs(noon.elDeg - (90 - lat - 23.44))).toBeLessThan(0.35);
  });

  it('真太阳时正午时角 ≈ 0', () => {
    const noon = trueNoon(Date.UTC(2026, 8, 15));
    const s = sunPosition(noon.ms, lat, lon);
    expect(Math.abs(s.hourAngle / DEG)).toBeLessThan(0.1);
  });

  it('上午时角为负, 下午为正 (北半球向西日照)', () => {
    const day = Date.UTC(2026, 2, 20);
    const morning = sunPosition(day + 2 * 3600_000, lat, lon);
    const afternoon = sunPosition(day + 9 * 3600_000, lat, lon);
    expect(morning.hourAngle).toBeLessThan(0);
    expect(afternoon.hourAngle).toBeGreaterThan(0);
  });

  it('正午前后太阳方位角: 上午偏东, 下午偏西', () => {
    const noon = trueNoon(Date.UTC(2026, 2, 20));
    const am = sunPosition(noon.ms - 2 * 3600_000, lat, lon);
    const pm = sunPosition(noon.ms + 2 * 3600_000, lat, lon);
    // 方位角从北顺时针: 东 < 180 < 西
    expect((am.azimuth / DEG)).toBeLessThan(180);
    expect((pm.azimuth / DEG)).toBeGreaterThan(180);
  });

  it('太阳方向为单位向量, z 分量 = sin(高度角)', () => {
    for (let m = 0; m < 12; m++) {
      const utc = Date.UTC(2026, m, 15, 4, 0);
      const s = sunPosition(utc, lat, lon);
      const v = s.vector;
      expect(Math.abs(Math.sqrt(dot(v, v)) - 1)).toBeLessThan(1e-9);
      expect(Math.abs(dot(v, { x: 0, y: 0, z: 1 }) - Math.sin(s.elevation))).toBeLessThan(1e-9);
    }
  });

  it('日地距离修正因子在 0.967~1.033 之间', () => {
    for (let m = 0; m < 12; m++) {
      const s = sunPosition(Date.UTC(2026, m, 15), lat, lon);
      expect(s.earthSunDistanceFactor).toBeGreaterThan(0.96);
      expect(s.earthSunDistanceFactor).toBeLessThan(1.04);
    }
  });
});

describe('跟踪法线与余弦效率', () => {
  it('法线平分太阳方向与目标方向', () => {
    const sun = normalize({ x: 0.3, y: 0.5, z: 0.8 });
    const pos = { x: 300, y: 100, z: 2.6 };
    const target = { x: 0, y: 0, z: 180 };
    const n = trackingNormal(sun, target, pos);
    const toT = normalize(sub(target, pos));
    // 两个方向与法线的夹角应相等
    const a1 = Math.acos(dot(n, sun));
    const a2 = Math.acos(dot(n, toT));
    expect(Math.abs(a1 - a2)).toBeLessThan(1e-9);
  });

  it('追踪反射定律: 反射方向与目标方向一致', () => {
    const sun = normalize({ x: 0.4, y: -0.2, z: 0.9 });
    const pos = { x: 150, y: -300, z: 2.6 };
    const target = { x: 0, y: 0, z: 175 };
    const n = trackingNormal(sun, target, pos);
    const d = dot(sun, n);
    const r = normalize(sub({ x: 2 * d * n.x, y: 2 * d * n.y, z: 2 * d * n.z }, sun));
    const toT = normalize(sub(target, pos));
    expect(1 - dot(r, toT)).toBeLessThan(1e-12);
  });

  it('镜像对称时 cos(入射角) = sqrt((1+cosθ)/2), θ 为太阳-目标夹角', () => {
    const sun = normalize({ x: 0.1, y: 0.5, z: 0.86 });
    for (let i = 0; i < 50; i++) {
      const ang = (i / 50) * Math.PI * 2;
      const pos = { x: 400 * Math.cos(ang), y: 400 * Math.sin(ang), z: 2.6 };
      const target = { x: 0, y: 0, z: 180 };
      const res = analyticMirrorEfficiency(pos, target, sun);
      const cosTheta = dot(sun, normalize(sub(target, pos)));
      const expected = Math.sqrt((1 + cosTheta) / 2);
      expect(Math.abs(res.cosine - expected)).toBeLessThan(1e-9);
    }
  });

  it('目标点在正上方时余弦效率有闭式解', () => {
    // 镜面中心在地面, 目标在正上方: 入射光是垂直进来的 (太阳在正上方)
    // n = normalize(up + up) = up, cos = 1
    const pos = { x: 0, y: 0, z: 0 };
    const target = { x: 0, y: 0, z: 10 };
    const sun = { x: 0, y: 0, z: 1 };
    expect(cosineEfficiency(sun, trackingNormal(sun, target, pos))).toBeCloseTo(1, 12);
  });
});

describe('瞄准点与吸热器表面', () => {
  it('瞄准点位于圆柱面上 (center 模式)', () => {
    const R = PLANT.receiver.diameter / 2;
    const zMin = PLANT.towerHeight - PLANT.receiver.height / 2;
    const zMax = PLANT.towerHeight + PLANT.receiver.height / 2;
    for (const [x, y] of [[100, 100], [-300, 120], [0, 400], [50, -280]]) {
      const h = { id: 0, x, y, z: 2.6 };
      const p = aimPoint(h, PLANT, DEFAULT_AIM, 0);
      // 瞄准点是吸热器圆柱侧壁上的可见入射点 (半径 = R, 高度在范围内)
      expect(Math.abs(Math.hypot(p.x, p.y) - R)).toBeLessThan(1e-6);
      expect(p.z).toBeGreaterThanOrEqual(zMin - 1e-6);
      expect(p.z).toBeLessThanOrEqual(zMax + 1e-6);
    }
  });

  it('multi-aiming 竖直铺开各镜目标高度不同', () => {
    const hs = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ id: i, x: 200 + i * 7, y: 200 - i * 13, z: 2.6 }));
    const cfg = { ...DEFAULT_AIM, mode: 'vertical' as const, zones: 5, spread: 0.8 };
    const zs = hs.map((h) => aimPoint(h, PLANT, cfg, 0).z);
    const uniq = new Set(zs.map((z) => z.toFixed(2)));
    expect(uniq.size).toBeGreaterThan(1);
    for (const z of zs) {
      expect(z).toBeGreaterThanOrEqual(PLANT.towerHeight - PLANT.receiver.height / 2 - 1e-6);
      expect(z).toBeLessThanOrEqual(PLANT.towerHeight + PLANT.receiver.height / 2 + 1e-6);
    }
  });

  it('receiverSurfacePoint 把点投影到圆柱面', () => {
    const p = receiverSurfacePoint({ x: 3, y: 4, z: 180 }, 5);
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(5, 9);
    expect(p.z).toBe(180);
  });
});

describe('单镜光学效率 (解析链)', () => {
  it('效率 = 反射率 × 余弦 × 大气, 且各因子在物理范围内', () => {
    const sun = normalize({ x: 0.2, y: 0.7, z: 0.68 });
    for (const [x, y] of [[100, 100], [-200, 300], [350, -100]]) {
      const h = { id: 0, x, y, z: 2.6 };
      const t = receiverSurfacePoint(aimPoint(h, PLANT, DEFAULT_AIM, 0), PLANT.receiver.diameter / 2);
      const e = mirrorEfficiency(h, PLANT, MIRROR, sun, t);
      expect(e.cosine).toBeGreaterThan(0);
      expect(e.cosine).toBeLessThanOrEqual(1);
      expect(e.atmospheric).toBeGreaterThan(0.8);
      expect(e.atmospheric).toBeLessThanOrEqual(1);
      expect(e.total).toBeCloseTo(e.cosine * e.atmospheric * MIRROR.reflectivity, 12);
    }
  });

  it('入射角等于太阳与目标方向夹角的一半', () => {
    const sun = normalize({ x: 0.15, y: 0.6, z: 0.79 });
    for (const [x, y] of [[150, 250], [-320, 40], [60, -400]]) {
      const h = { id: 0, x, y, z: 2.6 };
      const t = receiverSurfacePoint(aimPoint(h, PLANT, DEFAULT_AIM, 0), PLANT.receiver.diameter / 2);
      const e = mirrorEfficiency(h, PLANT, MIRROR, sun, t);
      const theta = Math.acos(dot(sun, normalize(sub(t, { x, y, z: h.z }))));
      expect(Math.abs(e.incidence - theta / 2)).toBeLessThan(1e-9);
    }
  });
});
