// The floor check: what a collection's creators really earned over 90 days, and how many floor NFTs a
// pledged share of it is worth. Reads no chain and needs no wallet.
import { useMemo, useState } from "react";
import { parseTolerance } from "../lib/parse";
import { INTEREST_URL, LIST_STEP_URL, REPO_URL, checkLink, postLink } from "../lib/links";
import { countText, ethText, findCollection, percentText, pledgeFromNumbers, pledgeOver, slugOf, type RoyaltyCollection, type RoyaltyData, type Works } from "../lib/royalties";
import { href, setRouteParam, useRouteParam } from "../routes";
import { Addr, Badge, Field, PageHead, Panel, Skeleton } from "../ui";
import { CollectionSearch, periodText, RoyaltyBars, ShareSlider, useRoyalties } from "../viz/floorCheck";

/** Shown first: a mid-sized collection with steady earnings, so the page opens on a real example. */
const FIRST = "good-vibes-club";
const QUICK = 5;

const WORKS: Record<Works, { tone: "good" | "warn" | "bad" | "muted"; label: string; text: string }> = {
  sell: { tone: "good", label: "Works as it is", text: "Holders can sell into a floor bid in one transaction. Tried with the real contract on a copy of Ethereum." },
  send: { tone: "good", label: "Works as it is", text: "Holders sell into a floor bid by sending the token to it, in one transaction. Tried with the real contract on a copy of Ethereum." },
  ask: {
    tone: "warn",
    label: "Works after one step by the project",
    text: "This contract only lets approved addresses handle its tokens. The project adds FloorGuard's two addresses to the list it already keeps, and holders can sell. Tried both ways on a copy of Ethereum.",
  },
  locked: { tone: "bad", label: "Does not work today", text: "None of these NFTs can change hands at the moment: their project has stopped all transfers." },
  no: { tone: "bad", label: "Does not work today", text: "This contract does not let its tokens reach the bid, even with FloorGuard on the project's list." },
  "": { tone: "muted", label: "Not tried yet", text: "Whether this contract lets its tokens reach a floor bid has not been tried." },
};

const shareText = (name: string, royalties: number, share: number, nfts: number) =>
  `${name}: ${ethText(royalties)} ETH of creator royalties in 90 days. Pledge ${share}% to the floor and that is ${countText(nfts)} floor NFTs, bought and locked away. What would yours buy?`;

function Result({ collection, data, share, onShare }: { collection: RoyaltyCollection; data: RoyaltyData; share: number; onShare: (share: number) => void }) {
  const [copied, setCopied] = useState(false);
  const sum = useMemo(() => pledgeOver(collection, share / 100, data.to), [collection, share, data.to]);
  const works = WORKS[collection.works];
  const link = checkLink(slugOf(collection.name));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    } catch {
      // no clipboard here: the post button carries the same link
    }
  };
  return (
    <section className="check-card" aria-label={`Floor check for ${collection.name}`}>
      <div className="check-main">
        <header>
          <h2>{collection.name}</h2>
          <Addr address={collection.address} />
        </header>
        <p className="check-earned">
          paid its creators <strong>{ethText(sum.royalties)} ETH</strong> in 90 days
        </p>
        <ShareSlider share={share} onChange={onShare} />
        <p className="check-answer" aria-live="polite">
          <span className="check-count">{countText(sum.nfts)}</span>
          <span>
            <strong>floor NFTs</strong>
            <small>
              is what {ethText(sum.pledged)} ETH was worth at each week's floor{sum.ofSupply !== undefined ? `: ${percentText(sum.ofSupply)} of all ${collection.supply.toLocaleString("en-US")}` : ""}. A floor
              bid buys them and locks them away.
            </small>
          </span>
        </p>
        <div className="check-actions">
          <a className="btn" href={href("/pledge")}>
            See how a pledge works
          </a>
          <a className="btn secondary" href={postLink(shareText(collection.name, sum.royalties, share, sum.nfts), link)} target="_blank" rel="noreferrer noopener">
            Post this on X
          </a>
          <button type="button" className="btn secondary" onClick={() => void copy()}>
            {copied ? "Link copied" : "Copy the link"}
          </button>
        </div>
      </div>
      <div className="check-side">
        <RoyaltyBars sum={sum} share={share} />
        <dl className="check-facts">
          <div>
            <dt>Sales that paid the creator</dt>
            <dd>{percentText(collection.paying)}</dd>
          </div>
          <div>
            <dt>Traded</dt>
            <dd>{ethText(collection.volume)} ETH</dd>
          </div>
          <div>
            <dt>Floor, last week</dt>
            <dd>{ethText(collection.floors[collection.floors.length - 1])} ETH</dd>
          </div>
        </dl>
        <p className="check-works">
          <Badge tone={works.tone}>{works.label}</Badge> {works.text}
          {collection.works === "ask" && (
            <>
              {" "}
              <a href={LIST_STEP_URL} target="_blank" rel="noreferrer noopener">
                How that is done
              </a>
            </>
          )}
        </p>
      </div>
    </section>
  );
}

type SortKey = "nfts" | "royalties" | "ofSupply";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "royalties", label: "Royalties" },
  { key: "nfts", label: "Floor NFTs" },
  { key: "ofSupply", label: "Share of supply" },
];
const FIRST_ROWS = 15;

/** Every listed collection, against the same pledge. */
function Ranking({ data, share, selected, onPick }: { data: RoyaltyData; share: number; selected: string | undefined; onPick: (collection: RoyaltyCollection) => void }) {
  const [sort, setSort] = useState<SortKey>("royalties");
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const sums = data.collections.map((collection) => ({ collection, sum: pledgeOver(collection, share / 100, data.to) }));
    const value = ({ sum }: (typeof sums)[number]) => (sort === "nfts" ? sum.nfts : sort === "royalties" ? sum.royalties : (sum.ofSupply ?? 0));
    return sums.sort((a, b) => value(b) - value(a));
  }, [data, share, sort]);
  return (
    <Panel
      title={`${data.collections.length} collections, at ${share}%`}
      aside={
        <div className="segmented" role="group" aria-label="Order by">
          {SORTS.map(({ key, label }) => (
            <button key={key} type="button" className={sort === key ? "on" : undefined} aria-pressed={sort === key} onClick={() => setSort(key)}>
              {label}
            </button>
          ))}
        </div>
      }
    >
      <div className="table-wrap check-table">
        <table>
          <thead>
            <tr>
              <th className="n rank">#</th>
              <th>Collection</th>
              <th className="n">Paid to creators</th>
              <th className="n">Floor NFTs</th>
              <th className="n wide">Of the supply</th>
              <th className="wide">With a floor bid</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, all ? undefined : FIRST_ROWS).map(({ collection, sum }, i) => (
              <tr key={collection.address} className={collection.address === selected ? "on" : undefined}>
                <td className="n rank">{i + 1}</td>
                <td>
                  <button type="button" className="link-btn row-pick" onClick={() => onPick(collection)}>
                    {collection.name}
                  </button>
                </td>
                <td className="n">{ethText(sum.royalties)} ETH</td>
                <td className="n">{countText(sum.nfts)}</td>
                <td className="n wide">{sum.ofSupply !== undefined ? percentText(sum.ofSupply) : "–"}</td>
                <td className="wide">
                  <Badge tone={WORKS[collection.works].tone}>{WORKS[collection.works].label}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!all && rows.length > FIRST_ROWS && (
        <button type="button" className="btn secondary" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      )}
    </Panel>
  );
}

const number = (text: string) => (/^\d+(\.\d+)?$/.test(text.trim()) ? Number(text.trim()) : undefined);

/** For a collection that is not listed, or one that has not launched yet. */
function OwnNumbers({ share, onShare }: { share: number; onShare: (share: number) => void }) {
  const [volume, setVolume] = useState("100");
  const [royalty, setRoyalty] = useState("5");
  const [paying, setPaying] = useState("80");
  const [floor, setFloor] = useState("0.2");
  const [v, f, p] = [number(volume), number(floor), number(paying)];
  const r = parseTolerance(royalty)?.bps;
  const ready = v !== undefined && f !== undefined && f > 0 && p !== undefined && p <= 100 && r !== undefined;
  const sum = ready ? pledgeFromNumbers({ monthlyVolume: v, royaltyPercent: Number(r) / 100, payingPercent: p, floor: f }, share / 100) : undefined;
  return (
    <Panel title="Not listed? Use your own numbers" id="own-numbers">
      <div className="own-numbers">
        <div className="form-row">
          <Field label="Sales a month (ETH)">
            <input className="narrow" inputMode="decimal" value={volume} onChange={(e) => setVolume(e.target.value)} aria-invalid={v === undefined} />
          </Field>
          <Field label="Royalty (%)">
            <input className="narrow" inputMode="decimal" value={royalty} onChange={(e) => setRoyalty(e.target.value)} aria-invalid={r === undefined} />
          </Field>
          <Field label="Sales that pay it (%)">
            <input className="narrow" inputMode="decimal" value={paying} onChange={(e) => setPaying(e.target.value)} aria-invalid={p === undefined || p > 100} />
          </Field>
          <Field label="Floor (ETH)">
            <input className="narrow" inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} aria-invalid={f === undefined || f === 0} />
          </Field>
        </div>
        <ShareSlider share={share} onChange={onShare} />
        <p className="check-answer" aria-live="polite">
          <span className="check-count">{sum ? countText(sum.nfts) : "–"}</span>
          <span>
            <strong>floor NFTs a month</strong>
            <small>{sum ? `is what ${ethText(sum.pledged)} ETH is worth at that floor` : "Fill in the four numbers"}</small>
          </span>
        </p>
      </div>
    </Panel>
  );
}

export function Check() {
  const data = useRoyalties();
  const asked = useRouteParam("c");
  const [picked, setPicked] = useState<string>();
  const [share, setShare] = useState(50);
  const collection = data && (findCollection(data.collections, picked ?? asked) ?? findCollection(data.collections, FIRST) ?? data.collections[0]);
  const unknown = data && picked === undefined && asked !== undefined && !findCollection(data.collections, asked);
  const pick = (next: RoyaltyCollection) => {
    setPicked(next.address);
    setRouteParam("c", slugOf(next.name));
  };
  const quick = useMemo(() => (data ? [...data.collections].sort((a, b) => b.royalties.reduce((x, y) => x + y, 0) - a.royalties.reduce((x, y) => x + y, 0)).slice(0, QUICK) : []), [data]);

  return (
    <>
      <PageHead eyebrow="Floor check" title="What would your royalties buy?">
        Every sale that pays a royalty could also buy the floor. Pick a collection to see what its creators were really paid, and how many of its cheapest NFTs a share of that is
        worth.
      </PageHead>
      <div className="check-find">
        <CollectionSearch data={data} onPick={pick} />
        <div className="chips" role="group" aria-label="Collections whose creators earned the most">
          {quick.map((c) => (
            <button key={c.address} type="button" className={collection?.address === c.address ? "chip on" : "chip"} aria-pressed={collection?.address === c.address} onClick={() => pick(c)}>
              {c.name}
            </button>
          ))}
        </div>
      </div>
      {unknown && <p className="muted">That collection is not among those listed, so here is an example. You can use your own numbers further down.</p>}
      {data && collection ? <Result collection={collection} data={data} share={share} onShare={setShare} /> : <Skeleton lines={7} />}

      <div className="callout interest">
        <div>
          <strong>Want your collection to be among the first?</strong>
          <p>FloorGuard is not live on Ethereum: it waits for an independent audit. Projects that say so now help decide what comes first.</p>
        </div>
        <a className="btn" href={INTEREST_URL} target="_blank" rel="noreferrer noopener">
          Put your collection forward
        </a>
      </div>

      {data && (
        <Ranking
          data={data}
          share={share}
          selected={collection?.address}
          onPick={(next) => {
            pick(next);
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />
      )}
      <OwnNumbers share={share} onShare={setShare} />

      <Panel title="How this was worked out">
        <div className="fair-notes">
          <p>
            {data ? `Every sale settled through Seaport, the contract OpenSea trades on, from ${periodText(data)}: ${data.sales.toLocaleString("en-US")} sales, read from Ethereum itself. ` : ""}
            A royalty is what a sale paid to an address that is neither the buyer, the seller nor a marketplace. Each week's royalties are divided by that week's floor, the price a tenth of the
            sales were below.
          </p>
          <ul className="plain-list">
            <li>It describes sales that happened. It is not a forecast, and nothing here is a promise about a price.</li>
            <li>Buying this many tokens would itself have moved the floor, so a real pledge would have bought fewer than shown.</li>
            <li>Sales on other exchanges are not counted, and some of the volume in any NFT market is traders selling to themselves.</li>
            <li>The names say which collection is meant. None of these projects is connected with FloorGuard.</li>
          </ul>
          <p>
            The program, the full table and the test results are in{" "}
            <a href={`${REPO_URL}/tree/main/research/royalties`} target="_blank" rel="noreferrer noopener">
              research/royalties
            </a>
            , so anyone can run it again.
          </p>
        </div>
      </Panel>
    </>
  );
}
