import { treasuryNode } from "../fiber/nodes.js";
import { describeNode } from "../fiber/diagnostics.js";
import { PaymentsStore, type Payment } from "../db/payments.js";
import { lockInEscrow } from "./escrow.js";

/**
 * Settles a payment over the treasury's pre-funded Fiber channel.
 *
 * Idempotency: the first step atomically moves FIAT_CONFIRMED -> SETTLING. If
 * that transition fails, another caller already owns this payment (for example
 * a redelivered webhook), so we return null and send nothing. This guarantees
 * at most one send_payment per payment, even if the provider retries delivery.
 *
 * Failure handling:
 *  - send_payment throws before a hash exists: nothing was sent, so the payment
 *    is marked SETTLEMENT_FAILED with no hash.
 *  - The payment reports Failed: marked SETTLEMENT_FAILED with the hash kept
 *    for the operator's records.
 *  - Polling times out: the payment may still succeed later. It is marked
 *    SETTLEMENT_FAILED with a timeout reason so an operator checks get_payment
 *    before paying out manually. We do NOT resend, because that could pay twice.
 *
 * SETTLEMENT_FAILED always means "needs a human". Automatic retry is deliberately
 * not implemented, since a blind retry risks double payment.
 */
export async function settlePayment(payment: Payment): Promise<Payment | null> {
  // Card/bank payments carry an escrow: lock the CKB now, release it on delivery.
  if (payment.escrow) return lockInEscrow(payment);

  const claimed = PaymentsStore.transition(payment.id, ["FIAT_CONFIRMED"], "SETTLING");
  if (!claimed) return null;

  let paymentHash: string;
  try {
    const sent = await treasuryNode.sendPayment(claimed.invoiceAddress);
    paymentHash = sent.payment_hash;
  } catch (err) {
    return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLEMENT_FAILED", {
      settlementError: `send_payment failed before dispatch: ${errorMessage(err)} | treasury: ${await describeNode(treasuryNode)}`,
    });
  }

  try {
    const finalStatus = await treasuryNode.waitForPayment(paymentHash, { timeoutMs: 45_000 });
    if (finalStatus === "Success") {
      return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLED", {
        settlementPaymentHash: paymentHash,
      });
    }
    return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLEMENT_FAILED", {
      settlementPaymentHash: paymentHash,
      settlementError: `Fiber payment reported Failed | treasury: ${await describeNode(treasuryNode)}`,
    });
  } catch (err) {
    return PaymentsStore.transition(claimed.id, ["SETTLING"], "SETTLEMENT_FAILED", {
      settlementPaymentHash: paymentHash,
      settlementError: `Timed out awaiting final status; verify before paying out: ${errorMessage(err)}`,
    });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
