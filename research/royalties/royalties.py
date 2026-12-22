#!/usr/bin/env python3
"""What creators were paid on NFT sales, and how many floor NFTs that money is.

    python3 royalties.py fetch  sales.jsonl.gz --days 90 [--head BLOCK]   # reads Seaport's sale events
    python3 royalties.py lookup sales.jsonl.gz names.json                 # names, supplies, royalty recipients
    python3 royalties.py build  sales.jsonl.gz names.json --out DIR       # collections.csv and royalties.json

Python's standard library only, and any public Ethereum endpoint (set RPC_URL to use your own). README.md
in this directory says what is counted, what is not, and how far the numbers can be trusted.
"""
import argparse
import collections
import csv
import gzip
import json
import os
import statistics
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

RPC_URLS = os.environ.get("RPC_URL", "https://rpc.flashbots.net,https://rpc.mevblocker.io").split(",")

# OrderFulfilled(bytes32,address,address,address,(uint8,address,uint256,uint256)[],(uint8,address,uint256,uint256,address)[])
ORDER_FULFILLED = "0x9d9af8e38d66c62e2c12f0225249fd9d721c54b83f48d9352c97c6cacdcb6f31"
SEAPORT = [
    "0x0000000000000068F116a894984e2DB1123eB395",  # 1.6
    "0x00000000000000ADc04C56Bf30aC9d3c0aAF14dC",  # 1.5
]
WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"
OPENSEA_FEES = {
    "0x0000a26b00c1f0df003000390027140000faa719",
    "0x8de9c5a032463c561423387a9648c5c7bcc5bc90",
    "0x5b3256965e7c3cf26e11fcaf296dfc8807c01073",
}

# Contracts that hold the work of many artists, and one that calls itself a test: no floor to speak of.
LEFT_OUT = {
    "0xfbeef911dc5821886e1dda71586d90ed28174b7d",  # KnownOrigin
    "0xdfde78d2baec499fe18f2be74b6c287eed9511d7",  # BrainDrops
    "0xc143bbfcdbdbed6d454803804752a064a622c1f3",  # Async Blueprints
    "0x0000000222d40f1ae80791fdc42fa6eb5da6f80b",  # glitch Gallery
    "0xd3d9ddd0cf0a5f0bfb8f7fceae075df687eaebab",  # TEST NFT
}
LEFT_OUT_NAMES = ("Art Blocks",)  # all its contracts, whatever follows in the name

# Where a contract's own name is not how people write it.
CALLED = {
    "PudgyPenguins": "Pudgy Penguins",
    "LilPudgys": "Lil Pudgys",
    "BoredApeYachtClub": "Bored Ape Yacht Club",
    "MutantApeYachtClub": "Mutant Ape Yacht Club",
    "TheDelMundos": "The DelMundos",
    "ApuApustajas": "Apu Apustajas",
    "Cryptovoxels Parcel": "Voxels Parcels",
    "Milady": "Milady Maker",
    "mfer": "mfers",
    "AcclimatedMoonCats": "Acclimated MoonCats",
    "BoredApeKennelClub": "Bored Ape Kennel Club",
    "PudgyPresent": "Pudgy Present",
}

DAY = 86_400
BLOCKS_PER_DAY = 7_200
WEEK = 7 * DAY


# ---------------------------------------------------------------- reading the chain


class TooManyLogs(Exception):
    pass


def rpc(payload, turn=0, timeout=60):
    request = urllib.request.Request(
        RPC_URLS[turn % len(RPC_URLS)],
        data=json.dumps(payload).encode(),
        headers={"content-type": "application/json", "accept-encoding": "gzip", "user-agent": "royalties.py"},
    )
    try:
        response = urllib.request.urlopen(request, timeout=timeout)
        body = response.read()
        if response.headers.get("content-encoding") == "gzip":
            body = gzip.decompress(body)
        return json.loads(body)
    except urllib.error.HTTPError as error:
        return {"error": error.read()[:300].decode(errors="ignore")}


def call(method, params, turn=0, tries=7):
    error = None
    for attempt in range(tries):
        try:
            answer = rpc({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, turn + attempt)
            if isinstance(answer, dict) and answer.get("result") is not None:
                return answer["result"]
            error = str(answer.get("error") if isinstance(answer, dict) else answer)[:200]
            if "10000" in error:
                raise TooManyLogs(error)
        except TooManyLogs:
            raise
        except Exception as problem:  # a public endpoint refusing or timing out: try the next one
            error = str(problem)[:200]
        time.sleep(1.0 * (attempt + 1))
    raise RuntimeError(error)


def sale_logs(first, last, turn):
    try:
        query = {"fromBlock": hex(first), "toBlock": hex(last), "address": SEAPORT, "topics": [ORDER_FULFILLED]}
        return call("eth_getLogs", [query], turn)
    except TooManyLogs:
        middle = (first + last) // 2
        return sale_logs(first, middle, turn) + sale_logs(middle + 1, last, turn + 1)


def decode(log):
    """The offerer, the recipient, what was offered and what was asked for it."""
    data = log["data"][2:]

    def number(i):
        return int(data[i * 64 : (i + 1) * 64], 16)

    def address(i):
        return "0x" + data[i * 64 + 24 : (i + 1) * 64]

    offer_at, asked_at = number(2) // 32, number(3) // 32
    offer = []
    for k in range(number(offer_at)):
        at = offer_at + 1 + k * 4
        offer.append((number(at), address(at + 1), number(at + 2), number(at + 3)))
    asked = []
    for k in range(number(asked_at)):
        at = asked_at + 1 + k * 5
        asked.append((number(at), address(at + 1), number(at + 2), number(at + 3), address(at + 4)))
    return "0x" + log["topics"][1][26:], address(1), offer, asked


def currency(item):
    if item[0] == 0:
        return "ETH"
    return "WETH" if item[1] == WETH else item[1]


def sales_in(logs):
    """One line per filled order that has NFTs on one side and one currency on the other."""
    for log in logs:
        try:
            offerer, recipient, offer, asked = decode(log)
        except Exception:
            continue
        nfts = [item for item in offer if item[0] >= 2]
        if nfts:  # a listing: the offerer sells
            money = [item for item in asked if item[0] < 2]
            kind, seller, buyer = "L", offerer, recipient
            total = sum(item[3] for item in money)
            paid = [(item[4], item[3]) for item in money if item[4] != offerer]
        else:  # an offer that was accepted: the offerer buys, and the fees come out of the offer
            money = [item for item in offer if item[0] < 2]
            nfts = [item[:4] for item in asked if item[0] >= 2]
            kind, seller, buyer = "O", recipient, offerer
            total = sum(item[3] for item in money)
            paid = [(item[4], item[3]) for item in asked if item[0] < 2]
        coins = {currency(item) for item in money}
        if not nfts or len(coins) != 1:
            continue
        yield [
            int(log["blockNumber"], 16),
            log["transactionHash"],
            kind,
            coins.pop(),
            str(total),
            seller,
            buyer,
            [[item[0], item[1], str(item[2]), item[3]] for item in nfts],
            [[to, str(amount)] for to, amount in paid],
        ]


def fetch(args):
    head = args.head or int(call("eth_blockNumber", []), 16)
    start = head - int(args.days * BLOCKS_PER_DAY)

    def time_of(block):
        return int(call("eth_getBlockByNumber", [hex(block), False])["timestamp"], 16)

    meta = {"head": head, "start": start, "ts_head": time_of(head), "ts_start": time_of(start)}
    with open(args.sales + ".meta.json", "w") as f:
        json.dump(meta, f)
    span = 1_500
    ranges = [(first, min(first + span - 1, head)) for first in range(start, head + 1, span)]
    count = 0
    with gzip.open(args.sales, "wt") as f, ThreadPoolExecutor(args.workers) as pool:
        waiting = [pool.submit(sale_logs, first, last, i) for i, (first, last) in enumerate(ranges)]
        for done, future in enumerate(as_completed(waiting), 1):
            for sale in sales_in(future.result()):
                f.write(json.dumps(sale, separators=(",", ":")) + "\n")
                count += 1
            if done % 25 == 0 or done == len(ranges):
                print(f"{done} of {len(ranges)} block ranges, {count} sales", flush=True)


# ---------------------------------------------------------------- counting


def read_sales(path):
    """Single ERC-721 tokens sold for ETH or WETH, each once per transaction.

    Accepting an offer shows up as two filled orders for the same token: the buyer's offer, which pays the
    fees, and the seller's side, which only says what is left. The one with the larger amount counts.
    """
    best = {}
    with gzip.open(path, "rt") as f:
        for line in f:
            block, tx, _, coin, total, seller, buyer, items, paid = json.loads(line)
            if coin not in ("ETH", "WETH") or len(items) != 1 or items[0][0] not in (2, 4) or int(total) <= 0:
                continue
            seller, buyer = seller.lower(), buyer.lower()
            key = (tx, items[0][1].lower(), items[0][2])
            rank = (seller != buyer, int(total))
            if key not in best or rank > best[key][0]:
                fees = [(to.lower(), int(amount)) for to, amount in paid if to.lower() not in (seller, buyer)]
                best[key] = (rank, block, seller, buyer, int(total) / 1e18, fees)
    for (_, collection, token), (_, block, seller, buyer, price, fees) in best.items():
        if seller != buyer:  # not sold to the seller's own address
            yield collection, token, block, seller, buyer, price, fees


def marketplaces(per_collection, names):
    """Addresses paid in five collections or more that are nobody's creator address.

    A creator's address is the one some collection names as its royalty recipient (ERC-2981), or it is paid
    on nearly every sale of at least one collection. A marketplace's or an aggregator's address turns up in
    many collections, only on the sales that were made there.
    """
    creators = {info.get("royaltyTo", "").lower() for info in names.values()}
    seen = collections.Counter()
    for data in per_collection.values():
        for to, (times, _) in data["paid"].items():
            seen[to] += 1
            if data["sales"] >= 30 and times >= 0.8 * data["sales"]:
                creators.add(to)
    return {to for to, times in seen.items() if times >= 5 and to not in creators}


def bought_back(data, owner):
    """How many of its own NFTs a project bought on the market, and for how much. Its own wallets are the
    address that got the most of the royalties and the contract's owner. If they sold as many as they
    bought, or more, they were trading: that counts as none. An NFT they bought twice is one NFT."""
    own = {wallet for wallet in [*data["recipients"][:1], owner] if wallet}
    bought = [purchase for wallet in own for purchase in data["bought"].get(wallet, [])]
    if len(bought) <= sum(data["sold"][wallet] for wallet in own):
        return 0, 0.0
    return len({token for token, _ in bought}), sum(eth for _, eth in bought)


def quantile(values, share):
    values = sorted(values)
    at = (len(values) - 1) * share
    low = int(at)
    high = min(low + 1, len(values) - 1)
    return values[low] + (values[high] - values[low]) * (at - low)


def floor_of(prices):
    """The cheap end of a week's sales: the 10th percentile, after leaving out the sales below a quarter of
    the median, which are transfers between friends or one's own wallets more often than sales."""
    if len(prices) < 3:
        return None
    middle = statistics.median(prices)
    return quantile([p for p in prices if p >= middle / 4], 0.10)


def count(path, names):
    with open(path + ".meta.json") as f:
        meta = json.load(f)
    seconds_per_block = (meta["ts_head"] - meta["ts_start"]) / (meta["head"] - meta["start"])
    weeks = -(-(meta["ts_head"] - meta["ts_start"]) // WEEK)
    out = {}
    for collection, token, block, seller, buyer, price, fees in read_sales(path):
        data = out.setdefault(
            collection,
            {
                "sales": 0,
                "volume": 0.0,
                "tokens": set(),
                "paid": collections.defaultdict(lambda: [0, 0.0]),
                "bought": collections.defaultdict(list),
                "sold": collections.Counter(),
                "prices": [[] for _ in range(weeks)],
                "fees": [[] for _ in range(weeks)],
            },
        )
        # weeks count back from the last block, so only the first one can be short
        ago = (meta["head"] - block) * seconds_per_block
        week = weeks - 1 - min(weeks - 1, int(ago // WEEK))
        data["sales"] += 1
        data["volume"] += price
        data["tokens"].add(token)
        data["bought"][buyer].append((token, price))
        data["sold"][seller] += 1
        data["prices"][week].append(price)
        fees = [(to, amount / 1e18) for to, amount in fees if to not in OPENSEA_FEES]
        data["fees"][week].append((price, fees))
        for to in {to for to, _ in fees}:
            data["paid"][to][0] += 1
        for to, amount in fees:
            data["paid"][to][1] += amount
    skip = marketplaces(out, names)
    for data in out.values():
        data["weekly"] = [sum(a for _, fees in week for to, a in fees if to not in skip) for week in data["fees"]]
        data["creator"] = sum(data["weekly"])
        paying = [(p, sum(a for to, a in fees if to not in skip)) for week in data["fees"] for p, fees in week]
        rates = [amount / price for price, amount in paying if amount > 0]
        data["paying"] = len(rates) / data["sales"]
        data["rate"] = statistics.median(rates) if rates else 0
        data["recipients"] = [to for to, _ in sorted(data["paid"].items(), key=lambda x: -x[1][1]) if to not in skip]
        floors = [floor_of(prices) for prices in data["prices"]]
        # a week with nothing but transfers at a symbolic price has no floor of its own
        usual = statistics.median([f for f in floors if f] or [0])
        floors = [f if f and f >= usual / 4 else None for f in floors]
        known = next((f for f in floors if f), None)
        for i, floor in enumerate(floors):
            known = floor or known
            floors[i] = known
        data["floors"] = floors
        data["nfts"] = sum(r / f for r, f in zip(data["weekly"], floors) if f)
    return meta, out, skip


# ---------------------------------------------------------------- names


LOOKUPS = {
    "name": "0x06fdde03",
    "supply": "0x18160ddd",
    "owner": "0x8da5cb5b",
    "royalty": "0x2a55205a" + format(1, "064x") + format(10**18, "064x"),
    "validator": "0x098144d4",
}


def readable(name):
    """The name without decorative letters or invisible characters."""
    name = "".join(c for c in unicodedata.normalize("NFKC", name) if unicodedata.category(c) != "Cf").strip()
    return CALLED.get(name, name)


def text(answer):
    data = bytes.fromhex(answer[2:])
    if len(data) >= 64 and int.from_bytes(data[:32], "big") == 32:
        data = data[64 : 64 + int.from_bytes(data[32:64], "big")]
    return data.rstrip(b"\0").decode("utf8", "replace").strip()


def lookup(args):
    _, counted, _ = count(args.sales, {})
    by_volume = sorted(counted, key=lambda c: -counted[c]["volume"])[:900]
    by_creator = sorted(counted, key=lambda c: -counted[c]["creator"])[:900]
    wanted = list(dict.fromkeys(by_volume + by_creator))
    groups = [wanted[i : i + 5] for i in range(0, len(wanted), 5)]

    def ask(job):
        turn, group = job
        batch = [
            {
                "jsonrpc": "2.0",
                "id": f"{collection}|{what}",
                "method": "eth_call",
                "params": [{"to": collection, "data": data}, "latest"],
            }
            for collection in group
            for what, data in LOOKUPS.items()
        ]
        for attempt in range(8):
            try:
                answers = rpc(batch, turn + attempt)
                refused = [a for a in answers if "error" in a and "limit" in str(a["error"]).lower()]
                if isinstance(answers, list) and not refused:
                    return answers
            except Exception:
                pass
            time.sleep(1 + attempt)
        return []

    names = collections.defaultdict(dict)
    with ThreadPoolExecutor(4) as pool:
        for answers in pool.map(ask, enumerate(groups)):
            for answer in answers:
                collection, what = answer["id"].split("|")
                value = answer.get("result")
                if not value or value == "0x":
                    continue
                if what == "name":
                    names[collection]["name"] = text(value)
                elif what == "supply":
                    supply = int(value[:66], 16)
                    names[collection]["supply"] = supply if supply < 10**9 else None
                elif what in ("owner", "validator"):
                    names[collection][what] = "0x" + value[26:66]
                elif len(value) >= 130:
                    names[collection]["royaltyTo"] = "0x" + value[26:66]
    with open(args.names, "w") as f:
        json.dump(names, f)
    print(f"{len(names)} of {len(wanted)} collections answered")


# ---------------------------------------------------------------- the published files


def build(args):
    with open(args.names) as f:
        names = json.load(f)
    meta, counted, skip = count(args.sales, names)
    works = {}
    if args.compat:
        with open(args.compat) as f:
            works = {row["address"].lower(): row["works"] for row in csv.DictReader(f)}

    volume = sum(c["volume"] for c in counted.values())
    creator = sum(c["creator"] for c in counted.values())
    print(f"{sum(c['sales'] for c in counted.values()):,} sales in {len(counted):,} collections, {volume:,.0f} ETH")
    paid = sum(1 for c in counted.values() if c["creator"] > 0)
    print(f"creators of {paid:,} collections were paid {creator:,.1f} ETH, {100 * creator / volume:.2f}% of it")
    for least in (0.1, 1, 5, 10):
        print(f"  {sum(1 for c in counted.values() if c['creator'] >= least)} collections with {least} ETH or more")
    print(f"{len(skip)} addresses left out as marketplace or aggregator fees: {', '.join(sorted(skip))}")

    rows, shared = [], []
    for address, data in counted.items():
        info = names.get(address, {})
        name = readable(info.get("name", ""))
        if data["sales"] < 30 or not name or not data["floors"][-1]:
            continue
        if address in LEFT_OUT or name.startswith(LEFT_OUT_NAMES):
            continue
        floor = statistics.median(f for f in data["floors"] if f)
        if floor < args.floor:
            continue
        # contracts shared by several artists have no floor to speak of
        if len([to for to in data["recipients"] if data["paid"][to][0] >= 3]) > 3:
            shared.append(name)
            continue
        # Turned over more than three times in 90 days: traded for something else than the NFTs. Where a
        # contract does not say how many tokens exist, those that were sold stand in for them. There are
        # never more of those, so that test can only be stricter.
        supply = info.get("supply") or 0
        if data["sales"] > 3 * (supply or len(data["tokens"])):
            continue
        rows.append(
            {
                "address": address,
                "name": name,
                "sales": data["sales"],
                "volume_eth": round(data["volume"], 3),
                "creator_eth": round(data["creator"], 4),
                "sales_that_paid_creator": round(data["paying"], 3),
                "creator_rate": round(data["rate"], 4),
                "floor_eth": round(floor, 5),
                "floor_nfts": round(data["nfts"], 1),
                "supply": supply,
                "works": works.get(address, ""),
                "weekly_creator_eth": [round(x, 4) for x in data["weekly"]],
                "weekly_floor_eth": [round(x or 0, 5) for x in data["floors"]],
            }
        )
    print(f"left out as shared by several artists: {', '.join(shared)}")
    # Those whose creators earned something, and the busy ones that show how little it can be. Where not even
    # one sale in a hundred paid, the project most likely asks for no royalty, and nothing is missing.
    chosen = [r for r in rows if r["creator_eth"] >= args.least or (r["volume_eth"] >= args.busy and r["sales_that_paid_creator"] >= 0.01)]
    chosen.sort(key=lambda r: (-r["creator_eth"], -r["volume_eth"]))

    back = {r["name"]: bought_back(counted[r["address"]], names[r["address"]].get("owner", "").lower()) for r in chosen}
    back = {name: own for name, own in sorted(back.items(), key=lambda x: -x[1][1]) if own[0]}
    back_tokens, back_eth = (sum(column) for column in zip(*back.values())) if back else (0, 0.0)
    print(f"{len(back)} of {len(chosen)} projects bought back their own: {back_tokens:,} NFTs for {back_eth:,.1f} ETH")
    print("  " + ", ".join(f"{name} {tokens} for {eth:.2f}" for name, (tokens, eth) in back.items()))

    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "collections.csv"), "w", newline="") as f:
        fields = list(chosen[0])
        writer = csv.DictWriter(f, fields)
        writer.writeheader()
        for row in chosen:
            writer.writerow({k: " ".join(map(str, v)) if isinstance(v, list) else v for k, v in row.items()})
    with open(os.path.join(args.out, "royalties.json"), "w") as f:
        json.dump(
            {
                "from": meta["ts_start"],
                "to": meta["ts_head"],
                "firstBlock": meta["start"],
                "lastBlock": meta["head"],
                "sales": sum(c["sales"] for c in counted.values()),
                "volumeEth": round(volume),
                "creatorEth": round(creator, 1),
                "boughtBack": {"collections": len(back), "tokens": back_tokens, "eth": round(back_eth, 1)},
                "collections": [
                    {
                        "address": r["address"],
                        "name": r["name"],
                        "sales": r["sales"],
                        "volume": r["volume_eth"],
                        "paying": r["sales_that_paid_creator"],
                        "supply": r["supply"],
                        "works": r["works"],
                        "royalties": r["weekly_creator_eth"],
                        "floors": r["weekly_floor_eth"],
                    }
                    for r in chosen
                ],
            },
            f,
            separators=(",", ":"),
            ensure_ascii=False,
        )
    print(f"{len(chosen)} collections written to {args.out}")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(required=True)
    p = commands.add_parser("fetch")
    p.add_argument("sales")
    p.add_argument("--days", type=float, default=90)
    p.add_argument("--head", type=int)
    p.add_argument("--workers", type=int, default=6)
    p.set_defaults(run=fetch)
    p = commands.add_parser("lookup")
    p.add_argument("sales")
    p.add_argument("names")
    p.set_defaults(run=lookup)
    p = commands.add_parser("build")
    p.add_argument("sales")
    p.add_argument("names")
    p.add_argument("--out", default=".")
    p.add_argument("--compat", help="compatibility.csv: address,works")
    p.add_argument("--least", type=float, default=0.25, help="ETH paid to creators to be listed")
    p.add_argument("--floor", type=float, default=0.005, help="smallest floor in ETH to be listed")
    p.add_argument("--busy", type=float, default=50, help="ETH traded to be listed with less than that")
    p.set_defaults(run=build)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    sys.exit(main())
