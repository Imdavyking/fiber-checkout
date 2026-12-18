import { useState } from "react";
import { createCheckout, type Provider } from "./api";

const MERCHANT_ID = import.meta.env.VITE_DEMO_MERCHANT_ID ?? "demo-merchant";
// Amount the merchant receives per checkout, in shannons (1 CKB = 100_000_000 shannons).
const UDT_AMOUNT_BASE_UNITS =
  import.meta.env.VITE_DEMO_UDT_AMOUNT ?? "100000000"; // 1 CKB

/**
 * Detects the buyer's likely currency/provider from locale, same pattern as
 * the SDK side of a merchant checkout: NG buyers pay NGN via Paystack,
 * everyone else pays USD via Stripe. The buyer can't be routed onto a chain
 * or wallet they don't have — that choice is made for them by geography,
 * same as picking a card network.
 */
function detectDefaultCurrency(): "NGN" | "USD" {
  const locale = navigator.language || "en-US";
  return locale.toLowerCase().includes("ng") ? "NGN" : "USD";
}

export function Checkout({
  onStarted,
  onStripeCardNeeded,
}: {
  onStarted: (paymentId: string) => void;
  onStripeCardNeeded: (paymentId: string, clientSecret: string) => void;
}) {
  const [currency, setCurrency] = useState<"NGN" | "USD">(
    detectDefaultCurrency(),
  );
  const [email, setEmail] = useState("");
  const [amountDisplay, setAmountDisplay] = useState(
    currency === "NGN" ? "5000" : "10",
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const provider: Provider = currency === "NGN" ? "paystack" : "stripe";

  function selectCurrency(next: "NGN" | "USD") {
    setCurrency(next);
    setAmountDisplay(next === "NGN" ? "5000" : "10");
  }

  async function handlePay() {
    setError(null);
    setLoading(true);
    try {
      const minorAmount = Math.round(Number(amountDisplay) * 100); // kobo or cents

      const result = await createCheckout({
        merchantId: MERCHANT_ID,
        email,
        localCurrency: currency,
        localAmount: minorAmount,
        udtAmountBaseUnits: UDT_AMOUNT_BASE_UNITS,
        provider,
        callbackUrl: window.location.origin,
      });

      if (result.provider === "paystack") {
        onStarted(result.paymentId);
        window.location.href = result.authorizationUrl;
      } else {
        onStripeCardNeeded(result.paymentId, result.clientSecret);
        setLoading(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  }

  return (
    <div className="card">
      <h1>Checkout</h1>
      <p className="subtitle">
        Pay with card or bank — settled to the merchant on Fiber.
      </p>

      <p className="price">
        {currency === "NGN" ? "₦" : "$"}
        {amountDisplay}
      </p>
      <p className="price-sub">Merchant receives CKB instantly over Fiber.</p>

      <label>Email</label>
      <input
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="you@example.com"
      />

      <label>Amount ({currency})</label>
      <input
        type="number"
        min={currency === "NGN" ? 100 : 1}
        value={amountDisplay}
        onChange={(e) => setAmountDisplay(e.target.value)}
      />

      <div className="provider-row">
        <button
          className={`provider-btn ${currency === "NGN" ? "active" : ""}`}
          onClick={() => selectCurrency("NGN")}
        >
          NGN · Paystack
        </button>
        <button
          className={`provider-btn ${currency === "USD" ? "active" : ""}`}
          onClick={() => selectCurrency("USD")}
        >
          USD · Stripe
        </button>
      </div>

      <button
        className="primary"
        disabled={loading || !email}
        onClick={handlePay}
      >
        {loading
          ? "Starting payment…"
          : `Pay ${currency === "NGN" ? "₦" : "$"}${amountDisplay}`}
      </button>

      {error && <p className="error">{error}</p>}
    </div>
  );
}
