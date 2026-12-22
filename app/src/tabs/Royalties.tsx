// The royalty report: what the creators of NFT collections were paid out of 90 days of real sales, who
// still is and who is not. It reads no chain and needs no wallet, and it is the page to link to when
// somebody asks where the numbers come from.
import { useMemo, useState } from "react";
import { REPO_URL, postLink, reportLink } from "../lib/links";
import { byPaid, ethText, paidToCreators, percentText, slugOf, type PaidSum, type RoyaltyCollection, type RoyaltyData, type Works } from "../lib/royalties";
import { href } from "../routes";
import { PageHead, Panel, Skeleton } from "../ui";
import { periodText, useRoyalties } from "../viz/floorCheck";
import { GateDots, RoyaltyClusters } from "../viz/royaltyReport";

type SortKey = "volume" | "paid" | "share";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "volume", label: "Traded" },
  { key: "paid", label: "Paid" },
  { key: "share", label: "Share" },
];
const FIRST_ROWS = 20;

const having = (sum: PaidSum, works: Works) => sum.collections.filter((c) => c.works === works).length;

const open = (collection: RoyaltyCollection) => {
  window.location.hash = `/check?c=${slugOf(collection.name)}`;
};

function Everyone({ data }: { data: RoyaltyData }) {
  const [sort, setSort] = useState<SortKey>("volume");
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const value = (c: RoyaltyCollection) => (sort === "volume" ? c.volume : sort === "paid" ? paidToCreators(c) : paidToCreators(c) / c.volume);
    return [...data.collections].sort((a, b) => value(b) - value(a));
  }, [data, sort]);
  return (
    <Panel
      title={`All ${data.collections.length} collections`}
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
              <th className="n rank wide">#</th>
              <th>Collection</th>
              <th className="n">Traded</th>
              <th className="n">To creators</th>
              <th className="n">Share</th>
              <th className="n wide">Sales that paid</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, all ? undefined : FIRST_ROWS).map((c, i) => (
              <tr key={c.address}>
                <td className="n rank wide">{i + 1}</td>
                <td>
                  <a className="row-pick" href={href(`/check?c=${slugOf(c.name)}`)}>
                    {c.name}
                  </a>
                </td>
                <td className="n">{ethText(c.volume)}</td>
                <td className="n">{ethText(paidToCreators(c))}</td>
                <td className="n">
                  <strong>{percentText(paidToCreators(c) / c.volume)}</strong>
                </td>
                <td className="n wide">{percentText(c.paying)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">ETH traded and paid in 90 days. A name opens what its royalties would have bought.</p>
      {!all && rows.length > FIRST_ROWS && (
        <button type="button" className="btn secondary" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      )}
    </Panel>
  );
}

export function Royalties() {
  const data = useRoyalties();
  const [copied, setCopied] = useState(false);
  const groups = useMemo(() => data && byPaid(data.collections), [data]);
  const link = reportLink();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    } catch {
      // no clipboard here: the post button carries the same link
    }
  };
  if (!data || !groups) {
    return (
      <>
        <PageHead eyebrow="Royalty report" title="Who still pays NFT creators?" />
        <Skeleton lines={9} />
      </>
    );
  }
  const { rarely, sometimes, mostly } = groups;
  const listed = { volume: rarely.volume + sometimes.volume + mostly.volume, paid: rarely.paid + sometimes.paid + mostly.paid };
  const post = `NFT royalties are all or nothing. Of ${data.collections.length} collections, ${mostly.collections.length} were paid on more than 80% of their sales and ${rarely.collections.length} on 20% or fewer. Only ${sometimes.collections.length} are in between.`;
  return (
    <>
      <PageHead eyebrow="Royalty report" title="Who still pays NFT creators?">
        From {periodText(data)}, NFTs were traded for {ethText(data.volumeEth)} ETH on Seaport, the contract behind OpenSea. Their creators got {data.creatorEth} ETH of it, or{" "}
        {percentText(data.creatorEth / data.volumeEth)}. But that is not a little from everybody. It is nearly all or nothing.
      </PageHead>

      <section className="report-card" aria-label="Collections by how often their creators are paid">
        <RoyaltyClusters data={data} onPick={open} />
        <div className="report-foot">
          <p className="muted small">
            One circle is one of {data.collections.length} collections. Its area is what was traded.
          </p>
          <div className="button-row">
            <a className="btn secondary" href={postLink(post, link)} target="_blank" rel="noreferrer noopener">
              Post this on X
            </a>
            <button type="button" className="btn secondary" onClick={() => void copy()}>
              {copied ? "Link copied" : "Copy the link"}
            </button>
          </div>
        </div>
      </section>

      <Panel title="What most of the paid ones have in common">
        <div className="gate">
          <div className="gate-text">
            <p>
              <strong>Their contract can say no.</strong> It lets only approved marketplaces move its NFTs, so the ones that skip royalties are left out. We tried all {data.collections.length} on a copy
              of Ethereum, with a contract that none of them knew.
            </p>
            <p className="muted small">
              A pattern, not a proof of the cause: {having(mostly, "sell")} let our contract in and are paid all the same. The other {having(mostly, "locked")} have stopped all transfers since.
            </p>
          </div>
          <div className="gate-rows">
            <GateDots sum={mostly} who="that are paid turned it away" />
            <GateDots sum={rarely} who="that are hardly paid did" />
          </div>
        </div>
      </Panel>

      <div className="callout interest">
        <div>
          <strong>Are yours among the paid ones?</strong>
          <p>A Floor Pledge turns a share of the royalties into a standing bid for the collection's cheapest NFTs. See what yours would have bought.</p>
        </div>
        <a className="btn" href={href("/check")}>
          Open the floor check
        </a>
      </div>

      <Everyone data={data} />

      <Panel title="How this was counted">
        <div className="fair-notes">
          <p>
            Every sale of a single NFT for ETH that was settled through Seaport: {data.sales.toLocaleString("en-US")} of them, read from Ethereum itself. A royalty is what a sale paid to an address
            that is neither the buyer, the seller nor a marketplace.
          </p>
          <ul className="plain-list">
            <li>Listed is every collection whose creators got at least 0.25 ETH, and every one that was traded for 50 ETH or more and paid them on at least one sale in a hundred.</li>
            <li>
              The {data.collections.length} make up {percentText(listed.volume / data.volumeEth)} of everything that was traded and {percentText(listed.paid / data.creatorEth)} of everything that
              creators were paid.
            </li>
            <li>Projects whose sales paid nothing at all are not listed: most likely they ask for no royalty. Nor are contracts that hold the work of many artists, such as Art Blocks, whose artists were paid on 98% of theirs.</li>
            <li>Sales on other exchanges are missing, Blur's own among them, and some of the volume in any NFT market is traders selling to themselves.</li>
            <li>None of these projects is connected with FloorGuard.</li>
          </ul>
          <p>
            The program, the full table and every rule are in{" "}
            <a href={`${REPO_URL}/tree/main/research/royalties`} target="_blank" rel="noreferrer noopener">
              research/royalties
            </a>
            . Anyone can run it again, and corrections are welcome.
          </p>
        </div>
      </Panel>
    </>
  );
}
