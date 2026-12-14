// Run from the repo root with node scripts/hud-smoke.mjs after installing Playwright Chromium.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ base: '/', server: { host: '127.0.0.1' }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true }).first();

  // Keep the real game store and React UI while avoiding a dependency on WebGL.
  await page.route('**/src/ui/CityView.tsx*', route => route.fulfill({
    contentType: 'text/javascript',
    body: 'export const cameraApi = {ref:null}; export const taggedViewApi = {}; export function CityView(){return null}',
  }));
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByText('New Game', { exact: true }).first().click();
  await page.getByText('Hit the Streets', { exact: true }).first().click();
  await page.locator('.rts-top-bar').waitFor();
  await page.evaluate(async () => {
    const { useGame } = await import('/src/app/store.ts');
    const { sim } = useGame.getState();
    sim.playerGang.recruitIds = Object.values(sim.world.people)
      .filter(p => p.role === 'hood' && p.gangId == null && p.status === 'active')
      .slice(0, 3).map(p => p.id);
    useGame.setState({ paused: true, streetLoading: false });
  });

  const slots = page.locator('.hood-bar-slot');
  await slots.first().click();
  await button('Stop').waitFor();
  for (const [width, height] of [[1920, 1080], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    for (const selector of ['.rts-top-bar', '.command-dock', '.dock-orders']) {
      const fits = await page.locator(selector).evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
          el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
      });
      assert.ok(fits, selector + ' overflows at ' + width);
    }
  }

  await button('More').click();
  await button('Enter Building').waitFor();
  await page.keyboard.press('Escape');
  await button('Move').click();
  await button('Stop').click();
  assert.equal(await button('Stop').isDisabled(), true);
  await slots.nth(1).click({ modifiers: ['Control'] });
  await page.locator('.rts-squad').waitFor();
  await page.locator('.hood-boss-card').click();
  await button('Boss').click();
  await page.locator('.boss-quick-actions').waitFor();
  await page.keyboard.press('Escape');

  await page.locator('.desk-office').getByRole('button', { name: /Recruits/ }).click();
  const profiles = page.locator('.hire-profile');
  await profiles.first().waitFor();
  assert.equal(await page.locator('.hq-notice').count(), 0);
  await page.getByLabel('Sort recruits').selectOption('wage');
  const wages = await page.locator('.hire-scroll tbody td:nth-last-child(2)').allTextContents();
  const amounts = wages.map(w => Number(w.replace(/[^0-9]/g, '')));
  assert.deepEqual(amounts, [...amounts].sort((a, b) => a - b));
  await profiles.first().click();
  await button('Hire as Lieutenant').waitFor();
  await page.getByLabel('Search recruits').pressSequentially('zzzip');
  await button('Clear filters').click();
  assert.equal(await profiles.count(), 3);
  await button('Hire as guard').click();
  await page.locator('.hq-notice').waitFor();
  assert.equal(await profiles.count(), 2);
  await button('Hire to HQ pool').click();
  assert.equal(await profiles.count(), 1);
  await page.keyboard.press('p');
  await page.getByRole('dialog').getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.keyboard.press('i');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log('HUD layout, selection, orders and recruitment passed.');
} finally {
  await browser?.close();
  await server.close();
}
