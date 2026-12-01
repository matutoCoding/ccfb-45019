import { sunPosition, type SunPosition } from '../core/sun';
import { clearSkyDNI } from '../core/atmosphere';
import type { PlantConfig } from '../core/types';

/** UTC 毫秒 → 电站当地时间字符串 (仅用于显示, 不做物理计算) */
export function formatLocalTime(utcMs: number, timezoneOffsetHours: number): string {
  const d = new Date(utcMs + timezoneOffsetHours * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** UTC 毫秒 → 该电站的真太阳时 (小时, 0~24) */
export function trueSolarHour(utcMs: number, plant: PlantConfig): number {
  const sun = sunPosition(utcMs, plant.latitude, plant.longitude);
  // hourAngle: 正午 = 0; 每小时 15°
  return 12 + (sun.hourAngle * 180) / Math.PI / 15;
}

export function formatSolarTime(utcMs: number, plant: PlantConfig): string {
  const h = trueSolarHour(utcMs, plant);
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}`;
}

export function sunInfo(utcMs: number, plant: PlantConfig): {
  sun: SunPosition;
  dni: number;
  elevationDeg: number;
  azimuthDeg: number;
} {
  const sun = sunPosition(utcMs, plant.latitude, plant.longitude);
  const dni = clearSkyDNI(sun.elevation, 1500, plant.clearness);
  return {
    sun,
    dni,
    elevationDeg: (sun.elevation * 180) / Math.PI,
    azimuthDeg: ((sun.azimuth * 180) / Math.PI + 360) % 360,
  };
}

export function fmt(n: number, digits = 2): string {
  if (!isFinite(n)) return '—';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1) + 'k';
  return n.toFixed(digits);
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function fmtPercent(x: number, digits = 1): string {
  return (x * 100).toFixed(digits) + '%';
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
