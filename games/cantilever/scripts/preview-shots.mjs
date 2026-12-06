// Serves games/cantilever and takes pictures of the browser preview at twice the
// stage's size: each chapter at rest, each one mid-run with its mechanisms solved,
// chapter I with a mechanism dragged halfway between two stops, and one victory. On the
// way it checks that dragging a crank and a slider moves them and that the Release
// button starts the marble.
//
//   node scripts/preview-shots.mjs <output folder>
//
// Needs Playwright with Chromium; it is not a dependency of the repository. Fails on
// any error in the page, and says so plainly when the browser cannot draw with WebGL 2.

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
  ".mjs": "text/javascript",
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
// Without a GPU, Chromium draws WebGL with SwiftShader, which it only allows when asked.
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({
  deviceScaleFactor: 2,
  viewport: { height: 900, width: 440 },
});
const problems = [];
page.on("pageerror", (error) => problems.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") problems.push(message.text());
});

function finish(code) {
  return browser.close().then(() => {
    server.close();
    process.exit(code);
  });
}

await page.goto(`http://127.0.0.1:${port}/preview/index.html`);
await page.waitForFunction(
  () => window.cantilever || document.body.dataset.failure,
  null,
  { timeout: 60000 },
);
const failure = await page.evaluate(() => document.body.dataset.failure);
if (failure) {
  console.error(`The preview cannot draw in this browser: ${failure}`);
  await finish(1);
}
await page.evaluate(() => window.cantilever.pause());

const phone = page.locator("#phone");
const shoot = (name) => phone.screenshot({ path: join(out, `${name}.png`) });
const run = (seconds) =>
  page.evaluate((s) => window.cantilever.run(s), seconds);

for (let chapter = 0; chapter < 5; chapter++) {
  await page.evaluate((c) => window.cantilever.chapter(c, false), chapter);
  const objects = await run(0.5);
  await shoot(`chapter-${chapter + 1}-rest`);
  await page.evaluate((c) => {
    window.cantilever.chapter(c, true);
    window.cantilever.run(0.3);
    window.cantilever.pulse("release");
  }, chapter);
  await run(2.2);
  await shoot(`chapter-${chapter + 1}-running`);
  console.log(`chapter ${chapter + 1}: ${objects} objects drawn at rest`);
}

// Drags a mechanism's handle with the mouse until it stands halfway between the stop
// it starts at and the next; gives what was seen, still holding it.
const box = await page.locator("#monument").boundingBox();
async function dragHalfway(handle) {
  const start = await page.evaluate(
    (id) => window.cantilever.value(id),
    handle.id,
  );
  const index = handle.stops.findIndex((s) => Math.abs(s - start) < 1e-6);
  const next = handle.stops[index + 1] ?? handle.stops[index - 1];
  const goal = (start + next) / 2;
  let at = { x: box.x + handle.x, y: box.y + handle.y };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await run(1 / 60);
  // Find which way the handle follows the pointer, then walk that way to the goal.
  let way = null;
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    // Past the slop a finger may wander in and still tap (TAP_SLOP in src/engine.js).
    const tried = { x: at.x + dx * 22, y: at.y + dy * 22 };
    await page.mouse.move(tried.x, tried.y);
    await run(1 / 60);
    const value = await page.evaluate(
      (id) => window.cantilever.value(id),
      handle.id,
    );
    if (
      Math.abs(value - start) > 1e-6 &&
      Math.sign(value - start) === Math.sign(goal - start)
    ) {
      way = [dx, dy];
      at = tried;
      break;
    }
    await page.mouse.move(at.x, at.y);
    await run(1 / 60);
  }
  let value = start;
  for (let i = 0; way && i < 400; i++) {
    value = await page.evaluate((id) => window.cantilever.value(id), handle.id);
    if (Math.abs(value - start) >= Math.abs(goal - start)) break;
    at = { x: at.x + way[0], y: at.y + way[1] };
    await page.mouse.move(at.x, at.y);
    await run(1 / 60);
  }
  return { goal, moved: !!way, start, value };
}

// Chapter I: a crank or a slider held halfway, then let go.
await page.evaluate(() => window.cantilever.chapter(0, false));
await run(0.2);
const kinds = {};
for (let chapter = 0; chapter < 5; chapter++) {
  await page.evaluate((c) => window.cantilever.chapter(c, false), chapter);
  await run(0.2);
  const handles = await page.evaluate(() => window.cantilever.handles());
  for (const handle of handles) {
    if (kinds[handle.kind]) continue;
    const seen = await dragHalfway(handle);
    const between =
      seen.moved &&
      Math.abs(seen.value - seen.start) >
        0.25 * Math.abs(seen.goal - seen.start);
    if (between && chapter === 0 && !kinds.picture) {
      await shoot("chapter-1-between");
      kinds.picture = true;
    }
    await page.mouse.up();
    await run(1.5);
    const after = await page.evaluate(
      (id) => window.cantilever.value(id),
      handle.id,
    );
    const settled = handle.stops.some((s) => Math.abs(s - after) < 1e-3);
    console.log(
      `chapter ${chapter + 1}, ${handle.kind} ${handle.id}: dragged from ${seen.start} to ${seen.value.toFixed(2)} (halfway is ${seen.goal}), let go at ${after.toFixed(2)}`,
    );
    if (between && settled) kinds[handle.kind] = true;
  }
}
for (const kind of ["rotator", "slider"]) {
  if (!kinds[kind])
    problems.push(
      `Dragging a ${kind} with the pointer did not move it to a stop.`,
    );
}
if (!kinds.picture)
  problems.push("No mechanism of chapter I could be held halfway.");

// The Release button starts the marble.
await page.evaluate(() => {
  window.cantilever.chapter(0, true);
  window.cantilever.run(0.3);
});
await page.click('[data-pulse="release"]');
await run(0.5);
const released = await page.evaluate(() => window.cantilever.status());
console.log(`after clicking Release: ${released}`);
if (released === "idle")
  problems.push("Clicking Release did not start the marble.");

const status = await page.evaluate(() => {
  window.cantilever.chapter(0, true);
  window.cantilever.run(0.3);
  window.cantilever.pulse("release");
  window.cantilever.run(12);
  return window.cantilever.status();
});
await shoot("victory");
const card = await page.locator("#victory").isVisible();
console.log(`victory run ended: ${status}; card shown: ${card}`);
if (status !== "won" || !card)
  problems.push("The victory run did not end with the victory card.");

if (problems.length) {
  console.error(problems.join("\n"));
  await finish(1);
}
await finish(0);
