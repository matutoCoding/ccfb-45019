import { Chart } from './chart';
import { heatColor, type HeatmapData } from './heatmap';

/** 页面基类: 统一 DOM 构造与生命周期 */
export abstract class Page {
  abstract id: string;
  abstract title: string;
  el: HTMLElement;
  protected charts: Chart[] = [];
  protected cleanups: (() => void)[] = [];

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'page';
    this.el.style.display = 'none';
  }

  abstract mount(): void | Promise<void>;
  /** 页面被切换到前台 */
  onShow?(): void | Promise<void>;
  /** 页面被隐藏 */
  onHide?(): void;

  destroy(): void {
    for (const c of this.cleanups) c();
    for (const ch of this.charts) ch.destroy();
    this.charts = [];
    this.cleanups = [];
    this.el.remove();
  }

  protected chart(canvas: HTMLCanvasElement): Chart {
    const c = new Chart(canvas, 'dark');
    this.charts.push(c);
    return c;
  }

  protected on<K extends keyof HTMLElementEventMap>(
    el: HTMLElement | Document | Window,
    ev: K,
    fn: (e: HTMLElementEventMap[K]) => void,
  ): void {
    (el as any).addEventListener(ev, fn);
    this.cleanups.push(() => (el as any).removeEventListener(ev, fn));
  }

  protected toast(msg: string, kind: 'ok' | 'err' | '' = ''): void {
    const t = document.getElementById('toast') as HTMLDivElement | null;
    if (!t) return;
    t.textContent = msg;
    t.className = `toast ${kind}`;
    t.hidden = false;
    window.clearTimeout((this as any)._toastTimer);
    (this as any)._toastTimer = window.setTimeout(() => { t.hidden = true; }, 3200);
  }
}

/** 快速创建元素的工具 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | undefined | ((e: Event) => void)> = {},
  ...children: (string | Node)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v !== undefined) el.setAttribute(k, String(v));
  }
  for (const c of children) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

export interface FieldOpts {
  label: string;
  unit?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
  onChange: (v: number) => void;
}

export function numberField(o: FieldOpts): HTMLElement {
  const input = h('input', {
    type: 'number',
    value: o.value,
    step: o.step ?? 'any',
    min: o.min ?? undefined,
    max: o.max ?? undefined,
  }) as HTMLInputElement;
  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    if (isFinite(v)) o.onChange(v);
  });
  return h(
    'div',
    { class: 'field' },
    h('label', {}, o.label, o.unit ? h('span', { class: 'unit' }, o.unit) : ''),
    input,
    o.hint ? h('div', { class: 'hint' }, o.hint) : '',
  );
}

export function sliderField(o: FieldOpts): HTMLElement {
  const range = h('input', {
    type: 'range',
    min: o.min ?? 0,
    max: o.max ?? 100,
    step: o.step ?? 1,
    value: o.value,
  }) as HTMLInputElement;
  const valEl = h('span', { class: 'unit' }, String(o.value));
  range.addEventListener('input', () => {
    const v = parseFloat(range.value);
    valEl.textContent = String(v);
    o.onChange(v);
  });
  return h(
    'div',
    { class: 'field' },
    h('label', {}, o.label, valEl),
    range,
  );
}

export function selectField(
  label: string,
  options: { value: string; label: string }[],
  value: string,
  onChange: (v: string) => void,
): HTMLElement {
  const sel = h('select', {}) as HTMLSelectElement;
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.value === value) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  return h('div', { class: 'field' }, h('label', {}, label), sel);
}

export function section(title: string, ...children: (Node | string)[]): HTMLElement {
  return h('div', { class: 'section' }, h('div', { class: 'section-title' }, title), ...children);
}

export function stat(k: string, v: string, unit = '', cls = ''): HTMLElement {
  return h(
    'div',
    { class: `stat ${cls}` },
    h('div', { class: 'k' }, k),
    h('div', { class: 'v', html: `${v}${unit ? `<span class="u">${unit}</span>` : ''}` }),
  );
}

export function heatmapCanvas(data: HeatmapData, width: number, height: number): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = data.nRu;
  cv.height = data.nRv;
  cv.style.width = `${width}px`;
  cv.style.height = `${height}px`;
  cv.style.imageRendering = 'pixelated';
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(data.nRu, data.nRv);
  for (let y = 0; y < data.nRv; y++) {
    for (let x = 0; x < data.nRu; x++) {
      const v = data.grid[y * data.nRu + x];
      const [r, g, b] = heatColor(v / Math.max(1e-9, data.peak));
      const o = (y * data.nRu + x) * 4;
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}
