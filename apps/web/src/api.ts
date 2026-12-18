export interface CheckoutRequest {
  merchantId: string;
  email: string;
  localCurrency: "NGN" | "USD";
  localAmount: number; // kobo for NGN, cents for USD
  provider: "paystack" | "stripe";
  description?: string;
  callbackUrl?: string;
}

export interface CheckoutResponse {
  paymentId: string;
  invoiceAddress: string;
  ckb: number;
  provider: "paystack" | "stripe";
  authorizationUrl?: string;
  clientSecret?: string;
}
