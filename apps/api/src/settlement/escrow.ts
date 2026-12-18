import { merchantNode, treasuryNode } from "../fiber/nodes.js";
import { describeNode } from "../fiber/diagnostics.js";
import type { FiberClient } from "../fiber/client.js";
import { PaymentsStore, type Payment } from "../db/payments.js";

/**
 * Escrow ("envelope") settlement.
 *
 *   FIAT_CONFIRMED -> SETTLING -> IN_ESCROW -> RELEASING -> SETTLED
 *                                     \-> REFUND_DUE (hold expired or cancelled)
 *
 * 1. lockInEscrow: the treasury pays the merchant's HOLD invoice. The merchant's node
 *    accepts the payment but cannot settle it (it never saw the preimage), so the CKB
 *    is visibly locked: get_invoice reads "Received".
 * 2. releaseEscrow: delivery is confirmed, the platform reveals the preimage with
 *    settle_invoice, and the merchant's invoice becomes Paid.
 * 3. expireEscrow: no confirmation before the deadline. The hold is cancelled and the
 *    CKB returns to the treasury. The buyer's fiat is then owed back (REFUND_DUE).
 *
 * Every state change goes through PaymentsStore.transition so concurrent requests
 * (a double tap, a retry, the sweeper) cannot release or refund the same payment twice.
 */

export interface EscrowDeps {
  merchantNode: Pick<FiberClient, "getInvoice" | "settleInvoice" | "cancelInvoice">;
  treasuryNode: Pick<FiberClient, "sendPayment" | "getPayment">;
  describeTreasury: () => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  lockTimeoutMs: number;
  releaseTimeoutMs: number;
  pollMs: number;
}

export const defaultDeps: EscrowDeps = {
  merchantNode,
  treasuryNode,
  describeTreasury: () => describeNode(treasuryNode),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  lockTimeoutMs: 45_000,
  releaseTimeoutMs: 20_000,
  pollMs: 1_500,
};

const isHeld = (status: string) => status === "Received" || status === "Accepted";
const isDead = (status: string) => status === "Cancelled" || status === "Expired";

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function safeGetInvoice(deps: EscrowDeps, hash: string) {
  try {
    return await deps.merchantNode.getInvoice(hash);
  } catch {
    return null; // node unreachable: callers treat "unknown" conservatively
  }
}

/** Step 1: lock the treasury's CKB on the merchant's node. */
export async function lockInEscrow(payment: Payment, deps: EscrowDeps = defaultDeps): Promise<Payment | null> {
  const claimed = PaymentsStore.transition(payment.id, ["FIAT_CONFIRMED"], "SETTLING");
  if (!claimed || !claimed.escrow) return null;

  // Fiat cleared too late for a meaningful hold: send nothing, refund instead.
  if (Date.now() >= Date.parse(claimed.escrow.holdExpiresAt)) {
    return PaymentsStore.transition(claimed.id, ["SETTLING"], "REFUND_DUE", {
      settlementError: "Payment cleared after the escrow window ended; nothing was sent over Fiber.",
    });
  }

  let paymentHash: string;
  try {
    paymentHash = (await deps.treasuryNode.sendPayment(claimed.invoiceAddress)).payment_hash;
  } catch (err) {
    return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLEMENT_FAILED", {
      settlementError: `send_payment failed before dispatch: ${errorMessage(err)} | treasury: ${await deps.describeTreasury()}`,
    });
  }

  // The treasury's payment stays Inflight while the hold is open, so "locked" means the
  // MERCHANT's invoice reads Received, not that send_payment reports Success.
  const deadline = Date.now() + deps.lockTimeoutMs;
  while (Date.now() < deadline) {
    const invoice = await safeGetInvoice(deps, claimed.invoicePaymentHash);
    if (invoice && isHeld(invoice.status)) {
      return PaymentsStore.transition(claimed.id, ["SETTLING"], "IN_ESCROW", {
        settlementPaymentHash: paymentHash,
        escrow: { ...claimed.escrow, lockedAt: new Date().toISOString() },
      });
    }
    if (invoice && isDead(invoice.status)) {
      return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLEMENT_FAILED", {
        settlementPaymentHash: paymentHash,
        settlementError: `Merchant invoice is ${invoice.status}; the CKB was not locked.`,
      });
    }
    try {
      const sent = await deps.treasuryNode.getPayment(paymentHash);
      if (sent.status === "Failed") {
        return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLEMENT_FAILED", {
          settlementPaymentHash: paymentHash,
          settlementError: `Fiber payment reported Failed: ${sent.failed_error ?? "no reason given"} | treasury: ${await deps.describeTreasury()}`,
        });
      }
    } catch {
      /* transient: keep polling */
    }
    await deps.sleep(deps.pollMs);
  }

  return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLEMENT_FAILED", {
    settlementPaymentHash: paymentHash,
    settlementError:
      "Timed out waiting for the merchant's invoice to show the held payment. " +
      "Check get_invoice on the merchant node before paying anything out. The hold returns to the treasury on its own if it never completes.",
  });
}

export type ReleaseResult =
  | { ok: true; payment: Payment }
  | { ok: false; reason: "not_found" | "not_in_escrow" | "release_failed"; payment?: Payment; message?: string };

/** Step 2: delivery confirmed. Reveal the preimage so the merchant's node can claim the CKB. */
export async function releaseEscrow(
  id: string,
  by: "buyer" | "delivery_code",
  deps: EscrowDeps = defaultDeps,
): Promise<ReleaseResult> {
  const current = PaymentsStore.get(id);
  if (!current) return { ok: false, reason: "not_found" };
  // Idempotent: a second tap on "I got it" after release is not an error.
  if (current.status === "RELEASING" || current.status === "SETTLED") return { ok: true, payment: current };
  if (current.status !== "IN_ESCROW" || !current.escrow) {
    return { ok: false, reason: "not_in_escrow", payment: current };
  }

  const releasing = PaymentsStore.transition(id, ["IN_ESCROW"], "RELEASING", {
    escrow: { ...current.escrow, releasedBy: by },
    settlementError: undefined,
  });
  if (!releasing || !releasing.escrow) {
    // Lost a race with another confirm or with expiry: report whatever won.
    const now = PaymentsStore.get(id);
    return now && (now.status === "RELEASING" || now.status === "SETTLED")
      ? { ok: true, payment: now }
      : { ok: false, reason: "not_in_escrow", payment: now };
  }

  const hash = releasing.invoicePaymentHash;
  try {
    await deps.merchantNode.settleInvoice(hash, releasing.escrow.preimage);
  } catch (err) {
    // The call may have worked even though we saw an error, so look at the invoice before deciding.
    const invoice = await safeGetInvoice(deps, hash);
    if (invoice?.status !== "Paid") {
      if (invoice && isDead(invoice.status)) {
        const refund = PaymentsStore.transition(id, ["RELEASING"], "REFUND_DUE", {
          settlementError: `Hold was ${invoice.status} before it could be released.`,
        });
        return { ok: false, reason: "release_failed", payment: refund ?? undefined, message: `invoice ${invoice.status}` };
      }
      const back = PaymentsStore.transition(id, ["RELEASING"], "IN_ESCROW", {
        escrow: { ...releasing.escrow, releasedBy: undefined },
        settlementError: `Release failed, try again: ${errorMessage(err)}`,
      });
      return { ok: false, reason: "release_failed", payment: back ?? undefined, message: errorMessage(err) };
    }
  }

  const settled = await waitForPaid(deps, hash, id);
  return { ok: true, payment: settled ?? PaymentsStore.get(id)! };
}

async function waitForPaid(deps: EscrowDeps, hash: string, id: string): Promise<Payment | null> {
  const deadline = Date.now() + deps.releaseTimeoutMs;
  while (Date.now() < deadline) {
    const invoice = await safeGetInvoice(deps, hash);
    if (invoice?.status === "Paid") return PaymentsStore.transition(id, ["RELEASING"], "SETTLED");
    await deps.sleep(deps.pollMs);
  }
  return null; // still RELEASING: refreshEscrow finishes it on the next read
}

/** Step 3: deadline passed with no confirmation. Cancel the hold; the CKB returns to the treasury. */
export async function expireEscrow(payment: Payment, deps: EscrowDeps = defaultDeps): Promise<Payment | null> {
  // Claim first so a confirm that arrives mid-cancel cannot also release it.
  const claimed = PaymentsStore.transition(payment.id, ["IN_ESCROW"], "REFUND_DUE", {
    settlementError: "Delivery was not confirmed before the escrow deadline; the hold was cancelled.",
  });
  if (!claimed) return null;
  try {
    await deps.merchantNode.cancelInvoice(claimed.invoicePaymentHash);
  } catch (err) {
    // Best effort: the TLC also expires on its own and returns the CKB to the treasury.
    console.error(`cancel_invoice failed for ${claimed.id}:`, errorMessage(err));
  }
  return claimed;
}

/** Re-check the merchant's invoice for payments that are waiting on the network. Safe to call on every read. */
export async function refreshEscrow(payment: Payment, deps: EscrowDeps = defaultDeps): Promise<Payment> {
  if (!payment.escrow) return payment;

  if (payment.status === "IN_ESCROW") {
    if (Date.now() >= Date.parse(payment.escrow.holdExpiresAt)) {
      return (await expireEscrow(payment, deps)) ?? PaymentsStore.get(payment.id) ?? payment;
    }
    const invoice = await safeGetInvoice(deps, payment.invoicePaymentHash);
    if (invoice && isDead(invoice.status)) {
      return (
        PaymentsStore.transition(payment.id, ["IN_ESCROW"], "REFUND_DUE", {
          settlementError: `Merchant invoice became ${invoice.status}; the hold is gone.`,
        }) ?? payment
      );
    }
  }

  if (payment.status === "RELEASING") {
    const invoice = await safeGetInvoice(deps, payment.invoicePaymentHash);
    if (invoice?.status === "Paid") {
      return PaymentsStore.transition(payment.id, ["RELEASING"], "SETTLED") ?? payment;
    }
    if (invoice && isDead(invoice.status)) {
      return (
        PaymentsStore.transition(payment.id, ["RELEASING"], "REFUND_DUE", {
          settlementError: `Merchant invoice became ${invoice.status} during release.`,
        }) ?? payment
      );
    }
  }

  return PaymentsStore.get(payment.id) ?? payment;
}

/** Background pass: expire overdue holds and finish releases that were still pending. */
export async function sweepEscrows(deps: EscrowDeps = defaultDeps): Promise<void> {
  for (const payment of PaymentsStore.list()) {
    if (payment.escrow && (payment.status === "IN_ESCROW" || payment.status === "RELEASING")) {
      await refreshEscrow(payment, deps).catch((err) =>
        console.error(`escrow sweep failed for ${payment.id}:`, errorMessage(err)),
      );
    }
  }
}
