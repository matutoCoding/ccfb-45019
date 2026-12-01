import type { Vec3 } from './vec';

export interface GridLayout {
  cellSize: number;
  minX: number;
  minY: number;
  n: number;
}

/**
 * 镜场均匀 2D 空间网格 —— CPU 与 WGSL 必须使用完全相同的布局。
 * 网格以原点为中心, 覆盖整个镜场 + 一个单元的边距。
 */
export function makeGridLayout(fieldRadius: number, mirrorW: number, mirrorH: number): GridLayout {
  const cellSize = Math.max(mirrorW, mirrorH) * 2.2;
  const half = fieldRadius + cellSize * 2;
  const n = Math.max(1, Math.ceil((2 * half) / cellSize) + 1);
  return { cellSize, minX: -half, minY: -half, n };
}

export interface GridBuckets {
  layout: GridLayout;
  /** cellCount+1, 前缀和 */
  cellStart: Uint32Array;
  /** 每格登记的镜子索引 */
  cellItems: Uint32Array;
  cellCount: number;
}

/** 把每面镜按其包围球登记到所有重叠的格子中 */
export function buildGridBuckets(
  positions: Vec3[],
  mirrorW: number,
  mirrorH: number,
  fieldRadius: number,
): GridBuckets {
  const layout = makeGridLayout(fieldRadius, mirrorW, mirrorH);
  const { cellSize, minX, minY, n } = layout;
  const cells = n * n;
  const ext = Math.hypot(mirrorW, mirrorH) * 0.5 + 0.5;

  const counts = new Uint32Array(cells + 1);
  const visit = (fn: (cell: number) => void) => {
    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      const ix0 = clampI(Math.floor((p.x - ext - minX) / cellSize), n);
      const ix1 = clampI(Math.floor((p.x + ext - minX) / cellSize), n);
      const iy0 = clampI(Math.floor((p.y - ext - minY) / cellSize), n);
      const iy1 = clampI(Math.floor((p.y + ext - minY) / cellSize), n);
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) fn(iy * n + ix);
      }
    }
  };

  visit((c) => counts[c]++);
  const cellStart = new Uint32Array(cells + 1);
  for (let c = 0; c < cells; c++) cellStart[c + 1] = cellStart[c] + counts[c];
  const cellItems = new Uint32Array(cellStart[cells]);
  const cursor = cellStart.slice(0, cells);
  let mirrorIdx = 0;
  const idxFor = (cell: number) => {
    const at = cursor[cell]++;
    cellItems[at] = mirrorIdx;
  };
  // 第二遍: 按镜顺序填充
  for (let i = 0; i < positions.length; i++) {
    mirrorIdx = i;
    const p = positions[i];
    const ix0 = clampI(Math.floor((p.x - ext - minX) / cellSize), n);
    const ix1 = clampI(Math.floor((p.x + ext - minX) / cellSize), n);
    const iy0 = clampI(Math.floor((p.y - ext - minY) / cellSize), n);
    const iy1 = clampI(Math.floor((p.y + ext - minY) / cellSize), n);
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) idxFor(iy * n + ix);
    }
  }
  return { layout, cellStart, cellItems, cellCount: cells };
}

function clampI(v: number, n: number): number {
  return v < 0 ? 0 : v >= n ? n - 1 : v;
}
