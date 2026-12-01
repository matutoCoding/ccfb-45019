export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const length = (a: Vec3): number => Math.sqrt(dot(a, a));
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > 0 ? { x: a.x / l, y: a.y / l, z: a.z / l } : { x: 0, y: 0, z: 1 };
};
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: a.z + (b.z - a.z) * t,
});
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number) => clamp(v, 0, 1);
export const fract = (v: number) => v - Math.floor(v);

/** Mirror local axes from normal: u = horizontal width axis, v = height axis. */
export function mirrorAxes(n: Vec3): { u: Vec3; v: Vec3 } {
  const z = { x: 0, y: 0, z: 1 };
  let u = cross(z, n);
  const lu = length(u);
  if (lu < 1e-6) {
    u = { x: 1, y: 0, z: 0 };
  } else {
    u = { x: u.x / lu, y: u.y / lu, z: u.z / lu };
  }
  const v = normalize(cross(n, u));
  return { u, v };
}

export function azimuthOf(x: number, y: number): number {
  // measured from +Y (north), clockwise (toward +X, east)
  return Math.atan2(x, y);
}

export const deg2rad = (d: number) => d * DEG;
export const rad2deg = (r: number) => r * RAD;
