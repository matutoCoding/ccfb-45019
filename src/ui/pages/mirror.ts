import { Page, h, section, stat } from '../page';
import type { Store } from '../store';
import type { MirrorSpec } from '../../core/types';
import { totalMirrorArea } from '../../core/types';
import { fmt } from '../format';

/**
 * 镜子参数页: 单镜面积/反射率/面形误差/跟踪误差, 并给出误差对光斑的影响估算。
 */
export class MirrorPage extends Page {
  id = 'mirror';
  title = '镜子参数';
  store: Store;

  constructor(store: Store) {
    super();
    this.store = store;
  }

  mount(): void {
    this.el.innerHTML = '';
    const side = h('div', { class: 'side' });
    const main = h('div', { class: 'main', style: 'overflow-y:auto;padding:22px 26px;' });
    this.el.append(side, main);
    this.render(side, main);
  }

  onShow(): void {
    this.mount();
  }

  private render(side: HTMLElement, main: HTMLElement): void {
    side.innerHTML = '';
    main.innerHTML = '';
    const m = this.store.state.mirror;

    const field = (label: string, unit: string, value: number, step: number, min: number, max: number, onChange: (v: number) => void, hint = '') => {
      const input = h('input', { type: 'number', value, step, min, max }) as HTMLInputElement;
      input.addEventListener('change', () => {
        const v = parseFloat(input.value);
        if (isFinite(v)) {
          onChange(Math.max(min, Math.min(max, v)));
          this.render(side, main);
        }
      });
      return h('div', { class: 'field' }, h('label', {}, label, h('span', { class: 'unit' }, unit)), input, hint ? h('div', { class: 'hint' }, hint) : '');
    };

    const patch = (p: Partial<MirrorSpec>) => {
      this.store.update({ mirror: { ...this.store.state.mirror, ...p }, lastTrace: null });
    };

    side.append(
      section(
        '镜面几何',
        field('镜面宽度 (水平)', 'm', m.width, 0.1, 1, 20, (v) => patch({ width: v })),
        field('镜面高度', 'm', m.height, 0.1, 1, 20, (v) => patch({ height: v })),
        h('div', { class: 'stat-grid' },
          stat('单镜面积', fmt(m.width * m.height, 1), 'm²'),
          stat('全场镜面', fmt(totalMirrorArea(m) * this.store.state.heliostats.length / 1e4, 1), '万 m²'),
        ),
        h('div', { class: 'hint' }, '典型定日镜 6×6 m ~ 12×10 m。改尺寸后会按新尺寸重排镜场。'),
      ),
      section(
        '光学参数',
        field('反射率', '', m.reflectivity, 0.01, 0.5, 1, (v) => patch({ reflectivity: v }), '镀银玻璃新镜 0.94, 年均 0.90~0.93'),
        field('面形误差 (法线 σ)', 'mrad', m.slopeErrorMrad, 0.1, 0, 10, (v) => patch({ slopeErrorMrad: v }), '镜面局部法线偏差标准差, 典型 1.5~3 mrad'),
        field('跟踪误差', 'mrad', m.trackingErrorMrad, 0.1, 0, 10, (v) => patch({ trackingErrorMrad: v }), '整镜指向误差, 典型 0.6~1.5 mrad'),
      ),
      section(
        '误差合成',
        h('div', { class: 'stat-grid', id: 'err-stats' }),
      ),
    );

    // 误差对光斑尺寸的影响: 反射光束总发散角 σ_spot ≈ sqrt(σ_sun² + (2σ_slope)² + (2σ_track)² + σ_cos²)
    const sunSigma = 4.65 / Math.sqrt(2); // 太阳圆盘等效高斯 σ (~2.9 mrad RMS? 实际 2.6)
    const slope = 2 * m.slopeErrorMrad;
    const track = 2 * m.trackingErrorMrad;
    const total = Math.sqrt(sunSigma ** 2 + slope ** 2 + track ** 2);
    // 镜面投影长度 ~ 镜对角线; 光斑弥散直径 ≈ 2 * σ * 距离 (mrad * m)
    const diag = Math.hypot(m.width, m.height);
    const spotSigma = (total / 1000) * 200; // 以 200m 平均镜塔距离估算
    const errHost = side.querySelector('#err-stats');
    errHost?.append(
      stat('太阳张角 σ', (sunSigma).toFixed(2), 'mrad'),
      stat('反射后 σ', (total).toFixed(2), 'mrad'),
      stat('200m 处光斑 σ', (spotSigma * 1000).toFixed(0), 'mm'),
      stat('镜面对角线', diag.toFixed(1), 'm'),
    );

    main.append(this.renderDiagram(m));
    main.append(this.renderNotes(m));
  }

  private renderDiagram(m: MirrorSpec): HTMLElement {
    const wrap = h('div', { style: 'max-width:900px;margin:0 auto;' });
    const cv = h('canvas', { style: 'width:100%;height:340px;background:#0b1017;border:1px solid #253144;border-radius:10px;' }) as HTMLCanvasElement;
    wrap.append(
      h('div', { style: 'font-size:12px;color:#8b98ab;margin-bottom:10px;letter-spacing:.06em;' }, '镜面与光斑示意'),
      cv,
      h('div', { class: 'hint', style: 'margin-top:12px;' }, '光斑尺寸 = 镜面投影 + 太阳张角 (4.65 mrad) + 2×面形误差 + 2×跟踪误差, 是镜场瞄准策略的核心约束。'),
    );
    const draw = () => {
      const r = cv.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = r.width * dpr;
      cv.height = r.height * dpr;
      const ctx = cv.getContext('2d')!;
      const W = cv.width;
      const H = cv.height;
      ctx.clearRect(0, 0, W, H);
      const cx = W * 0.3;
      const cy = H * 0.5;
      const mw = Math.min(W * 0.24, 160 * dpr);
      const mh = mw * (m.height / m.width);
      // 镜面
      const g = ctx.createLinearGradient(cx - mw / 2, cy, cx + mw / 2, cy);
      g.addColorStop(0, 'rgba(120,180,255,.25)');
      g.addColorStop(0.5, 'rgba(210,235,255,.75)');
      g.addColorStop(1, 'rgba(120,180,255,.25)');
      ctx.fillStyle = g;
      ctx.strokeStyle = '#7fb4ff';
      ctx.lineWidth = 1.5 * dpr;
      ctx.fillRect(cx - mw / 2, cy - mh / 2, mw, mh);
      ctx.strokeRect(cx - mw / 2, cy - mh / 2, mw, mh);
      // 法线箭头
      ctx.strokeStyle = '#ffb020';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx - 80 * dpr, cy - 70 * dpr);
      ctx.stroke();
      ctx.fillStyle = '#ffb020';
      ctx.font = `${11 * dpr}px monospace`;
      ctx.fillText('n', cx - 88 * dpr, cy - 76 * dpr);

      // 目标光斑
      const total = Math.sqrt((4.65 / Math.sqrt(2)) ** 2 + (2 * m.slopeErrorMrad) ** 2 + (2 * m.trackingErrorMrad) ** 2);
      const spotR = Math.max(8 * dpr, total * 0.8 * dpr * 2);
      const sx = W * 0.78;
      const sy = cy;
      for (let i = 6; i >= 1; i--) {
        ctx.beginPath();
        ctx.arc(sx, sy, spotR * (i / 6), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255,${140 + i * 15},40,${0.08 + (6 - i) * 0.05})`;
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(255,200,120,.5)';
      ctx.beginPath();
      ctx.moveTo(cx + mw / 2, cy);
      ctx.lineTo(sx - spotR, sy);
      ctx.stroke();
      ctx.fillStyle = '#dce3ee';
      ctx.font = `600 ${12 * dpr}px "Segoe UI","Microsoft YaHei",sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(`${m.width}×${m.height} m 定日镜`, cx, cy + mh / 2 + 22 * dpr);
      ctx.fillText(`σ = ${total.toFixed(2)} mrad`, sx, sy + spotR + 22 * dpr);
      ctx.textAlign = 'left';
    };
    requestAnimationFrame(draw);
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    this.cleanups.push(() => ro.disconnect());
    return wrap;
  }

  private renderNotes(m: MirrorSpec): HTMLElement {
    const rows = [
      ['太阳张角', '4.65 mrad', '固定值 (锥角 9.3 mrad)'],
      ['面形误差', `${m.slopeErrorMrad.toFixed(2)} mrad`, '造成反射光束 2× 发散'],
      ['跟踪误差', `${m.trackingErrorMrad.toFixed(2)} mrad`, '整镜指向偏差, 同样 2× 放大'],
      ['反射率', `${(m.reflectivity * 100).toFixed(1)}%`, '直接乘在效率上'],
    ];
    const table = h('table', { class: 'tbl' });
    table.innerHTML = `<thead><tr><th>项目</th><th>取值</th><th>说明</th></tr></thead><tbody>${rows
      .map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td style="text-align:left;font-family:var(--font)">${r[2]}</td></tr>`)
      .join('')}</tbody>`;
    return h('div', { style: 'max-width:900px;margin:22px auto 0;' }, table);
  }
}
