import { chromium } from 'playwright-core';
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const logs = [];
page.on('console', m => { if (['error','warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
await page.goto('http://localhost:4401/#/raytrace', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

// 用 64 光线运行 GPU 追迹
const btn = page.locator('.page:visible .side button.btn.primary').first();
console.log('button:', await btn.textContent());
const t0 = Date.now();
await btn.click();
await page.waitForFunction(() => {
  const el = document.querySelector('#rt-stats');
  return el && el.textContent.includes('MWth');
}, { timeout: 120000 });
console.log('trace wall time ms:', Date.now() - t0);
await page.waitForTimeout(800);
const stats = await page.locator('#rt-stats').textContent();
console.log('stats:', stats.replace(/\s+/g,' ').slice(0,300));
const verify = await page.locator('#rt-verify').textContent();
console.log('verify:', verify.replace(/\s+/g,' ').slice(0,300));
await page.screenshot({ path: 'scripts/shots/raytrace-run.png' });

// 吸热器能流
await page.click('#tabs .tab[data-page="receiver"]');
await page.waitForTimeout(1200);
await page.screenshot({ path: 'scripts/shots/receiver-run.png', fullPage: false });
console.log('--- logs ---');
console.log([...new Set(logs)].slice(0,20).join('\n'));
await browser.close();
