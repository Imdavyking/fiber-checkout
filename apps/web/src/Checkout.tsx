import { useState } from "react";
import { createCheckout, type Provider } from "./api";

const MERCHANT_ID = import.meta.env.VITE_DEMO_MERCHANT_ID ?? "demo-merchant";

/**
 * Detects the buyer's likely currency/provider from locale.
 * NG buyers pay NGN via Paystack; everyone else pays USD via Stripe.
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
    currency === "NGN" ? "50" : "10",
  );
  const [ckbEstimate, setCkbEstimate] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // "fiat": card or bank through Paystack/Stripe, settled by the treasury node.
  // "ckb": the buyer pays the merchant's Fiber invoice from their own wallet.
  const [method, setMethod] = useState<"fiat" | "ckb">("fiat");

  const provider: Provider =
    method === "ckb" ? "ckb" : currency === "NGN" ? "paystack" : "stripe";

  function selectCurrency(next: "NGN" | "USD") {
    setCurrency(next);
    setAmountDisplay(next === "NGN" ? "50" : "10");
    setCkbEstimate(null);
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
        provider,
        callbackUrl: window.location.origin,
      });

      sessionStorage.setItem("paymentId", result.paymentId);

      setCkbEstimate(result.ckb);

      if (result.provider === "ckb") {
        // No redirect or card form: the status page shows the invoice to pay.
        onStarted(result.paymentId);
      } else if (result.provider === "paystack") {
        onStarted(result.paymentId);
        window.location.href = result.authorizationUrl!;
      } else {
        onStripeCardNeeded(result.paymentId, result.clientSecret!);
        setLoading(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  }

  return (
    <div
      style={{
        display: "flex",
        minHeight: "100vh",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div className="card">
        <h1>Checkout</h1>
        <p className="subtitle">
          {method === "ckb"
            ? "Pay the merchant directly in CKB from your Fiber wallet."
            : "Pay with card or bank, settled to the merchant on Fiber."}
        </p>

        <p className="price">
          {currency === "NGN" ? "₦" : "$"}
          {amountDisplay}
        </p>
        <p className="price-sub">
          {ckbEstimate !== null
            ? `Merchant receives about ${ckbEstimate.toFixed(2)} CKB over Fiber.`
            : "Merchant receives CKB instantly over Fiber."}
        </p>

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

        <label>Pay with</label>
        <div className="provider-row">
          <button
            className={`provider-btn ${method === "fiat" ? "active" : ""}`}
            onClick={() => setMethod("fiat")}
          >
            Card / bank
          </button>
          <button
            className={`provider-btn ${method === "ckb" ? "active" : ""}`}
            onClick={() => setMethod("ckb")}
          >
            CKB · Fiber
          </button>
        </div>

        <label>Currency</label>
        <div className="provider-row">
          <button
            className={`provider-btn ${currency === "NGN" ? "active" : ""}`}
            onClick={() => selectCurrency("NGN")}
          >
            {method === "ckb" ? "NGN" : "NGN · Paystack"}
          </button>
          <button
            className={`provider-btn ${currency === "USD" ? "active" : ""}`}
            onClick={() => selectCurrency("USD")}
          >
            {method === "ckb" ? "USD" : "USD · Stripe"}
          </button>
        </div>

        {method === "ckb" && (
          <p className="price-sub">
            You'll get a Fiber invoice to pay from your own Fiber node or
            wallet. It expires in 15 minutes.
          </p>
        )}

        <button
          className="primary"
          disabled={loading || !email}
          onClick={handlePay}
        >
          {loading
            ? "Starting payment…"
            : method === "ckb"
              ? "Get CKB invoice"
              : `Pay ${currency === "NGN" ? "₦" : "$"}${amountDisplay}`}
        </button>

        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
