import { mirrorAxes } from '../core/vec';

/** 定日镜 3D 渲染顶点格式: pos(3) normal(3) color(3) = 9 floats */
export const MIRROR_VERTEX_FLOATS = 9;

export interface MirrorRenderInput {
  x: number;
  y: number;
  z: number;
  /** 法线 */
  nx: number;
  ny: number;
  nz: number;
  /** 颜色 (RGB 0~1) */
  r: number;
  g: number;
  b: number;
}

export function buildMirrorVertices(centers: MirrorRenderInput[], w: number, h: number): Float32Array {
  const out = new Float32Array(centers.length * 4 * MIRROR_VERTEX_FLOATS);
  const idx: number[] = [];
  let o = 0;
  for (let i = 0; i < centers.length; i++) {
    const c = centers[i];
    const n = { x: c.nx, y: c.ny, z: c.nz };
    const { u, v } = mirrorAxes(n);
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    for (const [su, sv] of corners) {
      const px = c.x + u.x * su * w * 0.5 + v.x * sv * h * 0.5;
      const py = c.y + u.y * su * w * 0.5 + v.y * sv * h * 0.5;
      const pz = c.z + u.z * su * w * 0.5 + v.z * sv * h * 0.5;
      out[o++] = px;
      out[o++] = py;
      out[o++] = pz;
      out[o++] = n.x;
      out[o++] = n.y;
      out[o++] = n.z;
      out[o++] = c.r;
      out[o++] = c.g;
      out[o++] = c.b;
    }
    const base = i * 4;
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return out;
}

export function quadIndexBuffer(quadCount: number): Uint32Array {
  const idx = new Uint32Array(quadCount * 6);
  for (let i = 0; i < quadCount; i++) {
    const b = i * 4;
    idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6);
  }
  return idx;
}

/** 简易 4x4 矩阵工具 (column-major, 与 WGSL 一致) */
export type Mat4 = Float32Array;

export const mat4 = {
  identity(): Mat4 {
    const m = new Float32Array(16);
    m[0] = m[5] = m[10] = m[15] = 1;
    return m;
  },
  perspective(fovy: number, aspect: number, near: number, far: number): Mat4 {
    const f = 1 / Math.tan(fovy / 2);
    const m = new Float32Array(16);
    m[0] = f / aspect;
    m[5] = f;
    m[10] = (far + near) / (near - far);
    m[11] = -1;
    m[14] = (2 * far * near) / (near - far);
    return m;
  },
  lookAt(eye: [number, number, number], center: [number, number, number], up: [number, number, number]): Mat4 {
    const z = norm(sub3(eye, center));
    const x = norm(cross3(up, z));
    const y = cross3(z, x);
    const m = new Float32Array(16);
    m[0] = x[0];
    m[1] = y[0];
    m[2] = z[0];
    m[3] = 0;
    m[4] = x[1];
    m[5] = y[1];
    m[6] = z[1];
    m[7] = 0;
    m[8] = x[2];
    m[9] = y[2];
    m[10] = z[2];
    m[11] = 0;
    m[12] = -dot3(x, eye);
    m[13] = -dot3(y, eye);
    m[14] = -dot3(z, eye);
    m[15] = 1;
    return m;
  },
  multiply(a: Mat4, b: Mat4): Mat4 {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return out;
  },
};

function sub3(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross3(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot3(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function norm(a: [number, number, number]): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
