import { chromium } from 'playwright-core';
const URL = process.env.APP_URL || 'http://localhost:4401/';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
page.on('pageerror', e => console.log('PAGEERROR', e.message));
await page.goto(URL + '#/raytrace', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

const results = [];
for (const rays of [16, 36, 64, 100, 144]) {
  await page.selectOption('.page:visible .side select >> nth=0', String(rays));
  await page.waitForTimeout(200);
  // 时间点选 12:00 附近, 用 GPU
  await page.selectOption('.page:visible .side select >> nth=1', 'gpu');
  await page.waitForTimeout(200);
  // 清空上一次结果, 保证等待条件不会被旧数据立即满足
  await page.evaluate(() => { const el = document.querySelector('#rt-stats'); if (el) el.innerHTML = ''; });
  const t0 = Date.now();
  await page.locator('.page:visible .side button.btn.primary').first().click();
  await page.waitForFunction(() => {
    const el = document.querySelector('#rt-stats');
    return el && el.textContent.includes('MWth');
  }, { timeout: 180000 });
  const wall = Date.now() - t0;
  const stats = (await page.locator('#rt-stats').textContent()).replace(/\s+/g, ' ');
  const m = stats.match(/耗时([\d.]+ ?m?s)/);
  results.push({ rays, engineMs: m ? m[1] : '?', wallMs: wall, stats });
  console.log(`rays=${rays}  GPU ${m?.[1] ?? '?'}  (wall ${wall} ms)`);
}
await page.screenshot({ path: 'scripts/shots/bench.png' });
await browser.close();
