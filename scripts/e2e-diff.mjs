import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
page.on('pageerror', e => console.log('PAGEERROR', e.message));
await page.goto('http://localhost:4401/#/raytrace', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.selectOption('.page:visible .side select >> nth=1', 'both');
await page.locator('.page:visible .side button.btn.primary').first().click();
await page.waitForFunction(() => document.querySelector('#rt-verify')?.textContent?.includes('GPU'), { timeout: 180000 });
const info = await page.evaluate(() => {
  const st = window.__store.state;
  const g = st.lastTrace, c = window.__lastCpu;
  const out = { n: g.mirrorPowerW.length, gpu: { total: g.totalPowerW, hit: g.raysHit, shaded: g.raysShaded, blocked: g.raysBlocked }, cpu: { total: c.totalPowerW, hit: c.raysHit, shaded: c.raysShaded, blocked: c.raysBlocked } };
  // worst mirrors
  const rows = [];
  for (let i=0;i<g.mirrorPowerW.length;i++){ const d=Math.abs(g.mirrorPowerW[i]-c.mirrorPowerW[i]); rows.push({i,d,g:g.mirrorPowerW[i],c:c.mirrorPowerW[i],gh:g.mirrorHitFraction[i],ch:c.mirrorHitFraction[i]}); }
  rows.sort((a,b)=>b.d-a.d);
  out.worst = rows.slice(0,6);
  out.sumG = rows.reduce((s,r)=>s+r.g,0); out.sumC = rows.reduce((s,r)=>s+r.c,0);
  return out;
});
console.log(JSON.stringify(info, null, 1).slice(0, 2500));
await browser.close();
