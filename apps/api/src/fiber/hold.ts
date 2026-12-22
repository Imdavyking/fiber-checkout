import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/**
 * Secrets for the escrow ("envelope") flow.
 *
 * The preimage is the key to the envelope. The payment hash is derived from it and
 * goes on the invoice, so the merchant's node can see the payment is locked but
 * cannot settle it without the preimage. SHA-256 is set explicitly on the invoice
 * (hash_algorithm) so this never depends on a node default.
 */

export interface HoldSecret {
  preimage: string; // 0x-prefixed, 32 bytes
  paymentHash: string; // 0x-prefixed sha256(preimage)
}

export function hashPreimage(preimage: string): string {
  const bytes = Buffer.from(preimage.replace(/^0x/i, ""), "hex");
  return "0x" + createHash("sha256").update(bytes).digest("hex");
}

export function newHoldSecret(): HoldSecret {
  const preimage = "0x" + randomBytes(32).toString("hex");
  return { preimage, paymentHash: hashPreimage(preimage) };
}

/** Random secret the buyer's browser keeps; it authorises "I got it". */
export function newBuyerToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Six digits the buyer reads out to the courier or merchant. */
export function newDeliveryCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Constant-time string comparison (hashes both sides first so lengths always match). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}
