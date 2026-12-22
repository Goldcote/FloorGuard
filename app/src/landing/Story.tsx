// The flywheel as a story: chapters scroll on one side, the machine they move stays on the other. It
// runs its own explainer model (src/viz/flywheelModel.ts): the contracts' rules with example amounts,
// changed only by the visitor.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Flywheel, type FlyData, type FlyFlow, type FlyHandle, type FlyNode } from "../viz/Flywheel";
import { advance, catchAuction, drawHolding, initialModel, modelAuctionPrice, modelBid, modelCurve, modelLock, raffle, royaltySale, RULES, sellIntoBid, setDay, setFloor, skipToUnlock, startAuction, trade, unlock, wager, type FlowEvent, type Model } from "../viz/flywheelModel";
import { useInView, useReducedMotion, useWidth } from "../viz/motion";
import { DrawDial, PriceLockGauge, Shackle } from "../viz/parts";
import { openDemo } from "./go";

type Chapter = { id: string; kicker: string; title: string; body: ReactNode; focus: FlyNode[]; flows: FlyFlow[] };

const CHAPTERS: Chapter[] = [
  {
    id: "money",
    kicker: "01 · Money in",
    title: "A sale anywhere leaves something for the floor.",
    body: (
      <>
        When an NFT is sold on a marketplace that pays royalties, the pledged share lands here: in this example half of a 5% royalty. The full version adds sources of its own: a 2% fee on its
        marketplace, half of the 2% edge on dice and slots, 5% of lottery and raffle pots.
      </>
    ),
    focus: ["royalties", "trading", "games", "more", "budget"],
    flows: ["royalty", "trade", "games", "more"],
  },
  {
    id: "budget",
    kicker: "02 · One budget per collection",
    title: "Nothing is pooled.",
    body: (
      <>
        Each collection's money fills that collection's own budget, and one collection can never spend another's. Only the buyback engine can pay out of it, and only for that collection's NFTs. The
        bid is never more than this budget holds.
      </>
    ),
    focus: ["budget", "bid"],
    flows: ["fuel"],
  },
  {
    id: "bid",
    kicker: "03 · The climbing bid",
    title: "A bid that climbs until someone sells.",
    body: (
      <>
        It doubles every six hours up to its base, then climbs slowly towards a cap the project set. When a holder accepts it, it drops a step and climbs again. That way it finds the lowest price a
        holder will take, without asking anyone what the floor is. Money arriving never makes it jump, and neither can the owner: only time raises it.
      </>
    ),
    focus: ["budget", "bid", "holder", "vault"],
    flows: ["fuel", "pay", "deposit"],
  },
  {
    id: "lock",
    kicker: "04 · The vault",
    title: "A lock no one can time.",
    body: (
      <>
        From 90 days a bought token is in a daily draw no one can predict, its chance rising with age. Once picked, it unlocks
        only if the month's median floor is up to 30% above what the vault paid, less as it ages, and a weekly cap limits how
        many leave. A fixed date would let traders see supply coming. Move time and the floor and run the draw.
      </>
    ),
    focus: ["vault"],
    flows: [],
  },
  {
    id: "out",
    kicker: "05 · Release",
    title: "Out by a falling price, in public.",
    body: (
      <>
        An unlocked token goes to an auction that is announced a day ahead. It opens at 16 times its reserve and halves every day until someone catches it; the reserve is the higher of the floor and
        the multiple it unlocked at. The full version can also raffle it among holders of points, which are earned by paying fees and so can be bought by trading with oneself.
      </>
    ),
    focus: ["vault", "auction", "raffle", "budget"],
    flows: ["toAuction", "proceeds", "toRaffle"],
  },
  {
    id: "again",
    kicker: "06 · Round again",
    title: "Proceeds are budget again.",
    body: (
      <>
        What the auction brings in returns to the same collection's budget. Selling one token pays for about one more, so auctions do not grow the vault; new royalties do. That is the whole machine.
        It promises no price: the bid pays only what the budget holds, up to the project's cap.
      </>
    ),
    focus: ["auction", "budget", "bid"],
    flows: ["proceeds", "fuel"],
  },
];

const f3 = (n: number) => n.toFixed(3);

export function Story() {
  const reduced = useReducedMotion();
  const [model, setModel] = useState<Model>(initialModel);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState<string>();
  const fly = useRef<FlyHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const width = useWidth(stage, 600);
  const chapters = useRef<(HTMLElement | null)[]>([]);
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef, "0px");

  // Which chapter is in the middle of the screen.
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) setActive(Number((entry.target as HTMLElement).dataset.index));
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    chapters.current.forEach((node) => node && observer.observe(node));
    return () => observer.disconnect();
  }, []);

  const emit = (events: FlowEvent[]) =>
    events.forEach((event, i) =>
      window.setTimeout(() => {
        if (event.flow === "royalty" || event.flow === "trade" || event.flow === "games") fly.current?.emit(event.flow, "eth", `+${f3(event.amount)}`);
        else if (event.flow === "pay") fly.current?.emit("pay", "eth", `${f3(event.amount)} ETH`);
        else if (event.flow === "proceeds") fly.current?.emit("proceeds", "eth", `+${f3(event.amount)}`);
        else if (event.flow === "restart") setNote("The new money did not make the bid jump: it climbs on from what the budget held.");
        else fly.current?.emit(event.flow, "nft");
      }, i * 260),
    );
  const act = (step: (m: Model) => { model: Model; events: FlowEvent[]; refused?: string }) => {
    const result = step(model);
    setModel(result.model);
    setNote(result.refused);
    emit(result.events);
  };

  const bid = modelBid(model);
  const curve = modelCurve(model);
  const bidLine =
    model.budget < RULES.minPrice
      ? "The budget is empty, so there is nothing to sell into."
      : model.budget < curve
        ? `The climb has reached ${f3(curve)} ETH, but the budget holds ${f3(model.budget)}, so that is the bid.`
        : curve >= RULES.maxBid
          ? `The bid is at its cap of ${f3(curve)} ETH.`
          : curve < model.bidBase - 1e-9
            ? `The bid is ${f3(bid)} ETH and doubles every six hours, up to its base of ${f3(model.bidBase)}.`
            : `The bid is ${f3(bid)} ETH and climbs by a tenth of its base a day, up to ${RULES.maxBid}.`;
  const holding = model.holdings.find((h) => h.status === "locked" || h.status === "unlocked" || h.status === "auction") ?? model.holdings[model.holdings.length - 1];
  const lock = holding ? modelLock(model, holding) : undefined;
  const onAuction = model.holdings.find((h) => h.status === "auction");
  const auctionPrice = onAuction?.auction ? modelAuctionPrice(onAuction.auction, model.day) : undefined;

  // While the release chapter is on screen, a running auction's days pass by themselves so the
  // price can be seen falling. Reduced motion: the visitor steps the days instead.
  const auctionRunning = !!onAuction && active === 4 && inView && !reduced && auctionPrice! > onAuction!.auction!.reserve + 1e-9;
  useEffect(() => {
    if (!auctionRunning) return;
    const id = setInterval(() => setModel((m) => advance(m, 0.05)), 120);
    return () => clearInterval(id);
  }, [auctionRunning]);

  const data: FlyData = {
    budget: model.budget,
    bid,
    curve,
    bidBase: model.bidBase,
    bidCap: RULES.maxBid,
    tiles: model.holdings.filter((h) => h.status === "locked" || h.status === "unlocked" || h.status === "auction").map((h) => ({ key: String(h.id), state: h.status as "locked" | "unlocked" | "auction" })),
    auction: onAuction?.auction ? { price: auctionPrice!, reserve: onAuction.auction.reserve, progress: Math.min(1, Math.max(0, model.day - onAuction.auction.startDay) / 4) } : undefined,
  };

  const chapter = CHAPTERS[active];
  const DAY = 86_400;
  const controls: ReactNode[] = [
    // 01 money
    <>
      <div className="story-actions">
        <button type="button" className="btn" onClick={() => act((m) => royaltySale(m, 1))}>
          A 1 ETH sale elsewhere
        </button>
        <button type="button" className="btn secondary" onClick={() => act((m) => trade(m, 1))}>
          A 1 ETH sale here
        </button>
        <button type="button" className="btn secondary" onClick={() => act((m) => wager(m, 0.5))}>
          Wager 0.5 ETH
        </button>
      </div>
      <p className="story-read">
        In so far: <b>{f3(model.income.royalties)}</b> from royalties, <b>{f3(model.income.trading)}</b> from trading, <b>{f3(model.income.games)}</b> from games.
      </p>
    </>,
    // 02 budget
    <>
      <p className="story-read">
        This collection's budget: <b>{f3(model.budget)} ETH</b>. {bidLine}
      </p>
      <div className="story-actions">
        <button type="button" className="btn secondary" onClick={() => act((m) => royaltySale(m, 25))}>
          A busy week: 25 ETH of sales
        </button>
      </div>
    </>,
    // 03 bid
    <>
      <p className="story-read">
        Day {model.day.toFixed(2).replace(/\.?0+$/, "")}. {bidLine}
      </p>
      <div className="story-actions">
        <button type="button" className="btn secondary" onClick={() => setModel((m) => advance(m, RULES.doublingDays))}>
          Wait six hours
        </button>
        <button type="button" className="btn secondary" onClick={() => setModel((m) => advance(m, 1))}>
          Wait a day
        </button>
        <button type="button" className="btn" onClick={() => act(sellIntoBid)}>
          Sell into the bid
        </button>
      </div>
    </>,
    // 04 locks
    holding && lock && holding.status === "locked" ? (
      <>
        <div className="story-locks">
          <DrawDial
            age={(model.day - holding.boughtDay) * DAY}
            chanceBps={Math.round(lock.chance * 10_000)}
            eligibleIn={lock.daysLeft * DAY}
            picked={lock.picked}
            size={84}
          >
            {!lock.eligible ? `Joins in ${Math.ceil(lock.daysLeft)} days.` : lock.picked ? "Picked today." : lock.drawnToday ? "Not picked today." : "Today's draw has not run."}
          </DrawDial>
          <PriceLockGauge
            purchasePrice={BigInt(Math.round(holding.price * 1e6)) * 10n ** 12n}
            floor={BigInt(Math.round(model.floor * 1e6)) * 10n ** 12n}
            requiredBps={Math.round(lock.multiple * 10_000)}
            title={`Floor ${(lock.multiple * 100).toFixed(1)}%`}
          />
        </div>
        <label className="field">
          <span>Days since the vault bought it: {Math.round(model.day - holding.boughtDay)}</span>
          <input type="range" min={0} max={400} value={Math.min(400, Math.round(model.day - holding.boughtDay))} onChange={(e) => setModel((m) => setDay(m, holding.boughtDay + Number(e.target.value)))} />
        </label>
        <label className="field">
          <span>
            Floor price: {f3(model.floor)} ETH (bought at {f3(holding.price)})
          </span>
          <input type="range" min={0.5} max={2} step={0.01} value={model.floor} onChange={(e) => setModel((m) => setFloor(m, Number(e.target.value)))} />
        </label>
        <div className="story-actions">
          <button type="button" className="btn secondary" onClick={() => act((m) => drawHolding(m, holding.id, Math.random()))} disabled={!lock.eligible || lock.drawnToday}>
            Run today's draw ({(lock.chance * 100).toFixed(2)}%)
          </button>
          <button type="button" className="btn secondary" onClick={() => setModel((m) => advance(m, 1))}>
            Wait a day
          </button>
          <button type="button" className="btn" onClick={() => act((m) => unlock(m, holding.id))} disabled={!lock.picked || !lock.price}>
            <Shackle open={lock.picked && lock.price} size={18} /> Unlock
          </button>
          <span className="muted small">Anyone can call it on a day the draw picked it and the floor is high enough. Example only: the contracts use a 30-day median and a weekly cap.</span>
        </div>
      </>
    ) : holding && holding.status !== "locked" && model.holdings.some((h) => h.status !== "locked") ? (
      <p className="story-read">
        Holding #{holding.id} is {holding.status === "unlocked" ? "unlocked. Scroll on to release it." : holding.status === "auction" ? "on auction." : "gone."}{" "}
        <button type="button" className="link-btn" onClick={() => act(sellIntoBid)}>
          Sell another into the bid
        </button>
      </p>
    ) : (
      <div className="story-actions">
        <button type="button" className="btn" onClick={() => act(sellIntoBid)}>
          First, sell one into the bid
        </button>
      </div>
    ),
    // 05 out
    !holding || holding.status === "sold" || holding.status === "raffled" ? (
      <>
        {holding?.status === "sold" && (
          <p className="story-read">
            Caught at <b>{f3(holding.soldFor ?? 0)} ETH</b>. The proceeds went back to the budget.
          </p>
        )}
        {holding?.status === "raffled" && <p className="story-read">Raffled to a points holder. No ETH moved.</p>}
        <div className="story-actions">
          <button type="button" className="btn secondary" onClick={() => act(sellIntoBid)}>
            Sell another into the bid
          </button>
        </div>
      </>
    ) : holding.status === "locked" ? (
      <>
        <p className="story-read">Holding #{holding.id} is still locked.</p>
        <div className="story-actions">
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              const result = skipToUnlock(model, holding.id, Math.random);
              setModel(result.model);
              setNote(result.refused);
            }}
          >
            Skip ahead: draw daily until it is picked, then unlock
          </button>
        </div>
      </>
    ) : holding.status === "unlocked" ? (
      <div className="story-actions">
        <button type="button" className="btn" onClick={() => act((m) => startAuction(m, holding.id))}>
          Announce the auction
        </button>
        <button type="button" className="btn secondary" onClick={() => act((m) => raffle(m, holding.id))}>
          Raffle it instead
        </button>
      </div>
    ) : (
      <>
        <p className="story-read">
          {model.day < holding.auction!.startDay ? (
            <>
              Announced. It opens within a day at <b>{f3(auctionPrice ?? 0)} ETH</b>, 16 times its reserve.
            </>
          ) : (
            <>
              Day {(model.day - holding.auction!.startDay).toFixed(1)} of the auction: <b>{f3(auctionPrice ?? 0)} ETH</b>, falling to a reserve of {f3(holding.auction!.reserve)}.
            </>
          )}
        </p>
        <div className="story-actions">
          <button type="button" className="btn" onClick={() => act((m) => catchAuction(m, holding.id))} disabled={model.day < holding.auction!.startDay}>
            Catch it at {f3(auctionPrice ?? 0)} ETH
          </button>
          <button type="button" className="btn secondary" onClick={() => setModel((m) => advance(m, 1))}>
            Next day
          </button>
        </div>
      </>
    ),
    // 06 again
    <>
      <p className="story-read">
        Budget now: <b>{f3(model.budget)} ETH</b>. Bid: <b>{bid.toFixed(4)} ETH</b>.
      </p>
      <div className="story-actions">
        <button type="button" className="btn" onClick={openDemo("/app")}>
          Try it in the demo
        </button>
        <button
          type="button"
          className="btn secondary"
          onClick={() => {
            setModel(initialModel());
            setNote(undefined);
          }}
        >
          Reset this model
        </button>
      </div>
    </>,
  ];

  const press = (node: FlyNode) => {
    if (node === "royalties") act((m) => royaltySale(m, 1));
    else if (node === "trading") act((m) => trade(m, 1));
    else if (node === "games") act((m) => wager(m, 0.5));
    else if (node === "holder") act(sellIntoBid);
  };

  return (
    <section className="lp-story" ref={sectionRef} aria-labelledby="story-title">
      <header className="lp-section-head">
        <p className="eyebrow">How it works</p>
        <h2 id="story-title">Royalties become a bid. The bid fills a vault. The vault pays back.</h2>
        <p className="lede">Scroll through it, and poke it: every button and slider moves the machine beside it.</p>
      </header>
      <div className="story-grid">
        <div className="story-stage" ref={stage}>
          <div className="story-machine">
            <Flywheel
              ref={fly}
              layout={width < 520 ? "tall" : "wide"}
              data={data}
              focus={chapter.focus}
              focusFlows={chapter.flows}
              onNode={press}
              actions={{ royalties: "A 1 ETH sale elsewhere: send the pledged half of its 5% royalty to the budget", trading: "A 1 ETH sale here: send the 2% fee to the budget", games: "Wager 0.5 ETH: send half of the 2% edge to the budget", holder: "Sell a token into the bid" }}
              label="The flywheel: pledged royalties and fees fill a collection's budget, the budget pays for a bid that climbs until a holder sells into it, the token locks in the vault, and it leaves by auction, with the proceeds going back to the budget, or by raffle."
            />
            <p className="story-legend small">
              <span>
                <i className="dot eth" /> ETH
              </span>
              <span>
                <i className="dot nft" /> a token
              </span>
              <span className="muted">An explainer: the contracts' rules with example amounts (base 0.9 ETH, cap 1.5, −15% after a sale). Not the demo, not a chain.</span>
            </p>
            <p className="story-note small" role="status" aria-live="polite">
              {note}
            </p>
          </div>
        </div>
        <ol className="story-chapters">
          {CHAPTERS.map((c, i) => (
            <li
              key={c.id}
              data-index={i}
              ref={(node) => {
                chapters.current[i] = node;
              }}
              className={i === active ? "story-chapter on" : "story-chapter"}
            >
              <p className="story-kicker">{c.kicker}</p>
              <h3>{c.title}</h3>
              <p className="story-body">{c.body}</p>
              <div className="story-controls">{controls[i]}</div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
