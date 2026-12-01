/** 轻量级 Canvas 2D 图表 (无第三方依赖) */

export interface Series {
  label: string;
  color: string;
  data: { x: number; y: number }[];
  fill?: boolean;
  dashed?: boolean;
}

export interface ChartOptions {
  yLabel?: string;
  xLabel?: string;
  yMin?: number;
  yMax?: number;
  xMin?: number;
  xMax?: number;
  xFormat?: (x: number) => string;
  yFormat?: (y: number) => string;
  gridX?: number;
  gridY?: number;
  /** 显式 x 轴刻度 (优先于 gridX 均分) */
  xTicks?: number[];
  legend?: boolean;
  bars?: { x: number; y: number; color: string }[];
}

interface Theme {
  bg: string;
  grid: string;
  axis: string;
  text: string;
  dim: string;
}

const dark: Theme = {
  bg: 'transparent',
  grid: 'rgba(255,255,255,0.06)',
  axis: 'rgba(255,255,255,0.18)',
  text: '#aab6c8',
  dim: '#66738a',
};

const light: Theme = {
  bg: 'transparent',
  grid: 'rgba(0,0,0,0.08)',
  axis: 'rgba(0,0,0,0.25)',
  text: '#374151',
  dim: '#6b7280',
};

export class Chart {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  series: Series[] = [];
  opts: ChartOptions = {};
  theme: Theme;
  private ro?: ResizeObserver;
  private label = '';

  constructor(canvas: HTMLCanvasElement, theme: 'dark' | 'light' = 'dark') {
    this.canvas = canvas;
    this.theme = theme === 'dark' ? dark : light;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    this.ctx = ctx;
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(canvas);
  }

  setData(series: Series[], opts: ChartOptions = {}, label = ''): void {
    this.series = series;
    this.opts = opts;
    this.label = label;
    this.draw();
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.floor(r.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(r.height * dpr));
  }

  draw(): void {
    this.resize();
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (W < 10 || H < 10) return;
    ctx.clearRect(0, 0, W, H);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const padL = 52 * dpr;
    const padR = 14 * dpr;
    const padT = 16 * dpr;
    const padB = 34 * dpr;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    // 计算范围
    const allX: number[] = [];
    const allY: number[] = [];
    for (const s of this.series) for (const p of s.data) { allX.push(p.x); allY.push(p.y); }
    if (this.opts.bars) for (const b of this.opts.bars) { allX.push(b.x); allY.push(b.y); }
    let xMin = this.opts.xMin ?? Math.min(...allX);
    let xMax = this.opts.xMax ?? Math.max(...allX);
    let yMin = this.opts.yMin ?? Math.min(0, ...allY);
    let yMax = this.opts.yMax ?? Math.max(...allY);
    if (!isFinite(xMin) || !isFinite(xMax) || xMax - xMin < 1e-9) { xMin = 0; xMax = 1; }
    if (!isFinite(yMin) || !isFinite(yMax) || yMax - yMin < 1e-9) { yMin = 0; yMax = 1; }
    const yPadRange = (yMax - yMin) * 0.06;
    yMax += yPadRange;
    if (yMin > 0) yMin = Math.max(0, yMin - yPadRange * 0.5);

    const X = (x: number) => padL + ((x - xMin) / (xMax - xMin)) * plotW;
    const Y = (y: number) => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH;

    // 网格
    const gridY = this.opts.gridY ?? 5;
    const gridX = this.opts.gridX ?? 6;
    ctx.strokeStyle = this.theme.grid;
    ctx.lineWidth = 1;
    ctx.font = `${10 * dpr}px "Cascadia Code", Consolas, monospace`;
    ctx.fillStyle = this.theme.dim;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const yFmt = this.opts.yFormat ?? ((v: number) => (Math.abs(v) >= 1000 ? (v / 1000).toFixed(0) + 'k' : v.toFixed(v >= 10 ? 0 : 1)));
    for (let i = 0; i <= gridY; i++) {
      const v = yMin + ((yMax - yMin) * i) / gridY;
      const y = Y(v);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.fillText(yFmt(v), padL - 7 * dpr, y);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xFmt = this.opts.xFormat ?? ((v: number) => v.toFixed(0));
    const ticks = this.opts.xTicks ?? Array.from({ length: gridX + 1 }, (_, i) => xMin + ((xMax - xMin) * i) / gridX);
    for (const v of ticks) {
      if (v < xMin - 1e-9 || v > xMax + 1e-9) continue;
      const label = xFmt(v);
      if (!label) continue;
      ctx.fillStyle = this.theme.dim;
      ctx.fillText(label, X(v), H - padB + 8 * dpr);
    }

    // 坐标轴
    ctx.strokeStyle = this.theme.axis;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, H - padB);
    ctx.lineTo(W - padR, H - padB);
    ctx.stroke();

    // 柱状
    if (this.opts.bars) {
      const barW = (plotW / Math.max(1e-9, xMax - xMin)) * 0.62;
      for (const b of this.opts.bars) {
        const x0 = X(b.x) - barW / 2;
        const y0 = Y(b.y);
        const grad = ctx.createLinearGradient(0, y0, 0, H - padB);
        grad.addColorStop(0, hexA(b.color, 1));
        grad.addColorStop(1, hexA(b.color, 0.35));
        ctx.fillStyle = grad;
        ctx.fillRect(x0, y0, barW, Math.max(0, H - padB - y0));
      }
    }

    // 序列
    for (const s of this.series) {
      if (s.data.length === 0) continue;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 1.8 * dpr;
      if (s.dashed) ctx.setLineDash([5 * dpr, 4 * dpr]);
      else ctx.setLineDash([]);
      ctx.beginPath();
      for (let i = 0; i < s.data.length; i++) {
        const p = s.data[i];
        const px = X(p.x);
        const py = Y(p.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      if (s.fill && s.data.length > 1) {
        const grad = ctx.createLinearGradient(0, padT, 0, H - padB);
        grad.addColorStop(0, hexA(s.color, 0.28));
        grad.addColorStop(1, hexA(s.color, 0.01));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(X(s.data[0].x), H - padB);
        for (const p of s.data) ctx.lineTo(X(p.x), Y(p.y));
        ctx.lineTo(X(s.data[s.data.length - 1].x), H - padB);
        ctx.closePath();
        ctx.fill();
      }
    }

    // 图例
    if (this.opts.legend !== false && this.series.length > 1) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let lx = padL + 8 * dpr;
      const ly = padT + 10 * dpr;
      ctx.font = `${10.5 * dpr}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      for (const s of this.series) {
        ctx.fillStyle = s.color;
        ctx.fillRect(lx, ly - 4 * dpr, 10 * dpr, 3 * dpr);
        lx += 15 * dpr;
        ctx.fillStyle = this.theme.text;
        ctx.fillText(s.label, lx, ly);
        lx += ctx.measureText(s.label).width + 18 * dpr;
      }
    }
    if (this.label) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = this.theme.dim;
      ctx.font = `${10 * dpr}px "Cascadia Code", Consolas, monospace`;
      ctx.fillText(this.label, W - padR, padT + 2 * dpr);
    }
  }

  destroy(): void {
    this.ro?.disconnect();
  }
}

function hexA(hex: string, a: number): string {
  // 同时支持 #rrggbb 与 rgb()/rgba() 输入
  const h = hex.trim();
  if (h.startsWith('#')) {
    let s = h.slice(1);
    if (s.length === 3) s = s.split('').map((c) => c + c).join('');
    const r = parseInt(s.slice(0, 2), 16);
    const g = parseInt(s.slice(2, 4), 16);
    const b = parseInt(s.slice(4, 6), 16);
    if ([r, g, b].some((v) => Number.isNaN(v))) return `rgba(255,176,32,${a})`;
    return `rgba(${r},${g},${b},${a})`;
  }
  const m = h.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const parts = m[1].split(',').map((v) => parseFloat(v));
    return `rgba(${parts[0]},${parts[1]},${parts[2]},${a})`;
  }
  return `rgba(255,176,32,${a})`;
}
