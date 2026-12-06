// Serves games/cantilever and takes pictures of the browser preview: each chapter at
// rest, each one mid-run with its mechanisms solved, and one victory.
//
//   node scripts/preview-shots.mjs <output folder>
//
// Needs Playwright with Chromium; it is not a dependency of the repository.

import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2];
if (!out) {
  console.error("Usage: node scripts/preview-shots.mjs <output folder>");
  process.exit(1);
}
mkdirSync(out, { recursive: true });

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
};
const server = createServer((request, response) => {
  const path = normalize(
    join(root, decodeURIComponent(new URL(request.url, "http://x").pathname)),
  );
  if (
    !path.startsWith(root) ||
    !existsSync(path) ||
    statSync(path).isDirectory()
  ) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "content-type": types[extname(path)] ?? "application/octet-stream",
  });
  createReadStream(path).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 440, height: 900 },
  deviceScaleFactor: 1,
});
const problems = [];
page.on("pageerror", (error) => problems.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") problems.push(message.text());
});
await page.goto(`http://127.0.0.1:${port}/preview/index.html`);
await page.waitForFunction(() => window.cantilever);
await page.evaluate(() => window.cantilever.pause());

const phone = page.locator("#phone");
for (let chapter = 0; chapter < 5; chapter++) {
  await page.evaluate((c) => {
    window.cantilever.chapter(c, false);
    window.cantilever.run(0.5);
  }, chapter);
  await phone.screenshot({
    path: join(out, `chapter-${chapter + 1}-start.png`),
  });
  const steps = await page.evaluate((c) => {
    window.cantilever.chapter(c, true);
    window.cantilever.run(0.3);
    window.cantilever.pulse("release");
    return window.cantilever.run(2.2);
  }, chapter);
  await phone.screenshot({
    path: join(out, `chapter-${chapter + 1}-running.png`),
  });
  console.log(`chapter ${chapter + 1}: ${steps} drawing steps`);
}
const status = await page.evaluate(() => {
  window.cantilever.chapter(0, true);
  window.cantilever.run(0.3);
  window.cantilever.pulse("release");
  window.cantilever.run(12);
  return window.cantilever.status();
});
await phone.screenshot({ path: join(out, "victory.png") });
console.log(`victory run ended: ${status}`);

await browser.close();
server.close();
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
