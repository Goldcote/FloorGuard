// The optional parts: the games, and what "provably fair" does and does not mean.
import type { ReactNode } from "react";
import { LIVE_ON } from "../chains";
import { href } from "../routes";
import { FairnessWalk } from "../viz/FairnessWalk";
import { openDemo } from "./go";

const GAMES: { path: string; name: string; fact: string; text: string; art: ReactNode }[] = [
  {
    path: "/play/dice",
    name: "Dice and coinflip",
    fact: "2% edge, half to buybacks",
    text: "Pick a chance from 1% to 95%. A win pays the stake divided by the chance. Expected return: minus 2% of the wager.",
    art: (
      <svg viewBox="0 0 120 80" aria-hidden="true">
        <g className="art-die">
          <rect x="38" y="18" width="44" height="44" rx="9" />
          <circle cx="50" cy="30" r="3.500" />
          <circle cx="70" cy="30" r="3.500" />
          <circle cx="60" cy="40" r="3.500" />
          <circle cx="50" cy="50" r="3.500" />
          <circle cx="70" cy="50" r="3.500" />
        </g>
      </svg>
    ),
  },
  {
    path: "/play/slots",
    name: "Slots",
    fact: "2% edge, half to buybacks",
    text: "One roll against a fixed table: 50× at 0.2%, 10× at 1%, 5× at 4%, 2× at 15%, 1× at 30%. About half of all spins pay nothing.",
    art: (
      <svg viewBox="0 0 120 80" aria-hidden="true">
        <g className="art-reels">
          <rect x="22" y="18" width="22" height="44" rx="5" />
          <rect x="49" y="18" width="22" height="44" rx="5" />
          <rect x="76" y="18" width="22" height="44" rx="5" />
          <path className="sym s1" d="M28 46 33 34l5 12Z" />
          <circle className="sym s2" cx="60" cy="40" r="6" />
          <path className="sym s3" d="M87 33l6 7-6 7-6-7Z" />
        </g>
        <line className="art-payline" x1="14" x2="106" y1="40" y2="40" />
      </svg>
    ),
  },
  {
    path: "/play/lottery",
    name: "Lottery",
    fact: "5% of the pot to buybacks",
    text: "A pooled pot per collection. When the round ends anyone can draw it; one random ticket wins the rest.",
    art: (
      <svg viewBox="0 0 120 80" aria-hidden="true">
        <g className="art-balls">
          <circle cx="42" cy="46" r="11" />
          <circle cx="62" cy="34" r="11" />
          <circle cx="80" cy="50" r="11" />
        </g>
      </svg>
    ),
  },
  {
    path: "/play/ticket-raffles",
    name: "Ticket raffles",
    fact: "5% of ticket revenue to buybacks",
    text: "Anyone raffles an NFT they own for paid tickets. If the minimum is not reached, every buyer can take a refund.",
    art: (
      <svg viewBox="0 0 120 80" aria-hidden="true">
        <g className="art-ticket">
          <path d="M26 24h68v10a6 6 0 0 0 0 12v10H26V46a6 6 0 0 0 0-12V24Z" />
          <line x1="72" x2="72" y1="26" y2="54" />
          <rect x="40" y="33" width="14" height="14" rx="3" />
        </g>
      </svg>
    ),
  },
  {
    path: "/play/predictions",
    name: "Predictions",
    fact: "3% of winnings to buybacks",
    text: "Pooled higher-or-lower bets on a collection's floor. Winners split the losing pool. A move of less than 2% voids the market and refunds everyone.",
    art: (
      <svg viewBox="0 0 120 80" aria-hidden="true">
        <line className="art-payline" x1="14" x2="106" y1="40" y2="40" />
        <path className="art-up" d="M40 36 52 18l12 18Z" />
        <path className="art-down" d="M58 44 70 62l12-18Z" />
      </svg>
    ),
  },
  {
    path: "/play/house",
    name: "The house",
    fact: "not a game, not a yield product",
    text: "Dice and slots are played against a bankroll anyone can fund for redeemable shares. Share holders can lose part or all of it when players win.",
    art: (
      <svg viewBox="0 0 120 80" aria-hidden="true">
        <g className="art-house">
          <rect x="30" y="26" width="60" height="30" rx="7" />
          <rect className="fill" x="34" y="30" width="34" height="22" rx="4" />
          <path d="M72 30v22M78 30v22M84 30v22" />
        </g>
      </svg>
    ),
  },
];

export function Games() {
  return (
    <section className="lp-section lp-games" aria-labelledby="games-title">
      <header className="lp-section-head">
        <p className="eyebrow">The full version</p>
        <h2 id="games-title">Games whose fee buys the floor.</h2>
        <p className="lede">
          Built, tested and playable in the demo, and left out of a first launch: a real network gets the pledges, the bid and the vault, and nothing else until those are proven. The fee on every game
          becomes budget for the collection the player backs. Every game has a negative expected return for the player.
        </p>
      </header>
      <ul className="game-cards">
        {GAMES.map((game) => (
          <li key={game.path}>
            <a className="game-card" href={href(game.path)} onClick={openDemo(game.path)}>
              <span className="game-art">{game.art}</span>
              <span className="game-fact">{game.fact}</span>
              <strong>{game.name}</strong>
              <span className="game-text">{game.text}</span>
              <span className="game-go">{game.path === "/play/house" ? "See it in the demo" : "Play in the demo"}</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="notice lp-notice" role="note">
        Games of chance, lotteries and paid raffles are regulated or prohibited in many places. Check the law that applies to you. Play only
        with what you can afford to lose.
      </p>
    </section>
  );
}

export function FairnessStory() {
  return (
    <section className="lp-section lp-fair" aria-labelledby="fair-title">
      <header className="lp-section-head">
        <p className="eyebrow">Fairness</p>
        <h2 id="fair-title">One number in, one fixed rule, a payout you can recompute.</h2>
        <p className="lede">
          Every result follows the same four steps. Set a bet, draw a sample number and follow it through; it is the same
          arithmetic the contract runs.
        </p>
      </header>
      <FairnessWalk compact />
      <div className="lp-fair-foot">
        <p className="notice" role="note">
          "Provably fair" means only that the draw can be checked; it says nothing about the expected return, which is negative in
          every game. {LIVE_ON
            ? `On ${LIVE_ON} the numbers come from Chainlink VRF.`
            : "The contracts are written for Chainlink VRF; its real coordinator accepted a request on a copy of Ethereum, but no answer from it has been seen on a public network yet."}{" "}
          The demo and local test chains use numbers that are not fair play, and the app says so on every game screen.
        </p>
        <a className="btn secondary" href={href("/fairness")}>
          The full fairness page
        </a>
      </div>
    </section>
  );
}
