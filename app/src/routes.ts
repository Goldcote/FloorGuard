import { useEffect, useState } from "react";
import { zeroAddress } from "viem";
import type { Deployment } from "./generated/addresses";

/** The app's pages. Paths live in the URL hash (`#/play/slots`), so no server routing is needed. */
export const ROUTES = [
  { path: "/", group: "Home", label: "FloorGuard", needsCollection: false },
  // `ownHead`: the page draws its own heading, so the shell does not repeat the route label above it.
  // `needs`: the contract behind the page. A deployment without it (the core profile) has no such page.
  // `offChain`: the page reads no chain, so it opens whatever chain or wallet is selected.
  { path: "/check", group: "Pledge", label: "Floor check", needsCollection: false, ownHead: true, offChain: true },
  { path: "/pledge", group: "Pledge", label: "Take the pledge", needsCollection: true, ownHead: true, needs: "floorPledgeFactory" },
  { path: "/royalties", group: "Pledge", label: "Royalty report", needsCollection: false, ownHead: true, offChain: true },
  { path: "/app", group: "Overview", label: "Overview", needsCollection: true, ownHead: true },
  { path: "/trade/floor-bid", group: "Trade", label: "Floor bid", needsCollection: true, ownHead: true },
  { path: "/trade/marketplace", group: "Trade", label: "Marketplace", needsCollection: true, ownHead: true, needs: "marketplace" },
  { path: "/vault/holdings", group: "Vault", label: "Holdings & auctions", needsCollection: false, ownHead: true },
  { path: "/vault/licences", group: "Vault", label: "Licences", needsCollection: false, ownHead: true, needs: "ipLicenseManager" },
  { path: "/vault/raffles", group: "Vault", label: "Vault raffles", needsCollection: false, needs: "vaultRaffle" },
  { path: "/play/dice", group: "Play", label: "Dice", needsCollection: true, needs: "games" },
  { path: "/play/slots", group: "Play", label: "Slots", needsCollection: true, needs: "games" },
  { path: "/play/lottery", group: "Play", label: "Lottery", needsCollection: true, needs: "lottery" },
  { path: "/play/ticket-raffles", group: "Play", label: "Ticket raffles", needsCollection: true, needs: "ticketRaffle" },
  { path: "/play/predictions", group: "Play", label: "Predictions", needsCollection: true, needs: "predictionMarket" },
  { path: "/play/house", group: "Play", label: "The house", needsCollection: false, ownHead: true, needs: "games" },
  { path: "/fairness", group: "Fairness", label: "Fairness", needsCollection: false, ownHead: true },
] as const;

export type Route = (typeof ROUTES)[number];
export type RoutePath = Route["path"];
/** Groups shown in the navigation. "Home" is the landing page, reached through the logo. */
export const GROUPS = ["Pledge", "Overview", "Trade", "Vault", "Play", "Fairness"] as const;
export type Group = (typeof GROUPS)[number] | "Home";

/** Whether this deployment has what the page shows. With no deployment to ask, every page counts. */
export const isAvailable = (route: Route, deployment: Deployment | undefined): boolean => !("needs" in route) || !deployment || deployment[route.needs] !== zeroAddress;

export const routesOf = (group: Group, deployment?: Deployment): Route[] => ROUTES.filter((route) => route.group === group && isAvailable(route, deployment));
/** The sections this deployment has at least one page for. */
export const groupsOf = (deployment?: Deployment): (typeof GROUPS)[number][] => GROUPS.filter((group) => routesOf(group, deployment).length > 0);
export const href = (path: string) => `#${path}`;

/** The hash without its "#" and without a "?query" (pages may carry a selection there). */
function currentPath(): string {
  const hash = window.location.hash.replace(/^#/, "").split("?")[0];
  return hash === "" ? "/" : hash;
}

const currentQuery = () => new URLSearchParams(window.location.hash.split("?")[1] ?? "");

/** Put a selection in the address bar without adding a step to the history: `#/check?c=koda`. */
export function setRouteParam(name: string, value: string | undefined) {
  const query = currentQuery();
  if (value === undefined) query.delete(name);
  else query.set(name, value);
  const text = query.toString();
  window.history.replaceState(null, "", `#${currentPath()}${text ? `?${text}` : ""}`);
}

/** One value from the hash query, e.g. `#/vault/licences?holding=2`. Follows hash changes. */
export function useRouteParam(name: string): string | undefined {
  const [value, setValue] = useState(() => currentQuery().get(name) ?? undefined);
  useEffect(() => {
    const onChange = () => setValue(currentQuery().get(name) ?? undefined);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, [name]);
  return value;
}

/** The route for the current hash; an unknown hash opens the front page. Follows back/forward. */
export function useRoute(): Route {
  const [path, setPath] = useState(currentPath);
  useEffect(() => {
    const onChange = () => setPath(currentPath());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  // "/trade" and the like open the group's first page.
  return ROUTES.find((route) => route.path === path) ?? ROUTES.find((route) => route.path.startsWith(`${path}/`)) ?? ROUTES[0];
}
