export type Provider = "paystack" | "stripe";

export const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? "";

export interface CheckoutRequest {
  merchantId: string;
  email: string;
  localCurrency: "NGN" | "USD";
  localAmount: number; // kobo for NGN, cents for USD
  udtAmountBaseUnits: string;
  provider: Provider;
  description?: string;
  callbackUrl?: string;
}

export type CheckoutResponse =
  | { paymentId: string; invoiceAddress: string; provider: "paystack"; authorizationUrl: string }
  | { paymentId: string; invoiceAddress: string; provider: "stripe"; clientSecret: string };

export async function createCheckout(req: CheckoutRequest): Promise<CheckoutResponse> {
  const res = await fetch(`${apiBaseUrl}/v1/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Checkout failed (${res.status})`);
  }
  return res.json();
}

export interface PaymentRecord {
  id: string;
  status: "PENDING_FIAT" | "FIAT_CONFIRMED" | "SETTLING" | "SETTLED" | "SETTLEMENT_FAILED" | "EXPIRED";
  invoiceAddress: string;
  invoicePaymentHash: string;
  settlementPaymentHash?: string;
}

export async function getPayment(paymentId: string): Promise<PaymentRecord> {
  const res = await fetch(`${apiBaseUrl}/v1/payments/${paymentId}`);
  if (!res.ok) throw new Error(`Payment lookup failed (${res.status})`);
  return res.json();
}
