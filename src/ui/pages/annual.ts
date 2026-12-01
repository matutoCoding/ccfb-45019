import { Page, h, section, stat } from '../page';
import type { Store } from '../store';
import { computeAnnual, sampleDayCurve, type AnnualComputation } from '../../core/annual';
import { fmtInt } from '../format';
import { totalMirrorArea } from '../../core/types';

/**
 * 年发电页: 按全年时刻逐月计算发电量, 绘制逐月效率与单日功率曲线。
 */
export class AnnualPage extends Page {
  id = 'annual';
  title = '年发电';
  store: Store;
  private result: AnnualComputation | null = null;
  private running = false;

  constructor(store: Store) {
    super();
    this.store = store;
  }

  mount(): void {
    this.render();
  }

  onShow(): void {
    this.render();
  }

  private render(): void {
    this.el.innerHTML = '';
    const side = h('div', { class: 'side', style: 'overflow-y:auto;' });
    const main = h('div', { class: 'main', style: 'overflow-y:auto;padding:20px 24px;' });
    this.el.append(side, main);
    const st = this.store.state;

    const stepSel = h('select', {}) as HTMLSelectElement;
    for (const m of [10, 20, 30, 60]) {
      const o = document.createElement('option');
      o.value = String(m);
      o.textContent = `${m} 分钟`;
      if (m === 20) o.selected = true;
      stepSel.appendChild(o);
    }
    const interceptEl = h('input', { type: 'number', value: 0.95, step: 0.01, min: 0.5, max: 1 }) as HTMLInputElement;
    const yearEl = h('input', { type: 'number', value: 2026, step: 1, min: 2000, max: 2100 }) as HTMLInputElement;
    const runBtn = h('button', { class: 'btn primary' }, '开始年发电计算');
    const progress = h('div', { class: 'progress' }, h('div', { style: 'width:0%' }));
    const progText = h('div', { class: 'hint' }, '');
    progress.hidden = true;

    const infoHost = h('div', { id: 'annual-info' });
    const ann = st.lastAnnual;

    runBtn.addEventListener('click', async () => {
      if (this.running) return;
      this.running = true;
      runBtn.disabled = true;
      progress.hidden = false;
      const t0 = performance.now();
      const opts = {
        year: Math.round(parseFloat(yearEl.value) || 2026),
        stepMinutes: parseFloat(stepSel.value),
        startHour: 6,
        endHour: 19,
        interceptFactor: Math.max(0.5, Math.min(1, parseFloat(interceptEl.value) || 0.95)),
        onProgress: (f: number, label: string) => {
          const bar = progress.firstElementChild as HTMLElement;
          bar.style.width = `${f * 100}%`;
          progText.textContent = label;
        },
      };
      try {
        const comp = await computeAnnual(st.heliostats, st.plant, st.mirror, st.aim, opts);
        comp.result.timeMs = performance.now() - t0;
        this.result = comp;
        this.store.update({
          lastAnnual: { ...comp.result, monthlyEfficiency: comp.monthlyEfficiency },
          annualCurve: comp.samples,
        });
        this.renderResults(main, comp);
        this.toast(`年发电计算完成, 耗时 ${(comp.result.timeMs / 1000).toFixed(1)} s`, 'ok');
      } catch (e) {
        console.error(e);
        this.toast('年发电计算失败: ' + (e as Error).message, 'err');
      } finally {
        this.running = false;
        runBtn.disabled = false;
        progress.hidden = true;
      }
    });

    const area = totalMirrorArea(st.mirror) * st.heliostats.length;

    side.append(
      section(
        '年发电设置',
        h('div', { class: 'field' }, h('label', {}, '时间步长'), stepSel),
        h('div', { class: 'field' }, h('label', {}, '计算年份'), yearEl),
        h('div', { class: 'field' }, h('label', {}, '平均截获率', h('span', { class: 'unit' }, '0.5~1')), interceptEl),
        runBtn,
        progress,
        progText,
        h('div', { class: 'hint' }, `年扫描按每月 15 日、全天 6~19 时真太阳时采样。镜场 ${st.heliostats.length.toLocaleString()} 面 / ${(area / 1e4).toFixed(1)} 万 m²。`),
      ),
      section('年发电结果', infoHost),
    );

    if (this.result) {
      this.renderResults(main, this.result);
    } else if (ann) {
      // 用缓存的月度结果重建
      const comp: AnnualComputation = {
        result: ann,
        monthlyEfficiency: ann.monthlyEfficiency,
        samples: st.annualCurve,
      };
      this.renderResults(main, comp);
    } else {
      main.append(h('div', { class: 'empty' }, h('div', {}, '点击左侧「开始年发电计算」')));
    }
  }

  private renderResults(main: HTMLElement, comp: AnnualComputation): void {
    // 清掉占位提示与上一次结果, 避免叠加
    main.querySelector('.empty')?.remove();
    const existing = main.querySelector('.annual-results');
    if (existing) existing.remove();
    const wrap = h('div', { class: 'annual-results' });
    const r = comp.result;
    const totalMWh = r.energyMWh;
    const totalGWh = totalMWh / 1000;
    // 容量因子 = 年发电量 / (峰值热功率 × 8760h)。
    // 未指定额定功率时以"设计点峰值热功率"为分母, 与聚光场规模自洽。
    const designPowerMW = Math.max(1, r.peakMW);
    const cf = totalMWh / (designPowerMW * 8760);

    const infoHost = this.el.querySelector('#annual-info');
    if (infoHost) {
      infoHost.innerHTML = '';
      infoHost.append(
        h('div', { class: 'stat-grid' },
          stat('年发电量', totalGWh.toFixed(2), 'GWh', 'accent'),
          stat('容量因子', (cf * 100).toFixed(1), '%'),
          stat('年均镜场效率', (r.avgEfficiency * 100).toFixed(1), '%'),
          stat('峰值功率', r.peakMW.toFixed(1), 'MWth'),
          stat('计算耗时', (r.timeMs / 1000).toFixed(1), 's', 'wide'),
          stat('采样时刻数', fmtInt(r.runs), '个', 'wide'),
        ),
      );
    }

    // 月度柱状 + 效率曲线
    const monthNames = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
    const energyCanvas = h('canvas', { style: 'width:100%;height:260px;' }) as HTMLCanvasElement;
    const effCanvas = h('canvas', { style: 'width:100%;height:230px;' }) as HTMLCanvasElement;
    wrap.append(
      h('div', { style: 'font-size:13px;color:#aab6c8;margin-bottom:8px;font-weight:600;' }, '逐月发电量'),
      energyCanvas,
      h('div', { style: 'font-size:13px;color:#aab6c8;margin:20px 0 8px;font-weight:600;' }, '逐月镜场效率'),
      effCanvas,
    );
    main.prepend(wrap);

    requestAnimationFrame(() => {
      const c1 = this.chart(energyCanvas);
      const bars = r.months.map((m, i) => ({ x: i + 1, y: m.energyMWh / 1000, color: '#ffb020' }));
      c1.setData(
        [],
        {
          bars,
          xFormat: (v) => monthNames[Math.round(v) - 1] ?? '',
          xTicks: monthNames.map((_, i) => i + 1),
          yFormat: (v) => v.toFixed(0),
          xMin: 0.5,
          xMax: 12.5,
          legend: false,
        },
        'GWh / 月',
      );

      const c2 = this.chart(effCanvas);
      c2.setData(
        [{ label: '镜场效率', color: '#45c8d8', data: r.months.map((m, i) => ({ x: i + 1, y: m.efficiency * 100 })), fill: true }],
        {
          xFormat: (v) => monthNames[Math.round(v) - 1] ?? '',
          xTicks: monthNames.map((_, i) => i + 1),
          yFormat: (v) => v.toFixed(0) + '%',
          xMin: 0.5,
          xMax: 12.5,
          legend: false,
        },
        '%',
      );
    });

    // 月度表格
    const table = h('table', { class: 'tbl' });
    table.innerHTML = `<thead><tr><th>月</th><th>发电量 GWh</th><th>效率 %</th><th>峰值 MWth</th><th>DNI kWh/m²</th><th>日照 h</th></tr></thead><tbody>${r.months
      .map(
        (m) =>
          `<tr><td>${monthNames[m.month - 1]}</td><td>${(m.energyMWh / 1000).toFixed(2)}</td><td>${(m.efficiency * 100).toFixed(1)}</td><td>${m.peakMW.toFixed(1)}</td><td>${m.dniEnergyKWhM2.toFixed(0)}</td><td>${m.sunHours.toFixed(0)}</td></tr>`,
      )
      .join('')}</tbody>`;
    wrap.append(h('div', { style: 'margin-top:20px;' }, table));

    // 单日曲线
    if (comp.samples.length > 0) {
      const dayCanvas = h('canvas', { style: 'width:100%;height:250px;' }) as HTMLCanvasElement;
      wrap.append(h('div', { style: 'font-size:13px;color:#aab6c8;margin:20px 0 8px;font-weight:600;' }, '代表日功率曲线 (各月 15 日)'), dayCanvas);
      requestAnimationFrame(() => {
        const c = this.chart(dayCanvas);
        // 每月采样点数可能相差 1 (太阳升落时刻不同), 因此按时间戳的月份分组
        const palette = [
          '#4e79c7', '#5f9ea0', '#7fb069', '#c9b458', '#e08b3c', '#d65c4f',
          '#b5563e', '#c98b2b', '#a3ad3a', '#5d9b8e', '#6d86c0', '#8f78b8',
        ];
        const byMonth: typeof comp.samples[] = Array.from({ length: 12 }, () => []);
        for (const s of comp.samples) {
          const m = Math.max(0, Math.min(11, (s.month ?? 1) - 1));
          byMonth[m].push(s);
        }
        const series = [];
        for (let m = 0; m < 12; m++) {
          const seg = byMonth[m];
          if (seg.length === 0) continue;
          series.push({
            label: `${m + 1} 月`,
            color: palette[m],
            data: seg.map((s) => ({ x: s.solarHour, y: s.powerMW })),
          });
        }
        c.setData(series, {
          xFormat: (v) => `${Math.round(v)}:00`,
          xTicks: [6, 8, 10, 12, 14, 16, 18],
          xMin: 6,
          xMax: 19,
          yFormat: (v) => v.toFixed(0),
          legend: false,
        }, 'MWth · 12 月曲线');
        // 图例放在 canvas 下方, 避免遮挡
        const lg = h('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;font-size:11px;color:#8b98ab;margin-top:8px;' },
          ...series.map((s) => h('span', { style: 'display:inline-flex;align-items:center;gap:4px;' },
            h('span', { style: `width:10px;height:3px;background:${s.color};display:inline-block;` }), s.label)));
        dayCanvas.after(lg);
      });
    }
  }
}

export { sampleDayCurve };
