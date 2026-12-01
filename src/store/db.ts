import { openDB, type IDBPDatabase } from 'idb';
import type {
  AimConfig,
  AnnualResult,
  Heliostat,
  LayoutConfig,
  MirrorSpec,
  MonthlyEnergy,
  PlantConfig,
  ScenarioSnapshot,
} from '../core/types';

/**
 * IndexedDB 持久化层 (idb 封装)
 *  - scenarios:   完整方案快照 (电站/镜场/镜子/瞄准 + 摘要 + 逐月曲线)
 *  - state:       单条 "active" 记录, 保存当前工作状态 (自动保存)
 *  - settings:    全局 UI 设置
 */
const DB_NAME = 'heliostat-field-sim';
const DB_VERSION = 1;

export interface LiveState {
  plant: PlantConfig;
  mirror: MirrorSpec;
  layout: LayoutConfig;
  aim: AimConfig;
  heliostats: Heliostat[] | null;
  camera?: { azimuth: number; elevation: number; distance: number };
  lastAnnual?: AnnualResult & { monthlyEfficiency: number[] };
  lastFlux?: {
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
    nRu: number;
    nRv: number;
    grid: number[];
    peak: number;
    totalMW: number;
    timestamp: number;
  };
  updatedAt: number;
}

export interface AppSettings {
  id: 'app';
  showFluxOverlay: boolean;
  colorMode: string;
  raysPerMirror: number;
  sunDisk: boolean;
  lastScenarioId?: string;
}

let dbPromise: Promise<IDBPDatabase> | null = null;

export function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('scenarios')) {
          const st = db.createObjectStore('scenarios', { keyPath: 'id' });
          st.createIndex('createdAt', 'createdAt');
        }
        if (!db.objectStoreNames.contains('state')) {
          db.createObjectStore('state');
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

export async function saveScenario(s: ScenarioSnapshot): Promise<void> {
  const db = await getDB();
  await db.put('scenarios', s);
}

export async function loadScenarios(): Promise<ScenarioSnapshot[]> {
  const db = await getDB();
  const all = (await db.getAll('scenarios')) as ScenarioSnapshot[];
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteScenario(id: string): Promise<void> {
  const db = await getDB();
  await db.delete('scenarios', id);
}

export async function loadScenario(id: string): Promise<ScenarioSnapshot | undefined> {
  const db = await getDB();
  return db.get('scenarios', id);
}

export async function saveLiveState(state: LiveState): Promise<void> {
  const db = await getDB();
  await db.put('state', state, 'active');
}

export async function loadLiveState(): Promise<LiveState | undefined> {
  try {
    const db = await getDB();
    return db.get('state', 'active');
  } catch {
    return undefined;
  }
}

export async function loadSettings(): Promise<AppSettings | undefined> {
  try {
    const db = await getDB();
    return db.get('settings', 'app');
  } catch {
    return undefined;
  }
}

export async function saveSettings(s: AppSettings): Promise<void> {
  const db = await getDB();
  await db.put('settings', s);
}

export async function clearAll(): Promise<void> {
  const db = await getDB();
  await db.clear('scenarios');
  await db.clear('state');
  await db.clear('settings');
}

/** 估算存储占用 (若浏览器支持) */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  const est = await navigator.storage.estimate();
  return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
}

export type { MonthlyEnergy, AimConfig, LayoutConfig, MirrorSpec, PlantConfig, AnnualResult, Heliostat };
