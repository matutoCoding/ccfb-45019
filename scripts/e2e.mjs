import { chromium } from 'playwright-core';
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const logs = [];
page.on('console', m => { if (m.type() !== 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}\n${e.stack?.slice(0,500)}`));
await page.goto('http://localhost:4401/', { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

const tabs = ['plant','layout','mirror','raytrace','receiver','annual','compare'];
for (const t of tabs) {
  await page.click(`#tabs .tab[data-page="${t}"]`);
  await page.waitForTimeout(900);
  const errs = logs.filter(l => l.includes('pageerror'));
  console.log(`tab ${t}: ok, errors=${errs.length}`);
  await page.screenshot({ path: `scripts/shots/${t}.png`, fullPage: false });
}
console.log('gpu:', await page.locator('#gpu-status').textContent());
console.log('--- logs ---');
console.log(logs.slice(0, 30).join('\n'));
await browser.close();
