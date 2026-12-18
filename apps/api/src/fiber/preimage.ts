import { randomBytes, createHash } from "node:crypto";

/**
 * Generates the (preimage, payment_hash) pair behind a hold invoice.
 *
 * The preimage is kept secret by this API — never given to the merchant
 * node and never returned to a buyer-facing response — so the merchant
 * node can accept the payment (it sits in `Received` state) but cannot
 * settle it on its own. Only this API, by calling settle_invoice with the
 * preimage, decides when the locked funds actually move to the merchant.
 *
 * fnn expects both values as 0x-prefixed hex. The hash is plain SHA-256 of
 * the 32 random preimage bytes, matching a standard HTLC/hold-invoice setup.
 */
export function generatePreimage(): { preimage: string; paymentHash: string } {
  const bytes = randomBytes(32);
  const preimage = `0x${bytes.toString("hex")}`;
  const paymentHash = `0x${createHash("sha256").update(bytes).digest("hex")}`;
  return { preimage, paymentHash };
}
