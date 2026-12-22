#!/usr/bin/env node
// Builds the app for one public address and puts everything around it that a hosted site needs:
//
//   npm run site -- https://goldcote.github.io/FloorGuard/ --demo   the demo alone, for GitHub Pages
//   npm run site -- https://app.example.org/                        a live build, for a host of its own
//
// dist/ then holds the app; /royalties/ for the royalty report and /c/<collection>/ for every collection
// of the floor check, each with a picture, so that a shared link shows its numbers; and, for a live
// build, the `_headers` file with the security headers (Cloudflare Pages and Netlify read it). It ends with the publish checklist, and exits 1 if
// anything in it fails. The pictures are taken with Chrome (CHROME_PATH if it is somewhere unusual).
// Nothing is uploaded.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { base, baseSepolia, mainnet, sepolia } from "viem/chains";
import { liveChains, publicChains } from "../src/chains.ts";
import { deployments } from "../src/generated/addresses.ts";
import type { RoyaltyData } from "../src/lib/royalties.ts";
import { CARD_SIZE, cardOf, collectionPicture, frontPicture, headersFile, pictureShell, reportPage, reportPicture, sharePage, withPreview, withSlash } from "./share.ts";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(appDir, "dist");
const args = process.argv.slice(2);
const demo = args.includes("--demo");
const address = args.find((a) => !a.startsWith("--"));

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!address || !/^https:\/\/[^/]+/.test(address)) fail("Say where the site will be: npm run site -- https://<host>/<path>/ [--demo]");
const publicUrl = withSlash(address);
const { hostname } = new URL(publicUrl);
if (!demo && /(^|\.)(github\.io|ipfs\.io|dweb\.link|vercel\.app|netlify\.app|pages\.dev)$/.test(hostname)) {
  console.warn(`Note: ${hostname} is a shared or temporary host. A live build belongs on a domain of its own.`);
}
if (process.env.VITE_ENABLE_LOCAL) fail("VITE_ENABLE_LOCAL is set: that build carries the local test account and must not be published.");

const run = (command: string, params: string[], env: NodeJS.ProcessEnv = process.env) => {
  const done = spawnSync(command, params, { cwd: appDir, stdio: "inherit", env });
  if (done.status !== 0) fail(`${command} ${params.join(" ")} failed`);
};

run("npm", ["run", "build"], { ...process.env, VITE_PUBLIC_URL: publicUrl, VITE_DEMO_ONLY: demo ? "1" : "" });

// ------------------------------------------------------------------ pages

const data = JSON.parse(readFileSync(join(appDir, "src", "generated", "royalties.json"), "utf8")) as RoyaltyData;
const cards = data.collections.map((collection) => cardOf(collection, data));
const slugs = new Set(cards.map((c) => c.slug));
if (slugs.size !== cards.length || slugs.has("")) fail("Two collections share one link name.");

writeFileSync(join(dist, "index.html"), withPreview(readFileSync(join(dist, "index.html"), "utf8"), publicUrl));
mkdirSync(join(dist, "royalties"), { recursive: true });
writeFileSync(join(dist, "royalties", "index.html"), reportPage(data, publicUrl));
for (const card of cards) {
  mkdirSync(join(dist, "c", card.slug), { recursive: true });
  writeFileSync(join(dist, "c", card.slug, "index.html"), sharePage(card, publicUrl));
}
writeFileSync(join(dist, ".nojekyll"), "");

const RPC: Record<number, string | undefined> = {
  [mainnet.id]: process.env.VITE_MAINNET_RPC_URL,
  [sepolia.id]: process.env.VITE_SEPOLIA_RPC_URL,
  [base.id]: process.env.VITE_BASE_RPC_URL,
  [baseSepolia.id]: process.env.VITE_BASE_SEPOLIA_RPC_URL,
};
if (!demo) writeFileSync(join(dist, "_headers"), headersFile(publicChains.map((chain) => new URL(RPC[chain.id] || chain.rpcUrls.default.http[0]).origin)));

// ------------------------------------------------------------------ pictures

const CHROMES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

type Message = { id?: number; error?: unknown; result?: Record<string, unknown> };

/** One headless Chrome with a profile of its own, driven over its DevTools socket. */
async function takePictures(pictures: { html: string; file: string }[]): Promise<void> {
  const chrome = CHROMES.find((path) => path && existsSync(path));
  if (!chrome) fail("Chrome was not found: set CHROME_PATH. Without pictures a shared link shows an empty box.");
  const profile = mkdtempSync(join(tmpdir(), "floorguard-site-"));
  const process_: ChildProcess = spawn(chrome, ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--hide-scrollbars", "--mute-audio", "about:blank"], { stdio: "ignore" });
  try {
    const portFile = join(profile, "DevToolsActivePort");
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    for (let i = 0; i < 150 && !(existsSync(portFile) && statSync(portFile).size > 0); i++) await wait(100);
    const port = readFileSync(portFile, "utf8").split("\n")[0];
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json()) as { webSocketDebuggerUrl: string };
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((open, failed) => {
      socket.onopen = open;
      socket.onerror = failed;
    });
    let id = 0;
    const waiting = new Map<number, { done: (result: Record<string, unknown>) => void; failed: (error: Error) => void }>();
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      const call = message.id === undefined ? undefined : waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id!);
      if (message.error) call.failed(new Error(JSON.stringify(message.error)));
      else call.done(message.result ?? {});
    };
    const send = (method: string, params: object = {}) =>
      new Promise<Record<string, unknown>>((done, failed) => {
        waiting.set(++id, { done, failed });
        socket.send(JSON.stringify({ id, method, params }));
      });

    const font = readFileSync(join(appDir, "node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2")).toString("base64");
    await send("Emulation.setDeviceMetricsOverride", { ...CARD_SIZE, deviceScaleFactor: 1, mobile: false });
    const { frameTree } = (await send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
    await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html: pictureShell(`data:font/woff2;base64,${font}`) });
    for (const { html, file } of pictures) {
      const drawn = await send("Runtime.evaluate", {
        expression: `(async () => { document.body.innerHTML = ${JSON.stringify(html)}; await document.fonts.load('700 72px Grotesk'); await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return document.fonts.check('700 72px Grotesk'); })()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if ((drawn.result as { value?: boolean }).value !== true) fail("The display font did not load.");
      const { data: png } = (await send("Page.captureScreenshot", { format: "png" })) as { data: string };
      writeFileSync(file, Buffer.from(png, "base64"));
    }
    socket.close();
  } finally {
    process_.kill("SIGKILL");
    await new Promise((done) => setTimeout(done, 300));
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

await takePictures([
  { html: frontPicture(), file: join(dist, "card.png") },
  { html: reportPicture(data), file: join(dist, "royalties", "card.png") },
  ...cards.map((card) => ({ html: collectionPicture(card), file: join(dist, "c", card.slug, "card.png") })),
]);

// ------------------------------------------------------------------ the publish checklist

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]));
const all = files(dist);
const texts = all.filter((file) => /\.(html|js|css|json|svg|txt)$/.test(file) || file.endsWith("_headers"));
const problems: string[] = [];
for (const [pattern, why] of [
  [/127\.0\.0\.1|localhost:8545/, "names a local node"],
  [/local test account/i, "carries the local test account"],
] as const) {
  for (const file of texts) if (pattern.test(readFileSync(file, "utf8"))) problems.push(`${relative(dist, file)} ${why}`);
}
const index = readFileSync(join(dist, "index.html"), "utf8");
if (/<script(?![^>]*\bsrc=)[^>]*>|<style|\son\w+=/i.test(index)) problems.push("index.html has an inline script or style, which the security headers would block");
if (!demo && liveChains.length === 0) problems.push("no public network has contracts on record (deployments/<chainId>.json, npm run sync), so Live mode would show nothing: build it with --demo");
for (const chain of demo ? [] : liveChains) if (!deployments[chain.id]?.deployBlock) problems.push(`deployments/${chain.id}.json does not say in which block it was deployed`);
if (spawnSync("npm", ["run", "sync", "--", "--check"], { cwd: appDir, stdio: "ignore" }).status !== 0) problems.push("src/generated is out of date: npm run sync");

const size = (all.reduce((sum, file) => sum + statSync(file).size, 0) / 1e6).toFixed(1);
console.log(`\n${demo ? "Demo" : "Live"} build for ${publicUrl}: ${all.length} files, ${size} MB, ${cards.length} collection pages with pictures.`);
if (problems.length > 0) fail(`Do not publish this build:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
console.log(demo ? "The checklist passes. Publish dist/ as it is." : "The checklist passes. Publish dist/ on its own domain and check the headers there.");
