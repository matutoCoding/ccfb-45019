import { Page, h, section, stat } from '../page';
import type { Store } from '../store';
import { drawFluxHeatmap, drawColorbar, type HeatmapData } from '../heatmap';
import { formatSolarTime, sunInfo } from '../format';
import type { AimConfig } from '../../core/types';

/**
 * 吸热器能流页: 能流密度热图 + 峰值报警 + 瞄准策略 (multi-aiming) 调节。
 */
export class ReceiverPage extends Page {
  id = 'receiver';
  title = '吸热器能流';
  store: Store;

  constructor(store: Store) {
    super();
    this.store = store;
  }

  mount(): void {
    this.el.innerHTML = '';
    const side = h('div', { class: 'side' });
    const main = h('div', { class: 'main', style: 'overflow-y:auto;padding:20px 24px;' });
    this.el.append(side, main);
    this.renderSide(side);
    this.renderMain(main);
  }

  onShow(): void {
    this.renderSide(this.el.querySelector('.side') as HTMLElement);
    this.renderMain(this.el.querySelector('.main') as HTMLElement);
  }

  private renderSide(side: HTMLElement): void {
    side.innerHTML = '';
    const st = this.store.state;
    const aim = st.aim;

    const modeSel = h('select', {}) as HTMLSelectElement;
    for (const [v, label] of [
      ['center', '单点瞄准 (吸热器中心)'],
      ['vertical', '竖直多点瞄准'],
      ['smart', '智能横向 + 竖向铺开'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      if (v === aim.mode) o.selected = true;
      modeSel.appendChild(o);
    }
    modeSel.addEventListener('change', () => {
      const next: AimConfig = { ...aim, mode: modeSel.value as AimConfig['mode'] };
      this.store.update({ aim: next, lastTrace: null });
      this.renderSide(side);
      this.renderMain(this.el.querySelector('.main') as HTMLElement);
    });

    const zonesEl = h('input', { type: 'number', value: aim.zones, min: 1, max: 9, step: 1 }) as HTMLInputElement;
    zonesEl.addEventListener('change', () => {
      const z = Math.max(1, Math.min(9, Math.round(parseFloat(zonesEl.value) || 1)));
      this.store.update({ aim: { ...this.store.state.aim, zones: z }, lastTrace: null });
      this.renderSide(side);
      this.renderMain(this.el.querySelector('.main') as HTMLElement);
    });

    const spreadEl = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: aim.spread }) as HTMLInputElement;
    const spreadLbl = h('span', { class: 'unit' }, `${Math.round(aim.spread * 100)}%`);
    spreadEl.addEventListener('input', () => {
      spreadLbl.textContent = `${Math.round(parseFloat(spreadEl.value) * 100)}%`;
      this.store.update({ aim: { ...this.store.state.aim, spread: parseFloat(spreadEl.value) }, lastTrace: null });
      this.renderMain(this.el.querySelector('.main') as HTMLElement);
    });

    const trace = st.lastTrace;
    const peak = trace?.peakFlux ?? st.lastFlux?.peak ?? 0;
    const limit = st.plant.receiver.fluxLimit;
    const exceed = peak > limit;

    side.append(
      section(
        '瞄准策略',
        h('div', { class: 'field' }, h('label', {}, '模式'), modeSel),
        h('div', { class: 'field' }, h('label', {}, '瞄准带数量', h('span', { class: 'unit' }, '1~9')), zonesEl),
        h('div', { class: 'field' }, h('label', {}, '铺开范围', spreadLbl), spreadEl),
        h('div', { class: 'hint' }, '多点瞄准把不同镜子的光斑分配到吸热器不同高度带, 降低峰值能流; 需要重新运行光线追踪才能看到新光斑。'),
      ),
      section(
        '峰值能流',
        h('div', { class: 'stat-grid' },
          stat('峰值能流', peak.toFixed(0), 'kW/m²', exceed ? 'warn' : 'accent'),
          stat('平均值', (trace?.meanFlux ?? st.lastFlux?.mean ?? 0).toFixed(0), 'kW/m²'),
          stat('报警阈值', limit.toFixed(0), 'kW/m²'),
          stat('总功率', (trace?.totalPowerW ?? (st.lastFlux?.totalMW ?? 0) * 1e6).toExponential(2), 'W'),
        ),
        exceed
          ? h('div', { class: 'warn-box', style: 'margin-top:12px;' },
              h('b', {}, '⚠ 峰值能流超限! '),
              `峰值 ${peak.toFixed(0)} kW/m² 超过允许 ${limit.toFixed(0)} kW/m², 吸热器可能局部过热, 建议增大瞄准带或开启智能铺开。`)
          : peak > 0
            ? h('div', { class: 'ok-box', style: 'margin-top:12px;' }, `峰值 ${peak.toFixed(0)} kW/m² 在允许范围内 (${limit.toFixed(0)} kW/m²)。`)
            : h('div', { class: 'hint' }, '尚未运行光线追踪, 显示上次缓存结果。'),
      ),
      section(
        '运行',
        h('button', { class: 'btn primary', onclick: () => this.runTrace() }, '重新追迹并计算能流'),
      ),
    );
  }

  private renderMain(main: HTMLElement): void {
    main.innerHTML = '';
    const st = this.store.state;
    const data: HeatmapData | null =
      st.lastFlux
        ? {
            grid: Float64Array.from(st.lastFlux.grid),
            nRu: st.lastFlux.nRu,
            nRv: st.lastFlux.nRv,
            peak: st.lastFlux.peak,
            uMin: st.lastFlux.uMin,
            uMax: st.lastFlux.uMax,
            vMin: st.lastFlux.vMin,
            vMax: st.lastFlux.vMax,
          }
        : null;

    if (!data) {
      main.append(h('div', { class: 'empty' }, h('div', {}, '尚未计算能流分布'), h('div', { style: 'font-size:12px' }, '点击左侧「重新追迹并计算能流」')));
      return;
    }

    const canvas = h('canvas', {
      style: 'width:100%;height:420px;border:1px solid #253144;border-radius:10px;',
    }) as HTMLCanvasElement;
    const cbar = h('canvas', { style: 'width:100%;height:26px;margin-top:6px;' }) as HTMLCanvasElement;

    main.append(
      h('div', { style: 'display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;' },
        h('div', { style: 'font-size:15px;font-weight:600;' }, '吸热器展开能流分布'),
        h('div', { class: 'hint', style: 'margin:0;' }, `${formatSolarTime(st.simTime, st.plant)} 真太阳时 · ${sunInfo(st.simTime, st.plant).elevationDeg.toFixed(1)}° 高度角`),
      ),
      canvas,
      cbar,
      h('div', { class: 'hint', style: 'margin-top:4px;' }, '横轴 = 方位角 (以吸热器朝南方向展开), 纵轴 = 高度 (m)。红色虚线为峰值报警阈值。'),
    );

    requestAnimationFrame(() => {
      drawFluxHeatmap(canvas, data, { limit: st.plant.receiver.fluxLimit, showContours: true, title: '' });
      drawColorbar(cbar, data.peak, st.plant.receiver.fluxLimit);
    });

    // 竖直剖面曲线
    const profileCanvas = h('canvas', { style: 'width:100%;height:220px;' }) as HTMLCanvasElement;
    main.append(
      h('div', { style: 'font-size:12px;color:#8b98ab;margin:18px 0 8px;letter-spacing:.06em;' }, '竖直剖面 (沿高度积分平均)'),
      profileCanvas,
    );
    requestAnimationFrame(() => this.drawProfile(profileCanvas, data));
    const ro = new ResizeObserver(() => {
      drawFluxHeatmap(canvas, data, { limit: st.plant.receiver.fluxLimit, showContours: true });
      this.drawProfile(profileCanvas, data);
    });
    ro.observe(main);
    this.cleanups.push(() => ro.disconnect());
  }

  private drawProfile(canvas: HTMLCanvasElement, data: HeatmapData): void {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = r.width * dpr;
    canvas.height = r.height * dpr;
    const ctx = canvas.getContext('2d')!;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const padL = 52 * dpr;
    const padR = 12 * dpr;
    const padT = 12 * dpr;
    const padB = 24 * dpr;
    const pw = W - padL - padR;
    const ph = H - padT - padB;
    const peaks: number[] = [];
    const means: number[] = [];
    for (let y = 0; y < data.nRv; y++) {
      let mx = 0;
      let sum = 0;
      for (let x = 0; x < data.nRu; x++) {
        const v = data.grid[y * data.nRu + x];
        mx = Math.max(mx, v);
        sum += v;
      }
      peaks.push(mx);
      means.push(sum / data.nRu);
    }
    const yMax = Math.max(...peaks, 1) * 1.08;
    ctx.strokeStyle = 'rgba(255,255,255,.08)';
    ctx.font = `${10 * dpr}px "Cascadia Code", Consolas, monospace`;
    ctx.fillStyle = '#66738a';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = (yMax * i) / 4;
      const y = padT + ph - (v / yMax) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.fillText(v.toFixed(0), padL - 6 * dpr, y);
    }
    const X = (y: number) => padL + (y / (data.nRv - 1)) * pw;
    const Y = (v: number) => padT + ph - (v / yMax) * ph;
    const drawLine = (arr: number[], color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8 * dpr;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const x = X(i);
        const y = Y(arr[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    drawLine(peaks, '#ff6b3d');
    drawLine(means, '#45c8d8');
    // 阈值线
    const lim = this.store.state.plant.receiver.fluxLimit;
    if (lim < yMax) {
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.strokeStyle = 'rgba(239,91,91,.8)';
      ctx.beginPath();
      ctx.moveTo(padL, Y(lim));
      ctx.lineTo(W - padR, Y(lim));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = '#8b98ab';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('吸热器高度 (下 → 上)', padL + pw / 2, H - padB + 6 * dpr);
    // 图例
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ff6b3d';
    ctx.fillText('■ 逐高度峰值', padL + 8 * dpr, padT);
    ctx.fillStyle = '#45c8d8';
    ctx.fillText('■ 周向平均', padL + 100 * dpr, padT);
  }

  private async runTrace(): Promise<void> {
    const page = this.store as any;
    void page;
    // 复用光线追踪页的逻辑: 这里直接调用 GPU tracer / CPU
    const st = this.store.state;
    const info = sunInfo(st.simTime, st.plant);
    const { receiverSurfacePoint } = await import('../../core/analytic');
    const { aimPoint } = await import('../../core/aiming');
    const targets = st.heliostats.map((hh) => receiverSurfacePoint(aimPoint(hh, st.plant, st.aim, info.sun.azimuth), st.plant.receiver.diameter / 2));
    this.toast('追迹中…');
    let result = null as any;
    if (navigator.gpu) {
      try {
        const { GPUTracer } = await import('../../gpu/tracer');
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (adapter) {
          const device = await adapter.requestDevice();
          const tracer = new GPUTracer(device);
          result = await tracer.trace({
            heliostats: st.heliostats,
            plant: st.plant,
            mirror: st.mirror,
            sunDir: info.sun.vector,
            aimPoints: targets,
            dni: info.dni,
            raysPerMirror: st.raytrace.raysPerMirror,
            sunDisk: st.raytrace.sunDisk === 'disk',
            nRu: 128,
            nRv: 40,
            seed: 1,
          });
        }
      } catch (e) {
        console.warn('GPU failed', e);
      }
    }
    if (!result) {
      const { traceFieldCPU } = await import('../../core/raytrace-cpu');
      result = traceFieldCPU(st.heliostats, st.plant, st.mirror, info.sun.vector, targets, info.dni, {
        raysPerMirror: st.raytrace.raysPerMirror,
        sunDisk: st.raytrace.sunDisk === 'disk',
        nRu: 128,
        nRv: 40,
      });
    }
    st.lastTrace = result;
    st.lastFlux = {
      uMin: result.uMin,
      uMax: result.uMax,
      vMin: result.vMin,
      vMax: result.vMax,
      nRu: result.nRu,
      nRv: result.nRv,
      grid: Array.from(result.fluxGrid),
      peak: result.peakFlux,
      mean: result.meanFlux,
      totalMW: result.totalPowerW / 1e6,
      efficiency: 0,
      timestamp: Date.now(),
    };
    this.store.emit();
    this.renderSide(this.el.querySelector('.side') as HTMLElement);
    this.renderMain(this.el.querySelector('.main') as HTMLElement);
    this.toast(`能流计算完成: 峰值 ${result.peakFlux.toFixed(0)} kW/m²`, result.peakFlux > st.plant.receiver.fluxLimit ? 'err' : 'ok');
  }
}
