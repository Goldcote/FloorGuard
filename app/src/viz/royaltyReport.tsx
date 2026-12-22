// The royalty report's two pictures: every collection as a circle, in three groups by how often its
// creators are paid, and which of the contracts let any marketplace move their tokens. Real past sales
// (lib/royalties.ts); the page's table has the same numbers for the keyboard and for screen readers.
import { useMemo, useRef, useState, type PointerEvent } from "react";
import { byPaid, ethText, isGated, paidToCreators, percentText, type PaidGroup, type PaidSum, type RoyaltyCollection, type RoyaltyData } from "../lib/royalties";
import { labelIn, packCollections, PAID_GROUPS, type Circle } from "./clusters";
import { useWidth } from "./motion";

export const GROUP_TEXT: Record<PaidGroup, string> = {
  rarely: "paid on 20% of their sales or fewer",
  sometimes: "somewhere in between",
  mostly: "paid on more than 80% of their sales",
};

/** From this width on the three groups stand side by side on one line. */
const IN_ROW = 820;
const TALLEST = 430;
const MIDDLE = 208;
const PAD = 24;
/** Half the width of `.chart-tip`. */
const HALF_TIP = 92;

export function RoyaltyClusters({ data, onPick }: { data: RoyaltyData; onPick: (collection: RoyaltyCollection) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, 1100);
  const [at, setAt] = useState<{ group: PaidGroup; index: number }>();
  const groups = useMemo(() => {
    const sums = byPaid(data.collections);
    return PAID_GROUPS.map((group) => ({ group, sum: sums[group], cluster: packCollections(sums[group].collections) }));
  }, [data]);
  const [rarely, sometimes, mostly] = groups.map((g) => g.cluster);
  const inRow = width >= IN_ROW;
  const tallest = Math.max(...groups.map((g) => g.cluster.height));
  const widest = Math.max(...groups.map((g) => g.cluster.width));
  // one scale for all three, so that a circle means the same everywhere
  const scale = inRow ? Math.min((width - MIDDLE - 3 * PAD) / (rarely.width + mostly.width), TALLEST / tallest) : Math.min(width / widest, TALLEST / tallest);
  const first = Math.round(rarely.width * scale + 2.5 * PAD);
  const second = Math.max(MIDDLE, Math.round(sometimes.width * scale + PAD));
  const columns = inRow ? `${first}px ${second}px minmax(0, 1fr)` : "minmax(0, 1fr)";
  const starts: Record<PaidGroup, number> = inRow ? { rarely: 0, sometimes: first, mostly: first + second } : { rarely: 0, sometimes: 0, mostly: 0 };

  const nearest = (event: PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>, group: (typeof groups)[number]) => {
    const frame = event.currentTarget.getBoundingClientRect();
    const [x, y] = [(event.clientX - frame.left) / scale, (event.clientY - frame.top) / scale];
    let best: { index: number; away: number } | undefined;
    group.cluster.circles.forEach((c, index) => {
      const away = Math.hypot(c.x - x, c.y - y) - c.r;
      if (away < 7 / scale && (!best || away < best.away)) best = { index, away };
    });
    return best?.index;
  };

  return (
    <div className="paid-groups" ref={box} style={{ gridTemplateColumns: columns }}>
      {groups.map((g) => {
        const { group, sum, cluster } = g;
        const on = at?.group === group ? at.index : undefined;
        const collection = on === undefined ? undefined : sum.collections[on];
        const [w, h] = [cluster.width * scale, cluster.height * scale];
        const largest = [...sum.collections].sort((a, b) => b.volume - a.volume).slice(0, 3);
        return (
          <figure key={group} className={`paid-group ${group}`}>
            <div className="paid-plot" style={{ height: Math.ceil(inRow ? tallest * scale : h) + 10 }}>
              <div className="chart" style={{ width: Math.ceil(w), height: Math.ceil(h) }}>
                <svg
                  width={Math.ceil(w)}
                  height={Math.ceil(h)}
                  role="img"
                  aria-label={`${sum.collections.length} collections, ${GROUP_TEXT[group]}. The most traded: ${largest.map((c) => c.name).join(", ")}. Every one is in the table below.`}
                  className={collection ? "pick" : undefined}
                  onPointerMove={(event) => {
                    if (event.pointerType === "touch") return;
                    const index = nearest(event, g);
                    setAt(index === undefined ? undefined : { group, index });
                  }}
                  onPointerLeave={(event) => event.pointerType !== "touch" && setAt(undefined)}
                  onClick={(event) => {
                    const index = nearest(event, g);
                    if (index === undefined) setAt(undefined);
                    // a finger has not pointed before it taps: the first tap shows, the second opens
                    else if (on === index) onPick(sum.collections[index]);
                    else setAt({ group, index });
                  }}
                >
                  {cluster.circles.map((c, i) => {
                    const { name, volume } = sum.collections[i];
                    const r = c.r * scale;
                    const room = r >= 46;
                    const label = labelIn(name, room ? r * 0.86 : r);
                    const lines = label?.lines ?? [];
                    const high = (label?.size ?? 0) * 1.12;
                    const top = c.y * scale - ((lines.length - 1) * high) / 2 + (label?.size ?? 0) * 0.35 - (room ? 8 : 0);
                    return (
                      <g key={sum.collections[i].address} className={on === i ? "on" : undefined}>
                        <circle cx={c.x * scale} cy={c.y * scale} r={Math.max(1.5, r - 0.75)} />
                        {lines.map((line, row) => (
                          <text key={row} x={c.x * scale} y={top + row * high} fontSize={label!.size}>
                            {line}
                          </text>
                        ))}
                        {label && room && (
                          <text className="traded" x={c.x * scale} y={top + lines.length * high + 3} fontSize={12}>
                            {ethText(volume)} ETH
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
                {collection && on !== undefined && (
                  <div className="chart-tip" style={tipPlace(cluster.circles[on], scale, starts[group], width)} role="status">
                    <strong>{collection.name}</strong>
                    <span>
                      {percentText(paidToCreators(collection) / collection.volume)} to creators: {ethText(paidToCreators(collection))} of {ethText(collection.volume)} ETH
                    </span>
                    <small>paid on {percentText(collection.paying)} of its sales</small>
                  </div>
                )}
              </div>
            </div>
            <figcaption>
              <strong className="paid-share">{percentText(sum.paid / sum.volume)}</strong>
              <span className="paid-of">
                to creators: {ethText(sum.paid)} of {ethText(sum.volume)} ETH
              </span>
              <span className="paid-who">
                <b>{sum.collections.length} collections</b> {GROUP_TEXT[group]}
              </span>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/** Above its circle, and never past the edge of the chart: `start` is where the circle's group begins. */
function tipPlace(circle: Circle, scale: number, start: number, width: number) {
  const middle = Math.min(Math.max(start + circle.x * scale, HALF_TIP), width - HALF_TIP);
  return { left: middle - start, top: Math.max(0, (circle.y - circle.r) * scale - 8) };
}

/** One dot for every collection of a group: full where the contract decides who may move its tokens. */
export function GateDots({ sum, who }: { sum: PaidSum; who: string }) {
  const dots = [...sum.collections].sort((a, b) => Number(isGated(b)) - Number(isGated(a)));
  return (
    <div className="gate-row">
      <p>
        <strong>
          {sum.gated === 0 ? "None" : sum.gated} of the {sum.collections.length}
        </strong>{" "}
        {who}
      </p>
      <div className="gate-dots" aria-hidden="true">
        {dots.map((c) => (
          <i key={c.address} className={isGated(c) ? "refuses" : undefined} title={c.name} />
        ))}
      </div>
    </div>
  );
}
