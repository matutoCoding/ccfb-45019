import wgslCode from './raytrace.wgsl?raw';
import type { RTResult } from '../core/raytrace-cpu';
import { packTrace, type GPUTraceInput, type PackedTrace } from './pack';

export interface GPUTraceResult extends RTResult {
  gpu: true;
}

interface Cache {
  nMirror: number;
  rays: number;
  nRu: number;
  nRv: number;
  gridKey: string;
  mirrorBuffer?: GPUBuffer;
  statsBuffer: GPUBuffer;
  fluxBuffer: GPUBuffer;
  counterBuffer: GPUBuffer;
  cellStartBuffer: GPUBuffer;
  cellItemsBuffer: GPUBuffer;
  statsRead: GPUBuffer;
  fluxRead: GPUBuffer;
  counterRead: GPUBuffer;
  statsSize: number;
  fluxSize: number;
  packedGridSig: string;
}

/**
 * WebGPU 光线追迹器。
 * 一次 dispatch 处理全部镜子 (每 workgroup 64 镜), 阴影/遮挡用与 CPU 相同的
 * 2D 网格 DDA, 因此 CPU 与 GPU 结果可逐镜对比 (见 tests/gpu-parity)。
 */
export class GPUTracer {
  device: GPUDevice;
  pipeline!: GPUComputePipeline;
  paramsBuffer: GPUBuffer;
  cache?: Cache;
  initError: string | null = null;

  constructor(device: GPUDevice) {
    this.device = device;
    this.paramsBuffer = device.createBuffer({
      size: 512,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.initPipeline();
  }

  private initPipeline(): void {
    const module = this.device.createShaderModule({ code: wgslCode, label: 'raytrace' });
    // 编译错误是异步的, 提前捕获以便给出可读诊断
    void module.getCompilationInfo?.().then((info) => {
      const errs = info.messages.filter((m) => m.type === 'error');
      if (errs.length) {
        this.initError = errs.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join(' | ');
        console.error('WGSL 编译失败: ' + this.initError);
      }
    });
    const bgl = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      ],
    });
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    this.pipeline = this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint: 'main' },
    });
  }

  private ensureCache(packed: PackedTrace, nRu: number, nRv: number): Cache {
    const N = packed.params[0] ? new Uint32Array(packed.params.buffer)[0] : 0;
    const gridSig = `${packed.grid.layout.cellSize.toFixed(4)}|${packed.grid.layout.n}|${packed.grid.cellItems.length}`;
    const c = this.cache;
    if (c && c.nMirror === N && c.nRu === nRu && c.nRv === nRv && c.packedGridSig === gridSig) {
      return c;
    }
    c?.mirrorBuffer?.destroy();
    c?.statsBuffer.destroy();
    c?.fluxBuffer.destroy();
    c?.counterBuffer.destroy();
    c?.cellStartBuffer.destroy();
    c?.cellItemsBuffer.destroy();
    c?.statsRead.destroy();
    c?.fluxRead.destroy();
    c?.counterRead.destroy();

    const mirrorBytes = Math.max(16, packed.mirrors.byteLength);
    const statsSize = Math.max(16, N * 16);
    const fluxSize = Math.max(16, nRu * nRv * 4);
    const newCache: Cache = {
      nMirror: N,
      rays: 0,
      nRu,
      nRv,
      gridKey: gridSig,
      mirrorBuffer: this.device.createBuffer({
        size: mirrorBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        label: 'mirrors',
      }),
      statsBuffer: this.device.createBuffer({
        size: statsSize,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        label: 'stats',
      }),
      fluxBuffer: this.device.createBuffer({
        size: fluxSize,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        label: 'flux',
      }),
      counterBuffer: this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      }),
      cellStartBuffer: this.device.createBuffer({
        size: Math.max(16, packed.grid.cellStart.byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
      cellItemsBuffer: this.device.createBuffer({
        size: Math.max(16, packed.grid.cellItems.byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
      statsRead: this.device.createBuffer({
        size: statsSize,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      fluxRead: this.device.createBuffer({
        size: fluxSize,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      counterRead: this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      statsSize,
      fluxSize,
      packedGridSig: gridSig,
    };
    this.device.queue.writeBuffer(newCache.mirrorBuffer!, 0, packed.mirrors.buffer as ArrayBuffer);
    this.device.queue.writeBuffer(newCache.cellStartBuffer, 0, packed.grid.cellStart.buffer as ArrayBuffer);
    this.device.queue.writeBuffer(newCache.cellItemsBuffer, 0, packed.grid.cellItems.buffer as ArrayBuffer);
    this.cache = newCache;
    return newCache;
  }

  async trace(input: GPUTraceInput): Promise<GPUTraceResult> {
    const t0 = performance.now();
    const packed = packTrace(input);
    const N = input.heliostats.length;
    const cache = this.ensureCache(packed, input.nRu, input.nRv);

    // 参数 & 每镜数据每帧都可变 (太阳角度变化 → 法线/功率变化)
    if (cache.mirrorBuffer && packed.mirrors.byteLength <= cache.mirrorBuffer.size) {
      this.device.queue.writeBuffer(cache.mirrorBuffer, 0, packed.mirrors.buffer as ArrayBuffer);
    }
    this.device.queue.writeBuffer(this.paramsBuffer, 0, packed.params.buffer as ArrayBuffer);

    // 清空 flux 与 counters (用 writeBuffer 清零)
    const zeroFlux = new Uint32Array(Math.ceil(cache.fluxSize / 4));
    this.device.queue.writeBuffer(cache.fluxBuffer, 0, zeroFlux.buffer as ArrayBuffer);
    const initCounter = new Uint32Array(4);
    this.device.queue.writeBuffer(cache.counterBuffer, 0, initCounter.buffer as ArrayBuffer);

    const bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.paramsBuffer } },
        { binding: 1, resource: { buffer: cache.mirrorBuffer! } },
        { binding: 2, resource: { buffer: cache.statsBuffer } },
        { binding: 3, resource: { buffer: cache.fluxBuffer } },
        { binding: 4, resource: { buffer: cache.counterBuffer } },
        { binding: 5, resource: { buffer: cache.cellStartBuffer } },
        { binding: 6, resource: { buffer: cache.cellItemsBuffer } },
      ],
    });

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    const workgroups = Math.ceil(N / 64);
    pass.dispatchWorkgroups(workgroups);
    pass.end();
    encoder.copyBufferToBuffer(cache.statsBuffer, 0, cache.statsRead, 0, cache.statsSize);
    encoder.copyBufferToBuffer(cache.fluxBuffer, 0, cache.fluxRead, 0, cache.fluxSize);
    encoder.copyBufferToBuffer(cache.counterBuffer, 0, cache.counterRead, 0, 16);
    this.device.queue.submit([encoder.finish()]);

    await cache.statsRead.mapAsync(GPUMapMode.READ);
    await cache.fluxRead.mapAsync(GPUMapMode.READ);
    await cache.counterRead.mapAsync(GPUMapMode.READ);

    const stats = new Float32Array(cache.statsRead.getMappedRange().slice(0));
    const fluxRaw = new Uint32Array(cache.fluxRead.getMappedRange().slice(0));
    const counters = new Uint32Array(cache.counterRead.getMappedRange().slice(0));
    cache.statsRead.unmap();
    cache.fluxRead.unmap();
    cache.counterRead.unmap();

    const nRu = input.nRu;
    const nRv = input.nRv;
    const R = input.plant.receiver.diameter / 2;
    const Hz = input.plant.receiver.height;
    const uMin = -Math.PI * R;
    const uMax = Math.PI * R;
    const vMin = -Hz / 2;
    const vMax = Hz / 2;
    const cellArea = ((uMax - uMin) / nRu) * ((vMax - vMin) / nRv);

    const mirrorPowerW = new Float64Array(N);
    const mirrorHitFraction = new Float64Array(N);
    const mirrorCosine = new Float64Array(N);
    const mirrorCosineClean = new Float64Array(N);
    const mirrorAtmospheric = new Float64Array(N);
    const fluxGrid = new Float64Array(nRu * nRv);
    let totalPowerW = 0;
    let peak = 0;
    let sumFlux = 0;
    for (let i = 0; i < N; i++) {
      const base = i * 4;
      mirrorPowerW[i] = stats[base];
      mirrorHitFraction[i] = stats[base + 1];
      mirrorCosine[i] = stats[base + 2];
      // 解析量 (镜心余弦 / 大气衰减) 由 CPU 端打包时算好, 与 WGSL 内逐光线量区分
      mirrorCosineClean[i] = packed.cleanCosine[i];
      mirrorAtmospheric[i] = packed.cleanAtm[i];
      totalPowerW += stats[base];
    }
    for (let i = 0; i < fluxRaw.length; i++) {
      // WGSL 内已按每镜 rayPower 原子累加功率 (W), 这里只做面积换算
      const f = fluxRaw[i] / cellArea / 1000;
      fluxGrid[i] = f;
      if (f > peak) peak = f;
      sumFlux += f * cellArea;
    }

    const recvArea = 2 * Math.PI * R * Hz;
    return {
      mirrorPowerW,
      mirrorHitFraction,
      mirrorCosine,
      mirrorAtmospheric,
      mirrorCosineClean,
      totalPowerW,
      fluxGrid,
      nRu,
      nRv,
      uMin,
      uMax,
      vMin,
      vMax,
      peakFlux: peak,
      meanFlux: recvArea > 0 ? sumFlux / recvArea : 0,
      receiverArea: recvArea,
      raysCast: N * input.raysPerMirror,
      raysHit: counters[0],
      raysShaded: counters[1],
      raysBlocked: counters[2],
      timeMs: performance.now() - t0,
      gpu: true,
    };
  }
}
