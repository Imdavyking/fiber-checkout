import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import {
  merchantNode,
  UDT_TYPE_SCRIPT,
  FIBER_CURRENCY,
} from "../fiber/nodes.js";
import { generatePreimage } from "../fiber/preimage.js";
import { PaymentsStore, toPublicPayment } from "../db/payments.js";
import { initializePaystackTransaction } from "../providers/paystack.js";
import { createStripePaymentIntent } from "../providers/stripe.js";
import { parseCheckoutInput } from "../validation.js";
import { quoteShannons } from "../fx/rate.js";
import {
  releaseEscrow,
  cancelEscrow,
  releaseIfAuto,
} from "../settlement/settle.js";
import { requireMerchantKey } from "../auth.js";

export const checkoutRoute = new Hono();

/**
 * POST /v1/checkout
 * body: {
 *   merchantId, email,
 *   localCurrency: "NGN" | "USD",
 *   localAmount,            // kobo for NGN, cents for USD
 *   provider: "paystack" | "stripe",
 *   description?, callbackUrl?
 * }
 *
 * The CKB amount is computed on the server from live rates. The client never
 * chooses the payout amount.
 */
checkoutRoute.post("/v1/checkout", async (c) => {
  try {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }

    const parsed = parseCheckoutInput(raw);
    if (!parsed.ok) {
      return c.json(
        { error: "validation_failed", details: parsed.errors },
        400,
      );
    }
    const body = parsed.value;

    const quote = await quoteShannons(body.localCurrency, body.localAmount);

    // Hold invoice: we generate the preimage ourselves and only ever give the
    // merchant node the hash, so the invoice can be paid (locking the funds)
    // but cannot auto-settle. Only this API's later release/cancel decides
    // whether the merchant actually gets paid.
    const { preimage, paymentHash } = generatePreimage();

    const invoice = await merchantNode.newInvoice({
      amountBaseUnits: quote.shannons,
      currency: FIBER_CURRENCY,
      description: body.description ?? `Order for merchant ${body.merchantId}`,
      expirySeconds: 60 * 15,
      udtTypeScript: UDT_TYPE_SCRIPT,
      paymentHash,
    });

    const now = new Date().toISOString();
    const payment = PaymentsStore.create({
      id: randomUUID(),
      merchantId: body.merchantId,
      localCurrency: body.localCurrency,
      localAmount: body.localAmount,
      udtAmountBaseUnits: quote.shannons.toString(),
      invoiceAddress: invoice.invoice_address,
      invoicePaymentHash: paymentHash,
      holdPreimage: preimage,
      provider: body.provider,
      status: "PENDING_FIAT",
      createdAt: now,
      updatedAt: now,
    });

    if (body.provider === "ckb") {
      // No fiat leg: the buyer pays the invoice from their own Fiber wallet.
      // GET /v1/payments/:id checks the invoice and marks the payment settled.
      return c.json({
        paymentId: payment.id,
        invoiceAddress: payment.invoiceAddress,
        ckb: quote.ckb,
        provider: "ckb" as const,
      });
    }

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
        ckb: quote.ckb,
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
      ckb: quote.ckb,
      provider: "stripe" as const,
      clientSecret: intent.clientSecret,
    });
  } catch (err) {
    console.error("checkout failed:", err);
    return c.json(
      {
        error: "checkout_failed",
        message: err instanceof Error ? err.message : String(err),
      },
      500,
    );
  }
});

checkoutRoute.get("/v1/quote", async (c) => {
  const currency = c.req.query("localCurrency");
  const amount = Number(c.req.query("localAmount"));
  if (
    (currency !== "NGN" && currency !== "USD") ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  ) {
    return c.json({ error: "invalid_query" }, 400);
  }
  try {
    const q = await quoteShannons(currency, amount);
    return c.json({
      ckb: q.ckb,
      shannons: q.shannons.toString(),
      ckbUsd: q.ckbUsd,
    });
  } catch (err) {
    return c.json({ error: "rate_unavailable", message: String(err) }, 503);
  }
});

checkoutRoute.get("/v1/payments/:id", async (c) => {
  let payment = PaymentsStore.get(c.req.param("id"));
  if (!payment) return c.json({ error: "not_found" }, 404);

  // CKB-direct payments have no webhook, so check the merchant's invoice here.
  // It's a hold invoice, so a buyer paying it lands it in "Received", not
  // "Paid" — the merchant still has to call /release to actually get paid.
  if (payment.provider === "ckb" && payment.status === "PENDING_FIAT") {
    try {
      const invoice = await merchantNode.getInvoice(payment.invoicePaymentHash);
      if (invoice.status === "Received" || invoice.status === "Paid") {
        // Only the request that wins this transition may auto-release, so
        // concurrent status polls can't both try to settle the invoice.
        const locked = PaymentsStore.transition(
          payment.id,
          ["PENDING_FIAT"],
          "FUNDS_LOCKED",
        );
        payment = locked
          ? await releaseIfAuto(locked)
          : (PaymentsStore.get(payment.id) ?? payment);
      } else if (
        invoice.status === "Expired" ||
        invoice.status === "Cancelled"
      ) {
        payment =
          PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "EXPIRED") ??
          payment;
      }
    } catch (err) {
      // Node unreachable: return the stored status rather than failing the page.
      console.error("ckb invoice check failed:", err);
    }
  }

  return c.json(toPublicPayment(payment));
});

/**
 * POST /v1/payments/:id/release
 * Escrow release: call this once your fulfillment condition is met (order
 * shipped, service delivered, buyer confirmed receipt — whatever the product
 * decides). Reveals the preimage, which pays the merchant and finalizes the
 * treasury's payment in the same action. Only valid from FUNDS_LOCKED.
 * Merchant-only: requires the X-Merchant-API-Key header.
 */
checkoutRoute.post(
  "/v1/payments/:id/release",
  requireMerchantKey,
  async (c) => {
    const payment = PaymentsStore.get(c.req.param("id"));
    if (!payment) return c.json({ error: "not_found" }, 404);
    if (payment.status !== "FUNDS_LOCKED") {
      return c.json({ error: "wrong_status", status: payment.status }, 409);
    }

    try {
      const released = await releaseEscrow(payment);
      if (!released) {
        return c.json({ error: "already_resolved" }, 409);
      }
      return c.json(toPublicPayment(released));
    } catch (err) {
      console.error(`release failed for ${payment.id}:`, err);
      return c.json(
        {
          error: "release_failed",
          message: err instanceof Error ? err.message : String(err),
        },
        500,
      );
    }
  },
);

/**
 * POST /v1/payments/:id/cancel
 * Escrow cancellation: unwinds the hold invoice before release, returning
 * the locked CKB to the treasury. The fiat charge already cleared, so this
 * does not refund the buyer automatically — see ESCROW_CANCELLED handling
 * in the README. Only valid from FUNDS_LOCKED.
 * Merchant-only: requires the X-Merchant-API-Key header.
 */
checkoutRoute.post("/v1/payments/:id/cancel", requireMerchantKey, async (c) => {
  const payment = PaymentsStore.get(c.req.param("id"));
  if (!payment) return c.json({ error: "not_found" }, 404);
  if (payment.status !== "FUNDS_LOCKED") {
    return c.json({ error: "wrong_status", status: payment.status }, 409);
  }

  try {
    const cancelled = await cancelEscrow(payment);
    if (!cancelled) {
      return c.json({ error: "already_resolved" }, 409);
    }
    return c.json(toPublicPayment(cancelled));
  } catch (err) {
    console.error(`cancel failed for ${payment.id}:`, err);
    return c.json(
      {
        error: "cancel_failed",
        message: err instanceof Error ? err.message : String(err),
      },
      500,
    );
  }
});
