// The floor bid: what it pays at this moment, how to sell into it, and how it moves. Two things are
// drawn and never confused: the climb (where the rule has taken the price) and the bid (what a seller
// is paid, which is never more than the budget holds).
import { useState } from "react";
import type { Address } from "viem";
import { approveCall, mintTestTilesCall, sellBySendingCall, sellCall } from "../lib/calls";
import { useChainTime, useProtocol, useRead } from "../hooks";
import { decodeError } from "../lib/errors";
import { bps, duration, eth } from "../lib/format";
import { parseTolerance, parseUint, TOLERANCE_HINT } from "../lib/parse";
import { HoldingStatus, readFloorBid, readHoldings, readOverview, readOwnedTokens, readSale, readTestMint, readTokenState, withSlippage, type FloorBid as Bid, type SellRoute } from "../lib/reads";
import { href } from "../routes";
import { ReviewAgain, single, useTx, type Planned } from "../tx";
import { ActionButton, Badge, Field, PageHead, Panel, QueryView } from "../ui";
import { BID_STATE_TEXT, BidChart, bidState, useLiveNow } from "../viz/charts";
import { bidAt, bidReachesBaseAt, ENGINE, fillsCovered, payableBid, toEth } from "../viz/curves";
import { bidHistory } from "../viz/data";
import { useClock, useFlash } from "../viz/motion";
import { LiveDot, TokenTile } from "../viz/parts";

/** One or two sentences on where the bid stands, for the state it is in. */
function standing(bid: Bid, now: number): string {
  const curve = eth(bidAt(bid, now), 4);
  switch (bidState(bid, now)) {
    case "inactive":
      return "Nobody has opened a bid for this collection yet. The account that owns the NFT contract can.";
    case "hold":
      return "The guardian has paused this bid, so nothing can be sold into it. Only the protocol's owner can let it run again.";
    case "empty":
      return "The budget is empty, so there is nothing to sell into. The next royalties, fees or gift start the climb again from the bottom.";
    case "budget":
      return `The climb has reached ${curve} ETH, but the budget holds less, so the budget is the bid. New money does not make it jump: it climbs on from here.`;
    case "climbing":
      return `It doubles every six hours until it reaches its base of ${eth(bid.basePrice, 4)} ETH, in ${duration(bidReachesBaseAt(bid) - now)} if nobody sells before.`;
    case "rising":
      return `It climbs by ${bps(bid.growthBpsPerDay)} of its base a day, up to its cap of ${eth(bid.maxPrice, 4)} ETH, until somebody sells into it.`;
    case "capped":
      return "It has reached its cap and waits there until somebody sells into it.";
  }
}

/** The headline: the bid, ticking, and what it is doing. */
function BidHeadline({ bid, clock, demo }: { bid: Bid; clock: () => number; demo: boolean }) {
  const now = useLiveNow(clock, true);
  const state = bidState(bid, now);
  const payable = bid.active ? payableBid(bidAt(bid, now), bid.budget) : 0n;
  return (
    <section className={`bid-headline state-${state}`} aria-label="The bid right now">
      <div className="bid-now">
        <span className="bid-now-label">
          <LiveDot /> The bid, right now
        </span>
        <span className="bid-now-value">
          {toEth(payable).toFixed(5)} <small>{demo ? "play ETH" : "ETH"}</small>
        </span>
      </div>
      <div className="bid-now-state">
        <Badge tone={state === "rising" || state === "climbing" || state === "capped" ? "good" : state === "inactive" ? "muted" : "warn"}>{BID_STATE_TEXT[state]}</Badge>
        <p>{standing(bid, now)}</p>
      </div>
    </section>
  );
}

/** What a seller is paid at this instant, re-drawn between reads so every figure on the page agrees. */
function LivePayable({ bid, clock, digits = 5 }: { bid: Bid; clock: () => number; digits?: number }) {
  const now = useLiveNow(clock, true);
  return <>{bid.active ? toEth(payableBid(bidAt(bid, now), bid.budget)).toFixed(digits) : "0"}</>;
}

/** The budget as fuel: how many sales at the present bid it can pay for. */
function Fuel({ bid }: { bid: Bid }) {
  const covered = bid.currentBid > 0n ? fillsCovered(bid.budget, bid.currentBid) : 0;
  const cells = 8;
  return (
    <div className="fuel">
      <div className="fuel-head">
        <span className="figure-label">The budget behind it</span>
        <strong>
          {eth(bid.budget, 4)} <small>ETH</small>
        </strong>
      </div>
      <div className="fuel-cells" role="img" aria-label={`The budget pays for ${covered.toFixed(1)} sales at the present bid`}>
        {Array.from({ length: cells }, (_, i) => (
          <span key={i} className="fuel-cell">
            <i style={{ transform: `scaleX(${Math.min(1, Math.max(0, covered - i))})` }} />
          </span>
        ))}
      </div>
      <p className="muted small">
        {!bid.isFillable
          ? "Empty. Royalties, fees, auction proceeds and gifts fill it."
          : `Enough for ${covered >= cells ? `more than ${cells}` : covered.toFixed(1)} sale${covered === 1 ? "" : "s"} at the present bid. It can only be spent on buying this collection.`}
      </p>
    </div>
  );
}

/** How the bid moves, as the three rules it follows. */
function Rules({ bid }: { bid: Bid }) {
  return (
    <ol className="bid-rules">
      <li>
        <span className="rule-figure">×2 every 6 h</span>
        <p>
          up to its base of <strong>{eth(bid.basePrice, 4)} ETH</strong>. A new bid starts at almost nothing, so nobody can open one that overpays.
        </p>
      </li>
      <li>
        <span className="rule-figure">+{bps(bid.growthBpsPerDay)} a day</span>
        <p>
          from the base on, up to its cap of <strong>{eth(bid.maxPrice, 4)} ETH</strong>. Patience raises it, and nothing else does.
        </p>
      </li>
      <li>
        <span className="rule-figure">−{bps(bid.stepDownBps)} per sale</span>
        <p>and the climb goes on from there. If holders keep selling, it keeps falling, so it follows the market down.</p>
      </li>
    </ol>
  );
}

const ROUTE_TEXT: Record<SellRoute, string> = {
  send: "One transaction: your token goes in, the ETH comes back. You approve nothing.",
  approve: "This collection does not let its tokens be sent to a contract, so your wallet first asks you to approve this one token, then to sell it.",
  closed: "This collection only lets listed contracts move its tokens, and FloorGuard is not on its list yet. Its owner can add it.",
};

export function FloorBid({ collection }: { collection: Address }) {
  const { client, deployment: d, user, demo } = useProtocol();
  const { run } = useTx();
  const now = useChainTime();
  const clock = useClock();
  const query = useRead(["floorBid", collection], (c, dep) => readFloorBid(c, dep, collection));
  const overview = useRead(["overview", collection, user], (c, dep) => readOverview(c, dep, collection, user));
  const owned = useRead(["ownedTokens", collection, user], (c) => readOwnedTokens(c, collection, user!), !!user);
  const testMint = useRead(["testMint", collection, user], (c) => readTestMint(c, collection, user!), !!user && !demo);
  const [tokenText, setTokenText] = useState("");
  const [slippageText, setSlippageText] = useState("1");
  /** The last sale made here. `price` is what the vault recorded for it; the demo reads it from its own history instead. */
  const [sold, setSold] = useState<{ tokenId: bigint; price?: bigint }>();

  const tokenId = parseUint(tokenText);
  // how this token can be sold is found out before anything is offered: it decides what the wallet will ask
  const sale = useRead(["sale", collection, user, tokenId?.toString()], (c, dep) => readSale(c, dep, collection, user!, tokenId!), !!user && tokenId !== undefined);
  const slippage = parseTolerance(slippageText);
  const slippageBps = slippage?.bps;
  const past = bidHistory(demo);
  const floor = overview.data?.salesFloor.ok ? overview.data.salesFloor.price : undefined;
  // a sale (anyone's) starts a new climb: flash the stage when that happens
  const justFilled = useFlash(query.data?.lastReset, 1_600) && (!demo || past.at(-1)?.end.kind === "fill");

  const sell = () => {
    if (!client || !d || !user || tokenId === undefined || slippageBps === undefined || !query.data || !sale.data) return;
    // The quote and the minimum are fixed now, from the figure on screen, and are what the review
    // shows. A bid re-read after confirming must not move the minimum: someone selling first would
    // otherwise lower what this sale accepts.
    const quoted = query.data.currentBid;
    const minPrice = withSlippage(quoted, slippageBps);
    const { route, approved } = sale.data;
    const last = route === "send" ? sellBySendingCall(d, collection, user, tokenId, minPrice) : sellCall(d, collection, tokenId, minPrice);
    const approval: Planned[] = route === "send" || approved ? [] : [{ step: "Approve this one token", call: approveCall(collection, d.buybackEngine, tokenId) }];
    void run(
      `Sell token #${tokenId} into the floor bid`,
      async (send) => {
        const token = await readTokenState(client, collection, tokenId, d.buybackEngine);
        if (token.owner.toLowerCase() !== user.toLowerCase()) throw new Error(`You do not own token #${tokenId}.`);
        for (const { step, call } of approval) if (!token.approved) await send(step, call);
        // Re-read the bid after the approval: it drops when someone else sells.
        const { currentBid } = await readFloorBid(client, d, collection);
        if (currentBid < minPrice) throw new ReviewAgain(`The bid is now ${eth(currentBid)} ETH, below the minimum of ${eth(minPrice)} ETH you reviewed.`);
        await send("Sell", last);
        // What was paid is read from the holding the sale created.
        const holding = (await readHoldings(client, d)).holdings.find((h) => h.tokenId === tokenId && h.status === HoldingStatus.Locked && h.collection.toLowerCase() === collection.toLowerCase());
        setSold({ tokenId, price: holding?.purchasePrice });
        setTokenText("");
      },
      [
        `You sell token #${tokenId} to the protocol at the live bid, about ${eth(quoted)} ETH, paid from the collection's buyback budget. No fee is taken.`,
        `You receive at least ${eth(minPrice, 18)} ETH: that minimum (${slippageText}% under the quote) travels with the sale, and the sale fails if the bid is lower by then.`,
        ROUTE_TEXT[route],
        "The token goes to the vault and is locked there. This cannot be undone.",
      ],
      {
        plan: [...approval, { step: "Sell", call: last }],
        preview: (
          <div className="swap-preview">
            <div className="swap-side">
              <TokenTile tokenId={tokenId} size={56} />
              <span>
                Token #{tokenId.toString()}
                <small>to the vault, locked</small>
              </span>
            </div>
            <span className="swap-arrow" aria-hidden="true">
              ⇄
            </span>
            <div className="swap-side">
              <strong className="swap-amount">{eth(quoted, 5)} ETH</strong>
              <span>
                to you
                <small>from the budget, no fee</small>
              </span>
            </div>
          </div>
        ),
      },
    );
  };

  const blocked = (bid: Bid): string | false => {
    if (bid.onHold) return "The guardian has paused this bid";
    if (!bid.active) return "There is no bid for this collection yet";
    if (!bid.isFillable) return "The budget is empty, so there is nothing to sell into";
    if (tokenId === undefined) return "Choose a token";
    if (slippageBps === undefined) return TOLERANCE_HINT;
    if (sale.isError) return decodeError(sale.error).message;
    if (!sale.data) return "Checking how this token can be sold";
    if (!sale.data.owned) return `You do not own token #${tokenId}`;
    return sale.data.route === "closed" && ROUTE_TEXT.closed;
  };

  return (
    <>
      <PageHead eyebrow="Trade · floor bid" title="Sell to the floor">
        A standing bid for any token of the collection, paid from the collection's own budget. It climbs until somebody sells into it, drops a
        step, and climbs again.
      </PageHead>
      <QueryView query={query} lines={6}>
        {(bid) => {
          const minPrice = slippageBps !== undefined && bid.active ? withSlippage(bid.currentBid, slippageBps) : undefined;
          const tokens = owned.data ?? [];
          return (
            <div className="bid-page">
              <BidHeadline bid={bid} clock={clock} demo={demo} />
              <section className={justFilled ? "bid-stage just-filled" : "bid-stage"} aria-label="The climb so far">
                {bid.active ? (
                  <>
                    <BidChart bid={bid} past={past} clock={clock} floor={floor} />
                    <Rules bid={bid} />
                  </>
                ) : (
                  <div className="bid-none">
                    <p>
                      {bid.onHold
                        ? "While it is on hold nothing is bought, and the budget stays where it is."
                        : "Once a bid is open, its climb is drawn here. Opening one takes one transaction, and the money already in the budget starts working."}
                    </p>
                    {!bid.onHold && (
                      <a className="btn secondary" href={href("/pledge")}>
                        Open a bid for your collection
                      </a>
                    )}
                  </div>
                )}
              </section>

              <aside className="sell-panel">
                <Panel title="Sell a token" className="sell-form">
                  {tokens.length > 0 && (
                    <div className="token-picks" role="group" aria-label="Your tokens of this collection">
                      {tokens.map((id) => (
                        <button key={id.toString()} type="button" className={tokenId === id ? "token-pick on" : "token-pick"} aria-pressed={tokenId === id} aria-label={`Token #${id}`} onClick={() => setTokenText(id.toString())}>
                          <TokenTile tokenId={id} size={52} />
                        </button>
                      ))}
                    </div>
                  )}
                  {owned.data?.length === 0 && <p className="muted small">You hold no tokens of this collection{demo ? " any more. Reset the demo to start over" : ""}.</p>}
                  {testMint.data && testMint.data.left > 0 && (
                    <ActionButton
                      className="secondary small"
                      onClick={() => {
                        const amount = Math.min(3, testMint.data!.left, testMint.data!.perMint);
                        void run(`Mint ${amount} free test tiles`, single("Mint", mintTestTilesCall(collection, amount)), [
                          `${amount} tiles of the test collection are minted to you. They are free and worth nothing: they are here so that you can try selling into the bid.`,
                          `You can mint ${testMint.data!.left} more in total.`,
                        ]);
                      }}
                    >
                      Get free test tiles
                    </ActionButton>
                  )}
                  <div className="form-row">
                    <Field label="Token number">
                      <input className="narrow" inputMode="numeric" value={tokenText} onChange={(e) => setTokenText(e.target.value)} />
                    </Field>
                    <Field label="Accept up to % less">
                      <input className="narrow" inputMode="decimal" value={slippageText} onChange={(e) => setSlippageText(e.target.value)} aria-invalid={slippage === undefined} />
                    </Field>
                  </div>
                  {slippage?.warning && <p className="notice">{slippage.warning}</p>}
                  <dl className="sell-sum">
                    <div>
                      <dt>You receive</dt>
                      <dd>
                        <strong>
                          <LivePayable bid={bid} clock={clock} />
                        </strong>{" "}
                        ETH
                      </dd>
                    </div>
                    <div>
                      <dt>At least</dt>
                      <dd>{minPrice !== undefined ? `${eth(minPrice, 5)} ETH` : "–"}</dd>
                    </div>
                    <div>
                      <dt>Fee</dt>
                      <dd>none</dd>
                    </div>
                  </dl>
                  <ActionButton className="big sell-btn" onClick={sell} blocked={blocked(bid)}>
                    {tokenId !== undefined ? `Sell #${tokenId} for ` : "Sell for "}
                    <LivePayable bid={bid} clock={clock} digits={4} /> ETH
                  </ActionButton>
                  {sale.isError && tokenId !== undefined ? (
                    <p className="error" role="alert">
                      {decodeError(sale.error).message}
                    </p>
                  ) : sale.data?.owned === false ? (
                    <p className="error" role="alert">
                      You do not own token #{tokenId?.toString()}.
                    </p>
                  ) : (
                    <p className={sale.data?.route === "closed" ? "notice" : "muted small"}>
                      {ROUTE_TEXT[sale.data?.route ?? "send"]} The token goes to the vault and is locked there; the sale cannot be undone.
                    </p>
                  )}
                  {sold && (
                    <div className="callout good sold-note" role="status">
                      <p>
                        Sold. Token #{sold.tokenId.toString()} went to the vault{sold.price !== undefined ? ` for ${eth(sold.price, 5)} ETH` : ""}. The bid dropped {bps(bid.stepDownBps)} and climbs again.
                      </p>
                      <a className="btn secondary small" href={href("/vault/holdings")}>
                        See it in the vault
                      </a>
                    </div>
                  )}
                </Panel>
                <Fuel bid={bid} />
              </aside>
              {bid.active && now > 0 && (
                <details className="fine-print bid-fine">
                  <summary>The fine print</summary>
                  <p>
                    The climb follows its rule; the bid is what a seller is paid. While the budget holds less than the climb has reached, the budget is the bid, and new money sends the climb on from what
                    the budget held, never from higher. A sale made at such a thin budget pulls the base down by three steps at most, so one cheap sale cannot collapse it.
                  </p>
                  <p>
                    The base, the daily climb, the cap and the drop are set by the account that owns the NFT contract, within limits written into the engine: at most {bps(ENGINE.MAX_GROWTH_BPS_PER_DAY)} of the base a day, at most{" "}
                    {bps(ENGINE.MAX_STEP_DOWN_BPS)} per sale. A higher base is climbed to; it never applies at once. The guardian can only lower or pause a bid.
                  </p>
                </details>
              )}
            </div>
          );
        }}
      </QueryView>
    </>
  );
}
