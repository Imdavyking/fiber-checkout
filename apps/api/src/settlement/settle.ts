import { treasuryNode, merchantNode } from "../fiber/nodes.js";
import { describeNode } from "../fiber/diagnostics.js";
import { PaymentsStore, type Payment } from "../db/payments.js";

/**
 * Settles the fiat leg into escrow: the treasury pays the merchant's *hold*
 * invoice, which locks the funds without releasing them.
 *
 * Idempotency: the first step atomically moves FIAT_CONFIRMED -> SETTLING. If
 * that transition fails, another caller already owns this payment (for example
 * a redelivered webhook), so we return null and send nothing. This guarantees
 * at most one send_payment per payment, even if the provider retries delivery.
 *
 * Because the merchant's invoice is a hold invoice (see fiber/preimage.ts),
 * the treasury's send_payment will NOT resolve to "Success" on its own —
 * the HTLC sits locked until something calls settle_invoice. So instead of
 * waiting for the payment to finish, we poll the merchant's invoice for
 * "Received" (funds have arrived and are locked). Finishing the payment is a
 * separate step: releaseEscrow() or cancelEscrow() below. With ESCROW_MODE=auto
 * (the default) releaseIfAuto() calls releaseEscrow() right after the lock; in
 * "manual" mode it waits for the merchant.
 *
 * Failure handling:
 *  - send_payment throws before a hash exists: nothing was sent, so the payment
 *    is marked SETTLEMENT_FAILED with no hash.
 *  - The invoice reports Cancelled/Expired, or we time out waiting for Received:
 *    marked SETTLEMENT_FAILED with the hash kept for the operator's records.
 *
 * SETTLEMENT_FAILED always means "needs a human". Automatic retry is deliberately
 * not implemented, since a blind retry risks double payment.
 */
export async function settlePayment(payment: Payment): Promise<Payment | null> {
  const claimed = PaymentsStore.transition(
    payment.id,
    ["FIAT_CONFIRMED"],
    "SETTLING",
  );
  if (!claimed) return null;

  try {
    await treasuryNode.sendPayment(claimed.invoiceAddress);
  } catch (err) {
    return PaymentsStore.transition(
      claimed.id,
      ["SETTLING"],
      "SETTLEMENT_FAILED",
      {
        settlementError: `send_payment failed before dispatch: ${errorMessage(err)} | treasury: ${await describeNode(treasuryNode)}`,
      },
    );
  }

  let locked: Payment | null;
  try {
    await waitForHoldInvoiceLocked(claimed.invoicePaymentHash, {
      timeoutMs: 45_000,
    });
    locked = PaymentsStore.transition(
      claimed.id,
      ["SETTLING"],
      "FUNDS_LOCKED",
      {
        settlementPaymentHash: claimed.invoicePaymentHash,
      },
    );
  } catch (err) {
    return PaymentsStore.transition(
      claimed.id,
      ["SETTLING"],
      "SETTLEMENT_FAILED",
      {
        settlementPaymentHash: claimed.invoicePaymentHash,
        settlementError: `Hold invoice never reached Received: ${errorMessage(err)} | treasury: ${await describeNode(treasuryNode)}`,
      },
    );
  }

  // Outside the try above on purpose: a failed release must not be recorded as
  // a failed settlement. The funds are safely locked either way.
  return locked ? releaseIfAuto(locked) : null;
}

/**
 * ESCROW_MODE controls what happens once funds are locked:
 *  - "auto" (default): release immediately. The fiat webhook (or the buyer's
 *    own CKB payment) already proves the buyer has paid, so the merchant is
 *    paid right away.
 *  - "manual": leave the payment in FUNDS_LOCKED until the merchant calls
 *    POST /v1/payments/:id/release (or /cancel).
 */
export function autoReleaseEnabled(): boolean {
  return (process.env.ESCROW_MODE ?? "auto").trim().toLowerCase() !== "manual";
}

/**
 * Releases a just-locked payment when ESCROW_MODE is "auto". Never throws: if
 * the release fails (node unreachable, etc.) the payment stays FUNDS_LOCKED, so
 * the merchant's release button still works as a retry. Returns the updated
 * payment, or the input payment unchanged when nothing was released.
 */
export async function releaseIfAuto(payment: Payment): Promise<Payment> {
  if (!autoReleaseEnabled()) return payment;
  try {
    return (await releaseEscrow(payment)) ?? payment;
  } catch (err) {
    console.error(
      `auto-release failed for ${payment.id}; left in FUNDS_LOCKED for manual release:`,
      err,
    );
    return payment;
  }
}

/**
 * Releases escrow: reveals the preimage, which settles the merchant's hold
 * invoice (paying the merchant) and resolves the treasury's send_payment to
 * Success in the same action.
 *
 * Call this once your fulfillment condition is met — e.g. the merchant marks
 * the order fulfilled, or the buyer confirms receipt. There is no automatic
 * trigger: a human or an app-level event decides, which is the entire point
 * of holding the invoice rather than letting it auto-settle.
 */
export async function releaseEscrow(payment: Payment): Promise<Payment | null> {
  if (payment.status !== "FUNDS_LOCKED") return null;
  if (!payment.holdPreimage) {
    throw new Error(
      `Payment ${payment.id} is FUNDS_LOCKED but has no holdPreimage on record — cannot release`,
    );
  }

  await merchantNode.settleInvoice({
    paymentHash: payment.invoicePaymentHash,
    paymentPreimage: payment.holdPreimage,
  });

  return PaymentsStore.transition(payment.id, ["FUNDS_LOCKED"], "SETTLED", {
    fulfillmentConfirmedAt: new Date().toISOString(),
  });
}

/**
 * Cancels escrow: unwinds the hold invoice before it settles, returning the
 * locked CKB to the treasury. The fiat charge already cleared, so cancelling
 * here does not refund the buyer automatically — that side needs a human,
 * same as SETTLEMENT_FAILED elsewhere in this app.
 */
export async function cancelEscrow(payment: Payment): Promise<Payment | null> {
  if (payment.status !== "FUNDS_LOCKED") return null;

  await merchantNode.cancelInvoice(payment.invoicePaymentHash);

  return PaymentsStore.transition(
    payment.id,
    ["FUNDS_LOCKED"],
    "ESCROW_CANCELLED",
    { escrowCancelledAt: new Date().toISOString() },
  );
}

/** Polls the merchant's hold invoice until it reaches Received, or throws on Cancelled/Expired/timeout. */
async function waitForHoldInvoiceLocked(
  paymentHash: string,
  { intervalMs = 1500, timeoutMs = 45_000 } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { status } = await merchantNode.getInvoice(paymentHash);
    if (status === "Received" || status === "Paid") return;
    if (status === "Cancelled" || status === "Expired") {
      throw new Error(`Merchant invoice is ${status}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Timed out waiting for invoice ${paymentHash} to be Received`,
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
