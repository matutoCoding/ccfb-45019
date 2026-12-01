import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto('http://localhost:4401/#/compare', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
// 保存方案 1
const nameInput = page.locator('.page:visible .side input[type=text]');
await nameInput.fill('基线方案 5000镜');
await page.locator('.page:visible .side button.btn.primary').first().click();
await page.waitForTimeout(900);
// 改瞄准为多点后再存方案 2
await page.goto('http://localhost:4401/#/receiver');
await page.waitForTimeout(600);
await page.selectOption('.page:visible .side select', 'vertical');
await page.waitForTimeout(400);
await page.goto('http://localhost:4401/#/compare');
await page.waitForTimeout(1200);
await nameInput.fill('竖向多点瞄准');
await page.locator('.page:visible .side button.btn.primary').first().click();
await page.waitForTimeout(900);
// 勾选两个
const cbs = page.locator('.page:visible .side input[type=checkbox]');
const n = await cbs.count();
console.log('checkboxes', n);
if (n >= 2) { await cbs.nth(0).check(); await page.waitForTimeout(300); await cbs.nth(1).check(); }
await page.waitForTimeout(700);
await page.screenshot({ path: 'scripts/shots/compare-run.png' });
console.log('errors', errs.slice(0,3));
console.log('main text:', (await page.locator('.page:visible .main').textContent()).replace(/\s+/g,' ').slice(0,300));
await browser.close();
