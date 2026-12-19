import { useEffect, useState } from "react";
import { Checkout } from "./Checkout";
import { PaymentStatus } from "./PaymentStatus";
import { StripeCardForm } from "./StripeCardForm";
import { MerchantPage } from "./MerchantPage";

const SESSION_KEY = "paymentId";

function readStoredPaymentId(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null; // storage blocked: just show checkout
  }
}

function writeStoredPaymentId(id: string | null) {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked: state still works for this view */
  }
}

function isMerchantRoute() {
  return window.location.hash.startsWith("#/merchant");
}

export function App() {
  // Hash routing keeps the demo working on static hosts with no rewrite rules.
  const [merchantView, setMerchantView] = useState(isMerchantRoute);
  useEffect(() => {
    const onHash = () => setMerchantView(isMerchantRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const [paymentId, setPaymentId] = useState<string | null>(
    readStoredPaymentId,
  );
  const [stripeSecret, setStripeSecret] = useState<string | null>(null);

  function start(id: string) {
    writeStoredPaymentId(id);
    setPaymentId(id);
  }

  function reset() {
    writeStoredPaymentId(null);
    setStripeSecret(null);
    setPaymentId(null);
  }

  if (merchantView) return <MerchantPage />;

  // Card payment waiting for the buyer to confirm it on the page.
  if (paymentId && stripeSecret) {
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
          <h1>Card details</h1>
          <StripeCardForm
            clientSecret={stripeSecret}
            onConfirmed={() => setStripeSecret(null)}
          />
        </div>
      </div>
    );
  }

  if (paymentId) return <PaymentStatus paymentId={paymentId} onReset={reset} />;

  return (
    <Checkout
      onStarted={start}
      onStripeCardNeeded={(id, secret) => {
        start(id);
        setStripeSecret(secret);
      }}
    />
  );
}
