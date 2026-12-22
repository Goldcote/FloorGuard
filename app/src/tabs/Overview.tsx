// The overview as a living dashboard: the flywheel drawn with this collection's real numbers, the
// figures that matter, what to do next, and a stream of what actually happened. Nothing on this page
// moves unless the protocol (or, in demo mode, the simulation) changed.
import { useEffect, useMemo, useRef } from "react";
import type { Address } from "viem";
import { useChainTime, useProtocol, useRead } from "../hooks";
import { claimProjectShareCall, flushPointsCall } from "../lib/calls";
import type { Deployment } from "../generated/addresses";
import { bps, eth, points } from "../lib/format";
import { HoldingStatus, isPresent, readActivity, readHoldings, readOverview, readPledges, type ActivityItem, type Floor, type Overview as OverviewData } from "../lib/reads";
import { href } from "../routes";
import { useTx, single } from "../tx";
import { ActionButton, Addr, Badge, Empty, PageHead, Panel, QueryView, Time } from "../ui";
import { BID_STATE_TEXT, bidState } from "../viz/charts";
import { auctionEndsAt, toEth } from "../viz/curves";
import { Flywheel, type FlyData, type FlyFlow, type FlyHandle, type FlySource, type FlyTile } from "../viz/Flywheel";
import { Num, useWidth } from "../viz/motion";
import { LiveDot } from "../viz/parts";
import { firstBlock } from "../deployments";

const f4 = (n: number) => n.toFixed(4);

/** Which optional parts this deployment has. The core has floor bids, pledges and the vault, and nothing else. */
type Parts = { marketplace: boolean; games: boolean; pots: boolean; points: boolean; raffle: boolean };
const partsOf = (d: Deployment | undefined): Parts => ({
  marketplace: !!d && isPresent(d.marketplace),
  games: !!d && isPresent(d.games),
  pots: !!d && [d.lottery, d.ticketRaffle, d.predictionMarket, d.ipLicenseManager].some(isPresent),
  points: !!d && isPresent(d.points),
  raffle: !!d && isPresent(d.vaultRaffle),
});

function Figure({ label, children, hint, tone }: { label: string; children: React.ReactNode; hint?: React.ReactNode; tone?: "accent" | "warn" }) {
  return (
    <div className={tone ? `figure tone-${tone}` : "figure"}>
      <div className="figure-label">{label}</div>
      <div className="figure-value">{children}</div>
      {hint && <div className="figure-hint">{hint}</div>}
    </div>
  );
}

function FloorFigure({ label, floor, now, usedBy }: { label: string; floor: Floor; now: number; usedBy: string }) {
  if (!floor.ok) {
    return (
      <Figure label={label} hint={`${floor.reason} ${usedBy}`}>
        <Badge tone="muted">No price</Badge>
      </Figure>
    );
  }
  return (
    <Figure
      label={label}
      hint={
        <>
          Updated <Time at={floor.updatedAt} now={now} />. {usedBy}
        </>
      }
    >
      <Num value={toEth(floor.price)} format={f4} /> <small>ETH</small>
    </Figure>
  );
}

/** Which flow of the diagram an activity item travelled along. */
function flowOf(item: ActivityItem | undefined): FlyFlow {
  if (!item) return "more";
  if (item.module === "Pledge") return "royalty";
  if (item.module === "Marketplace") return "trade";
  if (item.module === "Games") return "games";
  if (item.module === "Floor bid" && /auction/i.test(item.text)) return "proceeds";
  return "more";
}

const MODULE_TONE: Record<string, string> = { Pledge: "pledge", Marketplace: "trade", "Floor bid": "bid", Games: "games", Lottery: "pots", "Ticket raffle": "pots", Predictions: "pots" };

/** How it works, line by line, for the parts this deployment has. */
function howItWorks(has: Parts): [title: string, text: string][] {
  return [
    ["Royalties in", "A project makes a pledge its royalty address. Whatever marketplace a token is sold on, the pledged share of the royalty becomes the collection's buyback budget, and the rest goes to the project."],
    ["A bid that finds the lowest price", "The budget pays for one standing bid. It starts at almost nothing, doubles every six hours up to its base and climbs slowly from there until a holder sells into it, then drops a step and climbs again. It is never more than the budget holds, and nobody can make it jump."],
    [
      "A vault that holds",
      `From 90 days a bought token is in a daily draw no one can predict. Once picked, it unlocks only if the month's median floor is up to 30% above what was paid (less as it ages), within a weekly cap. Then it is auctioned, announced a day ahead, and the proceeds return to the budget.${has.raffle ? " One purchase in five can go to players instead: after 30 days it is raffled to points holders." : ""}`,
    ],
    ...(has.marketplace ? ([["Offers, not listings", "FloorGuard's own marketplace takes offers on one token or on a whole collection, and holders accept. Its 2% fee fills the same budget, after any share set for the project."]] as [string, string][]) : []),
    ...(has.games || has.pots
      ? ([["Games feed the same budget", "Dice and slots give half of their 2% edge (the bankroll keeps the other half), the lottery and ticket raffles 5% of the pot, prediction markets 3% of winnings, and artwork licences their price."]] as [string, string][])
      : []),
    ...(has.points ? ([["Points", "Each fee is credited once as points, split between the two sides of a trade. Activated points are a user's weight in vault raffles. They are not transferable, and they can be bought by trading with oneself."]] as [string, string][]) : []),
    ["What it is not", "There is no token today and no promise of a price or a profit. Each budget only ever buys its own collection, it buys as much as its income pays for and no more, and the software is unaudited."],
  ];
}
const COUNT = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight"];

function Machine({ collection, o, now, has }: { collection: Address; o: OverviewData; now: number; has: Parts }) {
  const { demo } = useProtocol();
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, 900);
  const fly = useRef<FlyHandle>(null);
  const sources = useMemo(
    (): FlySource[] => ["royalties", ...(has.marketplace ? (["trading"] as const) : []), ...(has.games ? (["games"] as const) : []), ...(has.pots ? (["more"] as const) : [])],
    [has.marketplace, has.games, has.pots],
  );
  const vault = useRead(["vault"], readHoldings);
  const activity = useRead(["activity", collection], (client, dep) => readActivity(client, dep, collection, firstBlock(dep)));
  const bid = o.floorBid;

  const held = (vault.data?.holdings ?? []).filter((h) => h.collection.toLowerCase() === collection.toLowerCase() && h.status !== HoldingStatus.Released && h.status !== HoldingStatus.None);
  const tiles: FlyTile[] = held
    .map((h) => ({ key: h.id.toString(), state: h.status === HoldingStatus.Auction ? ("auction" as const) : h.status === HoldingStatus.Unlocked ? ("unlocked" as const) : ("locked" as const) }))
    .reverse();
  const onAuction = held.find((h) => h.auction);
  const halfLife = vault.data?.auctionHalfLife ?? 86_400;
  const data: FlyData = {
    budget: toEth(bid.budget),
    bid: toEth(bid.currentBid),
    curve: toEth(bid.curvePrice),
    bidBase: toEth(bid.basePrice),
    bidCap: toEth(bid.maxPrice),
    tiles,
    auction: onAuction?.auction
      ? {
          price: toEth(onAuction.auction.currentPrice),
          reserve: toEth(onAuction.auction.endPrice),
          progress: Math.min(1, Math.max(0, now - onAuction.auction.startTime) / Math.max(1, auctionEndsAt(onAuction.auction, halfLife) - onAuction.auction.startTime)),
        }
      : undefined,
  };

  // A particle travels when, and only when, the budget or the vault actually changed.
  const last = useRef<{ budget: bigint; held: number }>();
  const newest = activity.data?.[0];
  useEffect(() => {
    const before = last.current;
    last.current = { budget: bid.budget, held: held.length };
    if (!before) return;
    const delta = bid.budget - before.budget;
    if (delta > 0n) fly.current?.emit(flowOf(newest), "eth", `+${eth(delta, 4)}`);
    if (delta < 0n) {
      fly.current?.emit("pay", "eth", `${eth(-delta, 4)} ETH`);
      window.setTimeout(() => fly.current?.emit("deposit", "nft"), 260);
    }
    // `newest` is read at the moment of the change; it is not itself a reason to emit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bid.budget, held.length]);

  return (
    <div className="ov-machine" ref={box}>
      <Flywheel
        ref={fly}
        layout={width < 720 ? "tall" : "strip"}
        sources={sources}
        raffle={has.raffle}
        data={data}
        label={`The flywheel for this collection: a budget of ${eth(bid.budget, 4)} ETH, a bid of ${eth(bid.currentBid, 4)} ETH, ${tiles.length} token${tiles.length === 1 ? "" : "s"} in the vault${onAuction ? ", one of them on auction" : ""}.`}
      />
      <p className="ov-machine-note small muted">
        <LiveDot /> This collection's {demo ? "numbers in the demo" : "real numbers"}. A dot travels only when something happened: royalties or a fee reaching the budget, a sale into the bid,
        auction proceeds coming back.
      </p>
    </div>
  );
}

export function Overview({ collection }: { collection: Address }) {
  const { user, deployment: d } = useProtocol();
  const now = useChainTime();
  const { run } = useTx();
  const has = partsOf(d);
  const lines = howItWorks(has);
  const query = useRead(["overview", collection, user], (client, dep) => readOverview(client, dep, collection, user));
  const pledges = useRead(["pledges", collection, user], (client, dep) => readPledges(client, dep, collection, user));
  const activity = useRead(["activity", collection], (client, dep) => readActivity(client, dep, collection, firstBlock(dep)));

  return (
    <>
      <PageHead
        eyebrow="Overview"
        title="The flywheel, right now"
        aside={
          <>
            <span className="muted small">Collection</span> <Addr address={collection} />
            {has.marketplace && query.data && (query.data.marketplaceSupported ? <Badge tone="good">Supported</Badge> : <Badge tone="warn">Not supported</Badge>)}
          </>
        }
      >
        {has.marketplace && query.data && !query.data.marketplaceSupported
          ? "Pledges and the floor bid work for this collection. It can also be traded here, but until the owner adds it, the marketplace's fees on it go to the unallocated pool and earn no points."
          : `Pledged royalties${has.marketplace || has.games || has.pots ? " and fees" : ""} become a budget that can only buy this collection's cheapest tokens.`}
      </PageHead>

      <QueryView query={query} lines={6}>
        {(o) => {
          const bid = o.floorBid;
          const state = bidState(bid, now);
          const limited = state === "budget" || state === "empty";
          const share = o.userPoints !== undefined && o.totalPoints !== undefined && o.totalPoints > 0n ? Number((o.userPoints * 1_000_000n) / o.totalPoints) / 10_000 : undefined;
          return (
            <>
              <Machine collection={collection} o={o} now={now} has={has} />

              <Panel title="What you can do">
                <div className={`next-actions n${3 + Number(has.marketplace) + Number(has.games)}`}>
                  <a className="next-action primary" href={href("/trade/floor-bid")}>
                    <span className="next-kicker">Floor bid · {BID_STATE_TEXT[state].toLowerCase()}</span>
                    <strong>Sell into the bid</strong>
                    <span className="next-figure">
                      <Num value={toEth(bid.currentBid)} format={f4} /> <small>ETH, no fee</small>
                    </span>
                  </a>
                  <a className="next-action" href={href("/pledge")}>
                    <span className="next-kicker">Pledge · {pledges.data ? (pledges.data.count === 0 ? "none yet" : `${pledges.data.count} so far`) : "royalties"}</span>
                    <strong>Pledge royalties to the floor</strong>
                    <span className="muted small">For the project, or for anyone who wants to send something its way.</span>
                  </a>
                  <a className="next-action" href={href("/vault/holdings")}>
                    <span className="next-kicker">Vault · {o.collectionHoldingsInVault} held</span>
                    <strong>See the locks and auctions</strong>
                    <span className="muted small">A daily draw from 90 days and a floor that must be up, then a falling price to catch.</span>
                  </a>
                  {has.marketplace && (
                    <a className="next-action" href={href("/trade/marketplace")}>
                      <span className="next-kicker">Marketplace · 2% fee</span>
                      <strong>Make or accept an offer</strong>
                      <span className="muted small">Offers on one token or on any token of the collection.</span>
                    </a>
                  )}
                  {has.games && (
                    <a className="next-action" href={href("/play/dice")}>
                      <span className="next-kicker">Play · negative expected return</span>
                      <strong>Dice, slots, lottery</strong>
                      <span className="muted small">The fee on each game funds this collection's budget.</span>
                    </a>
                  )}
                </div>
              </Panel>

              <Panel title="Key figures">
                <div className="figures">
                  <Figure label="Buyback budget" tone="accent" hint="Can only ever be spent on this collection">
                    <Num value={toEth(bid.budget)} format={f4} /> <small>ETH</small>
                  </Figure>
                  <Figure
                    label="From pledges so far"
                    hint={
                      !pledges.data || pledges.data.count === 0
                        ? "Nobody has pledged to this floor yet"
                        : `Given to the floor by ${pledges.data.count === 1 ? "one pledge" : `${pledges.data.count} pledges`}${pledges.data.pledges.some((p) => p.receivesRoyalty) ? ", the collection's royalties among them" : ""}`
                    }
                  >
                    <Num value={toEth((pledges.data?.pledges ?? []).reduce((sum, p) => sum + p.totalToFloor, 0n))} format={f4} /> <small>ETH</small>
                  </Figure>
                  <Figure
                    label="Floor bid"
                    tone={limited ? "warn" : undefined}
                    hint={
                      state === "hold"
                        ? "Paused by the guardian: nothing can be sold into it"
                        : state === "inactive"
                          ? "The account that owns the NFT contract can open one"
                          : state === "empty"
                            ? "Out of money: nothing can be sold into it until some comes in"
                            : state === "budget"
                              ? `All the budget holds. The climb has reached ${eth(bid.curvePrice, 4)} ETH.`
                              : state === "climbing"
                                ? `Doubling every six hours, up to its base of ${eth(bid.basePrice, 4)} ETH`
                                : state === "capped"
                                  ? "At its cap, waiting for somebody to sell"
                                  : `Climbing ${bps(bid.growthBpsPerDay)} of its base a day, up to ${eth(bid.maxPrice, 4)} ETH`
                    }
                  >
                    {bid.active ? (
                      <>
                        <Num value={toEth(bid.currentBid)} format={f4} /> <small>ETH</small>
                      </>
                    ) : (
                      <Badge tone="muted">{BID_STATE_TEXT[state]}</Badge>
                    )}
                  </Figure>
                  <FloorFigure label="Sales oracle floor" floor={o.salesFloor} now={now} usedBy="Used by the vault." />
                  {o.pushFloor && <FloorFigure label="Push oracle floor" floor={o.pushFloor} now={now} usedBy="Used by prediction markets." />}
                  <Figure label="Vault holdings" hint={`Of this collection, still in the vault. ${o.holdingCount.toString()} deposits registered across all collections.`}>
                    <Num value={o.collectionHoldingsInVault} format={(n) => Math.round(n).toString()} />
                    {o.holdingsTruncated ? "+" : ""}
                  </Figure>
                  {(has.marketplace || has.games || has.pots) && (
                    <Figure
                      label="Project share of fees"
                      hint={
                        o.projectShare.bps > 0 ? (
                          <>
                            Paid to <Addr address={o.projectShare.recipient} />. The rest is budget.
                          </>
                        ) : (
                          "All of the protocol's fees on this collection are budget."
                        )
                      }
                    >
                      {o.projectShare.bps > 0 ? bps(o.projectShare.bps) : <Badge tone="muted">None</Badge>}
                    </Figure>
                  )}
                  {o.totalPoints !== undefined && (
                    <Figure label="Total active points" hint={o.pointsFrozen ? "A raffle draw is in flight: pending points cannot be activated until it ends" : "Across all users; fees earn pending points, activated points count"}>
                      <Num value={toEth(o.totalPoints)} format={(n) => n.toFixed(2)} />
                    </Figure>
                  )}
                </div>
              </Panel>

              {(has.points || !!o.userProjectShareOwed) && (
              <Panel title="Your position">
                {!user ? (
                  <Empty title="Connect a wallet to see your points and anything owed to you." />
                ) : (
                  <div className="figures">
                    {has.points && (
                    <Figure
                      label="Your points"
                      hint={
                        <>
                          Active: your weight in vault raffles{share !== undefined && `, ${share}% of all active points`}.
                          {o.userPendingPoints ? (
                            <span className="pending">
                              {points(o.userPendingPoints)} pending. Pending points do not count until activated.
                              <ActionButton
                                className="small"
                                onClick={() =>
                                  d &&
                                  void run("Activate pending points", single("Activate points", flushPointsCall(d, user)), [
                                    `Moves your ${points(o.userPendingPoints!)} pending points into your active balance, so they count in vault raffles.`,
                                    "No ETH is sent; you pay only the transaction fee.",
                                  ])
                                }
                                blocked={o.pointsFrozen && "A raffle draw is in flight; try again when it has ended"}
                              >
                                Activate
                              </ActionButton>
                            </span>
                          ) : (
                            " Nothing pending."
                          )}
                        </>
                      }
                    >
                      <Num value={toEth(o.userPoints ?? 0n)} format={(n) => n.toFixed(2)} />
                    </Figure>
                    )}
                    <Figure
                      label="Project share owed to you"
                      hint={
                        o.userProjectShareOwed ? (
                          <span className="pending">
                            Accrued to your address as a project's fee recipient.
                            <ActionButton
                              className="small"
                              onClick={() => d && void run("Claim project share", single("Claim", claimProjectShareCall(d)), [`You receive ${eth(o.userProjectShareOwed!)} ETH from the Treasury.`])}
                            >
                              Claim
                            </ActionButton>
                          </span>
                        ) : (
                          "Only a project's fee recipient accrues a share."
                        )
                      }
                    >
                      {eth(o.userProjectShareOwed ?? 0n)} <small>ETH</small>
                    </Figure>
                  </div>
                )}
              </Panel>
              )}
            </>
          );
        }}
      </QueryView>

      <Panel title="What happened" aside={<span className="muted small">From the protocol's events for this collection, newest first</span>}>
        <QueryView query={activity}>
          {(items) =>
            items.length === 0 ? (
              <Empty icon="stream" title="Nothing has happened yet for this collection.">
                Events appear here as royalties arrive and people sell into the bid.
              </Empty>
            ) : (
              <ol className="stream">
                {items.map((item) => (
                  <li key={item.key} className={`stream-item tone-${MODULE_TONE[item.module] ?? "other"}`}>
                    <i className="stream-dot" aria-hidden="true" />
                    <a className="stream-module" href={href(item.route)}>
                      {item.module}
                    </a>
                    <span className="stream-text">
                      {item.text}
                      {item.actor && (
                        <>
                          {" "}
                          by <Addr address={item.actor} />
                        </>
                      )}
                    </span>
                    <span className="stream-time muted small">{item.time !== undefined ? <Time at={item.time} now={now} /> : `block ${item.blockNumber}`}</span>
                  </li>
                ))}
              </ol>
            )
          }
        </QueryView>
      </Panel>

      <Panel title={`How it works, in ${COUNT[lines.length] ?? lines.length} lines`}>
        <ol className="how-lines">
          {lines.map(([title, text]) => (
            <li key={title}>
              <strong>{title}</strong>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      </Panel>
    </>
  );
}
