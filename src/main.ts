import { Store, defaultSimTime } from './ui/store';
import { Router } from './ui/router';
import { PlantPage } from './ui/pages/plant';
import { LayoutPage } from './ui/pages/layout';
import { MirrorPage } from './ui/pages/mirror';
import { RaytracePage } from './ui/pages/raytrace';
import { ReceiverPage } from './ui/pages/receiver';
import { AnnualPage } from './ui/pages/annual';
import { ComparePage } from './ui/pages/compare';
import { loadLiveState, saveSettings } from './store/db';

async function boot(): Promise<void> {
  // 尝试恢复上次会话
  let restored: Partial<any> = {};
  try {
    const live = await loadLiveState();
    if (live && live.heliostats && live.heliostats.length > 0) {
      restored = {
        plant: live.plant,
        mirror: live.mirror,
        layout: live.layout,
        aim: live.aim,
        heliostats: live.heliostats,
        targetCount: live.heliostats.length,
        lastAnnual: live.lastAnnual,
      };
      if (live.lastFlux) {
        restored.lastFlux = {
          ...live.lastFlux,
          mean: 0,
          efficiency: 0,
        };
      }
    }
  } catch (e) {
    console.warn('恢复会话失败, 使用默认配置', e);
  }

  const store = new Store(restored);
  // 调试/自动化入口 (只读引用, 不改变业务逻辑)
  (window as any).__store = store;
  const router = new Router();

  const pages = [
    new PlantPage(store),
    new LayoutPage(store),
    new MirrorPage(store),
    new RaytracePage(store),
    new ReceiverPage(store),
    new AnnualPage(store),
    new ComparePage(store),
  ];
  const view = document.getElementById('view')!;
  for (const p of pages) {
    router.register(p);
  }
  // 页面挂载 (异步的单独等待)
  for (const p of pages) {
    view.appendChild(p.el);
    const r = p.mount();
    if (r instanceof Promise) await r;
  }
  router.start();

  // 顶部 tabs
  const tabs = document.querySelectorAll<HTMLButtonElement>('#tabs .tab');
  const syncTabs = (id: string) => {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.page === id));
  };
  tabs.forEach((t) => t.addEventListener('click', () => router.navigate(t.dataset.page!)));
  router.onNavigate = syncTabs;
  syncTabs(router.current ?? 'plant');

  // 仿真时刻全局控件: 顶部? 这里注入到顶栏右侧
  injectTimeControl(store);

  // WebGPU 状态
  const dot = document.getElementById('gpu-dot')!;
  const label = document.getElementById('gpu-status')!;
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        dot.className = 'dot ok';
        const info = (adapter as any).info;
        label.textContent = info?.vendor ? `WebGPU · ${info.vendor}` : 'WebGPU 就绪';
        store.silent({ gpuAvailable: true });
      } else {
        dot.className = 'dot warn';
        label.textContent = 'WebGPU 无适配器 (CPU 模式)';
      }
    } catch {
      dot.className = 'dot warn';
      label.textContent = 'WebGPU 初始化失败 (CPU 模式)';
    }
  } else {
    dot.className = 'dot err';
    label.textContent = '浏览器不支持 WebGPU (CPU 模式)';
    store.silent({ gpuAvailable: false, gpuError: 'unsupported' });
  }

  // 设置持久化
  const settings = (store.state as any);
  void settings;
  window.addEventListener('beforeunload', () => {
    saveSettings({
      id: 'app',
      showFluxOverlay: store.state.showFluxOverlay,
      colorMode: store.state.colorMode,
      raysPerMirror: store.state.raytrace.raysPerMirror,
      sunDisk: store.state.raytrace.sunDisk === 'disk',
    }).catch(() => {});
  });

  // 首屏: 预热默认镜场 (5000 面) 的太阳位置场景
  void defaultSimTime;
  void (async () => {
    await saveSettings({
      id: 'app',
      showFluxOverlay: store.state.showFluxOverlay,
      colorMode: store.state.colorMode,
      raysPerMirror: store.state.raytrace.raysPerMirror,
      sunDisk: store.state.raytrace.sunDisk === 'disk',
    });
  })();
}

function injectTimeControl(store: Store): void {
  const status = document.getElementById('status')!;
  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex;align-items:center;gap:8px;margin-left:18px;';
  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  const d = new Date(store.state.simTime);
  dateInput.value = d.toISOString().slice(0, 10);
  dateInput.style.cssText =
    'background:#141b26;border:1px solid #253144;color:#dce3ee;border-radius:5px;padding:4px 7px;font-size:12px;font-family:monospace;';
  dateInput.addEventListener('change', () => {
    const [y, m, dd] = dateInput.value.split('-').map(Number);
    if (!y) return;
    const cur = new Date(store.state.simTime);
    const next = Date.UTC(y, m - 1, dd, cur.getUTCHours(), cur.getUTCMinutes());
    store.update({ simTime: next, lastTrace: null });
  });
  const hourRange = document.createElement('input');
  hourRange.type = 'range';
  hourRange.min = '3';
  hourRange.max = '21';
  hourRange.step = '0.25';
  const curUtcH = d.getUTCHours() + d.getUTCMinutes() / 60;
  // 用"电站当地时"作滑块更直观: 当地时 = UTC + tz
  const tz = store.state.plant.timezoneOffsetHours;
  hourRange.value = String(((curUtcH + tz + 24) % 24));
  hourRange.style.cssText = 'width:120px;accent-color:#ffb020;';
  const hourLabel = document.createElement('span');
  hourLabel.style.cssText = 'font-family:monospace;font-size:12px;color:#dce3ee;min-width:44px;';
  const updateLabel = (v: number) => {
    const hh = Math.floor(v);
    const mm = Math.round((v - hh) * 60);
    hourLabel.textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };
  updateLabel(parseFloat(hourRange.value));
  hourRange.addEventListener('input', () => {
    const v = parseFloat(hourRange.value);
    updateLabel(v);
    const cur = new Date(store.state.simTime);
    const localHour = v - tz; // 转回 UTC 小时
    const base = Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate());
    store.update({ simTime: base + localHour * 3600_000, lastTrace: null });
  });
  wrap.append(dateInput, hourRange, hourLabel);
  status.parentElement?.insertBefore(wrap, status);
}

boot().catch((e) => {
  console.error(e);
  document.body.innerHTML = `<div style="padding:40px;color:#ef5b5b;font-family:monospace;">启动失败: ${e.message}</div>`;
});
