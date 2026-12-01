export interface HeatmapData {
  grid: Float64Array;
  nRu: number;
  nRv: number;
  peak: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

/** 能流热图色带: 黑 → 深红 → 橙 → 黄 → 白 (与 fluxRamp 一致) */
export function heatColor(t: number): [number, number, number] {
  const v = Math.max(0, Math.min(1, t));
  const stops: [number, number, number][] = [
    [4, 5, 16],
    [89, 2, 31],
    [184, 41, 9],
    [250, 148, 13],
    [255, 237, 89],
    [255, 255, 232],
  ];
  const x = v * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  return [
    Math.round(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f),
    Math.round(stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f),
    Math.round(stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f),
  ];
}

/**
 * 绘制能流热图: 吸热器展开图 (横轴方位角, 纵轴高度),
 * 叠加等值线、峰值标注、报警阈值线。
 */
export function drawFluxHeatmap(
  target: HTMLCanvasElement,
  data: HeatmapData,
  opts: { limit?: number; showContours?: boolean; title?: string } = {},
): void {
  const rect = target.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(200, Math.floor(rect.width * dpr));
  const H = Math.max(120, Math.floor(rect.height * dpr));
  if (target.width !== W || target.height !== H) {
    target.width = W;
    target.height = H;
  }
  const ctx = target.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#07090f';
  ctx.fillRect(0, 0, W, H);

  const padL = 52 * dpr;
  const padR = 16 * dpr;
  const padT = 22 * dpr;
  const padB = 36 * dpr;
  const pw = W - padL - padR;
  const ph = H - padT - padB;

  // 1) 热图栅格 (按 nRu×nRv 放大绘制, 保留像素感)
  const off = document.createElement('canvas');
  off.width = data.nRu;
  off.height = data.nRv;
  const octx = off.getContext('2d')!;
  const img = octx.createImageData(data.nRu, data.nRv);
  const peak = Math.max(1e-6, data.peak);
  for (let y = 0; y < data.nRv; y++) {
    for (let x = 0; x < data.nRu; x++) {
      const v = data.grid[y * data.nRu + x];
      const [r, g, b] = heatColor(v / peak);
      // 第 0 行在顶部 (v 从 -H/2 到 +H/2)
      const o = ((data.nRv - 1 - y) * data.nRu + x) * 4;
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, padL, padT, pw, ph);

  // 2) 等值线
  if (opts.showContours) {
    const levels = [0.2, 0.4, 0.6, 0.8];
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 0.8 * dpr;
    // 简化: 用逐格查找近似等值线 (Marching squares 太贵, 这里画阈值带的边界点)
    for (const lev of levels) {
      const thr = peak * lev;
      ctx.beginPath();
      for (let y = 0; y < data.nRv - 1; y++) {
        for (let x = 0; x < data.nRu - 1; x++) {
          const a = data.grid[y * data.nRu + x];
          const b = data.grid[(y + 1) * data.nRu + x];
          const c = data.grid[y * data.nRu + x + 1];
          if ((a - thr) * (b - thr) < 0) {
            const px = padL + ((x + 0.5) / data.nRu) * pw;
            const py = padT + ph - ((y + 0.5) / data.nRv) * ph;
            ctx.moveTo(px, py);
            ctx.lineTo(px, py + 1);
          }
          if ((a - thr) * (c - thr) < 0) {
            const px = padL + ((x + 0.5) / data.nRu) * pw;
            const py = padT + ph - ((y + 0.5) / data.nRv) * ph;
            ctx.moveTo(px, py);
            ctx.lineTo(px + 1, py);
          }
        }
      }
      ctx.stroke();
    }
  }

  // 3) 报警阈值线/标注
  if (opts.limit && opts.limit > 0) {
    ctx.strokeStyle = '#ef5b5b';
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    // 阈值在色标中的位置无需画在图上 (热图是空间分布), 这里在图例显示
    ctx.strokeRect(padL, padT, pw, ph);
    ctx.setLineDash([]);
  }

  // 4) 坐标轴标签
  ctx.fillStyle = '#8b98ab';
  ctx.font = `${10.5 * dpr}px "Cascadia Code", Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const nX = 6;
  for (let i = 0; i <= nX; i++) {
    const u = data.uMin + ((data.uMax - data.uMin) * i) / nX;
    const x = padL + (i / nX) * pw;
    const az = (u / Math.PI) * 180; // u = θR, θ = u/R
    ctx.fillText(`${az.toFixed(0)}°`, x, padT + ph + 6 * dpr);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const nY = 4;
  for (let i = 0; i <= nY; i++) {
    const v = data.vMax - ((data.vMax - data.vMin) * i) / nY;
    const y = padT + (i / nY) * ph;
    ctx.fillText(`${v.toFixed(1)}m`, padL - 7 * dpr, y);
  }

  if (opts.title) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#dce3ee';
    ctx.font = `600 ${12 * dpr}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.fillText(opts.title, padL, 4 * dpr);
  }
}

export function drawColorbar(canvas: HTMLCanvasElement, peak: number, limit?: number): void {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(120, Math.floor(rect.width * dpr));
  const H = Math.max(20, Math.floor(rect.height * dpr));
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  for (let i = 0; i <= 10; i++) {
    const [r, g, b] = heatColor(i / 10);
    grad.addColorStop(i / 10, `rgb(${r},${g},${b})`);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H * 0.55);
  ctx.fillStyle = '#8b98ab';
  ctx.font = `${9.5 * dpr}px "Cascadia Code", Consolas, monospace`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText('0', 0, H * 0.62);
  ctx.textAlign = 'right';
  ctx.fillText(`${peak.toFixed(0)} kW/m²`, W, H * 0.62);
  if (limit && limit > 0 && peak > 0) {
    const frac = Math.min(1, limit / peak);
    const x = frac * W;
    ctx.strokeStyle = '#ef5b5b';
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H * 0.55);
    ctx.stroke();
  }
}
