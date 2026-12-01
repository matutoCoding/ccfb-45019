import { describe, expect, it } from 'vitest';
import {
  generateRadialStaggeredLayout,
  generateLayoutForCount,
  parseHeliostatCsv,
  layoutToCsv,
  fieldStats,
} from '../src/core/layout';
import { DEFAULT_LAYOUT, DEFAULT_MIRROR, DEFAULT_PLANT } from '../src/core/types';
import { mirrorAxes, normalize, dot } from '../src/core/vec';
import { buildGridBuckets, makeGridLayout } from '../src/core/grid';

const PLANT = { ...DEFAULT_PLANT };
const MIRROR = { ...DEFAULT_MIRROR };

describe('径向交错排布', () => {
  it('所有镜子都在内/外圈半径之间', () => {
    const cfg = { ...DEFAULT_LAYOUT, innerRadius: 120, outerRadius: 300 };
    const hs = generateRadialStaggeredLayout(cfg, MIRROR.width, PLANT);
    for (const h of hs) {
      const r = Math.hypot(h.x, h.y);
      expect(r).toBeGreaterThanOrEqual(120 - 1e-6);
      expect(r).toBeLessThanOrEqual(300 + 1e-6);
    }
  });

  it('相邻镜不重叠 (中心距离 > 镜宽)', () => {
    const hs = generateRadialStaggeredLayout({ ...DEFAULT_LAYOUT, outerRadius: 300 }, MIRROR.width, PLANT);
    let minDist = Infinity;
    for (let i = 0; i < hs.length; i++) {
      for (let j = i + 1; j < hs.length; j++) {
        const d = Math.hypot(hs[i].x - hs[j].x, hs[i].y - hs[j].y);
        if (d < minDist) minDist = d;
      }
    }
    expect(minDist).toBeGreaterThan(MIRROR.width);
  });

  it('交错与不交错镜子位置不同', () => {
    const a = generateRadialStaggeredLayout({ ...DEFAULT_LAYOUT, outerRadius: 250, stagger: true }, MIRROR.width, PLANT);
    const b = generateRadialStaggeredLayout({ ...DEFAULT_LAYOUT, outerRadius: 250, stagger: false }, MIRROR.width, PLANT);
    const sameCount = a.length === b.length;
    if (sameCount) {
      let diff = 0;
      for (let i = 0; i < a.length; i++) if (Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y) > 1e-6) diff++;
      expect(diff).toBeGreaterThan(0);
    }
  });

  it('目标 5000 面: 生成数量落在 5000~5400', () => {
    const { heliostats } = generateLayoutForCount(DEFAULT_LAYOUT, MIRROR.width, PLANT, 5000);
    expect(heliostats.length).toBeGreaterThanOrEqual(5000);
    expect(heliostats.length).toBeLessThan(5400);
  });

  it('镜面中心高度正确', () => {
    const hs = generateRadialStaggeredLayout(DEFAULT_LAYOUT, MIRROR.width, PLANT);
    for (const h of hs) expect(h.z).toBe(PLANT.mirrorCenterHeight);
  });

  it('镜场统计与几何一致', () => {
    const hs = generateRadialStaggeredLayout({ ...DEFAULT_LAYOUT, outerRadius: 400 }, MIRROR.width, PLANT);
    const s = fieldStats(hs, MIRROR.width, MIRROR.height);
    expect(s.count).toBe(hs.length);
    expect(s.area).toBeCloseTo(hs.length * MIRROR.width * MIRROR.height, 6);
    expect(s.maxRadius).toBeLessThanOrEqual(400 + 1e-6);
    expect(s.minRadius).toBeGreaterThanOrEqual(40);
  });
});

describe('CSV 导入导出', () => {
  it('往返一致', () => {
    const hs = generateRadialStaggeredLayout({ ...DEFAULT_LAYOUT, outerRadius: 200 }, MIRROR.width, PLANT);
    const csv = layoutToCsv(hs);
    const back = parseHeliostatCsv(csv, PLANT.mirrorCenterHeight);
    expect(back.length).toBe(hs.length);
    for (let i = 0; i < hs.length; i++) {
      expect(back[i].x).toBeCloseTo(hs[i].x, 3);
      expect(back[i].y).toBeCloseTo(hs[i].y, 3);
    }
  });

  it('支持两列 (x,y) 与分号/空白分隔, 跳过注释和表头', () => {
    const csv = `# comment\nid,x,y\n0,100,200\n1, 150;250\n2\t -300 -400\n\n`;
    const hs = parseHeliostatCsv(csv, 2);
    expect(hs.length).toBe(3);
    expect(hs[0].x).toBe(100);
    expect(hs[2].x).toBe(-300);
    expect(hs[2].y).toBe(-400);
  });

  it('非法行被忽略', () => {
    const hs = parseHeliostatCsv('abc\ndef\n10,20\nxyz,1', 2);
    expect(hs.length).toBe(1);
  });
});

describe('镜面局部坐标轴', () => {
  it('u/v 与法线两两正交, 且 u 水平 (z=0)', () => {
    for (const n of [normalize({ x: 0, y: 0, z: 1 }), normalize({ x: 1, y: 1, z: 1 }), normalize({ x: 0.2, y: -0.9, z: 0.3 })]) {
      const { u, v } = mirrorAxes(n);
      expect(Math.abs(dot(u, n))).toBeLessThan(1e-9);
      expect(Math.abs(dot(v, n))).toBeLessThan(1e-9);
      expect(Math.abs(dot(u, v))).toBeLessThan(1e-9);
      expect(Math.abs(u.z)).toBeLessThan(1e-9);
      expect(Math.abs(Math.hypot(v.x, v.y, v.z) - 1)).toBeLessThan(1e-9);
    }
  });
});

describe('GPU 网格索引 (CPU 端构建)', () => {
  it('每面镜至少登记到一个格子, 网格覆盖全场', () => {
    const hs = generateRadialStaggeredLayout({ ...DEFAULT_LAYOUT, outerRadius: 350 }, MIRROR.width, PLANT);
    const pos = hs.map((h) => ({ x: h.x, y: h.y, z: h.z }));
    const fieldR = Math.max(...pos.map((p) => Math.hypot(p.x, p.y)));
    const grid = buildGridBuckets(pos, MIRROR.width, MIRROR.height, fieldR);
    expect(grid.cellCount).toBe(grid.layout.n * grid.layout.n);
    // 前缀和单调
    for (let i = 1; i < grid.cellStart.length; i++) {
      expect(grid.cellStart[i]).toBeGreaterThanOrEqual(grid.cellStart[i - 1]);
    }
    // 每面镜都在 cellItems 中至少出现一次
    const seen = new Set(grid.cellItems);
    expect(seen.size).toBe(hs.length);
  });

  it('网格覆盖所有镜子坐标', () => {
    const layout = makeGridLayout(500, 6, 6);
    expect(layout.minX).toBeLessThan(-500);
    expect(layout.minX + layout.cellSize * layout.n).toBeGreaterThan(500);
  });
});
