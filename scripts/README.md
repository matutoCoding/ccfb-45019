# 端到端验证脚本

基于 `playwright-core` + 本机 Chrome，驱动真实浏览器验证 WebGPU 路径。

```bash
# 先构建并起预览服务
npm run build
npx vite preview --port 4401 --strictPort

# 然后 (另开终端)
node scripts/reload-test.mjs     # IndexedDB 持久化：改参数 → 刷新 → 检查恢复
node scripts/e2e-trace.mjs       # GPU 追迹 + 余弦校验 + 能流热图截图
node scripts/e2e-annual.mjs      # 年发电计算
node scripts/e2e-compare.mjs     # 方案保存与对比
node scripts/bench.mjs           # 16/36/64/100/144 光线下的 GPU 基准
node scripts/e2e-diff.mjs        # GPU vs CPU 逐镜对照
```

截图输出到 `scripts/shots/`（已 gitignore）。
