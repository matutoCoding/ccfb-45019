import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto('http://localhost:4401/#/layout', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
// 改内圈半径为 150 并生成
const inner = page.locator('.page:visible .side input[type=number]').first();
await inner.fill('150'); await inner.dispatchEvent('change');
await page.waitForTimeout(800);
const before = await page.evaluate(() => window.__store.state.heliostats.length);
const beforeInner = await page.evaluate(() => window.__store.state.layout.innerRadius);
// 等一下自动保存 (600ms debounce)
await page.waitForTimeout(1800);
// 真刷新
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(2000);
const after = await page.evaluate(() => window.__store.state.heliostats.length);
const afterInner = await page.evaluate(() => window.__store.state.layout.innerRadius);
console.log({ before, after, beforeInner, afterInner, restored: before === after && beforeInner === afterInner, errs: errs.slice(0,3) });
// 检查 IndexedDB 存储
const est = await page.evaluate(async () => {
  const e = await navigator.storage?.estimate?.();
  return e ? { usageMB: +(e.usage/1e6).toFixed(2), quotaMB: +(e.quota/1e6).toFixed(0) } : null;
});
console.log('storage', est);
await browser.close();
