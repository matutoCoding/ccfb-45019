import { mat4, type Mat4 } from './mirror-geometry';

export interface CameraState {
  /** 观察点 (世界坐标, 单位 m) */
  target: [number, number, number];
  /** 方位角 (°, 从北顺时针) */
  azimuth: number;
  /** 俯仰角 (°) */
  elevation: number;
  /** 距离 (m) */
  distance: number;
}

export const defaultCamera = (fieldRadius: number, towerHeight: number): CameraState => ({
  target: [0, 0, towerHeight * 0.35],
  azimuth: 160,
  elevation: 22,
  distance: fieldRadius * 2.15,
});

export function cameraEye(c: CameraState): [number, number, number] {
  const az = (c.azimuth * Math.PI) / 180;
  const el = (c.elevation * Math.PI) / 180;
  const ch = Math.cos(el);
  return [
    c.target[0] + c.distance * ch * Math.sin(az),
    c.target[1] + c.distance * ch * Math.cos(az),
    c.target[2] + c.distance * Math.sin(el),
  ];
}

export function cameraViewProj(c: CameraState, aspect: number): Mat4 {
  const eye = cameraEye(c);
  // 接近俯视时, up = +Z 与视线方向几乎平行, lookAt 会退化 (叉积趋零),
  // 画面出现扭曲。此时改用 +Y (北) 作为 up, 保持俯视图方正常规。
  const el = (c.elevation * Math.PI) / 180;
  const up: [number, number, number] = Math.abs(Math.sin(el)) > 0.999 ? [0, 1, 0] : [0, 0, 1];
  const view = mat4.lookAt(eye, c.target, up);
  const proj = mat4.perspective((50 * Math.PI) / 180, aspect, 1, Math.max(20000, c.distance * 8));
  return mat4.multiply(proj, view);
}

export function orbit(c: CameraState, dAz: number, dEl: number, fieldRadius: number): CameraState {
  void fieldRadius;
  return {
    ...c,
    azimuth: (c.azimuth + dAz + 360) % 360,
    elevation: Math.max(3, Math.min(88, c.elevation + dEl)),
  };
}
