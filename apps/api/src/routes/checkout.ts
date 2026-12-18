import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { merchantNode, UDT_TYPE_SCRIPT, FIBER_CURRENCY } from "../fiber/nodes.js";
import { PaymentsStore } from "../db/payments.js";
import { initializePaystackTransaction } from "../providers/paystack.js";
import { createStripePaymentIntent } from "../providers/stripe.js";
import { parseCheckoutInput } from "../validation.js";

export const checkoutRoute = new Hono();

/**
 * POST /v1/checkout
 * body: {
 *   merchantId, email,
 *   localCurrency: "NGN" | "USD",
 *   localAmount,            // kobo for NGN, cents for USD
 *   udtAmountBaseUnits,     // the stablecoin amount quoted to the buyer
 *   provider: "paystack" | "stripe",
 *   description?
 * }
 *
 * 1. Creates a Fiber invoice on the merchant's node for the stablecoin amount.
 * 2. Initiates the matching fiat charge (Paystack authorization_url, or a
 *    Stripe PaymentIntent clientSecret) so the frontend can take the buyer
 *    straight into payment.
 * 3. Returns everything the frontend needs; settlement happens later, off
 *    the provider's webhook.
 */
checkoutRoute.post("/v1/checkout", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }

  const parsed = parseCheckoutInput(raw);
  if (!parsed.ok) {
    return c.json({ error: "validation_failed", details: parsed.errors }, 400);
  }
  const body = parsed.value;

  const invoice = await merchantNode.newInvoice({
    amountBaseUnits: BigInt(body.udtAmountBaseUnits),
    currency: FIBER_CURRENCY,
    description: body.description ?? `Order for merchant ${body.merchantId}`,
    expirySeconds: 60 * 15,
    udtTypeScript: UDT_TYPE_SCRIPT,
  });

  const now = new Date().toISOString();
  const payment = PaymentsStore.create({
    id: randomUUID(),
    merchantId: body.merchantId,
    localCurrency: body.localCurrency,
    localAmount: body.localAmount,
    udtAmountBaseUnits: body.udtAmountBaseUnits,
    invoiceAddress: invoice.invoice_address,
    invoicePaymentHash: invoice.invoice.data.payment_hash,
    provider: body.provider,
    status: "PENDING_FIAT",
    createdAt: now,
    updatedAt: now,
  });

  if (body.provider === "paystack") {
    const tx = await initializePaystackTransaction({
      email: body.email,
      amountKobo: body.localAmount,
      paymentId: payment.id,
      callbackUrl: body.callbackUrl,
    });
    PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "PENDING_FIAT", {
      providerReference: tx.reference,
    });
    return c.json({
      paymentId: payment.id,
      invoiceAddress: payment.invoiceAddress,
      provider: "paystack" as const,
      authorizationUrl: tx.authorizationUrl,
    });
  }

  const intent = await createStripePaymentIntent({
    amountCents: body.localAmount,
    paymentId: payment.id,
  });
  PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "PENDING_FIAT", {
    providerReference: intent.id,
  });
  return c.json({
    paymentId: payment.id,
    invoiceAddress: payment.invoiceAddress,
    provider: "stripe" as const,
    clientSecret: intent.clientSecret,
  });
});

checkoutRoute.get("/v1/payments/:id", (c) => {
  const payment = PaymentsStore.get(c.req.param("id"));
  if (!payment) return c.json({ error: "not_found" }, 404);
  return c.json(payment);
});
