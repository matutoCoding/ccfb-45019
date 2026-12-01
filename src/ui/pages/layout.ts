import { Page, h, section, stat } from '../page';
import type { Store } from '../store';
import { fieldStats, generateLayoutForCount, layoutToCsv, parseHeliostatCsv } from '../../core/layout';
import { fmt, fmtInt } from '../format';
import { Viewport } from '../viewport';
import { sunInfo } from '../format';
import type { LayoutConfig } from '../../core/types';

/**
 * 镜场排布页: 径向交错排布参数 + 一键生成 + CSV 导入导出 + 2D 俯视。
 */
export class LayoutPage extends Page {
  id = 'layout';
  title = '镜场排布';
  store: Store;
  viewport?: Viewport;
  private unsub?: () => void;

  constructor(store: Store) {
    super();
    this.store = store;
  }

  mount(): void {
    const side = h('div', { class: 'side' });
    const main = h('div', { class: 'main' });
    main.append(
      h('div', { class: 'viewport', id: 'layout-viewport' }),
      h('div', { class: 'viewport-toolbar' }, h('button', { class: 'active', id: 'view-top' }, '俯视'), h('button', { id: 'view-3d' }, '3D')),
    );
    this.el.append(side, main);
    this.renderSide(side);

    queueMicrotask(async () => {
      const host = main.querySelector('#layout-viewport') as HTMLElement;
      const vp = new Viewport(host);
      this.viewport = vp;
      const ok = await vp.initGPU();
      if (!ok) vp.useFallback();
      this.refreshViewport();
    });

    const topBtn = main.querySelector('#view-top') as HTMLButtonElement;
    const btn3d = main.querySelector('#view-3d') as HTMLButtonElement;
    topBtn.addEventListener('click', () => {
      topBtn.classList.add('active');
      btn3d.classList.remove('active');
      if (this.viewport) {
        this.viewport.camera = { ...this.viewport.camera, elevation: 88, distance: this.viewport.fieldRadius * 2.0, azimuth: 0 };
        this.viewport.render();
      }
    });
    btn3d.addEventListener('click', () => {
      btn3d.classList.add('active');
      topBtn.classList.remove('active');
      if (this.viewport) {
        this.viewport.camera = { ...this.viewport.camera, elevation: 24, distance: this.viewport.fieldRadius * 2.1 };
        this.viewport.render();
      }
    });

    this.unsub = this.store.subscribe(() => this.refreshViewport());
    this.cleanups.push(() => this.unsub?.());
    this.cleanups.push(() => this.viewport?.dispose());
  }

  onShow(): void {
    this.refreshViewport();
  }

  private refreshViewport(): void {
    const st = this.store.state;
    if (!this.viewport) return;
    const info = sunInfo(st.simTime, st.plant);
    const stats = fieldStats(st.heliostats, st.mirror.width, st.mirror.height);
    this.viewport.setFieldRadius(stats.maxRadius + 60, st.plant.towerHeight);
    this.viewport.setData({
      plant: st.plant,
      heliostats: st.heliostats,
      sunDir: info.sun.vector,
      colorMode: 'plain',
      showFluxOverlay: false,
      fieldRadius: stats.maxRadius,
      aim: st.aim,
      mirrorWidth: st.mirror.width,
      mirrorHeight: st.mirror.height,
    });
  }

  private renderSide(side: HTMLElement): void {
    side.innerHTML = '';
    const st = this.store.state;
    const cfg = st.layout;

    const numInput = (label: string, unit: string, value: number, onChange: (v: number) => void, step = 1) => {
      const input = h('input', { type: 'number', value, step }) as HTMLInputElement;
      input.addEventListener('change', () => {
        const v = parseFloat(input.value);
        if (isFinite(v)) {
          onChange(v);
          this.applyLayout();
        }
      });
      return h('div', { class: 'field' }, h('label', {}, label, h('span', { class: 'unit' }, unit)), input);
    };

    const targetInput = h('input', { type: 'number', value: st.targetCount, step: 100, min: 100, max: 30000 }) as HTMLInputElement;
    const genBtn = h('button', { class: 'btn primary' }, `按目标数量生成 (${fmtInt(st.targetCount)} 面)`);
    genBtn.addEventListener('click', () => {
      const n = Math.max(100, Math.min(30000, Math.round(parseFloat(targetInput.value) || 5000)));
      this.store.update({ targetCount: n });
      const res = generateLayoutForCount(this.store.state.layout, this.store.state.mirror.width, this.store.state.plant, n);
      this.store.update({ heliostats: res.heliostats, layout: res.usedConfig, layoutImported: false, lastTrace: null, lastFlux: null });
      this.renderSide(side);
      this.refreshViewport();
      this.toast(`已生成 ${res.heliostats.length.toLocaleString()} 面定日镜 (外圈半径 ${res.usedConfig.outerRadius.toFixed(0)} m)`, 'ok');
    });

    const fileInput = h('input', { type: 'file', accept: '.csv,.txt', class: 'file-input' }) as HTMLInputElement;
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      const text = await f.text();
      const hs = parseHeliostatCsv(text, this.store.state.plant.mirrorCenterHeight);
      if (hs.length === 0) {
        this.toast('CSV 解析失败: 未找到有效坐标行 (格式: id,x,y 或 x,y)', 'err');
        return;
      }
      this.store.importHeliostats(hs);
      this.renderSide(side);
      this.refreshViewport();
      this.toast(`已导入 ${hs.length.toLocaleString()} 面定日镜坐标`, 'ok');
    });

    const exportBtn = h('button', { class: 'btn' }, '导出坐标 CSV');
    exportBtn.addEventListener('click', () => {
      const csv = layoutToCsv(this.store.state.heliostats);
      const blob = new Blob([csv], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `heliostats-${Date.now()}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    });

    const stats = fieldStats(st.heliostats, st.mirror.width, st.mirror.height);

    side.append(
      section(
        '径向交错排布',
        numInput('内圈半径', 'm', cfg.innerRadius, (v) => this.patch({ innerRadius: Math.max(30, v) })),
        numInput('外圈半径', 'm', cfg.outerRadius, (v) => this.patch({ outerRadius: Math.max(60, v) })),
        numInput('径向环间距', 'm', cfg.radialSpacing, (v) => this.patch({ radialSpacing: Math.max(4, v) })),
        numInput('环内弧长间距 (≥)', 'm', cfg.azimuthSpacing, (v) => this.patch({ azimuthSpacing: Math.max(4, v) })),
        numInput('首环方位偏移', '°', cfg.azimuthOffsetDeg, (v) => this.patch({ azimuthOffsetDeg: v })),
        h('div', { class: 'field' },
          h('label', {}, '隔环交错', h('span', { class: 'unit' }, cfg.stagger ? '开启' : '关闭')),
          (() => {
            const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
            cb.checked = cfg.stagger;
            cb.addEventListener('change', () => { this.patch({ stagger: cb.checked }); });
            return cb;
          })(),
        ),
        h('div', { class: 'hint' }, '每环镜数 = ⌊2πr / 弧长间距⌋, 自动去掉与塔过近的环; 交错环偏移半个角步长。'),
      ),
      section(
        '镜头数量',
        h('div', { class: 'field' }, h('label', {}, '目标镜数', h('span', { class: 'unit' }, '面')), targetInput),
        genBtn,
        h('div', { class: 'hint' }, '自动扩大外圈半径直到达到目标数量 (5000 面约 450 m 半径)。'),
      ),
      section(
        '坐标导入/导出',
        h('button', { class: 'btn', onclick: () => fileInput.click() }, '导入 CSV (id,x,y)'),
        fileInput,
        h('div', { class: 'btn-row' }, exportBtn),
        h('div', { class: 'hint' }, st.layoutImported ? '⚠ 当前镜场来自导入坐标, 修改排布参数将重新生成。' : `当前由排布算法生成。`),
      ),
      section(
        '镜场统计',
        h('div', { class: 'stat-grid' },
          stat('定日镜数', fmtInt(stats.count), '面'),
          stat('镜面总面积', fmt(stats.area / 1e4, 1), '万 m²'),
          stat('内圈半径', fmt(stats.minRadius, 0), 'm'),
          stat('外圈半径', fmt(stats.maxRadius, 0), 'm'),
          stat('平均半径', fmt(stats.avgRadius, 0), 'm', 'wide'),
        ),
      ),
    );
  }

  private patch(p: Partial<LayoutConfig>): void {
    this.store.update({ layout: { ...this.store.state.layout, ...p }, layoutImported: false });
  }

  private applyLayout(): void {
    const { layout, mirror, plant } = this.store.state;
    const res = generateLayoutForCount(layout, mirror.width, plant, this.store.state.targetCount);
    this.store.update({ heliostats: res.heliostats, layout: res.usedConfig, lastTrace: null, lastFlux: null });
    this.refreshViewport();
    const side = this.el.querySelector('.side');
    if (side) this.renderSide(side as HTMLElement);
  }
}
