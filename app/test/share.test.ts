// The pages and pictures around a hosted build (scripts/share.ts).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardOf, collectionPicture, escapeHtml, headersFile, previewTags, reportPage, reportPicture, sharePage, withPreview, withSlash } from "../scripts/share.ts";
import { checkLink, reportLink } from "../src/lib/links";
import { findCollection, type RoyaltyCollection, type RoyaltyData } from "../src/lib/royalties";

const data = JSON.parse(readFileSync(new URL("../src/generated/royalties.json", import.meta.url), "utf8")) as RoyaltyData;
const SITE = "https://example.org/floor/";
const hostile: RoyaltyCollection = {
  ...data.collections[0],
  name: `"><script>alert(1)</script><img src=x onerror='y'>&`,
};

describe("link previews", () => {
  it("gives every collection a page of its own under its own name", () => {
    const slugs = data.collections.map((c) => cardOf(c, data).slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("says on the card what the floor check says", () => {
    const koda = cardOf(findCollection(data.collections, "koda")!, data);
    expect(koda.royalties).toBe("17.97");
    expect(koda.nfts).toBe("20"); // half of the 39 that all of it was worth
    expect(koda.title).toBe("Koda: what would its royalties buy?");
    expect(koda.description).toContain("17.97 ETH in 90 days. Half of that was worth 20 floor NFTs.");
  });

  it("lands where the app's own link points, and sends a visitor on without a script", () => {
    const page = sharePage(cardOf(findCollection(data.collections, "koda")!, data), SITE);
    const link = checkLink("koda", SITE);
    expect(link).toBe("https://example.org/floor/c/koda/");
    expect(page).toContain(`<meta property="og:url" content="${link}" />`);
    expect(page).toContain(`<meta property="og:image" content="${link}card.png" />`);
    expect(page).toContain(`<meta http-equiv="refresh" content="0; url=../../#/check?c=koda" />`);
    expect(page).not.toMatch(/<script/i);
  });

  it("does the same for the royalty report", () => {
    const page = reportPage(data, SITE);
    const link = reportLink(SITE);
    expect(link).toBe("https://example.org/floor/royalties/");
    expect(page).toContain(`<meta property="og:url" content="${link}" />`);
    expect(page).toContain(`<meta property="og:image" content="${link}card.png" />`);
    expect(page).toContain('<meta http-equiv="refresh" content="0; url=../#/royalties" />');
    expect(page).toContain('href="../boot.css"');
    expect(page).toMatch(/Of 121 collections, 78 were paid on more than 80% of their sales and 36 on 20% or fewer\./);
    expect(page).not.toMatch(/<script/i);
  });

  it("lets nothing in a collection's name become markup", () => {
    const card = cardOf(hostile, data);
    const large = { ...data, collections: [{ ...hostile, volume: 1e6 }, ...data.collections] };
    for (const text of [sharePage(card, SITE), collectionPicture(card), reportPicture(large)]) {
      expect(text).not.toMatch(/<script|<img/i);
      expect(text).toContain("&lt;script&gt;");
    }
    expect(escapeHtml(`<a href="x">'&`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
  });

  it("adds complete addresses to the front page, once", () => {
    const html = withPreview(readFileSync(new URL("../index.html", import.meta.url), "utf8"), "https://example.org/floor");
    expect(html.match(/og:image"/g)).toHaveLength(1);
    expect(html).toContain('content="https://example.org/floor/card.png"');
    expect(html.indexOf("og:title")).toBeLessThan(html.indexOf("</head>"));
    expect(() => withPreview("<html></html>", SITE)).toThrow();
    expect(withSlash("https://a.b///")).toBe("https://a.b/");
    for (const [, value] of previewTags({ title: "t", description: "d", url: SITE, image: `${SITE}card.png`, imageAlt: "a" }).matchAll(/(?:image|url)" content="([^"]+)"/g)) expect(value).toMatch(/^https:\/\//);
  });
});

describe("security headers", () => {
  it("allow the page's own files and the named endpoints, and nothing else", () => {
    const file = headersFile(["https://rpc.one", "https://rpc.two", "https://rpc.one"]);
    expect(file).toContain("connect-src 'self' https://rpc.one https://rpc.two;");
    expect(file).toContain("default-src 'none'");
    expect(file).toContain("frame-ancestors 'none'");
    expect(file).not.toMatch(/unsafe|\*;/);
    expect(file.startsWith("/*\n")).toBe(true);
    expect(headersFile([])).toContain("connect-src 'self';");
  });
});
