// The floor check's parts, shared by its page and the landing: finding a collection, choosing how much
// of its royalties to pledge, and the weeks as bars. The numbers are real past sales (lib/royalties.ts).
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { countText, ethText, loadRoyalties, searchCollections, type PledgeSum, type RoyaltyCollection, type RoyaltyData } from "../lib/royalties";
import { ticks } from "./curves";
import { useWidth } from "./motion";

export function useRoyalties(): RoyaltyData | undefined {
  // a file of this site: it never changes while the page is open
  return useQuery({ queryKey: ["royalties"], queryFn: loadRoyalties, staleTime: Infinity, gcTime: Infinity, retry: 2 }).data;
}

const day = (seconds: number, year = false) => new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: year ? "numeric" : undefined, timeZone: "UTC" });
export const periodText = (data: Pick<RoyaltyData, "from" | "to">) => `${day(data.from)} to ${day(data.to, true)}`;

/** A search box over the listed collections: type a name or paste a contract address. */
export function CollectionSearch({ data, onPick, placeholder = "Search a collection, or paste its address", label = "Collection" }: { data: RoyaltyData | undefined; onPick: (collection: RoyaltyCollection) => void; placeholder?: string; label?: string }) {
  const id = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const found = useMemo(() => (data ? searchCollections(data.collections, text) : []), [data, text]);
  const shown = open && text.trim() !== "" && data !== undefined;
  const pick = (collection: RoyaltyCollection) => {
    onPick(collection);
    setText("");
    setOpen(false);
    setActive(0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") return setOpen(false);
    if (found.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActive((n) => (n + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(found[Math.min(active, found.length - 1)]);
    }
  };
  return (
    <div className="find">
      <input
        type="search"
        role="combobox"
        aria-label={label}
        aria-expanded={shown}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={shown && found.length > 0 ? `${id}-${Math.min(active, found.length - 1)}` : undefined}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        // a click on an option lands first: its mousedown keeps the focus here
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <ul id={`${id}-list`} role="listbox" aria-label="Collections found" hidden={!shown}>
        {shown &&
          found.map((collection, i) => (
            <li
              key={collection.address}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(collection)}
            >
              <span>{collection.name}</span>
              <small>{ethText(collection.royalties.reduce((a, b) => a + b, 0))} ETH paid to creators</small>
            </li>
          ))}
        {shown && found.length === 0 && (
          <li className="none" role="option" aria-selected={false} aria-disabled="true">
            Not among the {data.collections.length} listed. Use your own numbers instead.
          </li>
        )}
      </ul>
    </div>
  );
}

/** How much of the royalties to pledge, 5% to 100%. */
export function ShareSlider({ share, onChange, label = "Share of royalties pledged to the floor" }: { share: number; onChange: (share: number) => void; label?: string }) {
  const id = useId();
  return (
    <div className="share-slider">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id}>{share}%</output>
      <input id={id} type="range" min={5} max={100} step={5} value={share} onChange={(event) => onChange(Number(event.target.value))} aria-valuetext={`${share} percent`} />
      <div className="share-marks">
        {[25, 50, 75, 100].map((mark) => (
          <button key={mark} type="button" className={share === mark ? "on" : undefined} aria-pressed={share === mark} onClick={() => onChange(mark)}>
            {mark}%
          </button>
        ))}
      </div>
    </div>
  );
}

/** A column whose top corners are rounded and whose foot is square. */
const column = (x: number, top: number, width: number, bottom: number, radius: number) => {
  const height = bottom - top;
  if (height <= 0) return "";
  const r = Math.min(radius, height, width / 2);
  return `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${bottom}Z`;
};

/** Thirteen weeks of creator earnings: the pledged part, and the part that stays with the project. */
export function RoyaltyBars({ sum, share, height = 230 }: { sum: PledgeSum; share: number; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, 520);
  const [at, setAt] = useState<number>();
  const [table, setTable] = useState(false);
  const m = { l: 40, r: 6, t: 22, b: 26 };
  const weeks = sum.weeks;
  const max = Math.max(...weeks.map((w) => w.royalties), 1e-9);
  const lines = ticks(0, max, 3);
  const top = Math.max(max, lines[lines.length - 1]);
  const y = (eth: number) => height - m.b - (eth / top) * (height - m.b - m.t);
  const band = Math.max(1, (width - m.l - m.r) / weeks.length);
  const bar = Math.min(24, band * 0.64);
  const x = (i: number) => m.l + band * i + (band - bar) / 2;
  const foot = height - m.b;
  const best = weeks.reduce((b, w, i) => (w.pledged > weeks[b].pledged ? i : b), 0);
  const hovered = at !== undefined ? weeks[at] : undefined;
  const digits = top < 0.1 ? 3 : top < 1 ? 2 : top < 5 ? 1 : 0;

  return (
    <figure className="royalty-bars">
      <figcaption>
        <span>ETH paid to creators each week</span>
        <span className="bars-key">
          <i className="to-floor" /> to the floor
          <i className="to-project" /> to the project
        </span>
      </figcaption>
      {table ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Week to</th>
                <th className="n">Royalties</th>
                <th className="n">Pledged</th>
                <th className="n">Floor</th>
                <th className="n">Floor NFTs</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((w) => (
                <tr key={w.to}>
                  <td>{day(w.to)}</td>
                  <td className="n">{ethText(w.royalties)}</td>
                  <td className="n">{ethText(w.pledged)}</td>
                  <td className="n">{ethText(w.floor)}</td>
                  <td className="n">{countText(w.nfts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart" ref={box}>
          <svg
            width={width}
            height={height}
            role="img"
            tabIndex={0}
            aria-label={`Creator earnings by week, ${share}% of them pledged. The best week put ${ethText(weeks[best].pledged)} ETH towards the floor. Use the arrow keys to read each week.`}
            onPointerLeave={() => setAt(undefined)}
            onBlur={() => setAt(undefined)}
            onKeyDown={(event) => {
              const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
              if (step === 0) return;
              event.preventDefault();
              setAt((n) => (n === undefined ? (step > 0 ? 0 : weeks.length - 1) : Math.min(weeks.length - 1, Math.max(0, n + step))));
            }}
          >
            <g className="axis">
              {lines.map((v) => (
                <g key={v}>
                  <line x1={m.l} x2={width - m.r} y1={y(v)} y2={y(v)} />
                  <text x={m.l - 8} y={y(v) + 4} textAnchor="end">
                    {v.toFixed(v === 0 ? 0 : digits)}
                  </text>
                </g>
              ))}
              {[0, Math.floor(weeks.length / 2), weeks.length - 1].map((i) => (
                <text key={i} x={m.l + band * (i + 0.5)} y={height - 7} textAnchor={i === weeks.length - 1 ? "end" : i === 0 ? "start" : "middle"} dx={i === 0 ? -bar / 2 : i === weeks.length - 1 ? bar / 2 : 0}>
                  {day(weeks[i].to)}
                </text>
              ))}
            </g>
            {weeks.map((w, i) => {
              // two parts of one column, with the surface showing between them
              const split = y(w.pledged);
              const whole = share >= 100;
              const gap = whole || foot - split < 1 ? 0 : 2;
              return (
                <g key={w.to} className={at === undefined || at === i ? "week" : "week dim"}>
                  {!whole && <path className="to-project" d={column(x(i), y(w.royalties), bar, split - gap, 4)} />}
                  <path className="to-floor" d={whole ? column(x(i), split, bar, foot, 4) : `M${x(i)},${foot}V${split}h${bar}V${foot}Z`} />
                  <rect className="hit" x={m.l + band * i} y={m.t - 10} width={band} height={foot - m.t + 10} onPointerMove={() => setAt(i)} onPointerDown={() => setAt(i)} />
                </g>
              );
            })}
          </svg>
          {hovered && at !== undefined && (
            <div className="chart-tip" style={{ left: Math.min(Math.max(x(at) + bar / 2, 92), width - 92), top: Math.max(0, y(hovered.royalties) - 12) }} role="status">
              <strong>{countText(hovered.nfts)} floor NFTs</strong>
              <span>
                {ethText(hovered.pledged)} of {ethText(hovered.royalties)} ETH, at a floor of {ethText(hovered.floor)}
              </span>
              <small>week to {day(hovered.to)}</small>
            </div>
          )}
        </div>
      )}
      <button type="button" className="link-btn" onClick={() => setTable(!table)}>
        {table ? "Show as a chart" : "Show as a table"}
      </button>
    </figure>
  );
}
