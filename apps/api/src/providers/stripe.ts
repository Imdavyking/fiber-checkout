/**
 * Thin fetch-based Stripe client — just PaymentIntent creation.
 * (The official `stripe` SDK is a fine swap-in later; this avoids the
 * extra dependency for the demo.)
 */

const STRIPE_BASE = "https://api.stripe.com/v1";

export async function createStripePaymentIntent(opts: {
  amountCents: number; // Stripe amounts are in the currency's smallest unit (cents for USD)
  paymentId: string;
}): Promise<{ id: string; clientSecret: string }> {
  const secret = process.env.STRIPE_SECRET_KEY;
  if (!secret) throw new Error("STRIPE_SECRET_KEY is not set");

  const params = new URLSearchParams();
  params.set("amount", String(opts.amountCents));
  params.set("currency", "usd");
  params.set("automatic_payment_methods[enabled]", "true");
  params.set("metadata[paymentId]", opts.paymentId);

  const res = await fetch(`${STRIPE_BASE}/payment_intents`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: params,
  });

  const body = (await res.json()) as {
    id?: string;
    client_secret?: string;
    error?: { message: string };
  };

  if (!res.ok || !body.id || !body.client_secret) {
    throw new Error(`Stripe PaymentIntent creation failed: ${body.error?.message ?? res.statusText}`);
  }

  return { id: body.id, clientSecret: body.client_secret };
}
