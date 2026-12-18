import { Hono } from "hono";
import { createHmac, timingSafeEqual } from "node:crypto";
import { PaymentsStore } from "../../db/payments.js";
import { settlePayment } from "../../settlement/settle.js";

export const paystackWebhook = new Hono();

function verifyPaystackSignature(rawBody: string, signatureHeader: string | undefined): boolean {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret || !signatureHeader) return false;

  const expected = createHmac("sha512", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /webhooks/paystack
 * Listens for `charge.success`. On a verified event, looks up the payment by
 * the Paystack reference we set as `metadata.paymentId` at charge-init time,
 * marks it FIAT_CONFIRMED, and kicks off Fiber settlement.
 */
paystackWebhook.post("/webhooks/paystack", async (c) => {
  const rawBody = await c.req.text();
  const signature = c.req.header("x-paystack-signature");

  if (!verifyPaystackSignature(rawBody, signature)) {
    return c.json({ error: "invalid_signature" }, 401);
  }

  const event = JSON.parse(rawBody) as {
    event: string;
    data: { reference: string; amount: number; currency: string; metadata?: { paymentId?: string } };
  };

  if (event.event !== "charge.success") {
    return c.json({ received: true });
  }

  const paymentId = event.data.metadata?.paymentId;
  const payment = paymentId ? PaymentsStore.get(paymentId) : undefined;
  if (!payment) {
    return c.json({ error: "payment_not_found" }, 404);
  }

  // Amount from Paystack is in kobo; compare against the locked quote before settling.
  if (event.data.amount !== payment.localAmount || event.data.currency !== payment.localCurrency) {
    PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "SETTLEMENT_FAILED", {
      providerReference: event.data.reference,
      settlementError: `Amount mismatch: paid ${event.data.amount} ${event.data.currency}, expected ${payment.localAmount} ${payment.localCurrency}`,
    });
    return c.json({ error: "amount_mismatch" }, 400);
  }

  // Atomic claim: a redelivered webhook finds the payment already past
  // PENDING_FIAT and is acknowledged without settling a second time.
  const confirmed = PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "FIAT_CONFIRMED", {
    providerReference: event.data.reference,
  });
  if (!confirmed) {
    return c.json({ received: true, duplicate: true });
  }

  settlePayment(confirmed).catch((err) => {
    console.error(`Settlement crashed for payment ${confirmed.id}:`, err);
  });

  return c.json({ received: true });
});
