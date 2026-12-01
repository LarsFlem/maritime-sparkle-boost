// Smoke test of the built site, run before every deploy (and locally with `npm run test:smoke`).
// Serves dist/ the way GitHub Pages does, opens every page in Chromium and fails on any
// page error, then checks a few things that have broken before: old #/ links, the 404
// page, the analysis charts, the HMI map and a full auto cycle of the crane.
//
// Local runs can point at an installed Chrome with CHROME_PATH=/usr/bin/google-chrome.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const DIST = path.resolve("dist");
const routes = JSON.parse(fs.readFileSync("src/routeMeta.json", "utf8")).routes;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain", ".xml": "application/xml", ".pdf": "application/pdf" };

// GitHub Pages rules: /x serves x.html (or x/index.html); anything else gets 404.html with status 404.
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const candidates = urlPath.endsWith("/")
    ? [path.join(urlPath, "index.html")]
    : [urlPath, `${urlPath}.html`, path.join(urlPath, "index.html")];
  for (const c of candidates) {
    const file = path.join(DIST, c);
    if (file.startsWith(DIST) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      return fs.createReadStream(file).pipe(res);
    }
  }
  res.writeHead(404, { "Content-Type": TYPES[".html"] });
  fs.createReadStream(path.join(DIST, "404.html")).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
// Headless software rendering and third-party embeds are noisy; none of it is ours.
const NOISE = /WebGL|GPU stall|swiftshader|youtube|ytimg|Failed to load resource/i;
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"}  ${what}`); if (!ok) failures.push(what); };

const openPage = async (url, { clock = false } = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "nb-NO" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !NOISE.test(m.text())) errors.push(m.text()); });
  if (clock) await page.clock.install();
  const response = await page.goto(BASE + url);
  return { context, page, errors, status: response?.status() };
};

try {
  // 1. Every page loads with a heading and no errors
  for (const r of routes) {
    const { context, page, errors, status } = await openPage(r.path);
    const h1 = await page.locator("h1").first().textContent({ timeout: 15000 }).catch(() => null);
    await page.waitForTimeout(1500);
    check(status === 200 && !!h1 && errors.length === 0, `${r.path} loads (${status}, h1 "${h1?.trim().slice(0, 40)}")${errors.length ? ` errors: ${errors.join(" | ")}` : ""}`);
    await context.close();
  }

  // 2. Old #/ links still land on the right page; unknown paths get the 404 page
  {
    const { context, page } = await openPage("/#/dp");
    await page.waitForTimeout(1500);
    check(new URL(page.url()).pathname === "/dp", `old link /#/dp ends at ${new URL(page.url()).pathname}`);
    await context.close();
    const nf = await openPage("/finnes-ikke");
    const h1 = await nf.page.locator("h1").first().textContent({ timeout: 15000 }).catch(() => "");
    check(nf.status === 404 && /404/.test(h1 ?? ""), `unknown path gives 404 (${nf.status}, h1 "${h1}")`);
    await nf.context.close();
  }

  // 3. Data analysis: every tab renders its charts
  {
    const { context, page, errors } = await openPage("/data-analysis");
    await page.waitForTimeout(1500);
    const tabs = page.getByRole("tab");
    const n = await tabs.count();
    for (let i = 0; i < n; i++) { await tabs.nth(i).click(); await page.waitForTimeout(700); }
    check(n > 0 && errors.length === 0, `data analysis: ${n} tabs render${errors.length ? ` errors: ${errors.join(" | ")}` : ""}`);
    await context.close();
  }

  // 4. HMI map: drawn locally (no tile servers) and still after a turbine is selected
  {
    const { context, page, errors } = await openPage("/hmi");
    const external = new Set();
    page.on("request", (q) => { const h = new URL(q.url()).hostname; if (h !== "127.0.0.1") external.add(h); });
    await page.locator(".hmi-map").first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
    await page.locator(".hmi-map path.leaflet-interactive").first().click({ force: true });
    await page.waitForTimeout(1500);
    const readout = () => page.evaluate(() => document.querySelector(".hmi-map")?.textContent?.match(/N [\d.]+°/)?.[0]);
    const a = await readout(); await page.waitForTimeout(1500); const b = await readout();
    check(a === b && external.size === 0 && errors.length === 0,
      `HMI map holds still after selecting a turbine (${a} → ${b}), outside requests: ${[...external].join(",") || "none"}`);
    await context.close();
  }

  // 5. Crane: a full automatic cycle without collisions (fake clock, 3D view scrolled away)
  {
    const { context, page, errors } = await openPage("/live-demo", { clock: true });
    await page.clock.runFor(1000);
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    let cycles = 0, collisions = 0;
    for (let s = 0; s < 90 && cycles < 1; s++) {
      await page.clock.runFor(1000);
      const st = await page.evaluate(() => ({
        cycles: Number(/SYKLUSER:?\s*(\d+)/i.exec(document.body.innerText)?.[1] ?? 0),
        col: [...document.querySelectorAll("span")].some((e) => /^COL-00[23]$/.test(e.textContent ?? "")),
      }));
      cycles = st.cycles; if (st.col) collisions++;
    }
    check(cycles >= 1 && collisions === 0 && errors.length === 0,
      `crane auto cycle completes (${cycles} cycle, ${collisions} collision readings)${errors.length ? ` errors: ${errors.join(" | ")}` : ""}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error(`\n${failures.length} smoke check(s) failed`);
  process.exit(1);
}
console.log("\nAll smoke checks passed");
