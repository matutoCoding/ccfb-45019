import type {
  AimConfig,
  AnnualResult,
  Heliostat,
  LayoutConfig,
  MirrorSpec,
  PlantConfig,
} from '../core/types';
import {
  DEFAULT_AIM,
  DEFAULT_LAYOUT,
  DEFAULT_MIRROR,
  DEFAULT_PLANT,
  DEFAULT_RAYTRACE,
  type RayTraceOptions,
} from '../core/types';
import { generateLayoutForCount, generateRadialStaggeredLayout } from '../core/layout';
import type { RTResult } from '../core/raytrace-cpu';
import type { LiveState } from '../store/db';

export interface FluxSnapshot {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  nRu: number;
  nRv: number;
  grid: number[];
  peak: number;
  mean: number;
  totalMW: number;
  timestamp: number;
  efficiency: number;
}

export interface AppState {
  plant: PlantConfig;
  mirror: MirrorSpec;
  layout: LayoutConfig;
  aim: AimConfig;
  raytrace: RayTraceOptions;
  heliostats: Heliostat[];
  /** 镜场是否由导入坐标驱动 */
  layoutImported: boolean;
  lastTrace: RTResult | null;
  lastFlux: FluxSnapshot | null;
  lastAnnual: (AnnualResult & { monthlyEfficiency: number[] }) | null;
  annualCurve: { t: number; powerMW: number; dni: number; efficiency: number; sunEl: number; solarHour: number; month: number }[];
  /** 当前时刻 (UTC ms), 用一个可控的 "仿真时刻" 而非真实时钟 */
  simTime: number;
  /** 视口 */
  colorMode: 'efficiency' | 'flux' | 'shading' | 'plain';
  showFluxOverlay: boolean;
  busy: string | null;
  gpuAvailable: boolean;
  gpuError: string | null;
  targetCount: number;
}

type Listener = (s: AppState) => void;

export class Store {
  state: AppState;
  private listeners = new Set<Listener>();
  private saveTimer: number | null = null;

  constructor(initial?: Partial<AppState>) {
    const plant = initial?.plant ?? { ...DEFAULT_PLANT };
    const mirror = initial?.mirror ?? { ...DEFAULT_MIRROR };
    const layout = initial?.layout ?? { ...DEFAULT_LAYOUT };
    const targetCount = initial?.targetCount ?? 5000;
    const heliostats =
      initial?.heliostats ?? generateLayoutForCount(layout, mirror.width, plant, targetCount).heliostats;
    this.state = {
      plant,
      mirror,
      layout,
      aim: initial?.aim ?? { ...DEFAULT_AIM },
      raytrace: initial?.raytrace ?? { ...DEFAULT_RAYTRACE },
      heliostats,
      layoutImported: false,
      lastTrace: null,
      lastFlux: null,
      lastAnnual: null,
      annualCurve: [],
      simTime: defaultSimTime(),
      colorMode: 'efficiency',
      showFluxOverlay: false,
      busy: null,
      gpuAvailable: false,
      gpuError: null,
      targetCount,
      ...initial,
    };
    if (initial?.heliostats) this.state.heliostats = initial.heliostats;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    for (const fn of this.listeners) fn(this.state);
  }

  update(patch: Partial<AppState>): void {
    Object.assign(this.state, patch);
    this.emit();
    this.scheduleSave();
  }

  /** 只改值不触发重渲染 (用于高频更新) */
  silent(patch: Partial<AppState>): void {
    Object.assign(this.state, patch);
  }

  /** 重新生成镜场 (径向交错) */
  regenerateField(): void {
    const { layout, mirror, plant, targetCount } = this.state;
    const res = generateLayoutForCount(layout, mirror.width, plant, targetCount);
    this.update({ heliostats: res.heliostats, layout: res.usedConfig, layoutImported: false, lastTrace: null, lastFlux: null });
  }

  regenerateWithLayout(layout: LayoutConfig): void {
    const { mirror, plant } = this.state;
    const heliostats = generateRadialStaggeredLayout(layout, mirror.width, plant);
    this.update({ layout, heliostats, layoutImported: false, lastTrace: null, lastFlux: null });
  }

  importHeliostats(heliostats: Heliostat[]): void {
    this.update({ heliostats, layoutImported: true, lastTrace: null, lastFlux: null });
  }

  setAim(aim: AimConfig): void {
    this.update({ aim, lastTrace: null });
  }

  toLiveState(): LiveState {
    const s = this.state;
    return {
      plant: s.plant,
      mirror: s.mirror,
      layout: s.layout,
      aim: s.aim,
      heliostats: s.heliostats,
      lastAnnual: s.lastAnnual ?? undefined,
      lastFlux: s.lastFlux
        ? {
            uMin: s.lastFlux.uMin,
            uMax: s.lastFlux.uMax,
            vMin: s.lastFlux.vMin,
            vMax: s.lastFlux.vMax,
            nRu: s.lastFlux.nRu,
            nRv: s.lastFlux.nRv,
            grid: s.lastFlux.grid,
            peak: s.lastFlux.peak,
            totalMW: s.lastFlux.totalMW,
            timestamp: s.lastFlux.timestamp,
          }
        : undefined,
      updatedAt: Date.now(),
    };
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(async () => {
      this.saveTimer = null;
      const { saveLiveState } = await import('../store/db');
      await saveLiveState(this.toLiveState());
    }, 600);
  }
}

/** 默认仿真时刻: 春分正午前后 (真太阳时约 12:00, 换算 UTC) */
export function defaultSimTime(): number {
  return Date.UTC(2026, 2, 20, 4, 0); // 2026-03-20 12:00 北京时间
}

export function simTimeToSolarHour(utcMs: number, longitudeDeg: number): number {
  const d = new Date(utcMs);
  const utcH = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  return utcH + longitudeDeg / 15;
}
