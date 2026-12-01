import { Page, h, section, stat } from '../page';
import type { Store } from '../store';
import { Viewport } from '../viewport';
import { sunInfo, fmt, formatDuration, formatSolarTime } from '../format';
import { fieldStats } from '../../core/layout';
import { traceFieldCPU, type RTResult } from '../../core/raytrace-cpu';
import { analyticMirrorEfficiency } from '../../core/sun';
import { receiverSurfacePoint } from '../../core/analytic';
import { aimPoint } from '../../core/aiming';
import type { Vec3 } from '../../core/vec';
import { GPUTracer } from '../../gpu/tracer';
import type { AppState } from '../store';

/**
 * 光线追踪页:
 *  - 选择每镜光线数 / 太阳张角 / 引擎 (GPU / CPU)
 *  - 运行全场追迹, 输出逐镜效率、阴影遮挡率、耗时
 *  - 与解析余弦效率做逐镜误差校验 (核心验收指标: 单镜余弦误差 < 0.5%)
 */
export class RaytracePage extends Page {
  id = 'raytrace';
  title = '光线追踪';
  store: Store;
  viewport?: Viewport;
  private tracer: GPUTracer | null = null;
  private progressEl?: HTMLElement;

  constructor(store: Store) {
    super();
    this.store = store;
  }

  async mount(): Promise<void> {
    const side = h('div', { class: 'side' });
    const main = h('div', { class: 'main' });
    const vpHost = h('div', { class: 'viewport', id: 'rt-viewport' });
    const overlay = h('div', { class: 'viewport-overlay', id: 'rt-overlay' });
    main.append(vpHost, overlay);
    this.el.append(side, main);
    this.renderSide(side);

    queueMicrotask(async () => {
      const vp = new Viewport(vpHost);
      this.viewport = vp;
      const ok = await vp.initGPU();
      if (!ok) vp.useFallback();
      this.refreshViewport();
    });
    this.cleanups.push(() => this.viewport?.dispose());
  }

  onShow(): void {
    this.refreshViewport();
  }

  private async ensureTracer(): Promise<GPUTracer | null> {
    if (this.tracer) return this.tracer;
    if (!navigator.gpu) return null;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      this.tracer = new GPUTracer(device);
      return this.tracer;
    } catch (e) {
      console.warn('GPU tracer init failed', e);
      return null;
    }
  }

  private renderSide(side: HTMLElement): void {
    side.innerHTML = '';
    const st = this.store.state;
    const rays = st.raytrace.raysPerMirror;
    const k = Math.round(Math.sqrt(rays));

    const raySelect = h('select', {});
    for (const n of [16, 36, 64, 100, 144]) {
      const o = document.createElement('option');
      o.value = String(n);
      o.textContent = `${n} 根 / 镜 (${Math.round(Math.sqrt(n))}×${Math.round(Math.sqrt(n))})`;
      if (n === rays) o.selected = true;
      raySelect.appendChild(o);
    }
    raySelect.addEventListener('change', () => {
      this.store.update({ raytrace: { ...this.store.state.raytrace, raysPerMirror: parseInt(raySelect.value) } });
    });

    const sunCb = h('input', { type: 'checkbox' }) as HTMLInputElement;
    sunCb.checked = st.raytrace.sunDisk === 'disk';
    sunCb.addEventListener('change', () => {
      this.store.update({ raytrace: { ...this.store.state.raytrace, sunDisk: sunCb.checked ? 'disk' : 'point' } });
    });

    const engine = h('select', {});
    for (const [v, label] of [
      ['auto', 'GPU (WebGPU) 优先, 失败回退 CPU'],
      ['gpu', '仅 GPU'],
      ['cpu', '仅 CPU (参考实现)'],
      ['both', 'GPU + CPU 逐镜对照'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      engine.appendChild(o);
    }
    engine.value = (this.store.state as any).engine ?? 'auto';
    engine.addEventListener('change', () => {
      (this.store.state as any).engine = engine.value;
    });

    const runBtn = h('button', { class: 'btn primary' }, `运行全场追迹 (${st.heliostats.length.toLocaleString()} 面 × ${k * k} 光线)`);
    const progress = h('div', { class: 'progress' }, h('div', { style: 'width:0%' }));
    this.progressEl = progress.firstElementChild as HTMLElement;
    progress.hidden = true;
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      const label = runBtn.textContent;
      runBtn.textContent = '计算中…';
      progress.hidden = false;
      try {
        await this.runTrace((p) => { if (this.progressEl) this.progressEl.style.width = `${p * 100}%`; }, engine.value as any);
      } catch (e) {
        console.error(e);
        this.toast(`追迹失败: ${(e as Error).message}`, 'err');
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = label;
        progress.hidden = true;
      }
    });

    const last = st.lastTrace;

    side.append(
      section(
        '追迹设置',
        h('div', { class: 'field' }, h('label', {}, '每镜光线数', h('span', { class: 'unit' }, '条')), raySelect),
        h('div', { class: 'field' },
          h('label', {}, '太阳张角 (4.65 mrad)', h('span', { class: 'unit' }, sunCb.checked ? '开启' : '关闭')),
          sunCb,
        ),
        h('div', { class: 'field' }, h('label', {}, '计算引擎'), engine),
        runBtn,
        progress,
        h('div', { class: 'hint' }, 'GPU 路径一次 dispatch 处理全镜场; CPU 路径为同算法参考实现, 用于精度对照。'),
      ),
      section(
        '追迹结果',
        h('div', { class: 'stat-grid', id: 'rt-stats' },
          ...(last ? this.statsNodes(last) : [stat('状态', '未运行', '')]),
        ),
      ),
      h('div', { id: 'rt-verify' }),
      h('div', { id: 'rt-detail' }),
    );
  }

  private statsNodes(r: RTResult): HTMLElement[] {
    return [
      stat('到场总功率', (r.totalPowerW / 1e6).toFixed(2), 'MWth', 'accent'),
      stat('耗时', formatDuration(r.timeMs), ''),
      stat('平均余弦效率', this.avg(r.mirrorCosineClean as Float64Array).toFixed(3), ''),
      stat('平均截获率', this.avg(r.mirrorHitFraction).toFixed(3), ''),
      stat('阴影光线', fmt(r.raysShaded / 1000, 1), 'k'),
      stat('遮挡光线', fmt(r.raysBlocked / 1000, 1), 'k'),
    ] as HTMLElement[];
  }

  private avg(a: Float64Array): number {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return a.length ? s / a.length : 0;
  }

  private async runTrace(onProgress: (p: number) => void, engine: 'auto' | 'gpu' | 'cpu' | 'both'): Promise<void> {
    const st = this.store.state;
    const info = sunInfo(st.simTime, st.plant);
    const targets: Vec3[] = st.heliostats.map((hh) =>
      receiverSurfacePoint(aimPoint(hh, st.plant, st.aim, info.sun.azimuth), st.plant.receiver.diameter / 2),
    );
    const nRu = 128;
    const nRv = 40;
    const opts = {
      raysPerMirror: st.raytrace.raysPerMirror,
      sunDisk: st.raytrace.sunDisk === 'disk',
      nRu,
      nRv,
    };

    onProgress(0.05);
    let result: RTResult | null = null;
    let usedGPU = false;
    if (engine !== 'cpu') {
      const tracer = await this.ensureTracer();
      if (tracer) {
        try {
          onProgress(0.2);
          result = await tracer.trace({
            heliostats: st.heliostats,
            plant: st.plant,
            mirror: st.mirror,
            sunDir: info.sun.vector,
            aimPoints: targets,
            dni: info.dni,
            raysPerMirror: opts.raysPerMirror,
            sunDisk: opts.sunDisk,
            nRu,
            nRv,
            seed: 1,
          });
          usedGPU = true;
          onProgress(0.85);
        } catch (e) {
          console.warn('GPU trace failed, falling back to CPU', e);
          if (engine === 'gpu') throw e;
          result = null;
        }
      } else if (engine === 'gpu') {
        throw new Error('WebGPU 不可用');
      }
    }

    let cpuResult: RTResult | null = null;
    if (engine === 'both' && result) {
      onProgress(0.88);
      // 逐镜对照用 CPU 参考实现重算 (同样的光线数与算法)
      cpuResult = traceFieldCPU(st.heliostats, st.plant, st.mirror, info.sun.vector, targets, info.dni, opts);
    }
    if (!result) {
      onProgress(0.3);
      await new Promise((r) => setTimeout(r, 20));
      result = traceFieldCPU(st.heliostats, st.plant, st.mirror, info.sun.vector, targets, info.dni, opts);
      onProgress(1);
    }

    // 计算解析余弦效率做对照
    const analyticCos = new Float64Array(st.heliostats.length);
    let maxErr = 0;
    let maxErrIdx = -1;
    let meanErr = 0;
    const errors = new Float64Array(st.heliostats.length);
    for (let i = 0; i < st.heliostats.length; i++) {
      const a = analyticMirrorEfficiency({ x: st.heliostats[i].x, y: st.heliostats[i].y, z: st.heliostats[i].z }, targets[i], info.sun.vector);
      analyticCos[i] = a.cosine;
      const err = Math.abs(a.cosine - result.mirrorCosineClean[i]);
      errors[i] = err;
      meanErr += err;
      if (err > maxErr) { maxErr = err; maxErrIdx = i; }
    }
    meanErr /= Math.max(1, st.heliostats.length);

    st.lastTrace = result;
    (window as any).__lastCpu = cpuResult;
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
      efficiency: this.avg(result.mirrorHitFraction) * this.avg(result.mirrorCosineClean),
      timestamp: Date.now(),
    };

    const side = this.el.querySelector('.side') as HTMLElement;
    const statsHost = side.querySelector('#rt-stats');
    if (statsHost) {
      statsHost.innerHTML = '';
      statsHost.append(...this.statsNodes(result));
    }
    const verifyHost = side.querySelector('#rt-verify');
    if (verifyHost) verifyHost.innerHTML = '';
    if (cpuResult && verifyHost) {
      let maxDp = 0;
      let meanDp = 0;
      let maxDf = 0;
      for (let i = 0; i < st.heliostats.length; i++) {
        const dp = Math.abs(cpuResult.mirrorPowerW[i] - result.mirrorPowerW[i]) / Math.max(1, cpuResult.mirrorPowerW[i]);
        const df = Math.abs(cpuResult.mirrorHitFraction[i] - result.mirrorHitFraction[i]);
        maxDp = Math.max(maxDp, dp);
        meanDp += dp;
        maxDf = Math.max(maxDf, df);
      }
      meanDp /= Math.max(1, st.heliostats.length);
      const gpuPass = maxDp < 0.02;
      verifyHost?.append(
        h('div', { class: gpuPass ? 'ok-box' : 'warn-box', style: 'margin-bottom:10px;' },
          h('div', { style: 'font-weight:600;margin-bottom:4px;' }, gpuPass ? '✓ GPU 与 CPU 逐镜一致' : '⚠ GPU 与 CPU 存在偏差'),
          h('div', {}, `逐镜功率最大相对差 ${(maxDp * 100).toFixed(2)}%, 平均 ${(meanDp * 100).toFixed(3)}%`),
          h('div', {}, `逐镜截获率最大差 ${(maxDf * 100).toFixed(2)} 个百分点`),
        ),
      );
    }
    if (verifyHost) {
      const pass = maxErr < 0.005;
      verifyHost.append(
        h('div', { class: pass ? 'ok-box' : 'warn-box' },
          h('div', { style: 'font-weight:600;margin-bottom:4px;' }, pass ? `✓ 余弦效率校验通过 (${usedGPU ? 'GPU' : 'CPU'})` : `⚠ 余弦效率偏差超限`),
          h('div', {}, `逐镜最大误差 ${(maxErr * 100).toFixed(4)}%, 平均 ${(meanErr * 100).toFixed(4)}% (要求 < 0.5%)`),
          maxErrIdx >= 0 ? h('div', { style: 'opacity:.75;font-size:11px;margin-top:4px;' }, `最大偏差镜 #${maxErrIdx}: 解析 ${analyticCos[maxErrIdx].toFixed(6)} vs 追迹 ${result.mirrorCosineClean[maxErrIdx].toFixed(6)}`) : '',
        ),
      );
    }
    this.refreshViewport();
    this.toast(`追迹完成: ${formatDuration(result.timeMs)} (${usedGPU ? 'GPU' : 'CPU'})`, 'ok');
  }

  private refreshViewport(): void {
    const st = this.store.state;
    if (!this.viewport) return;
    const info = sunInfo(st.simTime, st.plant);
    const stats = fieldStats(st.heliostats, st.mirror.width, st.mirror.height);
    let values: Float32Array | undefined;
    if (st.lastTrace) {
      values = new Float32Array(st.heliostats.length);
      for (let i = 0; i < values.length; i++) {
        values[i] = st.lastTrace.mirrorCosineClean[i] * st.lastTrace.mirrorHitFraction[i];
      }
    }
    this.viewport.setFieldRadius(stats.maxRadius + 60, st.plant.towerHeight);
    this.viewport.setData({
      plant: st.plant,
      heliostats: st.heliostats,
      sunDir: info.sun.vector,
      values,
      colorMode: values ? 'efficiency' : 'plain',
      showFluxOverlay: false,
      fieldRadius: stats.maxRadius,
      aim: st.aim,
      mirrorWidth: st.mirror.width,
      mirrorHeight: st.mirror.height,
    });
    const ov = this.el.querySelector('#rt-overlay');
    if (ov) {
      ov.innerHTML = st.lastTrace
        ? `<b>${formatSolarTime(st.simTime, st.plant)}</b> 真太阳时 · 高度角 <b>${(info.elevationDeg).toFixed(1)}°</b> · DNI <b>${fmt(info.dni, 0)}</b> W/m²<br/>着色: 余弦 × 截获 (蓝低红高)`
        : `真太阳时 ${formatSolarTime(st.simTime, st.plant)} · 高度角 ${info.elevationDeg.toFixed(1)}°`;
    }
  }
}

export type { AppState };
