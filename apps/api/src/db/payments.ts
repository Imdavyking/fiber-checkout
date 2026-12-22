/**
 * Dependency-free, file-backed payment store.
 *
 * Concurrency model: every method here is synchronous, so within this Node
 * process a single read-modify-write can never interleave with another. The
 * real hazard is check-then-act across `await` boundaries (e.g. two webhook
 * deliveries both seeing PENDING_FIAT and both paying the merchant). That is
 * why state changes go through `transition()`, which checks the current status
 * and writes the new one in the same synchronous step, and returns null if the
 * precondition no longer holds.
 *
 * Writes are atomic: data goes to a temp file which is then renamed over the
 * real one, so a crash mid-write cannot leave truncated JSON behind.
 *
 * Single-process only. Swap for Postgres (SELECT ... FOR UPDATE, or a
 * conditional UPDATE) behind this same interface before running more than one
 * API instance.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";

export type PaymentStatus =
  | "PENDING_FIAT" // invoice created, waiting on Paystack/Stripe to confirm
  | "FIAT_CONFIRMED" // provider confirmed the charge; settlement not yet started
  | "SETTLING" // treasury payment has been sent; awaiting its final status
  | "IN_ESCROW" // treasury's CKB is locked on the merchant's node (hold invoice Received); waiting for delivery
  | "RELEASING" // delivery confirmed; preimage revealed, waiting for the merchant's invoice to read Paid
  | "REFUND_DUE" // hold cancelled or expired; CKB went back to the treasury, the buyer's fiat must be refunded
  | "SETTLED" // treasury's Fiber payment to the merchant succeeded
  | "SETTLEMENT_FAILED" // fiat cleared but the Fiber payment did not succeed; needs manual payout
  | "EXPIRED";

/**
 * The "envelope". Server-side secrets: never return this object to a client as is,
 * use toPublicPayment().
 */
export interface Escrow {
  preimage: string; // SECRET: whoever holds it can release the CKB to the merchant
  buyerTokenHash: string; // sha256 of the token only the buyer holds ("I got it")
  deliveryCode: string; // 6 digits the buyer gives the courier or merchant
  codeAttempts: number; // wrong delivery-code guesses so far
  holdExpiresAt: string; // after this the platform cancels the hold and the buyer is refunded
  lockedAt?: string;
  releasedBy?: "buyer" | "delivery_code";
}

export interface Payment {
  id: string;
  merchantId: string;
  localCurrency: "NGN" | "USD";
  localAmount: number; // in the smallest unit the provider uses (kobo / cents)
  udtAmountBaseUnits: string; // stringified bigint, stablecoin base units quoted to the buyer
  invoiceAddress: string;
  invoicePaymentHash: string;
  provider: "paystack" | "stripe" | "ckb"; // "ckb": the buyer pays the Fiber invoice from their own wallet
  providerReference?: string; // Paystack reference / Stripe PaymentIntent id
  status: PaymentStatus;
  settlementPaymentHash?: string; // the treasury node's own send_payment hash
  settlementError?: string; // human-readable reason when settlement did not succeed
  escrow?: Escrow; // present for card/bank payments: funds are held until delivery is confirmed
  createdAt: string;
  updatedAt: string;
}

/** What a client may see. Strips the preimage and token hash; the delivery code only goes to the authenticated buyer. */
export type PublicPayment = Omit<Payment, "escrow"> & {
  escrow?: { holdExpiresAt: string; lockedAt?: string; releasedBy?: Escrow["releasedBy"] };
  deliveryCode?: string;
};

export function toPublicPayment(p: Payment, buyerAuthorized = false): PublicPayment {
  const { escrow, ...rest } = p;
  if (!escrow) return rest;
  return {
    ...rest,
    escrow: { holdExpiresAt: escrow.holdExpiresAt, lockedAt: escrow.lockedAt, releasedBy: escrow.releasedBy },
    ...(buyerAuthorized ? { deliveryCode: escrow.deliveryCode } : {}),
  };
}

const dbPath = process.env.DATABASE_PATH ?? "./data/payments.json";

function load(): Record<string, Payment> {
  if (!existsSync(dbPath)) return {};
  return JSON.parse(readFileSync(dbPath, "utf8")) as Record<string, Payment>;
}

function save(data: Record<string, Payment>): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  const tmpPath = `${dbPath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2));
  renameSync(tmpPath, dbPath); // atomic replace on POSIX filesystems
}

export const PaymentsStore = {
  create(p: Payment): Payment {
    const data = load();
    if (data[p.id]) throw new Error(`Payment ${p.id} already exists`);
    data[p.id] = p;
    save(data);
    return p;
  },

  get(id: string): Payment | undefined {
    return load()[id];
  },

  list(): Payment[] {
    return Object.values(load());
  },

  findByInvoiceHash(paymentHash: string): Payment | undefined {
    return Object.values(load()).find((p) => p.invoicePaymentHash === paymentHash);
  },

  /**
   * Atomically move a payment from one of `from` statuses to `to`.
   * Returns the updated record, or null if the payment is missing or its
   * current status is not in `from` (i.e. another request already moved it).
   * Callers must treat null as "do nothing" — this is what makes webhooks and
   * settlement idempotent.
   */
  transition(
    id: string,
    from: readonly PaymentStatus[],
    to: PaymentStatus,
    patch: Partial<Omit<Payment, "id" | "status">> = {}
  ): Payment | null {
    const data = load();
    const existing = data[id];
    if (!existing || !from.includes(existing.status)) return null;

    const updated: Payment = {
      ...existing,
      ...patch,
      status: to,
      updatedAt: new Date().toISOString(),
    };
    data[id] = updated;
    save(data);
    return updated;
  },
};
