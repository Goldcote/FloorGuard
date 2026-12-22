import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";
import { eth, dateTime } from "./format";

type Args = readonly unknown[];
const wei = (v: unknown) => (typeof v === "bigint" ? `${eth(v)} ETH` : String(v));
const when = (v: unknown) => (typeof v === "bigint" || typeof v === "number" ? dateTime(v) : String(v));

/** Readable text for the protocol's custom errors, keyed by error name. */
const MESSAGES: Record<string, (args: Args) => string> = {
  // Marketplace
  InvalidPrice: () => "The price must be greater than zero.",
  InvalidQuantity: () => "Invalid quantity: it must be at least 1 and divide the total ETH exactly.",
  InvalidExpiry: () => "The expiry must be in the future.",
  OfferInactive: () => "This offer is no longer open (filled or cancelled).",
  OfferExpired: () => "This offer has expired.",
  NotOfferer: () => "Only the account that made the offer can cancel it.",
  WrongToken: () => "This offer is for a different token id.",
  ProceedsTooLow: ([proceeds, min]) =>
    `Proceeds would be ${wei(proceeds)}, below your minimum of ${wei(min)} (the fee or royalty changed).`,
  TooHigh: () => "The value exceeds the allowed maximum.",
  TransferFailed: () => "An ETH transfer failed (the recipient rejected it).",
  // Treasury / BuybackEngine
  NotSpender: () => "Only the buyback engine can spend the treasury.",
  InsufficientBudget: ([budget, wanted]) =>
    `The collection's buyback budget (${wei(budget)}) does not cover ${wei(wanted)}.`,
  InactiveCollection: () => "This is not active for the collection (no floor bid, or no lottery, is configured).",
  InvalidConfig: () => "Invalid bid: its base must be at least 0.0001 ETH and not above the cap, it can rise by at most 50% of the base a day, and drop by at most 50% after a sale.",
  NotSteward: () => "Only the account that owns the NFT contract (or a steward named for it) can set this collection's bid.",
  OnHold: () => "The guardian has paused this bid. Only the protocol's owner can let it run again.",
  MinPriceRequired: () => "A token sent to the floor bid must carry the lowest price you accept. Nothing was sent.",
  // FloorPledge
  NotProject: () => "Only the account that controls this pledge can do this.",
  InvalidPledge: () => "The share must be between 0.01% and 100%.",
  Locked: ([until]) => `This pledge is locked: its share cannot be lowered before ${when(until)}.`,
  WethIsPledged: () => "Wrapped ETH in a pledge is income: it is split with everything else and cannot be taken out separately.",
  AlreadySet: () => "This was settled once, for good, and cannot be changed.",
  // TestCollection
  MintLimit: () => "At most 5 test tiles at a time and 10 per wallet.",
  InsufficientShares: () => "You do not hold that many shares in the house.",
  SlippageExceeded: () => "Carrying this out right now would give up more against fair value than the limit you set, because bets are open. Nothing was done; wait for a quieter moment.",
  TotalWagersTooHigh: ([total, limit]) => `Too much is in play already: this wager would bring the open wagers to ${wei(total)}; the limit is ${wei(limit)}. Lower the wager or wait for open bets to settle.`,
  BetsPaused: ([until]) => `Betting is paused for a few minutes after a refund; it resumes ${when(until)}.`,
  NothingToBid: () => "There is nothing to bid with: the collection's buyback budget is empty.",
  NothingPending: () => "You have no pending request of that kind.",
  BetsStillOpen: () => "Not yet: a bet that was open when you made the request has not finished (or you hold every share and bets are open).",
  NotTreasury: () => "Only the Treasury can call this.",
  NotGuardian: () => "Only the guardian or the owner can lower or pause somebody else's bid.",
  WagerTooHigh: ([wager, limit]) => `The wager of ${eth(wager as bigint)} ETH is above the largest allowed right now, ${eth(limit as bigint)} ETH (a share of the bankroll).`,
  BelowMinPoints: ([activated, required]) => `Only ${eth(activated as bigint, 2)} points are activated; a draw needs at least ${eth(required as bigint, 2)}.`,
  BidBelowMinimum: ([bid, min]) => `The floor bid is now ${wei(bid)}, below your minimum of ${wei(min)}.`,
  // Vault
  NotEngine: () => "Only the buyback engine can register vault deposits.",
  NotHeld: () => "The vault does not hold this token.",
  WrongStatus: ([status]) => `Not possible in the item's current state (status code ${String(status)}).`,
  UnlockConditionsNotMet: () =>
    "Unlock conditions are not met: today's draw must have picked this holding, the 30-day median floor must reach the multiple its age requires, and the collection's weekly release cap must have room.",
  ReleaseCapReached: () => "The collection has released all it may this week. The next release period opens room again.",
  AlreadySampled: () => "Today's floor sample for this collection has already been taken.",
  NoRandomness: () => "The vault has no randomness provider, so there is no unlock draw; holdings unlock only by governance.",
  RoundInFlight: () => "Today's draw has been requested and is waiting for its random number.",
  NotForPlayers: () => "This holding is not set aside for players.",
  NoRaffle: () => "The vault has no raffle to send it to.",
  InvalidPeriod: () => "Invalid period.",
  GovernanceWindowOpen: ([opensAt]) =>
    `Only the owner can start this auction until the governance window ends on ${when(opensAt)}.`,
  AuctionRunning: () => "The auction is still running: it can be restarted only once its price has rested at the reserve for a day.",
  OwnerPricedAuction: () => "The owner set this auction's prices by hand, so only the owner can restart it.",
  NotAContract: () => "That address is not a contract.",
  InvalidLock: () => "Invalid lock time: a lock must end in the future, and can be extended but never shortened.",
  InvalidPrices: () => "Invalid auction prices.",
  StaleOracle: () => "The floor oracle has no fresh price for this collection.",
  PriceNotMet: ([price, sent]) => `The auction price is ${wei(price)} but only ${wei(sent)} was sent.`,
  // PredictionMarket
  UnsupportedCollection: () => "The owner has not enabled this collection here.",
  InvalidDuration: () => "Invalid betting period or duration.",
  OracleUnavailable: () =>
    "The floor oracle has no fresh price. Opening a market needs a recent price; settling one needs a price published after its resolve time.",
  UnknownMarket: () => "This market does not exist.",
  BettingClosed: () => "Betting on this market has closed.",
  BetTooSmall: () => "The bet is below the minimum bet.",
  NotResolvable: () => "This market cannot be resolved yet, or is already resolved.",
  NotResolved: () => "This market is not resolved yet.",
  NothingToClaim: () => "You have nothing to claim in this market.",
  // Points / VaultRaffle
  NotAuthorised: () => "The caller is not authorised.",
  NoPoints: () => "Nobody holds active points yet, so there is no one to draw.",
  TooManyUsers: () => "The points registry is full.",
  Frozen: () => "Points cannot be activated while a raffle draw is in flight.",
  StaleRequest: () => "This randomness request has been superseded.",
  DrawInFlight: () => "Another raffle's draw is in flight. Wait for it to complete or be reset.",
  InvalidBps: () => "Invalid basis-points value.",
  NotVault: () => "Only the vault can open raffles.",
  NotRandomness: () => "Only the randomness provider can call this.",
  TooEarly: ([readyAt]) => `Too early: possible from ${when(readyAt)}.`,
  // Games / Treasury project share
  InvalidChance: () => "The chance of winning must be between 1% and 95%.",
  ExposureTooHigh: ([exposure, limit]) =>
    `This bet would put ${wei(exposure)} of the bankroll at risk; the limit per bet is ${wei(limit)}. Lower the wager or raise the chance.`,
  TotalExposureTooHigh: ([total, limit]) =>
    `Too many open bets: this one would bring the house's total at risk to ${wei(total)}; the limit is ${wei(limit)}. Lower the wager or wait for open bets to settle.`,
  RequestIdInUse: () => "The randomness provider reused the id of a bet that is still open. Try again later.",
  UnknownBet: () => "This bet does not exist or is already settled or refunded.",
  NothingOwed: () => "There is nothing owed to this account.",
  InvalidShare: () => "Invalid share: above the allowed maximum.",
  // TicketRaffle
  NotTokenOwner: () => "You do not own this token.",
  AlreadyReclaimed: () => "The NFT has already been taken back.",
  NotCreator: () => "Only the raffle's creator can do this.",
  TicketsAlreadySold: () => "Tickets have been sold, so the raffle can no longer be cancelled.",
  SalesClosed: () => "Ticket sales for this raffle have ended.",
  SoldOut: ([remaining]) =>
    remaining === 0n ? "This raffle is sold out." : `Only ${String(remaining)} ticket(s) are left (and at least one must be bought).`,
  WrongPayment: ([expected]) => `The payment must be exactly ${wei(expected)}.`,
  StillOpen: () => "The raffle is still running: it can be closed once its time is up or it has sold out.",
  // Lottery
  InvalidCount: () => "Enter a number of tickets of at least 1.",
  // IPLicenseManager
  NotInVault: () => "Only holdings locked in the vault, and not set aside for players, can be licensed.",
  TierInactive: () => "This licence tier is not available for the collection.",
  ScopeTooLong: () => "The usage scope is too long (280 bytes at most).",
  UnknownLicense: () => "This licence does not exist.",
  InvalidTier: () => "Invalid licence tier settings.",
  Banned: () => "A licence of yours on this holding was revoked; you cannot license it again unless the owner lifts the ban.",
  // Oracles
  NotReporter: () => "The caller is not an authorised price reporter.",
  InsufficientData: ([usable, required]) =>
    `Not enough recent sales: ${String(usable)} usable, ${String(required)} required.`,
  InvalidParams: () => "Invalid parameters.",
  NoPrice: () => "No price has been pushed for this collection.",
  // Ownable / ReentrancyGuard
  OwnableUnauthorizedAccount: () => "Only the contract owner can do this.",
  ReentrancyGuardReentrantCall: () => "Re-entrant call blocked.",
  // ERC-721
  ERC721NonexistentToken: ([tokenId]) => `Token #${String(tokenId)} does not exist.`,
  ERC721InsufficientApproval: () => "The contract is not approved to transfer this token.",
  ERC721IncorrectOwner: () => "The seller does not own this token.",
  ERC721InvalidReceiver: () => "The recipient cannot receive NFTs.",
  ERC721InvalidApprover: () => "Only the token owner can approve it.",
};

export type DecodedError = {
  /** Custom error name when viem could decode one. */
  name?: string;
  args?: Args;
  message: string;
};

/** Longest stretch of someone else's text the app shows. */
const UNTRUSTED_LIMIT = 200;
export const UNTRUSTED_PREFIX = "Message from the contract or node (untrusted): ";

/**
 * Text that came from a contract, an RPC node or a wallet, made safe to show: a revert reason or an
 * RPC error can say anything, including "visit this site to fix it". Links are removed, the text is
 * cut short, and it is labelled as not the app's own words.
 */
export function untrusted(text: string): string {
  const cleaned = text
    // anything that looks like a link, with or without a scheme
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link removed]")
    .replace(/\bwww\.\S+/gi, "[link removed]")
    // a bare host with a path, whatever its ending
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*/gi, "[link removed]")
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|xyz|app|dev|finance|exchange|link|info|co|me|gg|eth)\b(\/\S*)?/gi, "[link removed]")
    // control characters and runs of whitespace
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cut = cleaned.length > UNTRUSTED_LIMIT ? `${cleaned.slice(0, UNTRUSTED_LIMIT)}…` : cleaned;
  return `${UNTRUSTED_PREFIX}${cut || "(empty)"}`;
}

/** Turn anything thrown by viem / wagmi into a short readable message. */
export function decodeError(error: unknown): DecodedError {
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) {
      return { message: "Request rejected in the wallet." };
    }
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      const args = (revert.data?.args ?? []) as Args;
      if (name && name !== "Error" && name !== "Panic") {
        const describe = MESSAGES[name];
        // Known custom error: the app's own words. Unknown: its name and arguments, as untrusted text.
        const message = describe ? describe(args) : untrusted(`${name}(${args.map(String).join(", ")})`);
        return { name, args, message };
      }
      if (revert.reason) return { message: untrusted(`Reverted: ${revert.reason}`) };
      if (revert.signature) return { message: `Reverted with unknown error ${revert.signature.slice(0, 10)}.` };
      return { message: "The transaction would revert (no reason given)." };
    }
    return { message: untrusted(error.shortMessage || error.message) };
  }
  if (error instanceof Error) {
    // wagmi's own errors are not viem BaseErrors but follow the same shape.
    if (error.name === "ProviderNotFoundError") {
      return { message: "No browser wallet found. Install an injected wallet extension and reload." };
    }
    const short = (error as { shortMessage?: unknown }).shortMessage;
    // an error with a shortMessage came from a wallet or a node; a plain Error is the app's own
    if (typeof short === "string" && short) return { message: untrusted(short) };
    return { message: error.message };
  }
  return { message: untrusted(String(error)) };
}
