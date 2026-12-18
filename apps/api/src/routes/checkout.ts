import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { merchantNode, UDT_TYPE_SCRIPT, FIBER_CURRENCY } from "../fiber/nodes.js";
import { PaymentsStore, toPublicPayment, type Escrow } from "../db/payments.js";
import { newBuyerToken, newDeliveryCode, newHoldSecret, safeEqual, sha256Hex } from "../fiber/hold.js";
import { refreshEscrow, releaseEscrow } from "../settlement/escrow.js";
import { initializePaystackTransaction } from "../providers/paystack.js";
import { createStripePaymentIntent } from "../providers/stripe.js";
import { parseCheckoutInput } from "../validation.js";
import { quoteShannons } from "../fx/rate.js";

export const checkoutRoute = new Hono();

/** Card/bank payments are escrowed unless ESCROW_ENABLED=false. */
const ESCROW_ENABLED = process.env.ESCROW_ENABLED !== "false";
/** How long delivery has to be confirmed, counted from checkout. Keep it under the node's TLC expiry. */
const ESCROW_HOLD_SECONDS = Number(process.env.ESCROW_HOLD_SECONDS ?? 12 * 60 * 60);
const ESCROW_FINAL_EXPIRY_MS = process.env.ESCROW_FINAL_EXPIRY_DELTA_MS
  ? Number(process.env.ESCROW_FINAL_EXPIRY_DELTA_MS)
  : undefined;
const MAX_CODE_ATTEMPTS = 5;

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

    // Card/bank payments get an envelope: a hold invoice whose preimage only we keep.
    const useEscrow = ESCROW_ENABLED && body.provider !== "ckb";
    const secret = useEscrow ? newHoldSecret() : undefined;
    const buyerToken = useEscrow ? newBuyerToken() : undefined;

    const invoice = await merchantNode.newInvoice({
      amountBaseUnits: quote.shannons,
      currency: FIBER_CURRENCY,
      description: body.description ?? `Order for merchant ${body.merchantId}`,
      // The invoice must outlive the hold: buyer's payment window plus the escrow period.
      expirySeconds: useEscrow ? ESCROW_HOLD_SECONDS + 10 * 60 : 60 * 15,
      udtTypeScript: UDT_TYPE_SCRIPT,
      paymentHash: secret?.paymentHash,
      hashAlgorithm: secret ? "sha256" : undefined,
      finalExpiryDeltaMs: useEscrow ? ESCROW_FINAL_EXPIRY_MS : undefined,
    });
    if (secret && invoice.invoice.data.payment_hash.toLowerCase() !== secret.paymentHash) {
      throw new Error("Merchant node returned a different payment hash than the hold invoice asked for");
    }

    const escrow: Escrow | undefined =
      secret && buyerToken
        ? {
            preimage: secret.preimage,
            buyerTokenHash: sha256Hex(buyerToken),
            deliveryCode: newDeliveryCode(),
            codeAttempts: 0,
            holdExpiresAt: new Date(Date.now() + ESCROW_HOLD_SECONDS * 1000).toISOString(),
          }
        : undefined;

    const now = new Date().toISOString();
    const payment = PaymentsStore.create({
      id: randomUUID(),
      merchantId: body.merchantId,
      localCurrency: body.localCurrency,
      localAmount: body.localAmount,
      udtAmountBaseUnits: quote.shannons.toString(),
      invoiceAddress: invoice.invoice_address,
      invoicePaymentHash: invoice.invoice.data.payment_hash,
      provider: body.provider,
      status: "PENDING_FIAT",
      escrow,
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
        buyerToken,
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
      buyerToken,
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
  if (payment.provider === "ckb" && payment.status === "PENDING_FIAT") {
    try {
      const invoice = await merchantNode.getInvoice(payment.invoicePaymentHash);
      if (invoice.status === "Paid") {
        payment =
          PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "SETTLED") ?? payment;
      } else if (invoice.status === "Expired" || invoice.status === "Cancelled") {
        payment =
          PaymentsStore.transition(payment.id, ["PENDING_FIAT"], "EXPIRED") ?? payment;
      }
    } catch (err) {
      // Node unreachable: return the stored status rather than failing the page.
      console.error("ckb invoice check failed:", err);
    }
  }

  // Escrowed payments: notice expired holds and finished releases.
  payment = await refreshEscrow(payment);

  return c.json(toPublicPayment(payment, isBuyer(payment, c.req.header("x-buyer-token"))));
});

function isBuyer(payment: { escrow?: Escrow }, token: string | undefined): boolean {
  return !!payment.escrow && !!token && safeEqual(sha256Hex(token), payment.escrow.buyerTokenHash);
}

/**
 * POST /v1/payments/:id/confirm
 * Delivery confirmed: release the escrow to the merchant. Two ways in:
 *   - the buyer, with the secret token from checkout (header x-buyer-token) = "I got it"
 *   - anyone with the 6-digit delivery code in the body: { code } (the courier or merchant)
 */
checkoutRoute.post("/v1/payments/:id/confirm", async (c) => {
  const payment = PaymentsStore.get(c.req.param("id"));
  if (!payment) return c.json({ error: "not_found" }, 404);
  if (!payment.escrow) return c.json({ error: "not_escrowed" }, 400);

  let body: { code?: unknown } = {};
  try {
    body = (await c.req.json()) as { code?: unknown };
  } catch {
    /* no body is fine when a buyer token is used */
  }

  const buyer = isBuyer(payment, c.req.header("x-buyer-token"));
  let by: "buyer" | "delivery_code" | null = buyer ? "buyer" : null;

  if (!by) {
    if (typeof body.code !== "string") return c.json({ error: "unauthorized" }, 401);
    if (payment.escrow.codeAttempts >= MAX_CODE_ATTEMPTS) return c.json({ error: "code_locked" }, 429);
    if (!safeEqual(body.code.trim(), payment.escrow.deliveryCode)) {
      const updated = PaymentsStore.transition(payment.id, ["IN_ESCROW"], "IN_ESCROW", {
        escrow: { ...payment.escrow, codeAttempts: payment.escrow.codeAttempts + 1 },
      });
      const left = MAX_CODE_ATTEMPTS - (updated?.escrow?.codeAttempts ?? payment.escrow.codeAttempts + 1);
      return c.json({ error: "invalid_code", attemptsLeft: Math.max(left, 0) }, 403);
    }
    by = "delivery_code";
  }

  const result = await releaseEscrow(payment.id, by);
  if (!result.ok) {
    const status = result.reason === "not_found" ? 404 : result.reason === "not_in_escrow" ? 409 : 502;
    return c.json(
      {
        error: result.reason,
        message: result.message,
        payment: result.payment && toPublicPayment(result.payment, buyer),
      },
      status,
    );
  }
  return c.json(toPublicPayment(result.payment, buyer));
});
