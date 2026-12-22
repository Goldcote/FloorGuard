// The texts, pages and pictures a hosted build needs around the app itself. Pure: `site.ts` writes them.
import { countText, ethText, pledgeOver, slugOf, type RoyaltyCollection, type RoyaltyData } from "../src/lib/royalties.ts";

export const TITLE = "FloorGuard: royalties that buy the floor";
export const DESCRIPTION =
  "Make a Floor Pledge your NFT collection's royalty address: the share you pledge buys the collection's cheapest NFTs and locks them away, on any marketplace that pays royalties. Open source, unaudited, not live yet.";
/** What X, Telegram, Discord and the like show wide. */
export const CARD_SIZE = { width: 1200, height: 630 };
/** The share of royalties shown on a card, as on the floor check when it opens. */
export const CARD_SHARE = 0.5;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** For text and attribute values. Collection names come from NFT contracts, so nothing in them is trusted. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

const day = (seconds: number, year: boolean) => new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: year ? "numeric" : undefined, timeZone: "UTC" });
export const period = (data: Pick<RoyaltyData, "from" | "to">): string => `${day(data.from, false)} to ${day(data.to, true)}`;

export type Card = { slug: string; name: string; royalties: string; nfts: string; period: string; weeks: number[]; title: string; description: string };

export function cardOf(collection: RoyaltyCollection, data: Pick<RoyaltyData, "from" | "to">): Card {
  const sum = pledgeOver(collection, CARD_SHARE, data.to);
  const [royalties, nfts] = [ethText(sum.royalties), countText(sum.nfts)];
  const one = nfts === "1";
  return {
    slug: slugOf(collection.name),
    name: collection.name,
    royalties,
    nfts,
    period: period(data),
    weeks: collection.royalties,
    title: `${collection.name}: what would its royalties buy?`,
    description: `Its creators were paid ${royalties} ETH in 90 days. Half of that was worth ${nfts} floor NFT${one ? "" : "s"}. See every week, and try your own collection.`,
  };
}

/** The tags a link preview is made from. Every address in them has to be complete. */
export function previewTags(page: { title: string; description: string; url: string; image: string; imageAlt: string }): string {
  const property = (name: string, content: string) => `<meta property="${name}" content="${escapeHtml(content)}" />`;
  const named = (name: string, content: string) => `<meta name="${name}" content="${escapeHtml(content)}" />`;
  return [
    property("og:type", "website"),
    property("og:site_name", "FloorGuard"),
    property("og:title", page.title),
    property("og:description", page.description),
    property("og:url", page.url),
    property("og:image", page.image),
    property("og:image:width", String(CARD_SIZE.width)),
    property("og:image:height", String(CARD_SIZE.height)),
    property("og:image:alt", page.imageAlt),
    named("twitter:card", "summary_large_image"),
    named("twitter:title", page.title),
    named("twitter:description", page.description),
    named("twitter:image", page.image),
    named("twitter:image:alt", page.imageAlt),
  ].join("\n    ");
}

/** With one slash at the end, so that paths can be added to it. */
export const withSlash = (url: string): string => `${url.replace(/\/+$/, "")}/`;

/**
 * A page of its own for one collection. What it is for is its tags: whoever opens it is sent on to the
 * floor check, without a script, so a strict Content-Security-Policy needs no exception for it.
 */
export function sharePage(card: Card, publicUrl: string): string {
  const url = `${withSlash(publicUrl)}c/${card.slug}/`;
  const app = `../../#/check?c=${card.slug}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(card.title)}</title>
    <meta name="description" content="${escapeHtml(card.description)}" />
    ${previewTags({ title: card.title, description: card.description, url, image: `${url}card.png`, imageAlt: `${card.name}: ${card.royalties} ETH of creator royalties in 90 days. Half of it was worth ${card.nfts} floor NFTs.` })}
    <meta http-equiv="refresh" content="0; url=${app}" />
    <link rel="stylesheet" href="../../boot.css" />
  </head>
  <body>
    <p><a href="${app}">${escapeHtml(card.title)}</a></p>
  </body>
</html>
`;
}

/** Adds the front page's tags to the built `index.html`. */
export function withPreview(html: string, publicUrl: string): string {
  const root = withSlash(publicUrl);
  if (!html.includes("</head>")) throw new Error("index.html has no </head>");
  const tags = previewTags({ title: TITLE, description: DESCRIPTION, url: root, image: `${root}card.png`, imageAlt: "FloorGuard. Royalties that buy the floor." });
  return html.replace("</head>", `  ${tags}\n  </head>`);
}

/**
 * The headers a live build has to be served with, in the `_headers` format of Cloudflare Pages and
 * Netlify. `connect` are the only other origins the page may talk to: its RPC endpoints.
 */
export function headersFile(connect: readonly string[]): string {
  const csp = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    ["connect-src 'self'", ...new Set(connect)].join(" "),
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return `/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin-allow-popups
`;
}

// ------------------------------------------------------------------ pictures

const LOGO = `<svg width="52" height="52" viewBox="0 0 32 32"><path d="M16 2.5 27 6.5v8.2c0 6.6-4.3 11.9-11 14.8C9.3 26.6 5 21.3 5 14.7V6.5L16 2.5Z" fill="none" stroke="#eaf0f7" stroke-width="2" stroke-linejoin="round"/><path d="M2 19.5h28" stroke="#3df2c6" stroke-width="2.4" stroke-linecap="round"/><path d="M11 19.5 16 11l5 8.5" fill="none" stroke="#3df2c6" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;

/** The page every picture is taken of. `font` is the display font as a data address. */
export const pictureShell = (font: string): string => `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Grotesk"; src: url("${font}") format("woff2"); font-weight: 300 700; }
* { box-sizing: border-box; margin: 0; }
html, body { width: ${CARD_SIZE.width}px; height: ${CARD_SIZE.height}px; overflow: hidden; background: #05070b; color: #eaf0f7; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
body { position: relative; padding: 52px 64px 0; background: radial-gradient(900px 420px at 12% 108%, rgba(61, 242, 198, 0.17), transparent 70%), #05070b; }
.brand { display: flex; align-items: center; gap: 14px; font: 700 34px "Grotesk"; letter-spacing: -0.01em; }
.brand b { color: #3df2c6; }
.brand .what { margin-left: auto; font: 600 19px "Grotesk"; letter-spacing: 0.14em; text-transform: uppercase; color: #93a0b2; }
h1 { font: 700 72px/1.02 "Grotesk"; letter-spacing: -0.03em; margin-top: 46px; max-width: 1072px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
h1.long { font-size: 54px; line-height: 1.36; }
.paid { margin-top: 12px; font-size: 32px; color: #b9c4d3; }
.paid strong { color: #eaf0f7; font-weight: 650; }
.row { display: flex; align-items: flex-end; justify-content: space-between; margin-top: 44px; height: 210px; }
.answer { display: flex; align-items: center; gap: 28px; }
.count { font: 700 176px/0.82 "Grotesk"; letter-spacing: -0.05em; color: #3df2c6; text-shadow: 0 0 44px rgba(61, 242, 198, 0.42); }
.count.long { font-size: 128px; }
.count.words { font-size: 84px; }
.answer p { font: 600 38px/1.16 "Grotesk"; letter-spacing: -0.01em; }
.answer small { display: block; margin-top: 8px; font: 400 25px/1.3 system-ui, -apple-system, sans-serif; letter-spacing: 0; color: #b9c4d3; }
.weeks { width: 388px; }
.weeks svg { display: block; }
.weeks p { margin-top: 12px; font-size: 19px; color: #93a0b2; text-align: right; }
.line { position: absolute; left: 0; right: 0; bottom: 78px; height: 3px; background: linear-gradient(90deg, #3df2c6, #3df2c6 62%, rgba(61, 242, 198, 0.12)); box-shadow: 0 0 22px rgba(61, 242, 198, 0.55); }
.foot { position: absolute; left: 64px; right: 64px; bottom: 26px; display: flex; justify-content: space-between; font-size: 21px; color: #93a0b2; }
.foot strong { color: #eaf0f7; font-weight: 600; }
.front h1 { font-size: 104px; white-space: normal; overflow: visible; margin-top: 52px; line-height: 0.98; }
.front h1 span { color: #3df2c6; text-shadow: 0 0 44px rgba(61, 242, 198, 0.42); }
.front .lede { margin-top: 34px; max-width: 560px; font-size: 28px; line-height: 1.34; color: #b9c4d3; }
.front svg.climb { position: absolute; right: 0; bottom: 79px; }
</style></head><body></body></html>`;

/** Thirteen weeks of royalties, each bar split into the pledged half and the rest. */
function weekBars(weeks: readonly number[]): string {
  const [width, height, gap] = [388, 138, 8];
  const bar = (width - gap * (weeks.length - 1)) / weeks.length;
  const most = Math.max(...weeks, Number.MIN_VALUE);
  const bars = weeks.map((value, i) => {
    const x = (i * (bar + gap)).toFixed(1);
    const full = Math.max(value > 0 ? 6 : 2, (value / most) * height);
    const pledged = full * CARD_SHARE;
    return `<rect x="${x}" y="${(height - full).toFixed(1)}" width="${bar.toFixed(1)}" height="${Math.max(0, full - pledged - 2).toFixed(1)}" rx="4" fill="#33435a"/><rect x="${x}" y="${(height - pledged).toFixed(1)}" width="${bar.toFixed(1)}" height="${pledged.toFixed(1)}" rx="${pledged > 8 ? 4 : 1}" fill="#3df2c6"/>`;
  });
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bars.join("")}</svg>`;
}

export function collectionPicture(card: Card): string {
  const size = card.nfts.length > 6 ? "count words" : card.nfts.length > 3 ? "count long" : "count";
  return `<div class="brand">${LOGO}<span>Floor<b>Guard</b></span><span class="what">Floor check</span></div>
<h1${card.name.length > 26 ? ' class="long"' : ""}>${escapeHtml(card.name)}</h1>
<p class="paid">paid its creators <strong>${escapeHtml(card.royalties)} ETH</strong> in royalties in 90 days</p>
<div class="row"><div class="answer"><span class="${size}">${escapeHtml(card.nfts)}</span><p>floor NFT${card.nfts === "1" ? "" : "s"}<small>is what half of that was<br>worth at each week's floor</small></p></div>
<div class="weeks">${weekBars(card.weeks)}<p>Royalties each week, half pledged</p></div></div>
<div class="line"></div>
<div class="foot"><strong>What would your royalties buy?</strong><span>${escapeHtml(card.period)} · not connected with ${escapeHtml(card.name.length > 24 ? "the project" : card.name)}</span></div>`;
}

/** The front page's picture: the promise, and the bid that climbs from the floor line, drops and climbs. */
export function frontPicture(): string {
  const [w, h, rounds] = [560, 300, 4];
  let path = `M0 ${h}`;
  for (let i = 0; i < rounds; i++) {
    const [x0, x1] = [(i * w) / rounds, ((i + 1) * w) / rounds];
    const top = 86 + (i % 2) * 26;
    for (let s = 1; s <= 14; s++) path += ` L${(x0 + ((x1 - x0) * s) / 14).toFixed(1)} ${(h - (h - top) * (i === 0 ? (2 ** (s / 2.4) - 1) / (2 ** (14 / 2.4) - 1) : 0.62 + (0.38 * s) / 14)).toFixed(1)}`;
    if (i < rounds - 1) path += ` L${x1.toFixed(1)} ${(h - (h - (86 + ((i + 1) % 2) * 26)) * 0.62).toFixed(1)}`;
  }
  const dots = Array.from({ length: rounds - 1 }, (_, i) => `<circle cx="${(((i + 1) * w) / rounds).toFixed(1)}" cy="${86 + (i % 2) * 26}" r="8" fill="#05070b" stroke="#f7c651" stroke-width="4"/>`).join("");
  return `<div class="front"><div class="brand">${LOGO}<span>Floor<b>Guard</b></span><span class="what">Floor Pledge</span></div>
<h1>Royalties that<br><span>buy the floor.</span></h1>
<p class="lede">Your collection's royalties buy its cheapest NFTs and lock them away, on any marketplace that pays them.</p>
<svg class="climb" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3df2c6" stop-opacity="0.3"/><stop offset="1" stop-color="#3df2c6" stop-opacity="0"/></linearGradient></defs><path d="${path} L${w} ${h} Z" fill="url(#g)"/><path d="${path}" fill="none" stroke="#3df2c6" stroke-width="4" stroke-linejoin="round"/>${dots}</svg>
<div class="line"></div>
<div class="foot"><strong>Open source. Not live yet: it waits for an independent audit.</strong><span>github.com/Goldcote/FloorGuard</span></div></div>`;
}
