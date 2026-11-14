// Takes the screenshots in shots.mjs with an emulated Quest 3: `just shots`, or `just shots wrist-panel teleport-arc`.
// `just shots --spots` lists the building's navigation points instead, for `s.goTo(name)`.
// Starts its own Vite dev server and Chromium; nothing here is part of the viewer's build. See doc/screenshots.md.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { SHOTS, SIZE } from './shots.mjs';

const VIEWER = join(import.meta.dirname, '..');
const OUT = process.env.TAKO_SHOTS_DIR ?? join(VIEWER, '..', 'doc', 'screenshots');

const listSpots = process.argv.includes('--spots');
const wanted = process.argv.slice(2).filter((arg) => arg !== '--spots');
const unknown = wanted.filter((name) => !SHOTS.some((shot) => shot.name === name));
if (unknown.length) {
  console.error(`unknown shot(s): ${unknown.join(', ')}\navailable: ${SHOTS.map((s) => s.name).join(', ')}`);
  process.exit(1);
}
const shots = wanted.length ? SHOTS.filter((shot) => wanted.includes(shot.name)) : SHOTS;

mkdirSync(OUT, { recursive: true });
const server = await createServer({ root: VIEWER, server: { port: 0, strictPort: false }, logLevel: 'warn' });
await server.listen();
const url = server.resolvedUrls.local[0];
// A real GPU where there is one; headless Chromium otherwise falls back to SwiftShader, which works but is slow.
const browser = await chromium.launch({
  headless: !process.env.TAKO_SHOTS_HEADED,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan', '--enable-unsafe-swiftshader'],
});

let failed = 0;
if (listSpots) {
  const page = await browser.newPage({ viewport: SIZE });
  await page.goto(`${url}?shots`);
  await page.waitForFunction(() => '__takoShots' in window && '__tako' in window, null, { timeout: 60_000 });
  const spots = await page.evaluate(async () => {
    await window.__takoShots.enter();
    return window.__takoShots.spots();
  });
  spots.forEach(({ level, type, name }, index) => console.log(`${String(index).padStart(3)}  level ${level}  ${type.padEnd(8)}  ${name}`));
  shots.length = 0;
}
try {
  for (const shot of shots) {
    const started = Date.now();
    // A fresh profile per shot: projects live in OPFS, so edits in one shot don't leak into the next.
    const context = await browser.newContext({ viewport: shot.size ?? SIZE, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(`${url}?shots`);
      await page.waitForFunction(() => '__takoShots' in window && '__tako' in window, null, { timeout: 60_000 });
      await page.evaluate(`(${shot.run})(window.__takoShots)`);
      // Two more frames so the last pose is on screen.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
      const file = join(OUT, `${shot.name}.png`);
      await page.screenshot({ path: file });
      console.log(`${shot.name}: ${file} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    } catch (error) {
      failed++;
      console.error(`${shot.name}: FAILED ${error instanceof Error ? error.message : error}`);
      for (const message of errors) console.error(`  page error: ${message}`);
      await page.screenshot({ path: join(OUT, `${shot.name}.failed.png`) }).catch(() => {});
    }
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
