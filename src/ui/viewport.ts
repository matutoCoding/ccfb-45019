import { WebGPURenderer, fluxRamp, type RenderMirror } from '../gpu/renderer';
import type { CameraState } from '../gpu/camera';
import { defaultCamera, cameraEye, orbit } from '../gpu/camera';
import type { Heliostat, PlantConfig } from '../core/types';
import { sunPosition } from '../core/sun';
import type { Vec3 } from '../core/vec';
import { normalize, sub, add } from '../core/vec';
import { aimPoint } from '../core/aiming';
import { receiverSurfacePoint } from '../core/analytic';

export interface ViewportCallbacks {
  onSunChange?: (utcMs: number) => void;
  onCameraChange?: (c: CameraState) => void;
}

export interface ViewportData {
  plant: PlantConfig;
  heliostats: Heliostat[];
  sunDir: Vec3;
  /** 每镜的着色值 0~1 (效率或能流) */
  values?: Float32Array;
  colorMode: 'efficiency' | 'flux' | 'shading' | 'plain';
  showFluxOverlay: boolean;
  /** 吸热器能流栅格 (可选, 叠加用) */
  flux?: {
    grid: Float64Array;
    nRu: number;
    nRv: number;
    peak: number;
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
  } | null;
  fieldRadius: number;
  aim?: import('../core/types').AimConfig;
  /** 镜面尺寸 (用于渲染四边形) */
  mirrorWidth?: number;
  mirrorHeight?: number;
}

/**
 * 3D 视口: WebGPU 渲染定日镜 + 塔 + 吸热器, 支持拖拽旋转/滚轮缩放。
 * 若 WebGPU 不可用, 退化为 Canvas 2D 的俯视图。
 */
export class Viewport {
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  renderer: WebGPURenderer | null = null;
  fallback: FallbackViewport | null = null;
  camera: CameraState;
  fieldRadius = 500;
  data: ViewportData | null = null;
  private raf = 0;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private disposed = false;

  constructor(container: HTMLElement, opts: { interactive?: boolean } = {}) {
    this.container = container;
    container.style.position = 'relative';
    this.canvas = document.createElement('canvas');
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    container.appendChild(this.canvas);
    this.camera = defaultCamera(500, 180);
    if (opts.interactive !== false) this.bindControls();
    const ro = new ResizeObserver(() => this.layout());
    ro.observe(container);
    this.layout();
  }

  async initGPU(): Promise<boolean> {
    const r = new WebGPURenderer(this.canvas);
    const ok = await r.init();
    if (ok) {
      this.renderer = r;
      this.fallback?.destroy();
      this.fallback = null;
      // 必须在拿到 device 后重新布局: 否则 canvas 停留在 300×150 的默认尺寸,
      // ResizeObserver 之前已经触发过一次, 不会再对"尺寸未变"的容器重复回调。
      this.layout();
      return true;
    }
    r.destroy();
    return false;
  }

  useFallback(): void {
    if (this.fallback) return;
    this.canvas.style.display = 'none';
    const fb = document.createElement('canvas');
    fb.style.width = '100%';
    fb.style.height = '100%';
    fb.style.display = 'block';
    this.container.appendChild(fb);
    this.fallback = new FallbackViewport(fb, this);
  }

  setFieldRadius(r: number, towerHeight: number): void {
    const changed = Math.abs(r - this.fieldRadius) > 1;
    this.fieldRadius = r;
    if (changed) {
      this.camera = defaultCamera(r, towerHeight);
    }
  }

  setData(data: ViewportData): void {
    this.data = data;
    this.render();
  }

  layout(): void {
    const r = this.container.getBoundingClientRect();
    if (this.renderer) this.renderer.resize(r.width, r.height);
    if (this.fallback) this.fallback.resize();
    this.render();
  }

  render(): void {
    if (this.disposed) return;
    const d = this.data;
    if (!d) return;
    if (this.renderer && this.renderer.ready) {
      const mirrors: RenderMirror[] = [];
      const n = d.heliostats.length;
      for (let i = 0; i < n; i++) {
        const h = d.heliostats[i];
        const target = receiverSurfacePoint(aimPoint(h, d.plant, d.aim ?? { mode: 'center', zones: 1, spread: 0 }, 0), d.plant.receiver.diameter / 2);
        const normal = normalize(add(d.sunDir, normalize(sub(target, { x: h.x, y: h.y, z: h.z }))));
        let value = 0;
        let r: number | undefined;
        let g: number | undefined;
        let b: number | undefined;
        if (d.colorMode === 'plain') {
          r = 0.22 + 0.12 * (h.z > 0 ? 1 : 0);
          g = 0.32;
          b = 0.42;
        } else if (d.values) {
          value = d.values[i];
        }
        mirrors.push({ x: h.x, y: h.y, z: h.z, nx: normal.x, ny: normal.y, nz: normal.z, value, r, g, b });
      }
      this.renderer.setMirrors(mirrors, d.mirrorWidth ?? 6, d.mirrorHeight ?? 6);
      this.renderer.setScene(d.plant, d.fieldRadius, d.sunDir, this.camera);
      this.renderer.render();
      this.drawOverlay();
    } else if (this.fallback) {
      this.fallback.draw();
    }
  }

  /** 吸热器能流叠加: 用 HTML 覆盖层画热图 */
  private drawOverlay(): void {
    let el = this.container.querySelector<HTMLDivElement>('.flux-overlay') as HTMLDivElement | null;
    const d = this.data;
    if (!d?.showFluxOverlay || !d.flux) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.className = 'flux-overlay';
      el.style.cssText =
        'position:absolute;right:14px;top:64px;width:300px;background:rgba(8,11,16,.86);border:1px solid #253144;border-radius:8px;padding:10px;backdrop-filter:blur(8px);z-index:6;';
      this.container.appendChild(el);
    }
    const { grid, nRu, nRv, peak } = d.flux;
    const cw = 280;
    const chh = Math.max(30, Math.round((cw * nRv) / nRu * 1.0));
    const cv = document.createElement('canvas');
    cv.width = nRu;
    cv.height = nRv;
    cv.style.width = `${cw}px`;
    cv.style.height = `${chh}px`;
    cv.style.imageRendering = 'pixelated';
    cv.style.borderRadius = '4px';
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(nRu, nRv);
    for (let y = 0; y < nRv; y++) {
      for (let x = 0; x < nRu; x++) {
        const f = grid[y * nRu + x] / Math.max(1e-6, peak);
        const [r, g, b] = fluxRamp(f);
        const o = (y * nRu + x) * 4;
        img.data[o] = r * 255;
        img.data[o + 1] = g * 255;
        img.data[o + 2] = b * 255;
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    el.innerHTML = `<div style="font-size:11px;color:#8b98ab;margin-bottom:6px">吸热器能流 · 展开</div>`;
    el.appendChild(cv);
  }

  private bindControls(): void {
    const c = this.canvas;
    const down = (e: PointerEvent) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      c.setPointerCapture(e.pointerId);
      const el = this.fallback?.canvas;
      el?.style.setProperty('cursor', 'grabbing');
    };
    const move = (e: PointerEvent) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.camera = orbit(this.camera, -dx * 0.35, dy * 0.25, this.fieldRadius);
      this.render();
    };
    const up = (e: PointerEvent) => {
      this.dragging = false;
      try { c.releasePointerCapture(e.pointerId); } catch { /* noop */ }
    };
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const f = Math.exp(e.deltaY * 0.0012);
        this.camera = { ...this.camera, distance: Math.max(40, Math.min(this.fieldRadius * 9, this.camera.distance * f)) };
        this.render();
      },
      { passive: false },
    );
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.renderer?.destroy();
    this.fallback?.destroy();
  }
}

/** Canvas 2D 俯视 fallback */
class FallbackViewport {
  canvas: HTMLCanvasElement;
  parent: Viewport;
  constructor(canvas: HTMLCanvasElement, parent: Viewport) {
    this.canvas = canvas;
    this.parent = parent;
    this.resize();
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.floor(r.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(r.height * dpr));
  }

  draw(): void {
    this.resize();
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const d = this.parent.data;
    if (!d) return;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.fillStyle = '#060a10';
    ctx.fillRect(0, 0, W, H);
    const R = this.parent.fieldRadius * 1.1;
    const scale = Math.min(W, H) / (2 * R);
    const cx = W / 2;
    const cy = H / 2;
    const toScreen = (x: number, y: number) => [cx + x * scale, cy - y * scale] as const;

    // 镜场
    for (let i = 0; i < d.heliostats.length; i++) {
      const h = d.heliostats[i];
      const [sx, sy] = toScreen(h.x, h.y);
      let col = '#5b8def';
      if (d.values && d.colorMode !== 'plain') {
        const [r, g, b] = ramp(d.values[i] / 0.85);
        col = `rgb(${r},${g},${b})`;
      }
      ctx.fillStyle = col;
      const s = Math.max(1.2, (d.mirrorWidth ?? 6) * scale);
      ctx.fillRect(sx - s / 2, sy - s / 2, s, s);
    }
    // 塔
    ctx.fillStyle = '#ff9a2e';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(3, 8 * scale), 0, Math.PI * 2);
    ctx.fill();
  }

  destroy(): void {
    this.canvas.remove();
  }
}

function ramp(t: number): [number, number, number] {
  const v = Math.max(0, Math.min(1, t));
  const stops: [number, number, number][] = [
    [28, 58, 140],
    [13, 140, 158],
    [140, 191, 56],
    [242, 184, 33],
    [230, 61, 31],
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

export { cameraEye };
export type { SunPosition } from '../core/sun';
export { sunPosition };
