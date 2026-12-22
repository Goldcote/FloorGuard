// Reads the visualisations need on top of lib/reads.ts, as plain functions for `useRead`.
import type { Address, Client } from "viem";
import { demoBidClimbs, demoReads, isDemo } from "../demo/sim";
import type { Deployment } from "../generated/addresses";
import { readFloor, type Floor } from "../lib/reads";
import type { Climb } from "./curves";

/** The sales-oracle floor (the one the Vault reads) of each collection, keyed by lower-case address. */
export async function readSalesFloors(client: Client, d: Deployment, collections: readonly Address[]): Promise<Record<string, Floor>> {
  const unique = [...new Set(collections.map((c) => c.toLowerCase()))];
  if (isDemo(client)) {
    const floor = demoReads.overview().salesFloor;
    return Object.fromEntries(unique.map((c) => [c, floor]));
  }
  const floors = await Promise.all(unique.map((c) => readFloor(client, d.salesFloorOracle, c as Address)));
  return Object.fromEntries(unique.map((c, i) => [c, floors[i]]));
}

const NO_CLIMBS: readonly Climb[] = [];
/**
 * The bid's past climbs, for the chart. The demo keeps them; on a chain the chart draws the climb that
 * is running now (its start is on the chain) and no earlier ones.
 */
export const bidHistory = (demo: boolean): readonly Climb[] => (demo ? demoBidClimbs() : NO_CLIMBS);
