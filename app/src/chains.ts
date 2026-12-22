// The public networks the app knows, and which of them it has contracts on. What the pages say about
// being live follows from deployments/<chainId>.json (npm run sync), so nobody has to remember to change it.
import type { Chain } from "viem";
import { base, baseSepolia, mainnet, sepolia } from "viem/chains";
import { deployments } from "./generated/addresses.ts";

const KNOWN: readonly Chain[] = [mainnet, base, sepolia, baseSepolia];

/** The networks with contracts on record, those with real money first. Empty until the first deployment. */
export const liveChains: readonly Chain[] = KNOWN.filter((chain) => deployments[chain.id]);

/** The networks the app offers: the ones above, or all of them while there is nothing anywhere. */
export const publicChains = (liveChains.length ? liveChains : KNOWN) as readonly [Chain, ...Chain[]];

/** "the Base Sepolia test network", "Ethereum and the Base Sepolia test network", or "" for none. */
export function namesOf(chains: readonly Chain[]): string {
  const names = chains.map((chain) => (chain.testnet ? `the ${chain.name} test network` : chain.name));
  return names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
export const LIVE_ON = namesOf(liveChains);
/** Contracts exist, and none of them can hold real money. */
export const ONLY_TEST_NETWORKS = liveChains.length > 0 && liveChains.every((chain) => chain.testnet);
