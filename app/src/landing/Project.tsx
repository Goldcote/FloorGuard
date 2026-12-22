// What a project or a holder wants to know, in the order they ask it: how it is done, what they get,
// how big it is, how it differs from what they know, who can touch the money, and the usual questions.
import type { ReactNode } from "react";
import { GUIDE_URL, INTEREST_URL, REPO_URL } from "../lib/links";
import { countText, ethText, percentText, pledgeOver, slugOf, type Works } from "../lib/royalties";
import { href } from "../routes";
import { Badge, Skeleton } from "../ui";
import { periodText, useRoyalties } from "../viz/floorCheck";
import { openDemo } from "./go";

function Head({ id, eyebrow, title, children }: { id: string; eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <header className="lp-section-head">
      <p className="eyebrow">{eyebrow}</p>
      <h2 id={id}>{title}</h2>
      {children && <p className="lede">{children}</p>}
    </header>
  );
}

const STEPS = [
  {
    title: "Open your floor bid",
    text: "A standing offer for any NFT of your collection. It starts at almost nothing and climbs until a holder sells into it, so it finds the cheapest seller by itself.",
    note: "One transaction. You set the cap.",
  },
  {
    title: "Choose your share",
    text: "A pledge is an address with one rule: this much of whatever arrives goes to the floor, the rest to you. You can raise it any day. Lowering it takes 30 days' public notice, and you can lock it for longer.",
    note: "One transaction. From 0.01% to all of it.",
  },
  {
    title: "Make it your royalty address",
    text: "On OpenSea that is one field, under Creator Earnings. Launching something new? Make it the payout address of your mint, and the collection starts life with a funded floor.",
    note: "One setting. Change it back whenever you like.",
  },
] as const;

export function Steps() {
  return (
    <section className="lp-section" id="how" aria-labelledby="steps-title">
      <Head id="steps-title" eyebrow="For a project" title="Two transactions and one setting.">
        Whoever owns the NFT contract does this alone. Nobody at FloorGuard has to approve it, and nobody holds the money in between.
      </Head>
      <ol className="lp-steps">
        {STEPS.map((step, i) => (
          <li key={step.title}>
            <span className="lp-step-n" aria-hidden="true">
              {i + 1}
            </span>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
            <p className="lp-step-note">{step.note}</p>
          </li>
        ))}
      </ol>
      <div className="hero-actions">
        <button type="button" className="btn secondary" onClick={openDemo("/pledge")}>
          Do all three in the demo
        </button>
        <a className="btn secondary" href={GUIDE_URL} target="_blank" rel="noreferrer noopener">
          The guide for a collection's team
        </a>
      </div>
    </section>
  );
}

const SIDES = [
  {
    title: "What the project gets",
    points: [
      ["A promise holders can check.", "The share, every payment and every NFT it bought are on the chain."],
      ["Your part, every time.", "When the pledge pays out, your part and the floor's leave in the same transaction. Anybody can set that off, and nobody can change where it goes."],
      ["Nothing for your community to do.", "They keep trading where they trade today."],
      ["A way out.", "Unless you locked it, you can lower the share with 30 days' notice, or point your royalties elsewhere."],
    ],
  },
  {
    title: "What a holder gets",
    points: [
      ["Someone who is always buying.", "While the budget holds money there is a standing bid, and selling into it costs no fee."],
      ["Fewer NFTs for sale.", "What the bid buys is locked for 90 days at least. It comes out only by a daily draw, and only when the month's floor is at or above the price that was paid."],
      ["A budget nobody can drain.", "It can only buy this collection. When an NFT is auctioned later, the proceeds go back into it."],
      ["No false promise.", "It buys as much as the royalties pay for. It does not set a price and cannot stop one from falling."],
    ],
  },
] as const;

export function Sides() {
  return (
    <section className="lp-section" aria-labelledby="sides-title">
      <Head id="sides-title" eyebrow="Why bother" title="Royalties holders can see working." />
      <div className="lp-sides">
        {SIDES.map((side) => (
          <article key={side.title}>
            <h3>{side.title}</h3>
            <ul>
              {side.points.map(([title, text]) => (
                <li key={title}>
                  <strong>{title}</strong> {text}
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}

const SHOWN = 10;
const WORKS_TEXT: Record<Works, { tone: "good" | "warn" | "bad" | "muted"; text: string }> = {
  sell: { tone: "good", text: "Works" },
  send: { tone: "good", text: "Works" },
  ask: { tone: "warn", text: "One step first" },
  locked: { tone: "bad", text: "Not today" },
  no: { tone: "bad", text: "Not today" },
  "": { tone: "muted", text: "Not tried" },
};

export function RealRoyalties() {
  const data = useRoyalties();
  const rows = data && [...data.collections].map((c) => ({ c, sum: pledgeOver(c, 1, data.to) })).sort((a, b) => b.sum.royalties - a.sum.royalties);
  const paid = data?.collections.filter((c) => c.paying > 0.8).length;
  return (
    <section className="lp-section" aria-labelledby="data-title">
      <Head id="data-title" eyebrow="How big it is" title="90 days of real royalties, counted in floor NFTs.">
        {data
          ? `Every sale of a single NFT for ETH on Seaport, the exchange behind OpenSea, ${periodText(data)}: ${data.sales.toLocaleString("en-US")} sales, ${data.creatorEth} ETH to creators. These ${SHOWN} collections were paid the most.`
          : "Every sale of a single NFT for ETH on Seaport, the exchange behind OpenSea, over 90 days."}
      </Head>
      {rows && data ? (
        <>
          <div className="table-wrap">
            <table className="lp-table">
              <thead>
                <tr>
                  <th>Collection</th>
                  <th className="n wide">Paid to creators</th>
                  <th className="n">In floor NFTs</th>
                  <th className="n wide">Of the supply</th>
                  <th>With FloorGuard</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, SHOWN).map(({ c, sum }) => (
                  <tr key={c.address}>
                    <td>
                      <a href={href(`/check?c=${slugOf(c.name)}`)}>{c.name}</a>
                    </td>
                    <td className="n wide">{ethText(sum.royalties)} ETH</td>
                    <td className="n">
                      <strong>{countText(sum.nfts)}</strong>
                    </td>
                    <td className="n wide">{sum.ofSupply !== undefined ? percentText(sum.ofSupply) : "–"}</td>
                    <td>
                      <Badge tone={WORKS_TEXT[c.works].tone}>{WORKS_TEXT[c.works].text}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small lp-table-note">
            If all of the royalties were pledged: each week's are divided by that week's floor. Buying moves a price, so a real bid would have bought fewer. Some of these sales may be people trading
            with themselves; the chain does not say. Of the {data.collections.length} collections listed, {paid} were paid a royalty on more than 80% of their sales. Bored Apes, Pudgy Penguins, Milady and Azuki were paid on 3 to 7% of theirs.
          </p>
          <div className="button-row">
            <a className="btn secondary" href={href("/check")}>
              Look up yours
            </a>
            <a className="btn secondary" href={href("/royalties")}>
              Who still pays creators?
            </a>
          </div>
        </>
      ) : (
        <Skeleton lines={6} />
      )}
    </section>
  );
}

const WAYS = ["The team sweeps by hand", "A strategy token", "A Floor Pledge"] as const;
const COMPARED: readonly [string, string, string, string][] = [
  ["What pays for it", "Whatever the team decides, when it decides", "A fee each time the token is traded", "Royalties the project already receives"],
  ["What holders have to buy", "Nothing", "The token", "Nothing"],
  ["Where the NFTs go", "A wallet the team controls", "Back on sale at a higher price; the proceeds buy and burn the token", "Locked for 90 days at least, then auctioned when the floor is up; the proceeds buy more NFTs"],
  ["What the money can be used for", "Anything", "What the token's contract says", "Buying this collection, and nothing else"],
  ["How long it holds", "Until the team changes its mind", "As long as people trade the token", "As long as the project locked it, or 30 days' notice"],
];

export function Compare() {
  const data = useRoyalties();
  return (
    <section className="lp-section" aria-labelledby="compare-title">
      <Head id="compare-title" eyebrow="What is different" title="Three ways to buy a floor.">
        {data
          ? `Projects already do it by hand. In the same 90 days ${data.boughtBack.collections} of the ${data.collections.length} we looked at bought back NFTs of their own collection, for ${Math.round(data.boughtBack.eth)} ETH. This is what changes when it is a rule.`
          : "Projects already do it by hand. This is what changes when it is a rule."}
      </Head>
      <div className="table-wrap">
        <table className="lp-compare">
          <thead>
            <tr>
              <td />
              {WAYS.map((way) => (
                <th key={way} scope="col">
                  {way}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {COMPARED.map(([question, ...answers]) => (
              <tr key={question}>
                <th scope="row">{question}</th>
                {answers.map((answer, i) => (
                  <td key={WAYS[i]} data-way={WAYS[i]}>
                    {answer}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const POWERS = [
  {
    kind: "never",
    title: "Nobody can",
    points: [
      "take money out of a collection's budget, except by buying its NFTs",
      "lower a locked pledge, or take back what a pledge already gave",
      "make a bid jump: only time raises it",
      "take an NFT out of the vault quietly: it leaves by a public auction, or by a raffle where one is switched on",
    ],
  },
  {
    kind: "notice",
    title: "Only after two days in public",
    points: [
      "changing a fee, a price source or where random numbers come from",
      "releasing an NFT early, within the same weekly limit as the draw, and only into the same public auction",
      "naming the guardian, or someone to look after a bid when the NFT contract names no owner",
    ],
  },
  {
    kind: "guard",
    title: "At once, and only to protect",
    points: ["the guardian can lower a bid or pause it, never raise it, and never touch the money", "the project can change its own bid, but a higher one is climbed to, never set"],
  },
] as const;

export function Powers() {
  return (
    <section className="lp-section" aria-labelledby="powers-title">
      <Head id="powers-title" eyebrow="Who can touch it" title="Who can do what with the money.">
        On a real network the launch script stops unless every change has to wait at least two days in public, and unless more than one person's key is in charge.
      </Head>
      <div className="lp-powers">
        {POWERS.map((power) => (
          <article key={power.kind} className={`power-${power.kind}`}>
            <h3>{power.title}</h3>
            <ul>
              {power.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
      <p className="muted small">
        These are rules written into the contracts; <a href={`${REPO_URL}/blob/main/SECURITY.md`}>SECURITY.md</a> explains each one and its limits. No outside auditor has checked them yet.
      </p>
    </section>
  );
}

const QUESTIONS: readonly [string, ReactNode][] = [
  ["Do NFT royalties still exist?", "Yes, where the contract asks for them. In the 90 days we counted, most of the collections in the list above were paid on nearly every sale, while the best-known older ones were paid on a few percent. A collection launched today can choose to be one of the first kind."],
  ["Why would a project give some of them away?", "It does not have to be much, and it does not leave the collection: it buys the collection's own NFTs. What the project gets for it is a promise its holders can check, instead of a post that asks them to believe one."],
  ["What if nobody sells into the bid?", "Then it climbs, up to the cap the project set. If holders want more than that, the money waits in the budget until the project raises the cap or the market comes down."],
  ["Can somebody empty the budget with a trick?", "Reviews by AI agents did nothing but try, with borrowed money, wash trades and fake sales, and what they broke has been fixed. What came out of it is one rule that everything rests on: a bid only climbs with time, and drops with every sale. Whoever holds most of a collection can still wait and sell at the top of the climb, up to the cap, so set the cap with care. No professional auditor has tried yet."],
  ["What does it cost?", "The network's transaction fees. FloorGuard takes nothing from a pledge, and selling into the bid has no fee."],
  ["Is there a token?", "Not today, and nothing here needs one. Whether there should ever be one is a question for the people who use it."],
  ["Is it safe to use?", "Not yet with real money. The contracts are finished and heavily tested, but no professional auditor has gone through them. That is the next step before a launch."],
];

export function Questions() {
  return (
    <section className="lp-section" aria-labelledby="faq-title">
      <Head id="faq-title" eyebrow="Questions" title="Fair questions, short answers." />
      <div className="lp-faq">
        {QUESTIONS.map(([question, answer]) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function Final() {
  return (
    <section className="lp-final">
      <div className="lp-final-line" aria-hidden="true" />
      <h2>Be one of the first floors.</h2>
      <p className="lede">Tell us which collection you run and what you would pledge. It is a public form on GitHub, it commits you to nothing, and it decides which collections we get ready for first.</p>
      <div className="hero-actions">
        <a className="btn big" href={INTEREST_URL} target="_blank" rel="noreferrer">
          Put your collection forward
        </a>
        <button type="button" className="btn secondary big" onClick={openDemo("/app")}>
          Try the demo
        </button>
      </div>
      <p className="muted small">
        Building or auditing? The code, the tests and the open problems are on <a href={REPO_URL}>GitHub</a>, under the MIT licence.
      </p>
    </section>
  );
}
