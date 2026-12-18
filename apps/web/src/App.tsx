import { useState } from "react";
import { Checkout } from "./Checkout";
import { PaymentStatus } from "./PaymentStatus";
import { StripeCardForm } from "./StripeCardForm";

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

function readBuyerToken(paymentId: string | null): string | undefined {
  if (!paymentId) return undefined;
  try {
    return sessionStorage.getItem(`buyerToken:${paymentId}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function App() {
  // The merchant (or courier) opens ?merchant=<paymentId> to see the lock and enter the delivery code.
  const merchantPaymentId = new URLSearchParams(window.location.search).get("merchant");
  if (merchantPaymentId) return <PaymentStatus paymentId={merchantPaymentId} role="merchant" />;

  const [paymentId, setPaymentId] = useState<string | null>(readStoredPaymentId);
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

  // Card payment waiting for the buyer to confirm it on the page.
  if (paymentId && stripeSecret) {
    return (
      <div style={{ display: "flex", minHeight: "100vh", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div className="card">
          <h1>Card details</h1>
          <StripeCardForm clientSecret={stripeSecret} onConfirmed={() => setStripeSecret(null)} />
        </div>
      </div>
    );
  }

  if (paymentId) {
    return (
      <PaymentStatus paymentId={paymentId} buyerToken={readBuyerToken(paymentId)} onReset={reset} />
    );
  }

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
