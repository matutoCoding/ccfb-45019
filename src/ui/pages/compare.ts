import { Page, h, section } from '../page';
import type { Store } from '../store';
import { deleteScenario, loadScenario, loadScenarios, saveScenario, saveLiveState } from '../../store/db';
import type { ScenarioSnapshot } from '../../core/types';
import { fieldStats } from '../../core/layout';
import { fmt, fmtInt } from '../format';
import { sunInfo } from '../format';
import { analyticFieldPower, receiverSurfacePoint } from '../../core/analytic';
import { aimPoint } from '../../core/aiming';
import type { Vec3 } from '../../core/vec';
import { totalMirrorArea } from '../../core/types';

/**
 * 方案对比页: 保存当前方案快照到 IndexedDB, 列表管理, 对比表 + 报告导出。
 */
export class ComparePage extends Page {
  id = 'compare';
  title = '方案对比';
  store: Store;
  private selected = new Set<string>();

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

  private async render(): Promise<void> {
    this.el.innerHTML = '';
    const side = h('div', { class: 'side', style: 'overflow-y:auto;' });
    const main = h('div', { class: 'main', style: 'overflow-y:auto;padding:20px 24px;' });
    this.el.append(side, main);

    const scenarios = await loadScenarios();
    const st = this.store.state;
    const stats = fieldStats(st.heliostats, st.mirror.width, st.mirror.height);

    const nameInput = h('input', { type: 'text', value: `方案 ${new Date().toLocaleDateString('zh-CN')}`, placeholder: '方案名称' }) as HTMLInputElement;
    const saveBtn = h('button', { class: 'btn primary' }, '保存当前方案');
    saveBtn.addEventListener('click', async () => {
      const info = sunInfo(st.simTime, st.plant);
      const targets: Vec3[] = st.heliostats.map((hh) => receiverSurfacePoint(aimPoint(hh, st.plant, st.aim, info.sun.azimuth), st.plant.receiver.diameter / 2));
      const res = analyticFieldPower(st.heliostats, st.plant, st.mirror, info.sun.vector, targets, info.dni);
      const snap: ScenarioSnapshot = {
        id: `sc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: nameInput.value || '未命名方案',
        createdAt: Date.now(),
        plant: st.plant,
        mirror: st.mirror,
        layout: st.layout,
        aim: st.aim,
        heliostats: st.heliostats.slice(),
        summary: {
          mirrorCount: st.heliostats.length,
          fieldArea: totalMirrorArea(st.mirror) * st.heliostats.length,
          designPowerMW: res.powerMW,
          designEfficiency: res.avgCosine,
          peakFluxKWm2: st.lastFlux?.peak ?? 0,
          annualEnergyGWh: (st.lastAnnual?.energyMWh ?? 0) / 1000,
        },
        monthly: st.lastAnnual?.months,
      };
      await saveScenario(snap);
      this.toast(`已保存方案「${snap.name}」`, 'ok');
      this.render();
    });

    const loadBtn = h('button', { class: 'btn' }, '载入当前场景为基准');
    loadBtn.addEventListener('click', async () => {
      this.selected.clear();
      this.render();
    });

    side.append(
      section(
        '保存当前方案',
        h('div', { class: 'field' }, h('label', {}, '方案名称'), nameInput),
        saveBtn,
        h('div', { class: 'hint' }, `当前: ${st.heliostats.length.toLocaleString()} 面 / ${(totalMirrorArea(st.mirror) * st.heliostats.length / 1e4).toFixed(1)} 万 m² / 塔高 ${st.plant.towerHeight} m。`),
      ),
      section(
        '已保存方案',
        h('div', { id: 'scenario-list' }),
      ),
      section('操作', loadBtn, h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => this.exportReport(scenarios) }, '导出对比报告 (Markdown)'))),
    );

    const listHost = side.querySelector('#scenario-list') as HTMLElement;
    if (scenarios.length === 0) {
      listHost.append(h('div', { class: 'hint' }, '暂无保存的方案。保存后可在此选择多个方案进行对比。'));
    }
    for (const s of scenarios) {
      const row = h('div', {
        style: 'display:flex;align-items:center;gap:8px;padding:7px 8px;border:1px solid #1c2532;border-radius:6px;margin-bottom:6px;background:#141b26;',
      });
      const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
      cb.checked = this.selected.has(s.id);
      cb.addEventListener('change', () => {
        if (cb.checked) this.selected.add(s.id);
        else this.selected.delete(s.id);
        this.renderComparison(main, scenarios);
      });
      const label = h('div', { style: 'flex:1;min-width:0;' },
        h('div', { style: 'font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' }, s.name),
        h('div', { style: 'font-size:10px;color:#5d6a7d;' }, `${s.summary?.mirrorCount ?? 0} 面 · ${new Date(s.createdAt).toLocaleString('zh-CN')}`),
      );
      const load = h('button', { class: 'btn small', onclick: async () => { await this.loadInto(scenarios.find((x) => x.id === s.id)!); } }, '载入');
      load.addEventListener('click', async (e) => { e.stopPropagation(); await this.loadInto(s); });
      const del = h('button', { class: 'btn small', onclick: async () => { await deleteScenario(s.id); this.selected.delete(s.id); this.render(); } }, '删');
      row.append(cb, label, load, del);
      listHost.append(row);
    }

    // 当前方案作为一列
    const current: ScenarioSnapshot = {
      id: '__current__',
      name: '当前方案',
      createdAt: Date.now(),
      plant: st.plant,
      mirror: st.mirror,
      layout: st.layout,
      aim: st.aim,
      summary: {
        mirrorCount: st.heliostats.length,
        fieldArea: totalMirrorArea(st.mirror) * st.heliostats.length,
        designPowerMW: 0,
        designEfficiency: 0,
        peakFluxKWm2: st.lastFlux?.peak ?? 0,
        annualEnergyGWh: (st.lastAnnual?.energyMWh ?? 0) / 1000,
      },
      monthly: st.lastAnnual?.months,
    };
    this.renderComparison(main, [current, ...scenarios.filter((s) => this.selected.has(s.id))], true);
    void stats;
  }

  private async loadInto(s: ScenarioSnapshot): Promise<void> {
    this.store.update({
      plant: s.plant,
      mirror: s.mirror,
      layout: s.layout,
      aim: s.aim,
      heliostats: (s.heliostats as any) ?? this.store.state.heliostats,
      layoutImported: true,
      lastTrace: null,
      lastFlux: null,
    });
    await saveLiveState(this.store.toLiveState());
    this.toast(`已载入方案「${s.name}」`, 'ok');
    this.render();
  }

  private renderComparison(main: HTMLElement, scenarios: ScenarioSnapshot[], fromCurrent = false): void {
    main.innerHTML = '';
    if (scenarios.length <= 0) {
      main.append(h('div', { class: 'empty' }, h('div', {}, '保存至少两个方案后可进行对比'), h('div', { style: 'font-size:12px' }, '勾选左侧方案即可加入对比表')));
      return;
    }
    const rows: { label: string; get: (s: ScenarioSnapshot) => string }[] = [
      { label: '定日镜数', get: (s) => fmtInt(s.summary?.mirrorCount ?? 0) },
      { label: '镜面总面积', get: (s) => fmt((s.summary?.fieldArea ?? 0) / 1e4, 1) + ' 万 m²' },
      { label: '塔高', get: (s) => s.plant.towerHeight.toFixed(0) + ' m' },
      { label: '吸热器', get: (s) => `${s.plant.receiver.diameter}×${s.plant.receiver.height} m` },
      { label: '单镜尺寸', get: (s) => `${s.mirror.width}×${s.mirror.height} m` },
      { label: '反射率', get: (s) => (s.mirror.reflectivity * 100).toFixed(1) + '%' },
      { label: '面形误差', get: (s) => s.mirror.slopeErrorMrad.toFixed(1) + ' mrad' },
      { label: '跟踪误差', get: (s) => s.mirror.trackingErrorMrad.toFixed(1) + ' mrad' },
      { label: '瞄准模式', get: (s) => ({ center: '单点', vertical: '竖向多点', smart: '智能铺开' }[s.aim.mode]) },
      { label: '峰值能流', get: (s) => (s.summary?.peakFluxKWm2 ?? 0).toFixed(0) + ' kW/m²' },
      { label: '年发电量', get: (s) => (s.summary?.annualEnergyGWh ?? 0).toFixed(2) + ' GWh' },
      { label: '设计功率 (解析)', get: (s) => (s.summary?.designPowerMW ?? 0).toFixed(1) + ' MWth' },
    ];
    const table = h('table', { class: 'tbl', style: 'font-size:13px;' });
    const head = `<thead><tr><th>指标</th>${scenarios.map((s) => `<th>${escapeHtml(s.name)}</th>`).join('')}</tr></thead>`;
    const body = rows
      .map((r) => `<tr><td style="font-family:var(--font);color:#8b98ab">${r.label}</td>${scenarios.map((s) => `<td>${r.get(s)}</td>`).join('')}</tr>`)
      .join('');
    table.innerHTML = head + '<tbody>' + body + '</tbody>';
    // 数值型指标的"最优列"高亮: 镜数/面积取近似、效率与发电量取最大、峰值能流取不超过阈值的
    const bestIdx = new Map<string, number>();
    const better = (label: string, a: string, b: string): boolean => {
      const na = parseFloat(a.replace(/[^\d.\-]/g, ''));
      const nb = parseFloat(b.replace(/[^\d.\-]/g, ''));
      if (!isFinite(na) || !isFinite(nb)) return false;
      if (label.includes('峰值能流')) return na < nb; // 峰值越低越好
      return na > nb;
    };
    for (const label of ['年发电量', '设计功率 (解析)']) {
      let bi = -1;
      let bv = '';
      scenarios.forEach((s, i) => {
        const v = rows.find((r) => r.label === label)?.get(s) ?? '';
        if (bi < 0 || better(label, v, bv)) { bi = i; bv = v; }
      });
      bestIdx.set(label, bi);
    }
    // 用 DOM 重写 body, 支持高亮
    table.innerHTML = '';
    const thead = h('thead');
    thead.append(h('tr', {}, h('th', {}, '指标'), ...scenarios.map((s) => h('th', {}, escapeHtml(s.name)))));
    const tbody = h('tbody');
    for (const r of rows) {
      const tr = h('tr', {}, h('td', { style: 'font-family:var(--font);color:#8b98ab' }, r.label));
      const vals = scenarios.map((s) => r.get(s));
      const allSame = vals.every((v) => v === vals[0]);
      vals.forEach((v, i) => {
        const isBest = !allSame && bestIdx.get(r.label) === i;
        tr.append(h('td', { style: isBest ? 'color:#6bd06b;font-weight:600;' : '' }, v));
      });
      tbody.append(tr);
    }
    table.append(thead, tbody);

    const energyVals = scenarios.map((s) => s.summary?.annualEnergyGWh ?? 0);
    const hasEnergy = energyVals.some((v) => v > 0);
    const best = hasEnergy ? scenarios[bestIdx.get('年发电量') ?? -1] : null;
    main.append(
      h('div', { style: 'display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;' },
        h('div', { style: 'font-size:15px;font-weight:600;' }, '方案对比'),
        h('div', { class: 'hint', style: 'margin:0;' }, `${scenarios.length} 个方案`),
      ),
      table,
      best
        ? h('div', { class: 'ok-box', style: 'margin-top:16px;' },
            `年发电量最高: ${escapeHtml(best.name)} (${(best.summary?.annualEnergyGWh ?? 0).toFixed(2)} GWh)` +
            (best.summary?.peakFluxKWm2 ? ` · 峰值能流 ${best.summary.peakFluxKWm2.toFixed(0)} kW/m²` : ''))
        : h('div', { class: 'hint', style: 'margin-top:12px;' }, '尚未记录年发电量: 请先在「年发电」页计算, 再回此保存方案。'),
      h('div', { class: 'hint', style: 'margin-top:12px;' },
        '提示: 峰值能流与年发电量需要在「吸热器能流」「年发电」页分别计算后保存, 才会记录到方案快照中。'),
    );
    void fromCurrent;
  }

  private exportReport(scenarios: ScenarioSnapshot[]): void {
    const sel = scenarios.filter((s) => this.selected.has(s.id));
    if (sel.length === 0) {
      this.toast('请先勾选要对比的方案', 'err');
      return;
    }
    const lines: string[] = [];
    lines.push('# 定日镜场方案对比报告');
    lines.push('');
    lines.push(`生成时间: ${new Date().toLocaleString('zh-CN')}`);
    lines.push(`参与对比方案: ${sel.map((s) => s.name).join(' / ')}`);
    lines.push('');
    lines.push('| 指标 | ' + sel.map((s) => s.name).join(' | ') + ' |');
    lines.push('| --- | ' + sel.map(() => '---').join(' | ') + ' |');
    const rows: [string, (s: ScenarioSnapshot) => string][] = [
      ['镜数', (s) => String(s.summary?.mirrorCount ?? 0)],
      ['总面积 (m²)', (s) => (s.summary?.fieldArea ?? 0).toFixed(0)],
      ['塔高 (m)', (s) => s.plant.towerHeight.toFixed(0)],
      ['吸热器 直径×高 (m)', (s) => `${s.plant.receiver.diameter}×${s.plant.receiver.height}`],
      ['反射率', (s) => s.mirror.reflectivity.toFixed(3)],
      ['瞄准模式', (s) => s.aim.mode],
      ['峰值能流 (kW/m²)', (s) => (s.summary?.peakFluxKWm2 ?? 0).toFixed(0)],
      ['年发电量 (GWh)', (s) => (s.summary?.annualEnergyGWh ?? 0).toFixed(2)],
    ];
    for (const [label, get] of rows) lines.push(`| ${label} | ${sel.map(get).join(' | ')} |`);
    lines.push('');
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `scenario-compare-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    this.toast('对比报告已导出', 'ok');
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export { loadScenario };
