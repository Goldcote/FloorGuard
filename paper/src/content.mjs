// The FloorGuard design paper as structured blocks, and the only source of its text.
// docs/FLOORGUARD-V1.md, the PDF and the Word file are all built from this file.

const GH = 'https://github.com/Goldcote/FloorGuard/blob/main/';
export const L = {
  repo: 'https://github.com/Goldcote/FloorGuard',
  readme: GH + 'README.md',
  sec: GH + 'SECURITY.md',
  secLook: GH + 'SECURITY.md#before-you-put-money-behind-a-collection',
  secWho: GH + 'SECURITY.md#who-can-do-what-in-the-core',
  arch: GH + 'docs/ARCHITECTURE.md',
  audit: GH + 'docs/AUDIT.md',
  econ: GH + 'docs/ECONOMICS-REVIEW.md',
  fair: GH + 'docs/FAIRNESS.md',
  launch: GH + 'docs/LAUNCH.md',
  collections: GH + 'docs/FOR-COLLECTIONS.md',
  testnet: GH + 'docs/TESTNET.md',
  v01: GH + 'docs/WHITEPAPER-v0.1.md',
  royalties: GH + 'research/royalties/README.md',
  keeper: GH + 'keeper/README.md',
  first: 'https://github.com/Goldcote/FloorGuard/issues/new?template=pledge.yml',
  demo: 'https://goldcote.github.io/FloorGuard/',
  article: 'https://x.com/captainPURU/status/1825613065502462081',
  coindesk: 'https://www.coindesk.com/tech/2026/10/13/once-largest-ethereum-nft-marketplace-blur-is-shutting-down-after-volumes-collapse-99',
  magiceden: 'https://crypto.news/nft-marketplace-magic-eden-exits-bitcoin-evm-trading/',
  protos: 'https://protos.com/pudgy-penguins-parent-firm-shuts-down-its-own-blockchain/',
  decrypt: 'https://decrypt.co/125410/opensea-no-fee-pro-marketplace-nft-rewards',
  sea1: 'https://theblock.co/post/375195/opensea-sets-sea-token-launch-for-q1-2026-with-50-of-revenue-at-launch-earmarked-for-buybacks',
  sea2: 'https://www.theblock.co/post/393824/opensea-delays-sea-token-launch-offers-no-new-date',
  biggo: 'https://finance.biggo.com/news/e5c1ade0-2587-4153-8ad6-65e46f665b38',
  punk: 'https://www.bankless.com/read/punkstrategy-buys-cryptopunks',
  strategy: 'https://www.bankless.com/read/nftstrategy-extending-punkstrategy',
};

export const META = {
  title: 'FloorGuard v1.1',
  edition: 'December 2026',
  headline: ['Royalties that', 'buy the floor.'],
  subtitle: 'How an NFT collection gets a standing buyer of its own, and what that buyer can and cannot do',
  kicker: 'Design paper · December 2026',
  intro: `It replaces the edition of October 2026 and the [v0.1 concept draft](${L.v01}). Every mechanism described here exists in the repository, and every number about it comes from a test, a model, a review or a dataset there.`,
  status: [
    `The code is an unaudited prototype. No public network runs it yet. The launch on Ethereum has been rehearsed from start to finish on a copy of it.`,
    `It has been through nineteen reviews by AI agents, of its contracts, its economics and its web app. None of them is a professional audit, and the last one is not closed. [AUDIT.md](${L.audit}) records them all.`,
    'A first launch would hold the core only: pledges, budgets, floor bids and the vault. The games, the lottery and the paid raffles of the full version are regulated or prohibited in many places.',
    'This paper is for people who might pledge, build or audit, not for anyone deciding whether to put money in. **There is no token today and nothing to buy.**',
  ],
};

export const PARTS = [
  { n: 'I', title: 'The case', line: 'Why royalties should buy the floor of the collection that earns them, and why now.' },
  { n: 'II', title: 'The machine', line: 'How a pledge, a climbing bid and a vault work, and what else the repository holds.' },
  { n: 'III', title: 'The limits', line: 'What it can buy, what it cannot do, who controls what, and what a launch takes.' },
  { n: 'IV', title: 'Build it with us', line: 'Eleven open problems, a roadmap without dates, and where to start.' },
];

export const BLOCKS = [
  { t: 'part', part: 0 },

  // 1
  { t: 'h1', n: 1, title: 'Summary', newPage: false },
  { t: 'lead', md: 'NFT collections have lost their buyers. The venues of the last cycle paid people to list lower and trade faster, stopped paying the creators, and some of them are now closing. FloorGuard starts from what is left and still flows: **royalties that are paid today can buy the floor of the collection that earns them.**' },
  { t: 'p', md: 'It takes four parts, and a first launch would hold nothing else:' },
  { t: 'ul', items: [
    '**A Floor Pledge.** A project creates an address and makes it the royalty address of its collection. Whatever arrives is split. The share the project has pledged goes into a budget for the collection, the rest goes to the project. The share can be raised any day, and lowered only with 30 days’ public notice.',
    '**A budget for each collection.** It can be spent on that collection’s own tokens and on nothing else, whoever owns the contracts.',
    '**A climbing bid.** A standing offer for any token of the collection. It starts at almost nothing and climbs until a holder sells into it. So it finds the lowest price somebody will take, without being told, and without a price feed anybody could push.',
    '**A vault with a moving lock.** What the bid buys is locked for at least 90 days. After that a daily random draw decides what may leave, only if the month’s median floor is at or above what was paid, and never more than 5% of a collection’s holdings in a week. It leaves by public auction, and the proceeds go back into the same budget.',
  ] },
  { t: 'p', md: 'Nobody has to move anywhere for this. It works with the marketplaces that exist, as long as they pay the royalty. For holders there is nothing to join and nothing to buy.' },
  { t: 'stats', items: [
    ['40 sales', 'pay for one token to be bought, with a 5% royalty and half of it pledged'],
    ['460 ETH', 'was paid to the creators of 4,068 collections in the 90 days to 22 December 2026'],
    ['1.0001×', 'the floor is the most the bid paid in a simulated year in which sellers compete'],
    ['Nobody', 'can take money out of a budget, whoever owns the contracts'],
  ] },
  { t: 'p', md: 'The honest headline has not changed since October: **this is a small and steady extra buyer, not a price.** A collection with a thousand sales a year that pay a 5% royalty, half of it pledged, gets about 25 of its tokens bought in that year. The buyer takes the cheapest ones, keeps them, and is always there. It does not hold up a floor on its own, and nothing in this paper says that it does.' },
  { t: 'p', md: 'The repository also holds a **full version**: a marketplace without listings, prediction markets, games, a lottery, raffles and licences, each a source of fees for the same budgets. It is built and tested and runs in the demo. None of it would be part of a first launch. Section 8 describes it, with its risks.' },
  { t: 'h2', title: 'What is new in this edition' },
  { t: 'ul', items: [
    '**Royalties first.** In October the budgets were filled by the fees of a marketplace that nobody trades on yet. A pledge fills them from the trading that already happens elsewhere.',
    '**A bid that never jumps.** Hostile reviews in December broke the bid in several ways that all had one cause. The rule that replaced it is shorter and stronger (section 6).',
    '**An owner with less power.** Whoever owns the contracts can no longer redirect a budget. On a real network it has to be a multisig behind a public wait of at least two days (section 11).',
    '**A rehearsed launch, and royalties that were counted.** The deployment ran from start to finish on a copy of Ethereum, and what creators are paid is read from the chain and no longer assumed (sections 10 and 12).',
  ] },
  { t: 'shot', img: 'app-landing', route: '/', caption: 'The web app’s front page: pick a collection, and see what its royalties of the last 90 days would have bought.' },

  // 2
  { t: 'h1', n: 2, title: 'Why now', newPage: false },
  { t: 'lead', md: `**The venues of the last cycle are leaving.** Blur was once the largest NFT marketplace on Ethereum. Its website has closed; its monthly volume had fallen from about $1.43 billion in March 2023 to under $7 million in March 2026 ([CoinDesk](${L.coindesk})). Magic Eden said in February that it would give up its Ethereum marketplace ([crypto.news](${L.magiceden})). In October Abstract, the network built by the company behind Pudgy Penguins, announced that it will shut down ([Protos](${L.protos})).` },
  { t: 'fig', id: 'context', alt: 'On the left Blur’s monthly volume: $1.43 billion in March 2023, under $7 million in March 2026. On the right a timeline: OpenSea Pro in 2023; in 2026 Magic Eden’s announcement in February, OpenSea’s delay in March, Abstract’s announcement on 6 October and Blur’s on 12 October; and at its end 460 ETH of royalties paid on Seaport in the 90 days to 22 December.', caption: 'What ends and what still flows. Blur’s monthly volume (CoinDesk) and the events of the past years, to the royalties counted for this paper.' },
  { t: 'p', md: `OpenSea remains, and has other plans for its revenue. In 2023 it answered Blur with a marketplace that charged no fee and rewarded trading ([Decrypt](${L.decrypt})). For 2026 it announced a token, with half of the platform’s revenue at launch set aside for buying that token back ([The Block](${L.sea1})), and in March it put the launch off without a new date ([The Block](${L.sea2})).` },
  { t: 'quote', md: 'A venue’s revenue can buy the venue’s own token. FloorGuard is the opposite bet: what a collection earns buys the floor of that collection.' },
  { t: 'h2', title: '2.1 What still flows' },
  { t: 'p', md: `The market is small. In the week to 19 December 2026 people bought NFTs for about $24 million on all networks, $10.5 million of it on Ethereum, according to CryptoSlam ([BigGo Finance](${L.biggo})). But royalties are still being paid in it. We counted the sales on Seaport, the exchange behind OpenSea, in the 90 days to 22 December: 853,325 sales for 39,718 ETH, in 8,807 collections. The creators of 4,068 were paid **460 ETH**.` },
  { t: 'p', md: `That money is unevenly spread. The old blue chips earn little from trading: creators were paid on 4% of the sales of Pudgy Penguins, on 7% of those of Bored Apes and on 3% of those of Azuki. A class of newer collections is paid on almost every sale, because their contracts only trade where royalties are honoured. It is nearly all or nothing: of the 121 collections we list, 78 were paid on more than 80% of their sales and 36 on 20% or fewer. The 78 are the ones this paper is about. Section 10 says what their royalties would buy, and [research/royalties](${L.royalties}) how it was counted.` },
  { t: 'h2', title: '2.2 Other answers to the same question' },
  { t: 'p', md: `The oldest answer is the team’s own wallet. In those 90 days 28 of the 121 projects bought back NFTs of their own collection, for **56 ETH**. That lasts as long as somebody keeps doing it, the NFTs end up with the team, and holders have only its word. A pledge is the same act, made into a rule.` },
  { t: 'p', md: `Since September 2025 there has been another kind of machine that buys floors: a token whose trading fee pays for NFTs. PunkStrategy takes 10% of every trade of its token, buys the cheapest CryptoPunk with it, lists it again at a higher price, and spends what the sale brings on buying and burning the token ([Bankless](${L.punk})). NFTStrategy did the same for five more collections, with 1% of every trade going to their creators ([Bankless](${L.strategy})). The two ideas differ in where the money comes from and where it ends up:` },
  { t: 'table', widths: [0.24, 0.38, 0.38], head: ['', 'Strategy tokens', 'FloorGuard'], rows: [
    ['The money comes from', 'people trading the token', 'the collection’s own royalties'],
    ['What it buys', 'the cheapest NFT on offer', 'the NFT of whoever accepts the climbing bid first'],
    ['Then the NFT is', 'listed again at a higher price', 'locked for at least 90 days, then auctioned'],
    ['The proceeds', 'buy and burn the token', 'buy the next NFT'],
    ['It runs as long as', 'people trade the token', 'sales of the collection pay a royalty'],
    ['What there is to hold', 'the token', 'the NFTs. There is nothing else'],
  ] },
  { t: 'h2', title: '2.3 Where the idea comes from' },
  { t: 'p', md: `FloorGuard began as a [2024 article](${L.article}) proposing a “DeFi primitive to counter zero-royalty NFT trading venues and preserve NFT floors”. The October edition of this paper turned that into code, with a marketplace of its own in the middle. This edition turns it around: the money comes from where the trading already is.` },
  { t: 'sources', items: [
    ['CoinDesk, 13 October 2026: Blur is shutting down after volumes collapse', L.coindesk],
    ['crypto.news: Magic Eden exits Bitcoin and EVM trading', L.magiceden],
    ['Protos: Pudgy Penguins’ parent firm shuts down its own blockchain', L.protos],
    ['Decrypt: OpenSea launches a zero-fee Pro marketplace with rewards', L.decrypt],
    ['The Block: OpenSea sets SEA token launch for Q1 2026, 50% of revenue for buybacks', L.sea1],
    ['The Block: OpenSea delays SEA token launch, offers no new date', L.sea2],
    ['BigGo Finance, 19 December 2026, with CryptoSlam’s figures for the week', L.biggo],
    ['Bankless, 9 September 2025: PunkStrategy', L.punk],
    ['Bankless, 18 September 2025: NFTStrategy', L.strategy],
  ] },

  // 3
  { t: 'h1', n: 3, title: 'The problem, stated precisely', newPage: false },
  { t: 'lead', md: 'A collection’s **floor** is the cheapest price at which anyone will sell a token. It matters beyond its own number: it sets the cost of joining a community, the collateral value of every token in it, and the mood of its holders. Three things push it down.' },
  { t: 'cards', cols: 3, items: [
    ['Sellers compete, buyers don’t.', 'Whoever wants out lists just below the lowest price, and that is the new reference. Offers to buy are thinner and quieter.'],
    ['Venues paid for undercutting.', 'Point programmes rewarded listing at or below the floor, and volume at any price. Holders sold to each other for the points.'],
    ['Royalties rarely come back as a bid.', 'Where creators are still paid, the money goes to a wallet. Some teams buy back with it, when they like and for as long as they like.'],
  ] },
  { t: 'p', md: '**What a contract can do about it.** It cannot create demand for art that nobody wants. It can keep a promise about money: that a share of what a collection earns buys its own cheapest tokens, by a rule everybody can read, and that nobody can take it back. That is all FloorGuard claims.' },

  // 4
  { t: 'h1', n: 4, title: 'Design principles', newPage: false },
  { t: 'p', md: 'Few of these were obvious at the start. Most were learned from reviews that broke an earlier version.' },
  { t: 'cards', cols: 2, numbered: true, items: [
    ['Use money that already flows.', 'A royalty is paid today, on marketplaces that exist. Nobody has to change where they trade for the floor to get a buyer.'],
    ['Budgets never mix.', 'Each collection has its own. Its royalties buy its tokens and nobody else’s.'],
    ['Buy without being told the price.', 'A bid that climbs until somebody takes it cannot be misled by a price feed, because it reads none. (Section 6.)'],
    ['Only time raises the bid.', 'Not money, not new terms, not the owner. Every serious finding against the bid was a way around it. (Section 6.)'],
    ['Never bid money you don’t have.', 'A bid the budget cannot pay is not a bid. With little money, the budget is the bid.'],
    ['Give the owner little, and make it slow.', 'Nobody can take out a budget. What the owner can do waits at least two days in public. (Section 11.)'],
    ['Anyone can keep it running.', 'Splitting a pledge, reading the day’s floor, asking for the draw: everybody may. A reference bot does it by itself.'],
    ['Randomness you can check.', 'Every draw comes from Chainlink VRF, whose proofs are verified on-chain. (Section 9.)'],
    ['No token today, no yield, no forecast.', `It runs on ETH and presents no returns. A token, like the [v0.1 concept](${L.v01})’s $FLOOR, is an open question (section 13).`],
    ['Publish what is wrong.', 'The reviews, the economics and the security notes are part of the product. So is the list of what nobody has checked.'],
  ] },

  { t: 'part', part: 1 },

  // 5
  { t: 'h1', n: 5, title: 'The system', newPage: false },
  { t: 'lead', md: 'Royalties arrive at a pledge, which splits them. The pledged share becomes the collection’s budget and pays for a climbing bid. What a holder sells into it goes to the vault, and what the vault later sells pays into the same budget again.' },
  { t: 'fig', id: 'system', alt: 'Boxes from left to right: sales on any marketplace, the Floor Pledge that splits what arrives between the project and the budget, the Treasury with one budget for each collection, the climbing bid, the vault. A holder sells an NFT into the bid for ETH. From the vault a public auction pays into the budget again.', caption: 'The loop. Green lines move ETH, gold lines move NFTs. The dashed box belongs to the full version.' },
  { t: 'h2', title: '5.1 The Floor Pledge' },
  { t: 'p', md: 'A pledge is a small contract with an address. A project names that address where it would otherwise name its own wallet. The account that owns the collection’s contract does all of it alone, in two transactions and one setting:' },
  { t: 'cards', cols: 3, numbered: true, items: [
    ['Open the bid.', 'Choose a base near the floor or a little below, a cap, and how fast it climbs. The app works out how many tokens a week that can buy.'],
    ['Create the pledge.', 'Choose the share. It can be raised any day.'],
    ['Make it the payout address.', 'On OpenSea that is one field, under Creator Earnings. For a new collection it can also be the payout address of the mint.'],
  ] },
  { t: 'p', md: 'From then on:' },
  { t: 'ul', items: [
    '**Anyone can split it.** One call sends the pledged share of everything that has arrived to the budget and the rest to the project. If the project’s wallet cannot take the money, its part waits and the floor’s part goes ahead.',
    '**Raising is immediate, lowering is public.** A lower share is announced on-chain. It counts from the first split after 30 days, for what arrives from then on, and never reaches back. A project can also lock its pledge until a date, or for ever.',
    '**It takes no fee and has no gatekeeper.** Nobody stands between the royalty and the two places it goes to, and nobody has to approve a collection.',
  ] },
  { t: 'callout', kind: 'note', title: 'What a pledge cannot do', md: 'It binds what arrives at it. It cannot stop a project from naming another address tomorrow. Anyone can see that in the sales that follow, and the app shows which pledge was made by a collection’s owner and which by a stranger. A pledge is a public promise with a contract behind the money, not a chain around the project.' },
  { t: 'shot', img: 'app-pledge', route: '/pledge', caption: 'Two pledges in the app’s demo, one by the collection’s owner and one by a supporter: the share, what went to the floor and to the project, and what waits to be split.' },
  { t: 'h2', title: '5.2 The contracts' },
  { t: 'p', md: 'The core is 1,325 lines of Solidity without comments and blank lines. Nine more contracts belong to the full version (section 8).' },
  { t: 'table', widths: [0.26, 0.37, 0.37], head: ['Contract', 'What it does', 'Rules worth knowing'], rows: [
    ['`FloorPledge`, `FloorPledgeFactory`', 'A royalty address that splits what arrives, and the list of all of them', 'Belongs to its project; the factory has no owner and holds nothing'],
    ['`Treasury`', 'One ETH budget for each collection', 'Only the bid can spend it, and that can never be changed'],
    ['`BuybackEngine`', 'The climbing bid', 'Never above its cap or its budget; only time raises it'],
    ['`Vault`', 'Keeps what was bought: daily draw, weekly cap, public auctions', 'Locked for 90 days at least; at most 5% of a collection’s holdings a week'],
    ['`SalesFloorOracle`', 'The floor the vault goes by when it unlocks', 'Median of the last seven sales into the bid; the bid itself does not read it'],
    ['`ChainlinkVRFRandomness`', 'The random word for the daily draw', 'Chainlink VRF v2.5, paid in ETH'],
    ['`FloorSweeper`', 'Buys a cheaper listing elsewhere and sells it into the bid, in one transaction', 'Open to anybody, holds nothing, can borrow the money for that one transaction'],
  ] },
  { t: 'p', md: `The exact behaviour of every contract is in [ARCHITECTURE.md](${L.arch}).` },
  { t: 'shot', img: 'app-overview', route: '/app', caption: 'The same loop in the app’s overview, with the demo collection’s numbers.' },

  // 6
  { t: 'h1', n: 6, title: 'The climbing bid', sub: 'Finding the floor without being told what it is', newPage: false },
  { t: 'lead', md: '*The heart of FloorGuard: how to spend a budget on the cheapest tokens of a collection without knowing the price, without a price feed anybody could move, and without paying too much.*' },
  { t: 'h2', title: '6.1 The rules' },
  { t: 'p', md: 'For each collection the project sets four terms: a **base** near the floor or a little below, a **cap**, a daily **climb**, and a **drop** after each sale. The bid then follows one line:' },
  { t: 'formula', lines: [
    'climb(t) = from × 2^(t / 6 hours)               up to the base',
    '           base × (1 + climb a day × days)      from there, up to the cap',
    'bid(t)   = min( climb(t) , budget of the collection )',
  ] },
  { t: 'p', md: 'A new bid starts at 0.0001 ETH, so it reaches a base of 1 ETH after about 79 hours if nobody sells before. Any holder can sell any token into it at any time, and names the lowest price they accept. Holders compete: the first who is content with the price takes it. After a sale the bid goes on from the price paid, less the drop, and climbs again. If that price was far below the base, the base comes down too, by half and one drop at most.' },
  { t: 'fig', id: 'bid', alt: 'A chart of sixty days. The bid climbs from almost nothing, meets the floor near 1 ETH and is sold into, twice while there is money. After that it rises with the budget and meets the floor four more times.', caption: 'The rules at work, in a model of sixty days: the climb from nothing, two sales while there is money for them, then a bid that can only be as large as the royalties that have arrived. Each sale lands at the floor.' },
  { t: 'h2', title: '6.2 Only time raises it' },
  { t: 'p', md: 'The bid of October opened at its base, rested after each sale and never went below a tenth of its base. Each of these had a good reason. In December, three reviews that did nothing but attack turned them, and the first attempts to repair them, into ways of being paid too much: make the price jump, or keep everybody else out while it rises, and be the only one there at the right moment. In the worst case a project could have taken 100 ETH out of its own budget for one token worth 1. None of that code was ever deployed. The patches were all removed for one rule: **nothing anybody does raises what a seller is paid. Only time does, and everybody can see it coming.**' },
  { t: 'table', widths: [0.42, 0.58], head: ['Rule', 'What it means'], rows: [
    ['**Money does not raise the bid.**', 'If the budget did not cover the climb, the climb goes on from where the budget stood. A large sum buys for longer, not for more.'],
    ['**New terms do not raise it either.**', 'A higher base is reached by climbing to it, at the usual speed.'],
    ['**Nobody can dip it for a moment.**', 'Terms below the standing bid, a smaller drop after sales, and reopening after a pause all start it from 0.0001 ETH again. Whoever turns away a seller they see coming gives up the whole climb.'],
    ['**Every price is open to everybody before a higher one is.**', 'Nobody can shut the others out, wait, and sell to themselves at the top.'],
    ['**The guardian can only lower or pause.**', 'A fast key for a bad day. A bid it has paused runs again only when the owner says so, after its public wait.'],
  ] },
  { t: 'h2', title: '6.3 How well it works' },
  { t: 'p', md: `We ran a year of hourly trading against the real contracts, with sellers who accept at the floor. The terms are the ones we suggest to begin with: 10% climb a day, 15% drop after a sale, a cap at one and a half times the floor. ([ECONOMICS-REVIEW.md](${L.econ}#12-december-2026-the-bid-that-never-jumps))` },
  { t: 'table', widths: [0.6, 0.18, 0.22], head: ['What happens', 'Tokens bought', 'Money left at the end'], rows: [
    ['Royalties of 0.02 floors a day', '7', '4%'],
    ['Royalties of 0.10 floors a day', '36', '1%'],
    ['Royalties of 0.50 floors a day', '181', '1%'],
    ['The floor falls 70% in the year, 0.10 floors a day', '37', '0.2%'],
    ['60 days without money, then 30 floors at once', '29', '3%'],
    ['The floor halves in 30 days, then 10 floors at once', '9', '10%'],
    ['Royalties of 2 floors a day: more than these terms can spend', '204', '72%'],
    ['The floor triples, the cap stays where it was', '13', '76%'],
    ['The floor triples, the cap is set at four times', '35', '4%'],
  ] },
  { t: 'p', md: 'It never paid more than 0.01% above the floor in any of them. **What goes wrong now is the opposite: money that is not spent**, because the cap is too low for a rising market, or the climb too slow for a large income. That is the better failure of the two, and a project can correct it any day.' },
  { t: 'fig', id: 'results', alt: 'Nine bars, one for each case of the table above. In seven of them 90% of the money or more was spent at the floor. In the other two, a floor that triples under a fixed cap and royalties of 2 floors a day, about a quarter was.', caption: 'The same year, seen as money: how much of it was spent on tokens. Two cases leave most of it unspent, and both are a matter of terms.' },
  { t: 'h2', title: '6.4 What no bid can prevent' },
  { t: 'p', md: '**It buys only so fast.** After a sale the bid needs time to come back to the same price. So its terms decide how many tokens a week it can buy at one price, however much money there is. Faster terms have a price of their own: they give more to a seller who waits while everybody else is silent.' },
  { t: 'table', widths: [0.2, 0.22, 0.26, 0.32], head: ['Climb a day', 'Drop after a sale', 'Tokens a week at one price', 'Sold at 1.5 times the floor in ten days, by one patient seller with no competitor'], rows: [
    ['10%', '15%', '4', '6'],
    ['10%', '5%', '13', '20'],
    ['50%', '5%', '66', '95'],
  ] },
  { t: 'p', md: `**It needs sellers who compete.** Whoever holds most of a collection, or can stop others from selling, can wait for a higher price. In a simulated year one holder who was the whole market, and always waited, was paid between 1.00 and 1.44 times the floor, with the cap at 1.5. No curve prevents that. A second seller does, and the cap does. [SECURITY.md](${L.secLook}) says what to look at before any money goes behind a collection: who can still mint, who can stop transfers, and who holds most of it.` },
  { t: 'shot', img: 'app-floorbid', route: '/trade/floor-bid', caption: 'The floor bid in the app: the price now, the climb with a sale in it, and the form to sell into it.' },

  // 7
  { t: 'h1', n: 7, title: 'The Vault', sub: 'Keeping what was bought, and letting it go', newPage: false },
  { t: 'h2', title: '7.1 A lock nobody can time' },
  { t: 'lead', md: 'Every token the bid buys becomes a **holding**, with the price paid and the day. A fixed date on which it may be sold again is a date traders can wait for. A price that releases it is a price somebody can push. So the vault has a **moving lock**.' },
  { t: 'table', widths: [0.4, 0.24, 0.36], head: ['Rule', 'Value', 'Why'], rows: [
    ['**No unlock before 90 days.**', '90 days', 'What the bid buys stays off the market for at least a quarter.'],
    ['**A daily draw.** Once a day anyone can ask for a verifiable random word. It picks each holding with a chance that grows with its age.', '0.5% a day at 90 days, 5% at a year', 'No date is known before that day’s draw. If the floor allows it, about two in three holdings unlock within six months and nearly all within a year.'],
    ['**A floor that takes a month to move.** Anyone can take one reading a day. The vault goes by the median of the last 30 days.', '30 readings, at least 15', 'Moving it takes more than half a month, not one moment. In the core the readings are what the bid itself has paid, which nobody can push up.'],
    ['**A required floor that falls with age.**', '130% of the price paid at 90 days, 100% at a year', 'A holding bought near a peak is not locked for ever once the market comes back.'],
    ['**A weekly cap.**', '5% of a collection’s holdings, at least one', 'A rally cannot release everything at once. The owner’s unlocks count too.'],
  ] },
  { t: 'fig', id: 'vault', alt: 'A holding is bought at a price P and locked for 90 days. Then the median floor it needs falls from 130% to 100% of P within a year, while its chance in the daily draw rises from 0.5% to 5%. Last, an auction that opens at 16 times its reserve and halves daily.', caption: 'The life of a holding: a quarter locked, then a daily draw whose chance rises while the floor it needs falls, then a public auction that pays for the next purchase.' },
  { t: 'h2', title: '7.2 How a token leaves' },
  { t: 'p', md: 'By a public auction. In a core deployment that has given up raffles for good (section 12) there is no other way out, whoever the owner is.' },
  { t: 'ul', items: [
    '**It is announced a day ahead**, so nobody can start an auction and buy before others have seen it. For the first 30 days after an unlock only the owner can start it, or lock the token again. After that anyone can.',
    '**It opens at 16 times its reserve and halves every day.** The opening price is far too high on purpose: buyers competing on the way down find the price. A wrong reading cannot make the vault sell cheaply.',
    '**The reserve** is the highest of three: what the holding needed to unlock, the floor of the day, and a lowest price the project has set.',
    '**What it brings buys the next token** of the same collection.',
  ] },
  { t: 'p', md: 'One exception is in the owner’s hands. For a collection whose market has gone it can start an auction that may fall below the usual reserve. Like everything the owner does it waits at least two days in public, and the auction still opens high and falls once a day, so everybody else can buy first.' },
  { t: 'h2', title: '7.3 What the lock changes, and what it does not' },
  { t: 'p', md: 'A model of three years, for a collection of 10,000 tokens with 5,000 sales a year that pay, and 2.5% of each price pledged (`test/econ/sim_moving_lock.py`, 40 runs in each of four markets):' },
  { t: 'table', widths: [0.52, 0.24, 0.24], head: ['', 'Fixed lock, 180 days', 'Moving lock'], rows: [
    ['The day of an unlock is known in advance', 'Yes', 'No'],
    ['Most tokens back on the market in one week', '11 to 50', '7 to 17'],
    ['Tokens in the vault after three years', '367 to 374', '367 to 373'],
    ['Held over a year and still locked, calm flat market', '51%', '40%'],
    ['Held over a year and still locked, market falling 60% a year', '61%', '60%'],
  ] },
  { t: 'callout', kind: 'note', title: 'What the vault cannot do', md: 'Selling tokens and buying others does not add any: an auction pays for about one replacement. In a falling market most holdings never get back to what was paid for them and stay locked, and no rule about unlocking changes that. And the draw has to know a floor, for which the bid must buy about three tokens a month. In a quieter collection, tokens leave only by the owner’s hand. **The vault is a lock, not an investment fund.**' },
  { t: 'shot', img: 'app-vault', route: '/vault/holdings', caption: 'The vault in the app: today’s draw, the month’s median floor, and an auction on its way down.' },

  // 8
  { t: 'h1', n: 8, title: 'The full version', sub: 'More sources of fees, and what each of them costs', newPage: false },
  { t: 'lead', md: 'The repository holds more than a first launch would. Each of these modules pays fees into the same budgets, and each has a cost that is stated here and not discovered later. They run on test networks and in the demo. A real network gets one only after an audit of its own, and only where it is legal.' },
  { t: 'p', md: '**A marketplace without listings** was the centre of the October edition. Buyers post offers in ETH, holders accept. With no list of asking prices there is no race to be the lowest. A 2% fee goes to the collection’s budget, so one token is bought back for every fifty traded there. The idea stands, but it needs people to move their trading. That is why it no longer comes first.' },
  { t: 'shot', img: 'app-marketplace', side: true, route: '/trade/marketplace', caption: 'Offers, not listings: buyers lock ETH behind an offer for one token or for any token of a collection.' },
  { t: 'table', widths: [0.19, 0.29, 0.18, 0.34], head: ['Module', 'What it is', 'Pays the budget', 'What it costs or risks'], rows: [
    ['**Prediction markets**', 'Pooled bets on a floor going higher or lower', '3% of winnings', 'Later bettors know more. It needs a price reporter one can trust. Whoever bets on a lower floor gains from pushing it down'],
    ['**Dice, coinflip, slots**', 'Games of one roll against a bankroll, at fair odds after the edge', 'Half of the 2% edge', 'Players lose on average. Gambling is regulated'],
    ['**The house**', 'Anyone can fund that bankroll for a share of it', 'Nothing', 'Shares can lose part or all of their value. See below'],
    ['**Lottery**', 'A pot of ETH for each collection', '5% of the pot', 'Gambling is regulated'],
    ['**Ticket raffles**', 'Anyone raffles an NFT for paid tickets', '5% of the tickets', 'A creator can dilute buyers late'],
    ['**Vault raffles and points**', 'NFTs from the vault for people who paid fees, by weight of points. A share of purchases can be set aside for this (20% where switched on)', 'Nothing', 'Every prize is a token back in circulation. Points can be bought by trading with oneself. Prizes can be claimed 30 days after the draw'],
    ['**Licences**', 'The use of a vault token’s artwork for a time', 'The licence fee', 'Only where a collection’s terms let holders license'],
  ] },
  { t: 'callout', kind: 'warn', title: 'The house deserves its own sentence', md: 'It was redesigned three times after three reviews in a row found a way to take money from passive share holders. The design that stands combines two rules: a request waits for the bets that were open when it was made, and bets open when it is carried out are priced against whoever carries it out, up to a spread they name. **It is the module most in need of expert eyes.**' },
  { t: 'shot', img: 'app-slots', route: '/play/slots', caption: 'Slots in the demo, for play money. One roll from 0 to 9999 decides the prize; the reels only illustrate it.' },

  // 9
  { t: 'h1', n: 9, title: 'Fairness', sub: 'What “provably fair” means here', newPage: false },
  { t: 'lead', md: '“Provably fair” means one thing here: **the random draw can be checked.** In the core, chance decides one thing only: which holdings the vault may release that day. In the games it says nothing about what a player can expect, which is a loss in every one of them.' },
  { t: 'cards', cols: 2, items: [
    ['Randomness', 'Each number comes from Chainlink VRF v2.5 with a cryptographic proof that is verified on-chain. Neither the operator nor anybody else can choose it.'],
    ['Rules in code', 'Chances, odds, pay tables and fees are fixed in the contracts. A bet keeps the edge it was placed under.'],
    ['Results in public', 'Every bet and every draw leaves its number on the chain. The app’s *Verify* button works out each payout again, in the browser.'],
    ['Late answers do not count', 'An answer that comes after its deadline is ignored, so nobody can choose between a late result and a refund. What remains: the oracle’s operator, or a rollup’s sequencer, could hold back a result it dislikes. The claim rests on them not working with a player.'],
  ] },
  { t: 'p', md: `The full account, with what each game returns and how to check a result by hand, is in [FAIRNESS.md](${L.fair}).` },
  { t: 'shot', img: 'app-fairness', route: '/fairness', caption: 'The fairness page follows one result through: request, proof, number and payout.' },

  { t: 'part', part: 2 },

  // 10
  { t: 'h1', n: 10, title: 'What it can and cannot buy', newPage: false },
  { t: 'h2', title: '10.1 The arithmetic' },
  { t: 'p', md: 'Royalties grow with the price, and tokens are bought at the price. So the price cancels out:' },
  { t: 'formula', lines: ['tokens bought = royalty × pledged share × number of sales that pay it'] },
  { t: 'fig', id: 'forty', alt: 'Forty tiles, one of them highlighted. 5% times one half times 40 sales makes 1 token.', caption: 'With a 5% royalty and half of it pledged, forty sales pay for one token, at any price.' },
  { t: 'table', widths: [0.36, 0.3, 0.34], head: ['Source', 'Goes to the budget', 'One token bought for every'], rows: [
    ['A 5% royalty', 'all of it', '20 sales'],
    ['A 5% royalty', 'half', '40 sales'],
    ['A 2.5% royalty', 'half', '80 sales'],
    ['The full version’s own marketplace', 'its 2% fee', '50 sales made there'],
  ] },
  { t: 'p', md: 'For a collection of 10,000 tokens over three years (`test/econ/sim_moving_lock.py`; the ranges are a flat, a rising and a falling market):' },
  { t: 'table', widths: [0.25, 0.25, 0.25, 0.25], head: ['Sales a year that pay', 'Pledged part of the price', 'Bought with royalties', 'In the vault at the end'], rows: [
    ['1,000', '2.5%', '75', '73 to 75'],
    ['1,000', '5%', '150', '147 to 149'],
    ['5,000', '2.5%', '375', '367 to 373'],
    ['5,000', '5%', '750', '735 to 747'],
  ] },
  { t: 'h2', title: '10.2 What real collections earn' },
  { t: 'p', md: `The numbers above are assumptions about sales. These are not: what the creators of nine collections were really paid in 90 days, and how many of their own cheapest tokens that was worth at each week’s floor.` },
  { t: 'fig', id: 'royalties', alt: 'Bars, in floor NFTs: Blokyz 238 of a supply of 9,996, Normies 87 of 6,829, Good Vibes Club 77 of 6,969, Koda 39 of 8,337, Quirkies 25 of 5,000, Chimpers 19 of 4,035, Moriusa 15 of 2,222, Pudgy Penguins 2.4 of 8,888, Bored Ape Yacht Club 0.8 of 10,000. Pledging half would have bought half of each.', caption: 'Royalties of 90 days, counted in the collection’s own floor NFTs. Past sales, not a forecast. None of these collections is connected with FloorGuard.' },
  { t: 'p', md: `**Does a floor bid work with them?** Some contracts restrict who may move their tokens. So each of the 121 collections in the [data](${L.royalties}) was taken through a whole purchase on a copy of Ethereum, with its real contract and a real token. 58 work as on any marketplace. In 34 a holder sends the token to the bid and is paid in the same transaction. 27 need one step by the project, which adds two addresses to a list it already keeps. The NFTs of the other two cannot change hands at all at the moment: their projects have stopped all transfers.` },
  { t: 'h2', title: '10.3 What follows' },
  { t: 'ul', items: [
    '**It does not hold up a floor on its own.** Floors move several percent in a day. One extra buyer for every forty sales comes second to what holders and buyers do.',
    '**It reaches every marketplace.** Whoever sees a token listed below the bid, anywhere, can buy it there, sell it into the bid and keep the difference. `FloorSweeper` does it in one transaction. So an undercut below the bid is somebody’s reason to buy, as far as the budget goes. The lock does not fight undercutting. The bid does.',
    '**It depends on royalties being paid.** A collection whose sales pay none has nothing to pledge. New collections can choose that from the first day, and pledge a part of their mint as well.',
    '**It is the project’s money.** What is pledged is not spent on something else. For some teams that is the wrong choice, and the share is theirs to set.',
    '**It says something to holders.** A project that pledges tells them in public, in code and a month ahead, which part of its income buys their floor.',
  ] },

  // 11
  { t: 'h1', n: 11, title: 'Security, control and the review record', newPage: false },
  { t: 'h2', title: '11.1 What was reviewed' },
  { t: 'table', widths: [0.24, 0.42, 0.34], head: ['Pass', 'Focus', 'Result'], rows: [
    ['October: twelve reviews', 'All contracts, then each new module and each fix; a randomised campaign across every contract at once', '7 High, all fixed; every invariant held'],
    ['October: economics', 'Whether the mechanism does what it claims', 'The bid paid too much, and was redesigned'],
    ['October: web app', 'Every write flow, and the security of the front end', '2 High and 4 bugs, fixed'],
    ['October: a second AI model', 'The public repository', 'Nothing High in the code. It named the owner’s power as the main risk'],
    ['December: reviews 13 to 15', 'Hostile: pledges, bid, vault, budgets, deployment', '3 Critical and 4 High, fixed, one of them only in part (points, in the full version)'],
    ['December: review 16', 'Hostile: the same core, and the checks at the hand-over', '**Not closed.** Low findings in the contracts, serious ones in the checks'],
    ['Static analysis', 'Slither', '54 results looked at, none a fault'],
    ['Planted faults', '101 changes to the code, one at a time', 'The tests noticed 98. The other three have a test now'],
  ] },
  { t: 'callout', kind: 'status', title: 'This is not a professional audit', md: `All of these reviews were made by AI agents. They found real faults, and each round found something the round before had missed. The detailed report of the last one was stopped by an automated safety filter, so its findings could not be worked through one by one. The checks it criticised have been rewritten since, and nobody but their author has reviewed the new ones. A professional audit of the core comes before any real money. [AUDIT.md](${L.audit}) has the scope, the promises that must hold, and everything that is open.` },
  { t: 'h2', title: '11.2 Who controls what' },
  { t: 'p', md: 'On a real network the owner of the contracts is a timelock with a delay of at least two days, and behind it a multisig. The deploy script refuses anything else.' },
  { t: 'fig', id: 'control', alt: 'Nobody, the owner included, can take ETH out of a budget except by selling a token into the bid, change where budgets go, raise the bid at once, take an NFT out of the vault without a public auction or an allowed raffle, unlock more than 5% of a collection’s holdings in a week, or reach into a pledge. The owner acts after at least two days in public, the guardian can lower or pause a bid at once, and a project runs the bid and the pledge of its own collection.', caption: 'Who can do what in the core, as the contracts enforce it.' },
  { t: 'p', md: `What the owner can do is not nothing. It can change where the vault reads its floor and its randomness, change the terms of a bid, unlock a token early within the weekly cap, and, where the deployment allows raffles, name one. Each of these is public for at least two days before it happens. [SECURITY.md](${L.secWho}) has the whole list.` },
  { t: 'h2', title: '11.3 Less control over time, with or without a token' },
  { t: 'p', md: 'Since December a project opens its bid and makes its pledge without asking anybody, and whoever owns the collection’s contract runs both. That can be a multisig of its community. What is left with the protocol’s owner can shrink further once the core has been audited and used. None of that needs a token.' },
  { t: 'p', md: 'A token such as **$FLOOR**, from the v0.1 concept, is the other option: its holders would govern what is left. It stays on the table as something to weigh once the core is audited and used, not something that is being built now. The questions it has to answer are open problem 11.' },

  // 12
  { t: 'h1', n: 12, title: 'Launching and running it', sub: 'What it costs, and what has to be decided', newPage: false },
  { t: 'p', md: 'The first launch is meant for Ethereum, because that is where the collections are and where their royalties are paid.' },
  { t: 'table', widths: [0.26, 0.74], head: ['Item', 'Cost'], rows: [
    ['Deploying the core', '19 transactions, 12.2 million gas: 0.0012 ETH at 0.1 gwei, 0.12 ETH at 10 gwei. The hand-over to the multisig comes on top'],
    ['Randomness', 'One draw a day at most, paid in ETH from a Chainlink subscription. It has to hold about 0.2 ETH before Chainlink answers at all. That is not spent, and its owner can take it out again'],
    ['Daily steps', `A floor reading for each collection, and a draw: small transactions that anyone can send. The [keeper](${L.keeper}) does it by itself`],
    ['The site', 'Static files on a domain of its own'],
    ['The audit', 'By far the largest part'],
  ] },
  { t: 'p', md: '**One decision cannot be taken back:** whether the vault may ever have a raffle. Giving it up at deployment (`VAULT_RAFFLE=never`) means that NFTs leave the vault only by public auction, whoever the owner is. That is the stronger promise and the simpler audit. A version with games and raffles can still be deployed next to it later, on the strength of its own audit.' },
  { t: 'callout', kind: 'note', title: 'There are no upgrades', md: 'Nobody can change the code once it is deployed. A mistake is corrected by deploying again, and money that is already in a budget stays in the old one, where only that collection’s sellers can get it. That is what makes the promise worth something, and it is why the first months should be small.' },
  { t: 'p', md: `The day itself, step by step, is in [LAUNCH.md](${L.launch}). All of it has been rehearsed on a copy of Ethereum with the real Safe, Chainlink, wrapped ETH and Morpho contracts, up to a real NFT sold into the bid. What a copy cannot show is an answer from the live Chainlink network and the verified source on a block explorer.` },

  { t: 'part', part: 3 },

  // 13
  { t: 'h1', n: 13, title: 'Open problems', newPage: false },
  { t: 'lead', md: 'These are the places where help would change the outcome most. Each has an issue in the repository, and each is a good first conversation.' },
  { t: 'cards', cols: 2, numbered: true, items: [
    ['Audit the core.', `Nine files, 1,325 lines. It has had the most review, and it is the first thing a professional should see. [AUDIT.md](${L.audit}) has the scope and where we would look first.`],
    ['The house.', 'Is there a design for a community-funded bankroll that is fair to passive holders, cheap to leave on a busy table, and not a regulated security? Our current answer works on paper and is expensive to leave when it is busy.'],
    ['Floor prices for the long tail.', 'In the core the vault learns the floor from the bid’s own purchases, which nobody can push up. That takes about three a month, and a quiet collection has fewer. The full version’s two sources are weaker: four wash trades move one, the other trusts its reporter. A floor for small collections that nobody can bend is an open research problem.'],
    ['Raffle fairness.', 'Points can be bought by trading with oneself, and somebody who owns a whole collection gets them for nothing. Points for each collection apart, or weights that grow with time, are untested ideas.'],
    ['Withheld randomness.', 'The oracle’s operator, or a rollup’s sequencer, can hold back a word it dislikes. In the core that moves an unlock to another day. In the games it turns a result into a refund. A penalty for withholding, or a second source, could close it.'],
    ['Community control of a collection’s bid.', 'Whoever owns a collection’s contract runs its bid. What if nobody does, because the contract has no owner? Today the protocol’s owner names a steward. A community should be able to do that by itself.'],
    ['Reach across venues.', 'The sweeper carries listings from other marketplaces to the bid, if somebody runs it. It has not run against a live marketplace yet. Could the bid also stand there as an offer of its own?'],
    ['A test network in public.', `One command puts everything on one ([TESTNET.md](${L.testnet})). Somebody has to keep it running, watch it, and write down what breaks.`],
    ['Real wallets and real users.', 'The app has been used with a built-in test account, never with Rabby or MetaMask in the hands of somebody new.'],
    ['Legal.', 'What a pledge is, for a project’s accounts and for a regulator, and which modules of the full version can be offered where.'],
    ['Should FloorGuard have a token?', '$FLOOR, from the v0.1 concept, is an option, not a plan. Before it could be considered: real use, a professional audit, legal advice, and a job that only a token can do. Whether some fees should ever go to it, through buybacks or otherwise, would be the community’s decision. The trade-off belongs to the question: what goes to a token no longer buys a floor, buybacks from revenue are the part of a token most likely to be treated as a security, and money that buys only floors is what sets FloorGuard apart from venues that spend their revenue on a token of their own.'],
  ] },

  // 14
  { t: 'h1', n: 14, title: 'Roadmap', newPage: false },
  { t: 'fig', id: 'roadmap', alt: 'Seven steps: 0 open, done; 1 test network, next; 2 audit; 3 first collections; 4 launch; 5 open to everybody; 6 the full version.', caption: 'Seven stages. None has a date; each starts when the one before is done.' },
  { t: 'table', widths: [0.24, 0.42, 0.34], head: ['Stage', 'What', 'Done when'], rows: [
    ['**0. Open**', 'Public repository, this paper, a demo, an issue for each open problem', 'Done in October 2026'],
    ['**1. Test network**', 'Everything on Base Sepolia, with the keeper and Chainlink running, open to anybody', 'It has run for a few weeks, strangers have used it, and what they found is fixed'],
    ['**2. Audit**', 'An independent firm goes through the core and the scripts that hand it over', 'What it found is fixed, and it has looked at the fixes'],
    ['**3. First collections**', 'Two or three projects say which share of their royalties they will pledge', 'Their contracts have been tried on a copy of Ethereum'],
    ['**4. Launch**', 'The core on Ethereum, small, with those collections only', 'The first climbs, sales and splits have surprised nobody'],
    ['**5. Open to everybody**', 'Any project pledges without asking', 'Published figures: what came in, what was bought, at what price'],
    ['**6. The full version**', 'Modules one at a time, each audited, only where legally sound. The token question (open problem 11) decided', 'Module by module'],
  ] },

  // 15
  { t: 'h1', n: 15, title: 'How to contribute', newPage: false },
  { t: 'lead', md: 'FloorGuard is MIT-licensed and built in the open. The most useful help, in rough order:' },
  { t: 'cards', cols: 3, items: [
    ['A collection that goes first', `A project that would pledge part of its royalties. [What it involves](${L.collections}), and where to [tell us which](${L.first}).`],
    ['Security', `Break the core. The promises to break are in [AUDIT.md](${L.audit}).`],
    ['Mechanism design', 'The open problems in section 13.'],
    ['Front end', 'Real wallets, accessibility, phones, and telling us what confuses you.'],
    ['Operations', 'The test network, the keeper, monitoring.'],
    ['Legal', 'The map for pledges and for the modules of the full version.'],
  ] },
  { t: 'p', md: `Start with the [README](${L.readme}), [try the demo](${L.demo}), run the tests, and open an issue. Report a vulnerability privately, as described in [SECURITY.md](${L.sec}).` },

  // 16
  { t: 'h1', n: 16, title: 'Appendices', newPage: false },
  { t: 'h2', title: 'A. Values at a glance' },
  { t: 'table', compact: true, widths: [0.32, 0.4, 0.28], head: ['Core', 'Value', 'Where'], rows: [
    ['Pledged share', 'Set by the project. Lowering takes 30 days', '`FloorPledge`'],
    ['A new bid starts at', '0.0001 ETH', '`BuybackEngine.MIN_PRICE`'],
    ['Below its base the bid doubles every', '6 hours', '`DOUBLING_TIME`'],
    ['Climb above the base', 'Set by the project, at most 50% of the base a day', '`configureBid`'],
    ['Drop after a sale', 'Set by the project, at most 50%', '`configureBid`'],
    ['Minimum lock', '90 days', '`Vault.MIN_LOCK`'],
    ['Chance in the daily draw', '0.5% at 90 days, 5% at a year', '`Vault.drawChanceBps`'],
    ['Median floor needed', '130% of the price paid at 90 days, 100% at a year', '`Vault.requiredFloorBps`'],
    ['Floor readings', 'One a day; the median of 30, at least 15', '`Vault.medianFloor`'],
    ['Sales behind a reading', 'The last 7 within 30 days, at least 3, the latest no older than 7 days', '`SalesFloorOracle`'],
    ['Weekly release', '5% of a collection’s holdings, at least one', '`Vault.releaseAllowance`'],
    ['Auction', 'Announced a day ahead, opens at 16 times its reserve or more, halves daily', '`Vault.auctionTerms`'],
    ['Wait before the owner acts', 'At least 2 days on a real network', '`TIMELOCK_DELAY`'],
  ] },
  { t: 'table', compact: true, widths: [0.32, 0.4, 0.28], head: ['Full version', 'Value', 'Where'], rows: [
    ['Marketplace fee', '2% (at most 5%)', '`Marketplace.feeBps`'],
    ['Royalty honoured up to', '5% (at most 10%)', '`Marketplace.royaltyCapBps`'],
    ['Project’s share of fees', '0% (at most 50%)', '`Treasury.setProjectShare`'],
    ['Players’ share of purchases', '20% where switched on (at most 50%), after 30 days', '`Vault.setPlayersShare`'],
    ['Raffle prizes can be claimed after', '30 days (at most 180)', '`VaultRaffle.vestingPeriod`'],
    ['Prediction fee, dead band', '3% of winnings, 2%', '`PredictionMarket`'],
    ['Games: edge, bankroll’s part', '2%, half of it', '`Games`'],
    ['Games: limits', '1% of the bankroll for a bet, 20% for all open ones', '`Games`'],
    ['Lottery and ticket raffle fee', '5%', '`Lottery`, `TicketRaffle`'],
    ['Points', '2,500 for each ETH of fees', '`Points`'],
  ] },
  { t: 'h2', title: 'B. Glossary' },
  { t: 'glossary', items: [
    ['Floor', 'the lowest price at which a token of a collection can be bought.'],
    ['Pledge', 'an address that splits what it receives between a collection’s budget and its project.'],
    ['Budget', 'the ETH a collection has for buying its own tokens.'],
    ['Climbing bid', 'the standing offer for any token of a collection, which only time raises.'],
    ['Base and cap', 'up to the base the bid climbs fast, from there slowly; above the cap never.'],
    ['Holding', 'a token in the vault, with the price paid for it and the day.'],
    ['Moving lock', 'the vault’s rules for unlocking: 90 days, a daily draw, a median floor, a weekly cap.'],
    ['Reserve', 'the lowest price an auction of the vault accepts.'],
    ['Steward', 'whoever the NFT contract names as its owner, who runs its bid.'],
    ['Guardian', 'an account that can only lower or pause a bid.'],
    ['Keeper', 'anyone, or the reference bot, who takes the daily steps.'],
    ['Points, the house', 'in the full version: weights for raffles, earned by fees; and the people who fund the games’ bankroll.'],
  ] },
  { t: 'h2', title: 'C. Documents' },
  { t: 'table', compact: true, widths: [0.34, 0.66], head: ['Document', 'What it is'], rows: [
    [`[FOR-COLLECTIONS.md](${L.collections})`, 'What a collection’s team would do, what it costs and what to check first'],
    [`[ARCHITECTURE.md](${L.arch})`, 'Exact behaviour of every contract'],
    [`[SECURITY.md](${L.sec})`, 'Who can do what, what can go wrong, how to report a vulnerability'],
    [`[AUDIT.md](${L.audit})`, 'The scope for an audit, every review, and what nobody has checked'],
    [`[ECONOMICS-REVIEW.md](${L.econ})`, 'Whether the mechanism does what it claims, with models'],
    [`[research/royalties](${L.royalties})`, 'What creators are really paid, and which contracts work with a floor bid'],
    [`[LAUNCH.md](${L.launch})`, 'Decisions, costs and steps of a launch on Ethereum'],
    [`[TESTNET.md](${L.testnet})`, 'Everything on a test network with one command'],
    [`[FAIRNESS.md](${L.fair})`, 'How results can be checked'],
    [`[WHITEPAPER-v0.1.md](${L.v01})`, 'The original concept draft, kept as history'],
  ] },
];

// Inline markdown: **bold**, *italic*, `code`, [text](url). Returns runs.
export function inline(md) {
  const out = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\))/g;
  let last = 0, m;
  while ((m = re.exec(md))) {
    if (m.index > last) out.push({ text: md.slice(last, m.index) });
    if (m[2] !== undefined) out.push(...inline(m[2]).map((r) => ({ ...r, b: true })));
    else if (m[3] !== undefined) out.push({ text: m[3], i: true });
    else if (m[4] !== undefined) out.push({ text: m[4], code: true });
    else out.push(...inline(m[5]).map((r) => ({ ...r, link: m[6] })));
    last = re.lastIndex;
  }
  if (last < md.length) out.push({ text: md.slice(last) });
  return out;
}
