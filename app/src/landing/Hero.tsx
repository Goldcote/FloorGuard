// The first screen: the promise, and a real number to test it with. Below it the demo runs as a scene
// (src/viz/HeroScene.tsx) that reads the simulation in this tab. The two are never mixed: the card is
// real past sales, the scene is play money, and each says so.
import { useRef, useState } from "react";
import { LIVE_ON, ONLY_TEST_NETWORKS } from "../chains";
import { useMode } from "../demo/mode";
import { demoReads } from "../demo/sim";
import { eth } from "../lib/format";
import { countText, ethText, findCollection, percentText, pledgeOver, slugOf } from "../lib/royalties";
import { href } from "../routes";
import { Skeleton } from "../ui";
import { CollectionSearch, periodText, ShareSlider, useRoyalties } from "../viz/floorCheck";
import { HeroScene } from "../viz/HeroScene";
import { useDemoTick } from "../viz/motion";
import { openDemo } from "./go";

/** Shown first, and next to the search box: collections of different sizes that earned steady royalties. */
const FIRST = "good-vibes-club";
const QUICK = ["quirkies", "koda", "normies", "blokyz"];

/** A collection's real royalties, as the number of its cheapest NFTs they would have bought. */
function CheckCard() {
  const data = useRoyalties();
  const [key, setKey] = useState(FIRST);
  const [share, setShare] = useState(50);
  const collection = data && findCollection(data.collections, key);
  if (!data || !collection) {
    return (
      <div className="hero-check">
        <Skeleton lines={6} />
      </div>
    );
  }
  const sum = pledgeOver(collection, share / 100, data.to);
  return (
    <section className="hero-check" aria-label="What a collection's royalties would have bought">
      <p className="eyebrow">Real sales, {periodText(data)}</p>
      <CollectionSearch data={data} onPick={(picked) => setKey(slugOf(picked.name))} placeholder="Find your collection" />
      <div className="check-quick" role="group" aria-label="Examples">
        {[FIRST, ...QUICK].map((slug) => {
          const quick = findCollection(data.collections, slug);
          return (
            quick && (
              <button key={slug} type="button" className={quick.address === collection.address ? "on" : undefined} aria-pressed={quick.address === collection.address} onClick={() => setKey(slug)}>
                {quick.name}
              </button>
            )
          );
        })}
      </div>
      <div className="check-result" aria-live="polite">
        <strong>{countText(sum.nfts)}</strong>
        <span>
          floor NFTs of <b>{collection.name}</b>
          {sum.ofSupply !== undefined && sum.ofSupply > 0 && <small>{percentText(sum.ofSupply)} of the supply, in 90 days</small>}
        </span>
      </div>
      <p className="check-line">
        Its creators were paid <b>{ethText(sum.royalties)} ETH</b> in royalties. {share === 100 ? "All of it" : `${share}% of it`} is {ethText(sum.pledged)} ETH, spent week by week at that week's floor.
      </p>
      <ShareSlider share={share} onChange={setShare} label="Pledged to the floor" />
      <a className="check-more" href={href(`/check?c=${slugOf(collection.name)}`)}>
        Every week, and how this is counted
      </a>
    </section>
  );
}

export function Hero() {
  return (
    <section className="lp-hero">
      <div className="lp-hero-copy">
        <p className="eyebrow">Floor Pledge · open source · unaudited prototype</p>
        <h1>
          Royalties that <span className="accent-text">buy the floor.</span>
        </h1>
        <p className="lede">
          Make a Floor Pledge your collection's royalty address. The share you pledge buys its cheapest NFTs and locks them away, and the rest is sent to you. It works with sales on any marketplace
          that pays royalties.
        </p>
        <div className="hero-actions">
          <a className="btn big" href={href("/check")}>
            Check your collection
          </a>
          <button type="button" className="btn secondary big" onClick={openDemo("/app")}>
            Try the demo
          </button>
        </div>
        <p className="muted small hero-fine">
          No token to buy and no new marketplace to move to.{" "}
          {LIVE_ON ? `The contracts run on ${LIVE_ON}${ONLY_TEST_NETWORKS ? ", with test money" : ""}. The demo runs on play money, in your browser.` : "The contracts are not live yet: the demo runs on play money, in your browser."}
        </p>
      </div>
      <CheckCard />
    </section>
  );
}

/** The simulation in this tab as a scene: the vault's holdings on the floor line, and the bid climbing towards it. */
export function DemoScene() {
  useDemoTick();
  const bidTag = useRef<HTMLDivElement>(null);
  const floorTag = useRef<HTMLDivElement>(null);
  const lastText = useRef(0);
  const [passed, setPassed] = useState(false);
  // Until the scene has drawn once, nobody knows where its two labels belong.
  const [drawn, setDrawn] = useState(false);
  const placed = drawn ? undefined : ({ visibility: "hidden" } as const);
  const overview = demoReads.overview();
  const live = useMode() === "live";
  return (
    <section className="lp-demo" aria-labelledby="demo-title">
      <HeroScene
        onReadout={({ bid, floor, x, y, horizon, capped, limited }) => {
          const tag = bidTag.current;
          if (tag) tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
          if (floorTag.current) floorTag.current.style.transform = `translateY(${horizon.toFixed(1)}px)`;
          const now = performance.now();
          if (now - lastText.current < 250) return;
          lastText.current = now;
          setDrawn(true);
          if (tag) tag.querySelector("b")!.textContent = bid.toFixed(4);
          if (tag) tag.querySelector("span")!.textContent = limited ? "ETH, all the budget holds" : capped ? "ETH, at its cap" : "ETH, climbing";
          if (floorTag.current) floorTag.current.querySelector("b")!.textContent = floor.toFixed(3);
          setPassed((was) => (was === bid >= floor ? was : bid >= floor));
        }}
      />
      <div className="hero-tag bid" ref={bidTag} style={placed} aria-hidden="true">
        <i>demo bid</i>
        <b>–</b> <span>ETH, climbing</span>
      </div>
      <div className="hero-tag floor" ref={floorTag} style={placed} aria-hidden="true">
        <i>
          demo floor<span className="hero-tag-more">: last sales</span>
        </i>
        <b>–</b> <span>ETH</span>
      </div>
      <header className="lp-demo-head">
        <p className="eyebrow" id="demo-title">
          The demo, running in this tab
        </p>
        <p className="muted small">
          {live && <strong>You are in Live mode, but this picture is the simulation, not the chain. </strong>}
          {passed ? (
            <>
              The demo's bid has passed its floor. You hold a few tokens there:{" "}
              <a href={href("/trade/floor-bid")} onClick={openDemo("/trade/floor-bid")}>
                sell one into it
              </a>
              .
            </>
          ) : (
            "Play money, and time runs 600 times faster than real."
          )}
        </p>
      </header>
      <dl className="hero-figures">
        <div>
          <dt>Demo budget</dt>
          <dd>{eth(overview.floorBid.budget, 3)} ETH</dd>
        </div>
        <div>
          <dt>Demo bid</dt>
          <dd>{eth(overview.floorBid.currentBid, 4)} ETH</dd>
        </div>
        <div>
          <dt>In the demo's vault</dt>
          <dd>{overview.collectionHoldingsInVault} NFTs</dd>
        </div>
      </dl>
      <p className="sr-only">
        Picture: the floor price as a glowing line with the vault's {overview.collectionHoldingsInVault} demo holdings resting on it, and the demo's bid, {eth(overview.floorBid.currentBid, 4)} ETH, climbing
        towards it.
      </p>
    </section>
  );
}
