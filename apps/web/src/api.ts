export type Provider = "paystack" | "stripe" | "ckb";

export interface CheckoutRequest {
  merchantId: string;
  email: string;
  localCurrency: "NGN" | "USD";
  localAmount: number; // kobo for NGN, cents for USD
  provider: Provider;
  description?: string;
  callbackUrl?: string;
}

export interface CheckoutResponse {
  paymentId: string;
  invoiceAddress: string;
  ckb: number;
  provider: Provider;
  authorizationUrl?: string;
  clientSecret?: string;
  /** Card/bank payments only: secret kept in the buyer's browser. It authorises "I got it" and shows the delivery code. */
  buyerToken?: string;
}

export interface PaymentStatus {
  id: string;
  status: string;
  settlementError?: string;
  settlementPaymentHash?: string;
  /** Present for escrowed card/bank payments. */
  escrow?: { holdExpiresAt: string; lockedAt?: string; releasedBy?: "buyer" | "delivery_code" };
  /** Only returned to the buyer (requests carrying their token). */
  deliveryCode?: string;
}

const API_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8787";

async function parseOrThrow<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body.message ?? body.error ?? `HTTP ${res.status}`;
    throw new Error(
      typeof detail === "string" ? detail : JSON.stringify(detail),
    );
  }
  return body as T;
}

export async function createCheckout(
  req: CheckoutRequest,
): Promise<CheckoutResponse> {
  const res = await fetch(`${API_URL}/v1/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
  });
  return parseOrThrow<CheckoutResponse>(res);
}

export async function getPayment(id: string, buyerToken?: string): Promise<PaymentStatus> {
  const res = await fetch(`${API_URL}/v1/payments/${encodeURIComponent(id)}`, {
    headers: buyerToken ? { "x-buyer-token": buyerToken } : undefined,
  });
  return parseOrThrow<PaymentStatus>(res);
}

/**
 * Release the escrow to the merchant. The buyer passes their token ("I got it");
 * the courier or merchant passes the 6-digit delivery code.
 */
export async function confirmPayment(
  id: string,
  opts: { token?: string; code?: string },
): Promise<PaymentStatus> {
  const res = await fetch(`${API_URL}/v1/payments/${encodeURIComponent(id)}/confirm`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(opts.token ? { "x-buyer-token": opts.token } : {}),
    },
    body: JSON.stringify(opts.code ? { code: opts.code } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok) return body as PaymentStatus;

  if (body.error === "invalid_code") {
    throw new Error(`That code is wrong. ${body.attemptsLeft ?? 0} tries left.`);
  }
  if (res.status === 429) throw new Error("Too many wrong codes. Ask the buyer to confirm delivery instead.");
  if (res.status === 409) throw new Error("This payment can't be released right now. Refresh to see its status.");
  if (res.status === 502) throw new Error("The release didn't go through. Please try again.");
  throw new Error(body.message ?? body.error ?? `HTTP ${res.status}`);
}

export async function getQuote(
  localCurrency: "NGN" | "USD",
  localAmount: number,
): Promise<{ ckb: number; shannons: string; ckbUsd: number }> {
  const qs = new URLSearchParams({
    localCurrency,
    localAmount: String(localAmount),
  });
  const res = await fetch(`${API_URL}/v1/quote?${qs}`);
  return parseOrThrow(res);
}
