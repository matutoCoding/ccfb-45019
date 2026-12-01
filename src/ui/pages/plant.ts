import { Page, h, section, stat } from '../page';
import type { Store } from '../store';
import { sunInfo, formatSolarTime, fmt, formatDuration } from '../format';
import { fieldStats } from '../../core/layout';
import { Viewport } from '../viewport';
import { analyticFieldPower, receiverSurfacePoint } from '../../core/analytic';
import { aimPoint } from '../../core/aiming';
import type { Vec3 } from '../../core/vec';
import { totalMirrorArea, type PlantConfig } from '../../core/types';

/**
 * 电站页: 纬度/塔高/吸热器尺寸 + 实时太阳位置与 3D 预览。
 */
export class PlantPage extends Page {
  id = 'plant';
  title = '电站';
  store: Store;
  viewport?: Viewport;

  constructor(store: Store) {
    super();
    this.store = store;
  }

  mount(): void {
    const s = this.store.state;
    const side = h('div', { class: 'side' });
    const main = h('div', { class: 'main' });

    side.append(
      section(
        '电站位置',
        this.num('纬度', '°', s.plant.latitude, (v) => this.patch({ latitude: clamp(v, -66, 66) }), -66, 66, 0.01),
        this.num('经度', '°', s.plant.longitude, (v) => this.patch({ longitude: v }), -180, 180, 0.01),
        this.num('晴空系数', '', s.plant.clearness, (v) => this.patch({ clearness: clamp(v, 0.5, 1) }), 0.5, 1, 0.01,
          '0.85~0.98, 影响 DNI 模型'),
      ),
      section(
        '塔与吸热器',
        this.num('塔高 (吸热器中心)', 'm', s.plant.towerHeight, (v) => this.patch({ towerHeight: Math.max(40, v) }), 40, 400, 1),
        this.num('吸热器直径', 'm', s.plant.receiver.diameter, (v) => this.patch({ receiver: { ...s.plant.receiver, diameter: Math.max(2, v) } }), 2, 30, 0.1),
        this.num('吸热器高度', 'm', s.plant.receiver.height, (v) => this.patch({ receiver: { ...s.plant.receiver, height: Math.max(2, v) } }), 2, 40, 0.1),
        this.num('峰值能流报警线', 'kW/m²', s.plant.receiver.fluxLimit, (v) => this.patch({ receiver: { ...s.plant.receiver, fluxLimit: Math.max(50, v) } }), 50, 3000, 10,
          '典型熔盐吸热器 800~1100 kW/m²'),
      ),
      section(
        '镜场规模',
        h('div', { class: 'stat-grid' },
          stat('定日镜数', this.store.state.heliostats.length.toLocaleString(), '面'),
          stat('镜面总面积', fmt(totalMirrorArea(this.store.state.mirror) * this.store.state.heliostats.length / 1e4, 1), '万 m²'),
        ),
        h('div', { class: 'hint' }, '在「镜场排布」页调整排布规则与镜场规模。'),
      ),
      section(
        '仿真时刻',
        h('div', { class: 'stat-grid', id: 'sun-stats' }),
        h('div', { class: 'hint' }, '太阳位置用 NREL 简化太阳位置算法 (高度角误差 < 0.02°)。'),
      ),
    );

    main.append(h('div', { class: 'viewport', id: 'plant-viewport' }));
    this.el.append(side, main);
    this.renderSunStats();

    queueMicrotask(async () => {
      const host = main.querySelector('#plant-viewport') as HTMLElement;
      const vp = new Viewport(host);
      this.viewport = vp;
      const ok = await vp.initGPU();
      if (!ok) {
        vp.useFallback();
        this.toast('WebGPU 不可用, 3D 预览已退化为 2D 俯视图', 'err');
      }
      const st = this.store.state;
      const info = sunInfo(st.simTime, st.plant);
      vp.setFieldRadius(fieldStats(st.heliostats, st.mirror.width, st.mirror.height).maxRadius + 60, st.plant.towerHeight);
      vp.setData({
        plant: st.plant,
        heliostats: st.heliostats,
        sunDir: info.sun.vector,
        values: undefined,
        colorMode: 'plain',
        showFluxOverlay: false,
        fieldRadius: fieldStats(st.heliostats, st.mirror.width, st.mirror.height).maxRadius,
        aim: st.aim,
        mirrorWidth: st.mirror.width,
        mirrorHeight: st.mirror.height,
      });
    });

    this.cleanups.push(() => this.viewport?.dispose());
  }

  onShow(): void {
    if (this.viewport) {
      const st = this.store.state;
      const info = sunInfo(st.simTime, st.plant);
      this.viewport.setData({
        plant: st.plant,
        heliostats: st.heliostats,
        sunDir: info.sun.vector,
        colorMode: 'plain',
        showFluxOverlay: false,
        fieldRadius: fieldStats(st.heliostats, st.mirror.width, st.mirror.height).maxRadius,
        aim: st.aim,
        mirrorWidth: st.mirror.width,
        mirrorHeight: st.mirror.height,
      });
      this.renderSunStats();
    }
  }

  private num(label: string, unit: string, value: number, onChange: (v: number) => void, min?: number, max?: number, step?: number, hint?: string): HTMLElement {
    const input = h('input', { type: 'number', value, min, max, step: step ?? 'any' }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const v = parseFloat(input.value);
      if (isFinite(v)) {
        onChange(v);
        this.sync();
      }
    });
    return h('div', { class: 'field' }, h('label', {}, label, h('span', { class: 'unit' }, unit)), input, hint ? h('div', { class: 'hint' }, hint) : '');
  }

  private patch(p: Partial<PlantConfig>): void {
    this.store.update({ plant: { ...this.store.state.plant, ...p }, lastTrace: null });
  }

  private sync(): void {
    // 电站参数变化 → 重新计算太阳并刷新预览
    const st = this.store.state;
    this.renderSunStats();
    if (this.viewport) {
      const info = sunInfo(st.simTime, st.plant);
      this.viewport.setData({
        plant: st.plant,
        heliostats: st.heliostats,
        sunDir: info.sun.vector,
        colorMode: 'plain',
        showFluxOverlay: false,
        fieldRadius: fieldStats(st.heliostats, st.mirror.width, st.mirror.height).maxRadius,
        aim: st.aim,
        mirrorWidth: st.mirror.width,
        mirrorHeight: st.mirror.height,
      });
      this.viewport.setFieldRadius(fieldStats(st.heliostats, st.mirror.width, st.mirror.height).maxRadius + 60, st.plant.towerHeight);
    }
  }

  private renderSunStats(): void {
    const host = this.el.querySelector('#sun-stats');
    if (!host) return;
    const st = this.store.state;
    const info = sunInfo(st.simTime, st.plant);
    const targets: Vec3[] = st.heliostats.map((hh) => receiverSurfacePoint(aimPoint(hh, st.plant, st.aim, info.sun.azimuth), st.plant.receiver.diameter / 2));
    const res = analyticFieldPower(st.heliostats, st.plant, st.mirror, info.sun.vector, targets, info.dni);
    host.innerHTML = '';
    host.append(
      stat('太阳高度角', info.elevationDeg.toFixed(1), '°'),
      stat('太阳方位角', info.azimuthDeg.toFixed(1), '°'),
      stat('真太阳时', formatSolarTime(st.simTime, st.plant), ''),
      stat('DNI', fmt(info.dni, 0), 'W/m²'),
      stat('到场功率 (解析)', res.powerMW.toFixed(1), 'MWth', 'accent'),
      stat('平均余弦效率', (res.avgCosine * 100).toFixed(1), '%'),
    );
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export { formatDuration };
