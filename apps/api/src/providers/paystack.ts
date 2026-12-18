/**
 * Thin fetch-based Paystack client — just transaction initialization.
 * Webhook verification lives in routes/webhooks/paystack.ts.
 */

const PAYSTACK_BASE = "https://api.paystack.co";

export async function initializePaystackTransaction(opts: {
  email: string;
  amountKobo: number; // Paystack amounts are in kobo (NGN minor unit)
  paymentId: string;
  callbackUrl?: string;
}): Promise<{
  authorizationUrl: string;
  reference: string;
  accessCode: string;
}> {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) throw new Error("PAYSTACK_SECRET_KEY is not set");

  const res = await fetch(`${PAYSTACK_BASE}/transaction/initialize`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      email: opts.email,
      amount: opts.amountKobo,
      currency: "NGN",
      callback_url: opts.callbackUrl,
      metadata: { paymentId: opts.paymentId },
    }),
  });

  const body = (await res.json()) as {
    status: boolean;
    message: string;
    data?: {
      authorization_url: string;
      reference: string;
      access_code: string;
    };
  };

  if (!body.status || !body.data) {
    throw new Error(`Paystack initialize failed: ${body.message}`);
  }

  return {
    authorizationUrl: body.data.authorization_url,
    reference: body.data.reference,
    accessCode: body.data.access_code,
  };
}
