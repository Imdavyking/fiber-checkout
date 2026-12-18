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
}

export interface PaymentStatus {
  id: string;
  status: string;
  settlementError?: string;
  settlementPaymentHash?: string;
}

const API_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8787";

/** An error response from the API, keeping the HTTP status so callers can react to it (e.g. 404). */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function parseOrThrow<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body.message ?? body.error ?? `HTTP ${res.status}`;
    throw new ApiError(
      typeof detail === "string" ? detail : JSON.stringify(detail),
      res.status,
      typeof body.error === "string" ? body.error : undefined,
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

export async function getPayment(id: string): Promise<PaymentStatus> {
  const res = await fetch(`${API_URL}/v1/payments/${encodeURIComponent(id)}`);
  return parseOrThrow<PaymentStatus>(res);
}

const MERCHANT_KEY_HEADER = "x-merchant-api-key";

/**
 * Releases escrow: reveals the hold invoice's preimage, paying the merchant.
 * Merchant-only: the API rejects it without the merchant API key. The key is
 * typed in on the merchant page at runtime and never baked into the bundle.
 */
export async function releasePayment(
  id: string,
  merchantKey: string,
): Promise<PaymentStatus> {
  const res = await fetch(
    `${API_URL}/v1/payments/${encodeURIComponent(id)}/release`,
    { method: "POST", headers: { [MERCHANT_KEY_HEADER]: merchantKey } },
  );
  return parseOrThrow<PaymentStatus>(res);
}

/** Cancels escrow: unwinds the hold invoice, returning locked CKB to the treasury. Merchant-only. */
export async function cancelPayment(
  id: string,
  merchantKey: string,
): Promise<PaymentStatus> {
  const res = await fetch(
    `${API_URL}/v1/payments/${encodeURIComponent(id)}/cancel`,
    { method: "POST", headers: { [MERCHANT_KEY_HEADER]: merchantKey } },
  );
  return parseOrThrow<PaymentStatus>(res);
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
