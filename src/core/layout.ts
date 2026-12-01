import type { Heliostat, LayoutConfig, PlantConfig } from './types';
import { DEG } from './vec';

interface Ring {
  radius: number;
  count: number;
  phase: number;
}

/** 相邻环之间不重叠所需的最小径向间距 */
export function minRadialSpacing(mirrorWidth: number, _azimuthSpacing: number, _radius: number): number {
  // 弧长间距 ≈ azimuthSpacing, 两环错开半个角间距时, 径向间距至少 mirrorHeight
  return Math.max(mirrorWidth, mirrorWidth);
}

/**
 * 径向交错 (staggered radial) 镜场排布 —— 光热电站最常见的 camp/径向布局。
 *
 * 规则:
 *  1. 环半径从 innerRadius 到 outerRadius, 按 radialSpacing 递增;
 *  2. 每环镜子数 = floor(2πr / azimuthSpacing), 保证弧长间距 ≥ azimuthSpacing,
 *     且相邻镜不碰 (间距 ≥ 镜宽 + 间隙);
 *  3. 每隔一环, 方位角错开半个角步长, 形成交错排布, 避免"阴影槽";
 *  4. 自动剔除与塔过近 (小于最小安全半径) 或无解 (count<3) 的环。
 */
export function generateRadialStaggeredLayout(
  cfg: LayoutConfig,
  mirrorWidth: number,
  plant: PlantConfig,
): Heliostat[] {
  const rings: Ring[] = [];
  // 相邻环的最小间距: 镜高 + 安全间隙, 防止环间遮挡
  const radialStep = Math.max(cfg.radialSpacing, mirrorWidth + 2);
  const maxAngleGap = Math.max(cfg.azimuthSpacing, mirrorWidth + 2);

  let ringIndex = 0;
  for (let r = cfg.innerRadius; r <= cfg.outerRadius + 1e-6; r += radialStep) {
    // 防止镜子离塔太近 (塔基半径)
    if (r < 40) {
      ringIndex++;
      continue;
    }
    const circ = 2 * Math.PI * r;
    const count = Math.floor(circ / maxAngleGap);
    if (count < 3) {
      ringIndex++;
      continue;
    }
    const phase = cfg.azimuthOffsetDeg * DEG + (cfg.stagger && ringIndex % 2 === 1 ? Math.PI / count : 0);
    rings.push({ radius: r, count, phase });
    ringIndex++;
  }

  const heliostats: Heliostat[] = [];
  let id = 0;
  for (const ring of rings) {
    for (let k = 0; k < ring.count; k++) {
      const theta = ring.phase + (2 * Math.PI * k) / ring.count;
      // 方位角从北起算, 顺时针: x = r*sin, y = r*cos
      heliostats.push({
        id: id++,
        x: ring.radius * Math.sin(theta),
        y: ring.radius * Math.cos(theta),
        z: plant.mirrorCenterHeight,
      });
    }
  }
  return heliostats;
}

/**
 * 按目标镜子数量生成径向交错排布 (自动调整外圈半径)。
 * 用于快速生成测试镜场 (如 5000 面)。
 */
export function generateLayoutForCount(
  cfg: LayoutConfig,
  mirrorWidth: number,
  plant: PlantConfig,
  targetCount: number,
): { heliostats: Heliostat[]; usedConfig: LayoutConfig } {
  let outer = cfg.outerRadius;
  let heliostats = generateRadialStaggeredLayout({ ...cfg, outerRadius: outer }, mirrorWidth, plant);
  let guard = 0;
  while (heliostats.length < targetCount && guard < 200) {
    outer += Math.max(cfg.radialSpacing, mirrorWidth + 2) * 2;
    heliostats = generateRadialStaggeredLayout({ ...cfg, outerRadius: outer }, mirrorWidth, plant);
    guard++;
  }
  return { heliostats, usedConfig: { ...cfg, outerRadius: outer } };
}

/** 导入坐标 (CSV: id,x,y 或 x,y), 返回镜场 */
export function parseHeliostatCsv(text: string, mirrorCenterHeight: number): Heliostat[] {
  const out: Heliostat[] = [];
  const lines = text.split(/\r?\n/);
  let id = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^[#a-zA-Z]/.test(line)) continue; // 跳过表头和注释
    const parts = line.split(/[,\s;]+/).map((s) => parseFloat(s));
    if (parts.length < 2 || !isFinite(parts[0]) || !isFinite(parts[1])) continue;
    // 3 列时视作 id,x,y; 2 列时 x,y
    const [x, y] = parts.length >= 3 ? [parts[1], parts[2]] : [parts[0], parts[1]];
    out.push({ id: id++, x, y, z: mirrorCenterHeight });
  }
  return out;
}

export function layoutToCsv(heliostats: Heliostat[]): string {
  const rows = ['id,x,y,z'];
  for (const h of heliostats) rows.push(`${h.id},${h.x.toFixed(3)},${h.y.toFixed(3)},${h.z.toFixed(3)}`);
  return rows.join('\n');
}

export function fieldStats(heliostats: Heliostat[], mirrorWidth: number, mirrorHeight: number) {
  if (heliostats.length === 0) {
    return { count: 0, area: 0, maxRadius: 0, minRadius: 0, avgRadius: 0 };
  }
  let maxR = 0;
  let minR = Infinity;
  let sumR = 0;
  for (const h of heliostats) {
    const r = Math.hypot(h.x, h.y);
    maxR = Math.max(maxR, r);
    minR = Math.min(minR, r);
    sumR += r;
  }
  return {
    count: heliostats.length,
    area: heliostats.length * mirrorWidth * mirrorHeight,
    maxRadius: maxR,
    minRadius: minR,
    avgRadius: sumR / heliostats.length,
  };
}
