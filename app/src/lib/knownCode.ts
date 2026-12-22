// Recognises a contract by its code. An address says nothing about what is there, and a contract can answer
// any question the way the real one would; its code cannot pretend. script/CheckDeployment.s.sol does the
// same for every contract of a deployment.
import { keccak256, type Hex } from "viem";

/** `holes`: where the values fixed at construction sit, as [start, length] in bytes. */
export type KnownCode = { fingerprint: Hex; holes: readonly (readonly [number, number])[] };

/** A hash of runtime code with its holes zeroed and without the compiler's note on the source at its end. */
export function fingerprint(code: Hex, holes: KnownCode["holes"]): Hex {
  const bytes = Uint8Array.from(code.slice(2).match(/../g) ?? [], (pair) => parseInt(pair, 16));
  for (const [start, length] of holes) bytes.fill(0, start, start + length);
  // the last two bytes say how long that note is
  const note = bytes.length > 1 ? bytes[bytes.length - 2] * 256 + bytes[bytes.length - 1] + 2 : 0;
  return keccak256(bytes.subarray(0, note < bytes.length ? bytes.length - note : bytes.length));
}

export const isKnownCode = (code: Hex | undefined, known: KnownCode): boolean => !!code && fingerprint(code, known.holes) === known.fingerprint;

/** A key that lent its account some code (EIP-7702). It still signs alone, so it is no multisig. */
export const isDelegatedKey = (code: Hex | undefined): boolean => !!code && code.toLowerCase().startsWith("0xef0100");
