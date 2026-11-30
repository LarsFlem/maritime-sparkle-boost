// Runs after `vite build`. GitHub Pages serves static files only, so each route
// gets its own HTML file (dist/pms.html is served at /pms) carrying that page's
// title, description, canonical URL, share tags and a short text fallback that
// crawlers and no-JS clients can read. Also writes 404.html and sitemap.xml.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const meta = JSON.parse(readFileSync(join(root, "src/routeMeta.json"), "utf8"));
const template = readFileSync(join(dist, "index.html"), "utf8");

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const urlOf = (r) => meta.site + (r.path === "/" ? "/" : r.path);

const replaceOnce = (html, pattern, value, label) => {
  if (!pattern.test(html)) throw new Error(`prerender: ${label} not found in dist/index.html`);
  return html.replace(pattern, value);
};

// Plain-HTML fallback inside #root. React replaces it on mount; until then it is
// a readable page for crawlers, link previews and anyone without JavaScript.
const fallback = (route) => {
  const nav = meta.routes
    .map((r) => `<li><a href="${r.path}">${esc(r.no.h1)}</a></li>`)
    .join("");
  return `<div id="root"><main style="max-width:44rem;margin:0 auto;padding:6rem 1.5rem;font-family:system-ui,sans-serif;line-height:1.6">` +
    `<h1>${esc(route.no.h1)}</h1><p>${esc(route.no.description)}</p>` +
    `<nav aria-label="Sider"><ul>${nav}</ul></nav>` +
    `<p>Maritime Automation · Jørpeland, Rogaland · <a href="mailto:Lars@Maritime-Automation.no">Lars@Maritime-Automation.no</a> · <a href="tel:+4791798722">+47 917 98 722</a></p>` +
    `</main></div>`;
};

const render = (route) => {
  const { title, description } = route.no;
  const shareTitle = route.no.ogTitle ?? title;
  let html = template;
  html = replaceOnce(html, /<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`, "<title>");
  html = replaceOnce(html, /(<meta name="description" content=")[^"]*(")/, `$1${esc(description)}$2`, "description");
  html = replaceOnce(html, /(<link rel="canonical" href=")[^"]*(")/, `$1${urlOf(route)}$2`, "canonical");
  html = replaceOnce(html, /(<meta property="og:url" content=")[^"]*(")/, `$1${urlOf(route)}$2`, "og:url");
  html = replaceOnce(html, /(<meta property="og:title" content=")[^"]*(")/, `$1${esc(shareTitle)}$2`, "og:title");
  html = replaceOnce(html, /(<meta property="og:description" content=")[^"]*(")/, `$1${esc(description)}$2`, "og:description");
  html = replaceOnce(html, /(<meta name="twitter:title" content=")[^"]*(")/, `$1${esc(shareTitle)}$2`, "twitter:title");
  html = replaceOnce(html, /(<meta name="twitter:description" content=")[^"]*(")/, `$1${esc(description)}$2`, "twitter:description");
  html = replaceOnce(html, /<div id="root"><\/div>/, fallback(route), "#root");
  return html;
};

for (const route of meta.routes) {
  writeFileSync(join(dist, route.file), render(route));
}

// Unknown paths: GitHub Pages answers 404 with this file; the app shows its 404 page.
const home = meta.routes.find((r) => r.path === "/");
const notFoundRoute = {
  ...home,
  no: { ...home.no, h1: "Fant ikke siden", description: "Siden finnes ikke. Her er sidene på nettstedet:" },
};
let notFound = render(notFoundRoute)
  .replace(/<title>[\s\S]*?<\/title>/, "<title>Fant ikke siden | Maritime Automation</title>")
  .replace(/<link rel="canonical"[^>]*>\s*/, "")
  .replace("</head>", '  <meta name="robots" content="noindex" />\n  </head>');
writeFileSync(join(dist, "404.html"), notFound);

const today = new Date().toISOString().slice(0, 10);
const sitemap =
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  meta.routes
    .map((r) => `  <url><loc>${urlOf(r)}</loc><lastmod>${today}</lastmod><priority>${r.priority}</priority></url>`)
    .join("\n") +
  `\n</urlset>\n`;
writeFileSync(join(dist, "sitemap.xml"), sitemap);

console.log(`prerender: ${meta.routes.length} pages, 404.html and sitemap.xml written`);
