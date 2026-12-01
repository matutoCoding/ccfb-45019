import { describe, expect, it } from 'vitest';
import { aimPoint } from '../src/core/aiming';
import { traceFieldCPU } from '../src/core/raytrace-cpu';
import { generateLayoutForCount } from '../src/core/layout';
import { DEFAULT_AIM, DEFAULT_LAYOUT, DEFAULT_MIRROR, DEFAULT_PLANT, type AimConfig } from '../src/core/types';
import { normalize, DEG } from '../src/core/vec';

const PLANT = { ...DEFAULT_PLANT };
const MIRROR = { ...DEFAULT_MIRROR };
const sunDir = normalize({
  x: Math.sin(180 * DEG) * Math.cos(50 * DEG),
  y: Math.cos(180 * DEG) * Math.cos(50 * DEG),
  z: Math.sin(50 * DEG),
});

function trace(aim: AimConfig) {
  const { heliostats } = generateLayoutForCount(DEFAULT_LAYOUT, MIRROR.width, PLANT, 1500);
  const targets = heliostats.map((h) => aimPoint(h, PLANT, aim, 0));
  return traceFieldCPU(heliostats, PLANT, MIRROR, sunDir, targets, 950, {
    raysPerMirror: 36,
    sunDisk: true,
    nRu: 96,
    nRv: 32,
  });
}

describe('瞄准策略对光斑的影响', () => {
  it('中心单点瞄准: 光斑集中在吸热器中心高度', { timeout: 60000 }, () => {
    const r = trace({ ...DEFAULT_AIM, mode: 'center' });
    let vSum = 0;
    let w = 0;
    const dv = (r.vMax - r.vMin) / r.nRv;
    for (let y = 0; y < r.nRv; y++) {
      for (let x = 0; x < r.nRu; x++) {
        const f = r.fluxGrid[y * r.nRu + x];
        vSum += (r.vMin + (y + 0.5) * dv) * f;
        w += f;
      }
    }
    const centroid = vSum / w;
    expect(Math.abs(centroid)).toBeLessThan(2.5); // 距吸热器中心 < 2.5 m
  });

  it('竖直多点瞄准: 光斑沿高度铺开, 竖直方向标准差变大', { timeout: 60000 }, () => {
    const single = trace({ ...DEFAULT_AIM, mode: 'center' });
    const multi = trace({ ...DEFAULT_AIM, mode: 'vertical', zones: 5, spread: 0.9 });

    const spread = (r: typeof single) => {
      const dv = (r.vMax - r.vMin) / r.nRv;
      let sum = 0;
      let sum2 = 0;
      let w = 0;
      for (let y = 0; y < r.nRv; y++) {
        for (let x = 0; x < r.nRu; x++) {
          const f = r.fluxGrid[y * r.nRu + x];
          const v = r.vMin + (y + 0.5) * dv;
          sum += v * f;
          sum2 += v * v * f;
          w += f;
        }
      }
      return Math.sqrt(Math.max(0, sum2 / w - (sum / w) ** 2));
    };
    const sSingle = spread(single);
    const sMulti = spread(multi);
    console.log(`[aiming] 竖直标准差 single=${sSingle.toFixed(2)}m multi=${sMulti.toFixed(2)}m, peak single=${single.peakFlux.toFixed(0)} multi=${multi.peakFlux.toFixed(0)}`);
    expect(sMulti).toBeGreaterThan(sSingle * 1.2);
  });

  it('多点瞄准降低峰值能流 (相同总功率下光斑更均匀)', { timeout: 60000 }, () => {
    const single = trace({ ...DEFAULT_AIM, mode: 'center' });
    // spread = 0.6: 瞄准带落在吸热器高度范围内, 不产生边缘溢散
    const multi = trace({ ...DEFAULT_AIM, mode: 'vertical', zones: 5, spread: 0.6 });
    // 总命中功率应基本相当 (允许少量溢散)
    const pDiff = Math.abs(single.totalPowerW - multi.totalPowerW) / single.totalPowerW;
    expect(pDiff).toBeLessThan(0.12);
    console.log(`[aiming] 峰值能流 single=${single.peakFlux.toFixed(0)} multi=${multi.peakFlux.toFixed(0)} kW/m²`);
    expect(multi.peakFlux).toBeLessThan(single.peakFlux);
  });

  it('瞄准带越少越集中, 越多越铺开', { timeout: 60000 }, () => {
    const z2 = trace({ ...DEFAULT_AIM, mode: 'vertical', zones: 2, spread: 0.9 });
    const z7 = trace({ ...DEFAULT_AIM, mode: 'vertical', zones: 7, spread: 0.9 });
    expect(z7.peakFlux).toBeLessThan(z2.peakFlux);
  });

  it('所有瞄准模式的瞄准点都在吸热器侧壁上', () => {
    const { heliostats } = generateLayoutForCount(DEFAULT_LAYOUT, MIRROR.width, PLANT, 200);
    const R = PLANT.receiver.diameter / 2;
    const half = PLANT.receiver.height / 2;
    for (const mode of ['center', 'vertical', 'smart'] as const) {
      for (const h of heliostats) {
        const p = aimPoint(h, PLANT, { ...DEFAULT_AIM, mode, zones: 5, spread: 0.9 }, 0);
        expect(Math.abs(Math.hypot(p.x, p.y) - R)).toBeLessThan(1e-6);
        expect(p.z).toBeGreaterThanOrEqual(PLANT.towerHeight - half - 1e-6);
        expect(p.z).toBeLessThanOrEqual(PLANT.towerHeight + half + 1e-6);
        // 侧壁点必须位于朝向镜子的一侧: p 与镜位置同方位 (夹角 < 90°)
        expect(p.x * h.x + p.y * h.y).toBeGreaterThan(0);
      }
    }
  });

  it('smart 模式在周向引入切向偏移 (相对竖直模式)', () => {
    // 环形镜场里每面镜本来就瞄准自己近侧的侧壁点, 光斑天然铺满整圈,
    // 所以不能再用"周向标准差"衡量。这里直接检验 smart 的切向偏移量:
    // 部分镜子的瞄准点相对"镜-塔连线"有可见的角偏移。
    const { heliostats } = generateLayoutForCount(DEFAULT_LAYOUT, MIRROR.width, PLANT, 300);
    const R = PLANT.receiver.diameter / 2;
    let maxOffset = 0;
    let shifted = 0;
    for (const h of heliostats) {
      const baseTheta = Math.atan2(h.x, h.y);
      const p = aimPoint(h, PLANT, { ...DEFAULT_AIM, mode: 'smart', zones: 5, spread: 0.7 }, 0);
      const theta = Math.atan2(p.x, p.y);
      let d = theta - baseTheta;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      const offsetM = Math.abs(d) * R; // 弧长
      maxOffset = Math.max(maxOffset, offsetM);
      if (offsetM > 0.2) shifted++;
    }
    expect(shifted).toBeGreaterThan(heliostats.length * 0.5);
    expect(maxOffset).toBeGreaterThan(R * 0.3);
    // 偏移不得把瞄准点绕到背面 (弧长不超过 0.9R)
    expect(maxOffset).toBeLessThan(R * 0.9);
  });
});
