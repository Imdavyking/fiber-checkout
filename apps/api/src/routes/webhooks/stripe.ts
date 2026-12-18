import { Hono } from "hono";
import { createHmac, timingSafeEqual } from "node:crypto";
import { PaymentsStore } from "../../db/payments.js";
import { settlePayment } from "../../settlement/settle.js";

export const stripeWebhook = new Hono();

const TOLERANCE_SECONDS = 300;

function verifyStripeSignature(rawBody: string, header: string | undefined): boolean {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return false;

  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k, v];
    })
  ) as { t?: string; v1?: string };

  if (!parts.t || !parts.v1) return false;

  const age = Math.abs(Date.now() / 1000 - Number(parts.t));
  if (age > TOLERANCE_SECONDS) return false;

  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(parts.v1, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /webhooks/stripe
 * Listens for `payment_intent.succeeded`. The PaymentIntent's id was stored on
 * the payment record when it was created, so we look it up directly rather
 * than relying on metadata.
 */
stripeWebhook.post("/webhooks/stripe", async (c) => {
  const rawBody = await c.req.text();
  const signature = c.req.header("stripe-signature");

  if (!verifyStripeSignature(rawBody, signature)) {
    return c.json({ error: "invalid_signature" }, 401);
  }

  const event = JSON.parse(rawBody) as {
    type: string;
    data: { object: { id: string; amount_received: number; currency: string; metadata?: { paymentId?: string } } };
  };

  if (event.type !== "payment_intent.succeeded") {
    return c.json({ received: true });
  }

  const intent = event.data.object;
  const paymentId = intent.metadata?.paymentId;
  const payment = paymentId ? PaymentsStore.get(paymentId) : undefined;
  if (!payment) {
    return c.json({ error: "payment_not_found" }, 404);
  }

  if (
    intent.amount_received !== payment.localAmount ||
    intent.currency.toUpperCase() !== payment.localCurrency
  ) {
    PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "SETTLEMENT_FAILED", {
      providerReference: intent.id,
      settlementError: `Amount mismatch: received ${intent.amount_received} ${intent.currency}, expected ${payment.localAmount} ${payment.localCurrency}`,
    });
    return c.json({ error: "amount_mismatch" }, 400);
  }

  // Atomic claim: a redelivered webhook finds the payment already past
  // PENDING_FIAT and is acknowledged without settling a second time.
  const confirmed = PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "FIAT_CONFIRMED", {
    providerReference: intent.id,
  });
  if (!confirmed) {
    return c.json({ received: true, duplicate: true });
  }

  settlePayment(confirmed).catch((err) => {
    console.error(`Settlement crashed for payment ${confirmed.id}:`, err);
  });

  return c.json({ received: true });
});
