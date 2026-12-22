// Take the pledge: open the collection's floor bid, create an address that splits income between the
// floor and the project, and make it the payout address on the marketplaces. Everything a project does
// here it does with its own wallet; nobody at FloorGuard has to approve anything.
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { demoOutsideSales, PLEDGE_NOTICE } from "../demo/sim";
import { useChainTime, useProtocol, useRead } from "../hooks";
import {
  acceptPledgeCall,
  configureBidCall,
  createPledgeCall,
  flushPledgeCall,
  lockPledgeCall,
  setMinReserveCall,
  setPledgeCall,
  transferPledgeCall,
  withdrawPledgeCall,
} from "../lib/calls";
import { bps, dateTime, duration, eth, relative, shortAddress } from "../lib/format";
import { INTEREST_URL } from "../lib/links";
import { parseAddress, parseEth, parsePercentBps } from "../lib/parse";
import { readFloorBid, readPledges, type FloorBid, type Pledge as PledgeInfo, type Pledges } from "../lib/reads";
import { href } from "../routes";
import { single, useTx } from "../tx";
import { ActionButton, Addr, Badge, Empty, Field, PageHead, Panel, QueryView } from "../ui";
import { afterNewTerms, ENGINE, secondsToBase, secondsToRecover } from "../viz/curves";
import { ShareSlider } from "../viz/floorCheck";
import { LiveDot, TokenTile } from "../viz/parts";

const DAY = 86_400;
/** `type(uint40).max`: `lockPledge` with it never ends. */
const FOREVER = 2 ** 40 - 1;
const LOCKS = [
  { days: 0, label: "No lock: lowering it takes 30 days' notice" },
  { days: 182, label: "Six months" },
  { days: 365, label: "One year" },
  { days: 730, label: "Two years" },
] as const;

const lockText = (until: number) => (until >= FOREVER ? "for good" : `until ${dateTime(until)}`);

/** The share as a ring, with the number inside. */
function PledgeRing({ share, size = 104 }: { share: number; size?: number }) {
  const r = 42;
  const length = 2 * Math.PI * r;
  return (
    <svg className="pledge-ring" width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={`${share / 100}% goes to the floor`}>
      <circle className="track" cx="50" cy="50" r={r} />
      <circle className="part" cx="50" cy="50" r={r} strokeDasharray={length} strokeDashoffset={length * (1 - share / 10_000)} transform="rotate(-90 50 50)" />
      <text x="50" y="50" textAnchor="middle" dominantBaseline="central">
        {share / 100}%
      </text>
    </svg>
  );
}

/** Copies the address in full, which is what has to be pasted into a marketplace. */
function CopyAddress({ address }: { address: Address }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-address">
      <code>{address}</code>
      <button
        type="button"
        className="btn small"
        onClick={() =>
          void navigator.clipboard
            .writeText(address)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1_600);
            })
            // no clipboard here: the address is on screen to select
            .catch(() => undefined)
        }
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Step({ n, title, done, state, children }: { n: number; title: string; done: boolean; state: string; children: React.ReactNode }) {
  return (
    <li className={done ? "pledge-step is-done" : "pledge-step"}>
      <span className="step-mark" aria-hidden="true">
        {done ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12.500 4.500 4.500L19 7.500" />
          </svg>
        ) : (
          n
        )}
      </span>
      <div className="step-body">
        <h2>
          {title} <Badge tone={done ? "good" : "muted"}>{state}</Badge>
        </h2>
        {children}
      </div>
    </li>
  );
}

/** Rounded up to three digits that count: 1.3126 becomes 1.32. */
function roundUp(wei: bigint): bigint {
  const unit = 10n ** BigInt(Math.max(0, wei.toString().length - 3));
  return ((wei + unit - 1n) / unit) * unit;
}
/**
 * The base an open bid can be changed with and stay where it is: at least the standing bid, with room for
 * what it climbs until the transaction is in a block.
 */
function baseToKeep(bid: FloorBid): bigint {
  const least = roundUp((bid.currentBid * 105n) / 100n);
  if (least <= bid.basePrice) return bid.basePrice;
  return least < bid.maxPrice ? least : bid.maxPrice;
}

/** Open the collection's bid, or change an open one. For whoever owns the NFT contract. */
/** How many tokens these terms can buy at one price: what a project has to weigh against the royalties it expects. */
function paceText(rise: bigint, drop: bigint): string {
  const back = secondsToRecover(Number(rise), Number(drop));
  if (back === undefined) return "Without a daily climb every sale lowers the bid for good.";
  if (back === 0) return "Without a drop the whole budget can be spent at one price, in one go.";
  const perWeek = (7 * 86_400) / back;
  return `After a sale it needs ${duration(back)} to climb back to the same price, so it buys ${perWeek < 1.5 ? (perWeek < 1 ? "less than one token" : "about one token") : `about ${Math.round(perWeek)} tokens`} a week at one price, however much money there is. If your royalties pay for more, let it climb faster or drop less.`;
}

function BidForm({ collection, bid }: { collection: Address; bid: FloorBid }) {
  const { deployment: d } = useProtocol();
  const { run } = useTx();
  const opened = bid.active;
  // an open bid is changed from the terms it has; a new one starts from the usual ones
  const [baseText, setBase] = useState(opened ? eth(baseToKeep(bid), 18) : "");
  const [capText, setCap] = useState(opened ? eth(bid.maxPrice, 18) : "");
  const [riseText, setRise] = useState(opened ? String(bid.growthBpsPerDay / 100) : "10");
  const [dropText, setDrop] = useState(opened ? String(bid.stepDownBps / 100) : "15");
  const base = parseEth(baseText);
  const cap = parseEth(capText);
  const rise = parsePercentBps(riseText);
  const drop = parsePercentBps(dropText);
  const problem =
    base === undefined || cap === undefined
      ? "Enter both prices in ETH"
      : base < ENGINE.MIN_PRICE
        ? `The first price must be at least ${eth(ENGINE.MIN_PRICE)} ETH`
        : base > cap
          ? "The first price cannot be above the second"
          : rise === undefined || rise > BigInt(ENGINE.MAX_GROWTH_BPS_PER_DAY)
            ? "It can climb by at most 50% a day"
            : drop === undefined || drop > BigInt(ENGINE.MAX_STEP_DOWN_BPS)
              ? "It can drop by at most 50% after a sale"
              : false;
  // the bid never jumps up, and nobody can dip it for a moment: it goes on from where it stands, or from the bottom
  const dropsLess = opened && drop !== undefined && drop < BigInt(bid.stepDownBps);
  const from = base === undefined ? undefined : afterNewTerms(bid.currentBid, base, dropsLess);
  const reach = base === undefined || from === undefined ? 0 : secondsToBase(from, base);
  const again = opened && from !== undefined && from < bid.currentBid;
  const climb =
    base === undefined || from === undefined
      ? undefined
      : `${
          again
            ? `The bid starts again from ${eth(from, 4)} ETH, because ${base < bid.currentBid ? `it stands at ${eth(bid.currentBid, 4)} ETH now, above the first price you entered` : "it would drop less after a sale than it does now"}. Every change in a seller's disfavour does that, so nobody can dip the bid just to turn a seller away.`
            : opened
              ? `The bid goes on from ${eth(from, 4)} ETH, where it is now.`
              : `It starts at ${eth(from, 4)} ETH.`
        }${reach > 0 ? ` It doubles every six hours and reaches ${eth(base, 4)} ETH in ${duration(reach)} if nobody sells before.` : ""}`;
  const submit = () => {
    if (!d || base === undefined || cap === undefined || rise === undefined || drop === undefined || !climb) return;
    const terms = { basePrice: base, maxPrice: cap, growthBpsPerDay: Number(rise), stepDownBps: Number(drop) };
    void run(opened ? "Change the floor bid" : "Open the floor bid", single(opened ? "Set the bid" : "Open the bid", configureBidCall(d, collection, terms)), [
      climb,
      `From there it climbs by ${bps(rise)} of ${eth(base, 4)} ETH a day, up to ${eth(cap, 4)} ETH and never more. Each time someone sells into it, it drops ${bps(drop)} and climbs again.`,
      paceText(rise, drop),
      "Anyone who holds a token of this collection can sell into it at any moment.",
      `It is paid from this collection's own budget and no other${opened || bid.budget > 0n ? "" : ", and buys nothing until money reaches that budget"}.`,
      "You can change or pause it later.",
    ]);
  };
  return (
    <div className="bid-form">
      <div className="form-row">
        <Field label="Climbs fast to (ETH)">
          <input className="narrow" inputMode="decimal" value={baseText} onChange={(e) => setBase(e.target.value)} placeholder="a little below your floor" />
        </Field>
        <Field label="Never above (ETH)">
          <input className="narrow" inputMode="decimal" value={capText} onChange={(e) => setCap(e.target.value)} placeholder="about 1.5× your floor" />
        </Field>
        <Field label="Then climbs a day (%)">
          <input className="narrow" inputMode="decimal" value={riseText} onChange={(e) => setRise(e.target.value)} aria-invalid={rise === undefined} />
        </Field>
        <Field label="Drops after a sale (%)">
          <input className="narrow" inputMode="decimal" value={dropText} onChange={(e) => setDrop(e.target.value)} aria-invalid={drop === undefined} />
        </Field>
      </div>
      {climb && !problem && <p className={again ? "small warn-text" : "muted small"}>{climb}</p>}
      {rise !== undefined && drop !== undefined && !problem && <p className={drop === 0n ? "small warn-text" : "muted small"}>{paceText(rise, drop)}</p>}
      <ActionButton onClick={submit} blocked={problem}>
        {opened ? "Change the bid" : "Open the floor bid"}
      </ActionButton>
    </div>
  );
}

/** The lowest price the vault may auction one of the collection's tokens for. */
function ReserveForm({ collection, bid }: { collection: Address; bid: FloorBid }) {
  const { deployment: d } = useProtocol();
  const { run } = useTx();
  const [text, setText] = useState(bid.minReserve ? eth(bid.minReserve, 18) : "");
  const price = text.trim() === "" ? 0n : parseEth(text);
  const submit = () => {
    if (!d || price === undefined) return;
    void run(price ? "Set the lowest auction price" : "Take the lowest auction price away", single("Set the price", setMinReserveCall(d, collection, price)), [
      price
        ? `Auctions of this collection's tokens that are announced from now on stop falling at ${eth(price, 4)} ETH, or higher. Only the protocol's owner can go below that, after its public wait, to leave a collection that has collapsed.`
        : "Auctions announced from now on fall to what the vault paid for the token, or to the floor if that is higher.",
      "Auctions that are already announced keep their prices.",
    ]);
  };
  return (
    <div className="bid-form">
      <p className="small">
        <strong>When the vault sells.</strong> A token it releases one day goes to a public auction whose price falls no lower than what the vault paid for it. For tokens it got cheaply you can set a
        lowest price of your own.
      </p>
      <div className="form-row">
        <Field label="Lowest auction price (ETH)">
          <input className="narrow" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} placeholder="none" />
        </Field>
      </div>
      <ActionButton className="secondary" onClick={submit} blocked={price === undefined ? "Enter a price in ETH, or leave it empty" : price === bid.minReserve && "That is what it is now"}>
        Set the lowest price
      </ActionButton>
    </div>
  );
}

function BidStep({ collection, bid, pledges }: { collection: Address; bid: FloorBid; pledges: Pledges }) {
  const { demo } = useProtocol();
  const [changing, setChanging] = useState(false);
  return (
    <Step n={1} title="Open the floor bid" done={bid.active} state={bid.active ? "Open" : bid.onHold ? "On hold" : "Not open yet"}>
      {bid.active ? (
        <>
          <p>
            A standing offer for any token of the collection, now at <strong>{eth(bid.currentBid, 4)} ETH</strong> and never above {eth(bid.maxPrice, 4)}. It climbs until someone sells into it,
            drops a step and climbs again. It has {eth(bid.budget, 4)} ETH to spend.
          </p>
          <div className="button-row">
            <a className="btn secondary small" href={href("/trade/floor-bid")}>
              See the bid
            </a>
            {pledges.userIsSteward && (
              <button type="button" className="btn secondary small" aria-expanded={changing} onClick={() => setChanging(!changing)}>
                {changing ? "Leave it as it is" : "Change it"}
              </button>
            )}
          </div>
          {changing && pledges.userIsSteward && (
            <>
              <BidForm collection={collection} bid={bid} />
              <ReserveForm collection={collection} bid={bid} />
            </>
          )}
        </>
      ) : (
        <>
          <p>
            A standing offer for any token of your collection. It starts at almost nothing and climbs until a holder sells into it, drops a step and climbs again. That way it finds the cheapest
            seller without anyone having to set a price, and nobody can make it jump.
          </p>
          {bid.onHold ? (
            <p className="notice">The guardian has paused this collection's bid. Only the protocol's owner can let it run again.</p>
          ) : pledges.userIsSteward ? (
            <BidForm collection={collection} bid={bid} />
          ) : (
            <p className="muted">
              Only the account that owns the NFT contract can open it
              {pledges.collectionOwner ? (
                <>
                  : <Addr address={pledges.collectionOwner} />
                </>
              ) : (
                ". This contract does not say who owns it, so the protocol's owner has to name a steward first"
              )}
              .
            </p>
          )}
        </>
      )}
      {demo && <p className="muted small note">In this demo you play the project behind the collection.</p>}
    </Step>
  );
}

function CreateForm({ collection, pledges }: { collection: Address; pledges: Pledges }) {
  const { deployment: d, user, demo } = useProtocol();
  const now = useChainTime();
  const { run } = useTx();
  const [share, setShare] = useState(50);
  const [days, setDays] = useState(0);
  const byOwner = !!user && pledges.collectionOwner?.toLowerCase() === user.toLowerCase();
  const create = () => {
    if (!d) return;
    const until = days === 0 ? 0 : now + days * DAY;
    void run(`Create a pledge of ${share}%`, single("Create the pledge", createPledgeCall(d, collection, share * 100, until)), [
      `A new contract is created with an address of its own. ${share}% of everything it receives goes to this collection's floor budget and can only ever buy its tokens.${share < 100 ? ` The other ${100 - share}% is sent to you.` : ""}`,
      days === 0 ? "You can raise the share at any time. Lowering it takes 30 days and is announced on the chain." : `You can raise the share at any time. It cannot be lowered before ${dateTime(until)}, and after that only with 30 days' notice.`,
      "Money that has gone to the floor cannot be taken back, by you or by anyone else.",
      demo ? "In the demo, the marketplaces then pay the collection's royalties to it by themselves." : "Nothing reaches it until you make it a payout address. That is the next step.",
    ]);
  };
  return (
    <div className="create-form">
      <ShareSlider share={share} onChange={setShare} />
      <Field label="Promise not to lower it">
        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {LOCKS.map((lock) => (
            <option key={lock.days} value={lock.days}>
              {lock.label}
            </option>
          ))}
        </select>
      </Field>
      <ActionButton onClick={create}>Create a pledge of {share}%</ActionButton>
      {!byOwner && user && (
        <p className="muted small">You do not own this NFT contract, so your pledge will be listed as a supporter's. It works the same way: whatever you send to it is split.</p>
      )}
    </div>
  );
}

function PayoutStep({ mine, pledges }: { mine: PledgeInfo | undefined; pledges: Pledges }) {
  const { demo } = useProtocol();
  const done = !!mine?.receivesRoyalty;
  return (
    <Step n={3} title="Make it your payout address" done={done} state={done ? "Royalties arrive here" : mine ? "Your move" : "After step 2"}>
      {mine && <CopyAddress address={mine.address} />}
      <ul className="plain-list">
        <li>
          <strong>On OpenSea:</strong> in OpenSea Studio, open your collection, choose Edit details, then Creator Earnings, and put {mine ? "this address" : "the pledge's address"} in as the recipient.
          If you split earnings between several wallets, give it one of the shares.
        </li>
        <li>
          <strong>In your contract:</strong> if it has a royalty setting of its own (ERC-2981), make it the receiver there too.
          {pledges.royalty && !done && !demo ? ` It now pays ${bps(pledges.royalty.bps)} to ${shortAddress(pledges.royalty.receiver)}.` : ""}
        </li>
        <li>
          <strong>Launching something new?</strong> Make it the payout address of your mint, and the collection starts life with a funded floor bid.
        </li>
      </ul>
      {demo && done && <p className="muted small note">In the demo this step is done for you: tokens are being sold on other marketplaces, and the royalties arrive here.</p>}
    </Step>
  );
}

function ManagePledge({ pledge }: { pledge: PledgeInfo }) {
  const now = useChainTime();
  const { demo, user } = useProtocol();
  const { run } = useTx();
  const [share, setShare] = useState(pledge.bps / 100);
  const [days, setDays] = useState(182);
  const [toText, setTo] = useState("");
  // follow the chain when the share changes there
  useEffect(() => setShare(pledge.bps / 100), [pledge.bps]);
  const next = share * 100;
  const lowering = next < pledge.bps;
  const locked = now < pledge.lockedUntil;
  const until = now + days * DAY;
  const to = parseAddress(toText);
  return (
    <details className="manage">
      <summary>Change it, lock it{demo ? "" : ", hand it over"}</summary>
      <div className="manage-row">
        <ShareSlider share={share} onChange={setShare} label="New share" />
        <ActionButton
          className="secondary"
          blocked={next === pledge.bps && !pledge.next ? "That is the share it has now" : lowering && locked && `Locked ${lockText(pledge.lockedUntil)}: it can only be raised`}
          onClick={() =>
            void run(
              lowering ? `Announce a lower pledge of ${share}%` : next === pledge.bps ? "Take back the announced lowering" : `Raise the pledge to ${share}%`,
              single("Set the pledge", setPledgeCall(pledge.address, next)),
              [
                lowering
                  ? `The share stays at ${bps(pledge.bps)} for 30 more days. The first split after that is the last one at ${bps(pledge.bps)}; from then on it is ${share}%. Everyone can see the announcement.`
                  : `${share}% of everything that arrives from now on goes to the floor.`,
                "What has already arrived is split first, under the share it arrived under.",
              ],
            )
          }
        >
          {lowering ? `Lower to ${share}% in 30 days` : next === pledge.bps && pledge.next ? "Keep it as it is" : `Raise to ${share}%`}
        </ActionButton>
      </div>
      <div className="manage-row">
        <Field label="Lock it for">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {LOCKS.filter((lock) => lock.days > 0).map((lock) => (
              <option key={lock.days} value={lock.days}>
                {lock.label}
              </option>
            ))}
          </select>
        </Field>
        <ActionButton
          className="secondary"
          blocked={until <= pledge.lockedUntil && `It is locked ${lockText(pledge.lockedUntil)}, which is later`}
          onClick={() =>
            void run(`Lock the pledge until ${dateTime(until)}`, single("Lock", lockPledgeCall(pledge.address, until)), [
              `The share cannot be lowered below ${bps(pledge.bps)} before ${dateTime(until)}. You can still raise it.`,
              "A lock can be made longer, never shorter. This cannot be undone.",
              ...(pledge.next ? [`The lowering to ${bps(pledge.next.bps)} that was announced is taken back.`] : []),
            ])
          }
        >
          Lock it
        </ActionButton>
      </div>
      {!demo && (
        <div className="manage-row">
          <Field label="Hand it to another account">
            <input value={toText} onChange={(e) => setTo(e.target.value)} placeholder="0x…, a multisig for example" spellCheck={false} aria-invalid={toText !== "" && !to} />
          </Field>
          <ActionButton
            className="secondary"
            blocked={!to && "Enter the new account's address"}
            onClick={() =>
              to &&
              void run("Hand the pledge over", single("Offer the pledge", transferPledgeCall(pledge.address, to)), [
                `${to} is offered control of the pledge and the project's part of what it receives.`,
                "Nothing changes until that account accepts, on this page.",
              ])
            }
          >
            Offer it
          </ActionButton>
        </div>
      )}
      {pledge.owedToProject > 0n && user && (
        <div className="manage-row">
          <p>
            {eth(pledge.owedToProject)} ETH could not be delivered to <Addr address={pledge.project} />. Send it to another address:
          </p>
          <ActionButton
            className="secondary"
            blocked={!to && "Enter an address above"}
            onClick={() => to && void run("Collect the project's part", single("Withdraw", withdrawPledgeCall(pledge.address, to)), [`${eth(pledge.owedToProject)} ETH is sent to ${to}.`])}
          >
            Collect it
          </ActionButton>
        </div>
      )}
    </details>
  );
}

function PledgeCard({ pledge }: { pledge: PledgeInfo }) {
  const { user } = useProtocol();
  const now = useChainTime();
  const { run } = useTx();
  const waiting = pledge.waiting.toFloor + pledge.waiting.toProject;
  const mine = !!user && pledge.project.toLowerCase() === user.toLowerCase();
  const offered = !!user && pledge.pendingProject?.toLowerCase() === user.toLowerCase();
  return (
    <article className="pledge-card">
      <PledgeRing share={pledge.bps} />
      <div className="pledge-text">
        <header>
          <Addr address={pledge.address} />
          {pledge.byOwner ? <Badge tone="good">By the collection's owner</Badge> : <Badge tone="muted">By a supporter</Badge>}
          {pledge.receivesRoyalty && <Badge tone="accent">Receives the royalties</Badge>}
        </header>
        <p>
          {bps(pledge.bps)} of what it receives goes to the floor.{" "}
          {pledge.next ? (
            <strong className="warn-text">
              Drops to {bps(pledge.next.bps)} {now < pledge.next.at ? relative(pledge.next.at, now) : "with the next split"}.
            </strong>
          ) : now < pledge.lockedUntil ? (
            `Locked ${lockText(pledge.lockedUntil)}: it can be raised, not lowered.`
          ) : (
            "Lowering it takes 30 days' public notice."
          )}
        </p>
        <dl className="pledge-facts">
          <div>
            <dt>To the floor so far</dt>
            <dd>{eth(pledge.totalToFloor, 4)} ETH</dd>
          </div>
          <div>
            <dt>To the project</dt>
            <dd>{eth(pledge.totalToProject, 4)} ETH</dd>
          </div>
          <div>
            <dt>Waiting to be split</dt>
            <dd>{eth(waiting, 4)} ETH</dd>
          </div>
        </dl>
        <div className="button-row">
          <ActionButton
            blocked={waiting === 0n && "Nothing has arrived since the last split"}
            onClick={() =>
              void run("Split what has arrived", single("Split", flushPledgeCall(pledge.address)), [
                `${eth(pledge.waiting.toFloor)} ETH goes to the floor's budget, and ${eth(pledge.waiting.toProject)} ETH to the project (${shortAddress(pledge.project)}).`,
                "Anyone can do this. You pay only the transaction fee.",
              ])
            }
          >
            Split it now
          </ActionButton>
          {offered && (
            <ActionButton className="secondary" onClick={() => void run("Take over the pledge", single("Accept", acceptPledgeCall(pledge.address)), ["You will control the pledge and receive the project's part from now on."])}>
              Accept it
            </ActionButton>
          )}
        </div>
        {mine && <ManagePledge pledge={pledge} />}
      </div>
    </article>
  );
}

/** Demo only: the simulated sales whose royalties the pledge receives. */
function OutsideSales({ now }: { now: number }) {
  // read here rather than cached: the simulation is in this tab, and the page re-renders every second
  const sales = demoOutsideSales().slice(0, 5);
  return (
    <Panel title="Sold on other marketplaces" aside={<span className="muted small">Simulated, a sale every few seconds</span>}>
      <ul className="outside-sales" aria-live="off">
        {sales.map((sale) => (
          <li key={sale.time}>
            <TokenTile tokenId={sale.tokenId} size={34} label={false} />
            <span>
              Token #{sale.tokenId.toString()} for {eth(sale.price, 3)} ETH
            </span>
            <strong>+{eth(sale.royalty, 4)} ETH royalty</strong>
            <span className="muted small">{relative(sale.time, now)}</span>
          </li>
        ))}
        {sales.length === 0 && <li className="muted">The first one is a few seconds away.</li>}
      </ul>
    </Panel>
  );
}

export function Pledge({ collection }: { collection: Address }) {
  const { demo, user } = useProtocol();
  const now = useChainTime();
  const query = useRead(["pledges", collection, user], (c, d) => readPledges(c, d, collection, user));
  const bidQuery = useRead(["floorBid", collection], (c, d) => readFloorBid(c, d, collection));

  return (
    <>
      <PageHead eyebrow="Floor Pledge" title="Take the Floor Pledge" aside={!demo && <Addr address={collection} />}>
        A pledge is an address. Make it the payout address for your royalties, and a contract splits everything that arrives: the share you pledged buys your own cheapest tokens and locks them
        away, the rest is sent to you.
      </PageHead>

      <QueryView query={query} lines={6}>
        {(p) => {
          const mine = p.pledges.find((x) => user && x.project.toLowerCase() === user.toLowerCase());
          const official = mine ?? p.pledges.find((x) => x.byOwner);
          const steps = (
            <QueryView query={bidQuery} lines={4}>
              {(bid) => (
                <ol className="pledge-steps">
                  <BidStep collection={collection} bid={bid} pledges={p} />
                  <Step n={2} title="Create your pledge address" done={!!mine} state={mine ? `${bps(mine.bps)} pledged` : "Choose a share"}>
                    {mine ? (
                      <details className="another">
                        <summary>Create another one</summary>
                        <CreateForm collection={collection} pledges={p} />
                      </details>
                    ) : (
                      <CreateForm collection={collection} pledges={p} />
                    )}
                  </Step>
                  <PayoutStep mine={official} pledges={p} />
                </ol>
              )}
            </QueryView>
          );
          const list = (
            <Panel
              title={p.count === 1 ? "The pledge to this floor" : `${p.count} pledges to this floor`}
              aside={p.pledges.length > 0 && p.pledges.some((x) => x.receivesRoyalty) ? <span className="muted small"><LiveDot /> Royalties arrive by themselves</span> : undefined}
            >
              {p.pledges.length === 0 ? (
                <Empty title="Nobody has pledged to this floor yet.">The first pledge takes a minute: choose a share below.</Empty>
              ) : (
                <div className="pledge-list">
                  {p.pledges.map((pledge) => (
                    <PledgeCard key={pledge.address} pledge={pledge} />
                  ))}
                  {p.count > p.pledges.length && <p className="muted small">The {p.pledges.length} most relevant are shown.</p>}
                </div>
              )}
            </Panel>
          );
          // Once there is a pledge, what it is doing comes first; before that, how to make one.
          return p.pledges.length > 0 ? (
            <>
              {list}
              {demo && <OutsideSales now={now} />}
              <Panel title="Three steps to a pledge">{steps}</Panel>
            </>
          ) : (
            <>
              {steps}
              {list}
            </>
          );
        }}
      </QueryView>

      <Panel title="What a pledge can and cannot do">
        <ul className="plain-list pledge-notes">
          <li>
            <strong>What reaches the floor stays there.</strong> The money can only be spent by the bid, on this collection's tokens. No one can withdraw it: not the project, and not FloorGuard's owner.
          </li>
          <li>
            <strong>You can always give more.</strong> Raising the share works at once. Lowering it takes {PLEDGE_NOTICE / DAY} days and everyone can see it coming, and a lock rules it out until its date.
          </li>
          <li>
            <strong>It binds what arrives.</strong> A pledge cannot stop a project from sending its royalties somewhere else later. That shows on the chain with the next sale.
          </li>
          <li>
            <strong>Look at the bid before you give.</strong> The project chooses where its bid starts and how high it may go, so check both before you pledge money of your own.
          </li>
          <li>
            <strong>It is not price support.</strong> The bid buys the cheapest tokens when there is money for it. It promises no floor and no return.
          </li>
        </ul>
      </Panel>

      <div className="callout interest">
        <div>
          <strong>{demo ? "This is the demo. Would you do it for real?" : "Running a collection?"}</strong>
          <p>FloorGuard waits for an independent audit before it opens on Ethereum. Projects that put themselves forward now help decide what comes first.</p>
        </div>
        <a className="btn" href={INTEREST_URL} target="_blank" rel="noreferrer noopener">
          Put your collection forward
        </a>
      </div>
    </>
  );
}
