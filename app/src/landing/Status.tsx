// Where the project stands, without decoration. The full record is docs/AUDIT.md; when a line here
// changes, it changes there first.
import { LIVE_ON, ONLY_TEST_NETWORKS } from "../chains";
import { REPO_URL } from "../lib/links";
import { useRoyalties } from "../viz/floorCheck";

const UNVERIFIED = [
  "The contracts, by a professional auditor. Reviews by AI agents find real faults, and they also miss some.",
  "The last review's detailed report. It called the checks at the hand-over to the multisig too weak. They have been rewritten since, and nobody but their author has reviewed the new ones.",
  "How it behaves on a public network, over weeks, with real people.",
  ...(LIVE_ON ? [] : ["An answer from the live Chainlink coordinator. On copies of Ethereum and Base Sepolia it accepted the request, but a copy cannot answer."]),
  "The web app with a real browser wallet, and the app's own security.",
];

export function Status() {
  const data = useRoyalties();
  const tried = data?.collections.filter((c) => c.works !== "");
  const count = (...works: string[]) => tried?.filter((c) => works.includes(c.works)).length ?? 0;
  const refuse = count("no");
  return (
    <section className="lp-section lp-status" aria-labelledby="status-title">
      <header className="lp-section-head">
        <p className="eyebrow">Status</p>
        <h2 id="status-title">Where this honestly stands.</h2>
      </header>
      <div className="status-heads">
        <div className="status-flag bad">
          <strong>Unaudited</strong>
          <span>No professional auditor has gone through the contracts. Do not use them with real money.</span>
        </div>
        <div className="status-flag warn">
          <strong>{!LIVE_ON ? "Not live yet" : ONLY_TEST_NETWORKS ? "On a test network" : "Live"}</strong>
          <span>
            {LIVE_ON ? `The contracts run on ${LIVE_ON}.` : "No public network runs it."}
            {(!LIVE_ON || ONLY_TEST_NETWORKS) && " The launch has been rehearsed from start to finish on a copy of Ethereum."}
          </span>
        </div>
        <div className="status-flag warn">
          <strong>An owner exists</strong>
          <span>It can change fees, price sources and random numbers after two public days. It cannot take money out of a budget or a pledge.</span>
        </div>
        <div className="status-flag">
          <strong>No token today</strong>
          <span>Nothing here is for sale, and nothing here is an investment or a promise of a price.</span>
        </div>
      </div>
      <div className="status-board">
        <div className="status-col">
          <h3>What has been checked</h3>
          <ul className="checked">
            <li>
              <strong>The whole launch, rehearsed on a copy of Ethereum.</strong> 19 transactions, then ownership handed to a contract that makes every change wait two days in public. A bid was opened
              for Milady, climbed for three days, and Milady #1 was sold into it.
            </li>
            {tried && (
              <li>
                <strong>{tried.length} real collections, tried with their real contracts.</strong> {count("sell", "send")} work as they are and {count("ask")} need one step by the project first. The NFTs of{" "}
                {count("locked")} cannot change hands at all at the moment{refuse > 0 && `, and ${refuse} refuse`}.
              </li>
            )}
            <li>
              <strong>Hostile reviews by AI agents.</strong> The latest ones did nothing but attack, and found three critical faults in new code. All three are fixed, and each has a test that would catch
              it again.
            </li>
            <li>
              <strong>More than 400 contract tests,</strong> among them long random runs across every contract at once. We then broke the code on purpose in 101 places: the tests noticed 98 of them at once, and the other three have a test of their own now.
            </li>
          </ul>
        </div>
        <div className="status-col">
          <h3>What nobody has checked</h3>
          <ul className="unverified">
            {UNVERIFIED.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="muted small">
        The full record, with every finding and every known limit: <a href={`${REPO_URL}/blob/main/docs/AUDIT.md`}>docs/AUDIT.md</a> and <a href={`${REPO_URL}/blob/main/SECURITY.md`}>SECURITY.md</a>.
      </p>
    </section>
  );
}
