// Seaport 1.6, the marketplace contract behind OpenSea's listings: the one function the keeper has called
// there, and what makes an order plain enough to buy.
//
// The types follow github.com/ProjectOpenSea/seaport-types and are written out here. An order that comes
// from outside is read into them field by field and encoded again: no calldata is ever passed on.
import { type Address, type Hex, decodeFunctionData, encodeFunctionData, parseAbi, zeroAddress, zeroHash } from "viem";

/** The same address on every chain. */
export const SEAPORT: Address = "0x0000000000000068F116a894984e2DB1123eB395";

export const SEAPORT_ABI = parseAbi([
  "struct OfferItem { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; }",
  "struct ConsiderationItem { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; address recipient; }",
  "struct OrderParameters { address offerer; address zone; OfferItem[] offer; ConsiderationItem[] consideration; uint8 orderType; uint256 startTime; uint256 endTime; bytes32 zoneHash; uint256 salt; bytes32 conduitKey; uint256 totalOriginalConsiderationItems; }",
  "struct AdvancedOrder { OrderParameters parameters; uint120 numerator; uint120 denominator; bytes signature; bytes extraData; }",
  "struct CriteriaResolver { uint256 orderIndex; uint8 side; uint256 index; uint256 identifier; bytes32[] criteriaProof; }",
  "function fulfillAdvancedOrder(AdvancedOrder order, CriteriaResolver[] criteriaResolvers, bytes32 fulfillerConduitKey, address recipient) payable returns (bool fulfilled)",
]);

export const ITEM = { native: 0, erc721: 2 } as const;
/** Order types 0 to 3 are signed by the seller. 4 asks the seller's contract for its terms on the spot. */
const CONTRACT_ORDER = 4;

export interface OfferItem {
  itemType: number;
  token: Address;
  identifierOrCriteria: bigint;
  startAmount: bigint;
  endAmount: bigint;
}

export interface ConsiderationItem extends OfferItem {
  recipient: Address;
}

export interface OrderParameters {
  offerer: Address;
  zone: Address;
  offer: readonly OfferItem[];
  consideration: readonly ConsiderationItem[];
  orderType: number;
  startTime: bigint;
  endTime: bigint;
  zoneHash: Hex;
  salt: bigint;
  conduitKey: Hex;
  totalOriginalConsiderationItems: bigint;
}

export interface AdvancedOrder {
  parameters: OrderParameters;
  numerator: bigint;
  denominator: bigint;
  signature: Hex;
  extraData: Hex;
}

/** The call that buys what `order` offers, paid in ETH, and has it sent to `recipient`. */
export function encodeBuy(order: AdvancedOrder, recipient: Address): Hex {
  return encodeFunctionData({ abi: SEAPORT_ABI, functionName: "fulfillAdvancedOrder", args: [order, [], zeroHash, recipient] });
}

/** Who gets the NFT when `data` is sent to Seaport. Throws for anything `encodeBuy` would not have written. */
export function recipientOfBuy(data: Hex): Address {
  const { args } = decodeFunctionData({ abi: SEAPORT_ABI, data });
  const [order, , , recipient] = args;
  if (encodeBuy(order, recipient) !== data) throw new Error("not a purchase the keeper would write");
  return recipient;
}

export interface Sale {
  collection: Address;
  tokenId: bigint;
  /** Everything the buyer pays, fees and royalties included, in wei. */
  cost: bigint;
}

/** What an order sells and for how much, or why it is not one whole ERC-721 for a fixed amount of ETH. */
export function readSale(order: AdvancedOrder, now: bigint): Sale | { refused: string } {
  const { offer, consideration, orderType, startTime, endTime } = order.parameters;
  const [item] = offer;
  if (item === undefined || offer.length !== 1) return { refused: `it offers ${offer.length} items, not one` };
  if (item.itemType !== ITEM.erc721 || item.startAmount !== 1n || item.endAmount !== 1n) {
    return { refused: "it does not offer one ERC-721 token" };
  }
  if (order.numerator !== 1n || order.denominator !== 1n) return { refused: "it is for a part of an order" };
  if (orderType >= CONTRACT_ORDER) return { refused: `its order type is ${orderType}` };
  if (now < startTime || now >= endTime) return { refused: "it is not running now" };
  if (consideration.length === 0) return { refused: "it asks for nothing" };
  let cost = 0n;
  for (const paid of consideration) {
    if (paid.itemType !== ITEM.native || paid.token !== zeroAddress || paid.identifierOrCriteria !== 0n) {
      return { refused: "it asks for something other than ETH" };
    }
    if (paid.startAmount !== paid.endAmount) return { refused: "its price changes over time" };
    cost += paid.startAmount;
  }
  return { collection: item.token, tokenId: item.identifierOrCriteria, cost };
}
