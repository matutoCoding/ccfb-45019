import type { PlantConfig } from '../core/types';
import { mirrorAxes } from '../core/vec';
import { MIRROR_VERTEX_FLOATS, quadIndexBuffer } from './mirror-geometry';
import { cameraEye, cameraViewProj, type CameraState } from './camera';

export interface RenderMirror {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  /** 着色值 0~1 (效率/能流/阴影), 用于 color ramp */
  value: number;
  /** 可选: 直接指定颜色 (服务端打包后覆盖) */
  r?: number;
  g?: number;
  b?: number;
}

export type ColorMode = 'efficiency' | 'flux' | 'shading' | 'plain';

const TOWER_VERTEX_FLOATS = 7; // pos(3) nrm(3) kind(1)

export class WebGPURenderer {
  canvas: HTMLCanvasElement;
  device!: GPUDevice;
  context!: GPUCanvasContext;
  format!: GPUTextureFormat;
  pipeline!: GPURenderPipeline;
  towerPipeline!: GPURenderPipeline;
  uniformBuffer!: GPUBuffer;
  bindGroup!: GPUBindGroup;
  mirrorVertexBuffer?: GPUBuffer;
  mirrorIndexBuffer?: GPUBuffer;
  towerVertexBuffer?: GPUBuffer;
  towerIndexBuffer?: GPUBuffer;
  depthTexture?: GPUTexture;
  width = 1;
  height = 1;
  mirrorCount = 0;
  towerVertexCount = 0;
  ready = false;
  private pendingVertices: Float32Array | null = null;
  private pendingCount = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  async init(): Promise<boolean> {
    if (!navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return false;
    const device = await adapter.requestDevice();
    this.device = device;
    const context = this.canvas.getContext('webgpu');
    if (!context) return false;
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: this.format, alphaMode: 'opaque' });

    const renderModule = device.createShaderModule({ code: (await import('./render.wgsl?raw')).default });
    const bgl = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.uniformBuffer = device.createBuffer({
      size: 256,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup = device.createBindGroup({
      layout: bgl,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

    this.pipeline = device.createRenderPipeline({
      layout,
      vertex: {
        module: renderModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: MIRROR_VERTEX_FLOATS * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x3' },
            ],
          },
        ],
      },
      fragment: {
        module: renderModule,
        entryPoint: 'fsMain',
        targets: [{ format: this.format }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.towerPipeline = device.createRenderPipeline({
      layout,
      vertex: {
        module: renderModule,
        entryPoint: 'vsTower',
        buffers: [
          {
            arrayStride: TOWER_VERTEX_FLOATS * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32' },
            ],
          },
        ],
      },
      fragment: {
        module: renderModule,
        entryPoint: 'fsTower',
        targets: [{ format: this.format }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.ready = true;
    return true;
  }

  resize(width: number, height: number): void {
    if (!this.ready) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(width * dpr));
    const h = Math.max(1, Math.floor(height * dpr));
    if (w === this.width && h === this.height && this.depthTexture) return;
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.depthTexture?.destroy();
    this.depthTexture = this.device.createTexture({
      size: [w, h],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  setMirrors(mirrors: RenderMirror[], w: number, h: number): void {
    const n = mirrors.length;
    const data = new Float32Array(n * 4 * MIRROR_VERTEX_FLOATS);
    let o = 0;
    for (const m of mirrors) {
      const nrm = { x: m.nx, y: m.ny, z: m.nz };
      const { u, v } = mirrorAxes(nrm);
      const [r, g, b] = m.r !== undefined ? [m.r, m.g!, m.b!] : rampColor(m.value);
      const corners: [number, number][] = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];
      for (const [su, sv] of corners) {
        data[o++] = m.x + u.x * su * w * 0.5 + v.x * sv * h * 0.5;
        data[o++] = m.y + u.y * su * w * 0.5 + v.y * sv * h * 0.5;
        data[o++] = m.z + u.z * su * w * 0.5 + v.z * sv * h * 0.5;
        data[o++] = nrm.x;
        data[o++] = nrm.y;
        data[o++] = nrm.z;
        data[o++] = r;
        data[o++] = g;
        data[o++] = b;
      }
    }
    this.pendingVertices = data;
    this.pendingCount = n;
    this.mirrorCount = n;
  }

  private ensureMirrorBuffers(): void {
    if (!this.pendingVertices) return;
    const need = this.pendingVertices.byteLength;
    if (!this.mirrorVertexBuffer || this.mirrorVertexBuffer.size < need) {
      this.mirrorVertexBuffer?.destroy();
      this.mirrorVertexBuffer = this.device.createBuffer({
        size: need,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.mirrorIndexBuffer?.destroy();
      this.mirrorIndexBuffer = this.device.createBuffer({
        size: quadIndexBuffer(this.pendingCount).byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      const idx = quadIndexBuffer(this.pendingCount);
      this.device.queue.writeBuffer(this.mirrorIndexBuffer, 0, idx.buffer as ArrayBuffer, 0, idx.byteLength);
    }
    this.device.queue.writeBuffer(this.mirrorVertexBuffer, 0, this.pendingVertices.buffer as ArrayBuffer, 0, this.pendingVertices.byteLength);
  }

  setScene(plant: PlantConfig, fieldRadius: number, sunDir: { x: number; y: number; z: number }, camera: CameraState): void {
    if (!this.ready) return;
    this.ensureMirrorBuffers();
    // 塔 + 吸热器几何
    const geo = buildTowerGeometry(plant);
    this.ensureTowerBuffers(geo);

    const aspect = this.width / this.height;
    const vp = cameraViewProj(camera, aspect);
    const eye = cameraEye(camera);
    const buf = new Float32Array(64);
    buf.set(vp, 0);
    buf[16] = eye[0];
    buf[17] = eye[1];
    buf[18] = eye[2];
    buf[19] = 1;
    buf[20] = sunDir.x;
    buf[21] = sunDir.y;
    buf[22] = sunDir.z;
    buf[23] = 0;
    buf[24] = 0;
    buf[25] = 0;
    buf[26] = 0;
    buf[27] = 1;
    buf[28] = 0;
    buf[29] = 0;
    buf[30] = plant.towerHeight;
    buf[31] = plant.receiver.diameter / 2;
    buf[32] = 0;
    buf[33] = 0;
    buf[34] = plant.towerHeight;
    buf[35] = plant.receiver.height / 2;
    buf[36] = fieldRadius;
    buf[37] = 0.35;
    buf[38] = 1.0;
    buf[39] = 0;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, buf.buffer as ArrayBuffer, 0, buf.byteLength);
  }

  private ensureTowerBuffers(geo: { vertices: Float32Array; indices: Uint32Array }): void {
    const vBytes = geo.vertices.byteLength;
    const iBytes = geo.indices.byteLength;
    if (!this.towerVertexBuffer || this.towerVertexBuffer.size < vBytes) {
      this.towerVertexBuffer?.destroy();
      this.towerVertexBuffer = this.device.createBuffer({
        size: vBytes,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    if (!this.towerIndexBuffer || this.towerIndexBuffer.size < iBytes) {
      this.towerIndexBuffer?.destroy();
      this.towerIndexBuffer = this.device.createBuffer({
        size: iBytes,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.towerVertexBuffer, 0, geo.vertices.buffer as ArrayBuffer, 0, geo.vertices.byteLength);
    this.device.queue.writeBuffer(this.towerIndexBuffer, 0, geo.indices.buffer as ArrayBuffer, 0, geo.indices.byteLength);
    this.towerVertexCount = geo.indices.length;
  }

  render(background: [number, number, number] = [0.05, 0.07, 0.11]): void {
    if (!this.ready || !this.depthTexture) return;
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: background[0], g: background[1], b: background[2], a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthTexture.createView(),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    pass.setBindGroup(0, this.bindGroup);
    if (this.towerVertexBuffer && this.towerIndexBuffer && this.towerVertexCount > 0) {
      pass.setPipeline(this.towerPipeline);
      pass.setVertexBuffer(0, this.towerVertexBuffer);
      pass.setIndexBuffer(this.towerIndexBuffer, 'uint32');
      pass.drawIndexed(this.towerVertexCount);
    }
    if (this.mirrorVertexBuffer && this.mirrorIndexBuffer && this.mirrorCount > 0) {
      pass.setPipeline(this.pipeline);
      pass.setVertexBuffer(0, this.mirrorVertexBuffer);
      pass.setIndexBuffer(this.mirrorIndexBuffer, 'uint32');
      pass.drawIndexed(this.mirrorCount * 6);
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.mirrorVertexBuffer?.destroy();
    this.mirrorIndexBuffer?.destroy();
    this.towerVertexBuffer?.destroy();
    this.towerIndexBuffer?.destroy();
    this.uniformBuffer?.destroy();
    this.depthTexture?.destroy();
    this.ready = false;
  }
}

function rampColor(v: number): [number, number, number] {
  // 蓝 → 青 → 黄 → 红的效率色带
  const t = Math.max(0, Math.min(1, v));
  const stops: [number, number, number][] = [
    [0.11, 0.23, 0.55],
    [0.05, 0.55, 0.62],
    [0.55, 0.75, 0.22],
    [0.95, 0.72, 0.13],
    [0.9, 0.24, 0.12],
  ];
  const x = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  return [
    stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f,
    stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f,
    stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f,
  ];
}

export function fluxRamp(v: number): [number, number, number] {
  // 能流: 黑 → 深红 → 橙 → 黄 → 白 (热图)
  const t = Math.max(0, Math.min(1, v));
  const stops: [number, number, number][] = [
    [0.02, 0.02, 0.06],
    [0.35, 0.02, 0.12],
    [0.72, 0.16, 0.05],
    [0.98, 0.58, 0.05],
    [1.0, 0.93, 0.35],
    [1.0, 1.0, 0.92],
  ];
  const x = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  return [
    stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f,
    stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f,
    stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f,
  ];
}

function buildTowerGeometry(plant: PlantConfig): { vertices: Float32Array; indices: Uint32Array } {
  const verts: number[] = [];
  const idx: number[] = [];
  const towerR = Math.max(2.6, plant.towerHeight * 0.018);
  const recR = plant.receiver.diameter / 2;
  const seg = 28;

  // 塔身: 圆柱侧面
  const addCylinder = (r: number, z0: number, z1: number, kind: number) => {
    const base = verts.length / TOWER_VERTEX_FLOATS;
    for (let i = 0; i <= seg; i++) {
      const th = (i / seg) * Math.PI * 2;
      const cx = Math.sin(th);
      const cy = Math.cos(th);
      verts.push(cx * r, cy * r, z0, cx, cy, 0, kind);
      verts.push(cx * r, cy * r, z1, cx, cy, 0, kind);
    }
    for (let i = 0; i < seg; i++) {
      const a = base + i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  };

  const zRec0 = plant.towerHeight - plant.receiver.height / 2;
  const zRec1 = plant.towerHeight + plant.receiver.height / 2;
  addCylinder(towerR, 0, zRec0, 0);
  addCylinder(recR, zRec0, zRec1, 1);
  // 吸热器顶盖
  const base = verts.length / TOWER_VERTEX_FLOATS;
  verts.push(0, 0, zRec1, 0, 0, 1, 1);
  for (let i = 0; i <= seg; i++) {
    const th = (i / seg) * Math.PI * 2;
    verts.push(Math.sin(th) * recR, Math.cos(th) * recR, zRec1, 0, 0, 1, 1);
  }
  for (let i = 0; i < seg; i++) idx.push(base, base + 1 + i, base + 2 + i);

  return { vertices: new Float32Array(verts), indices: new Uint32Array(idx) };
}

export { TOWER_VERTEX_FLOATS };
