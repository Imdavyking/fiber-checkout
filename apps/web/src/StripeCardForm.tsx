import { useEffect, useRef, useState } from "react";
import { getStripe, type StripeElements, type StripeInstance } from "./stripe";

const STRIPE_PUBLISHABLE_KEY = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY ?? "";

/**
 * Mounts Stripe's hosted Payment Element against the clientSecret returned
 * from POST /v1/checkout, and confirms the card payment in-page. On success,
 * Stripe fires the `payment_intent.succeeded` webhook our API already
 * handles (apps/api/src/routes/webhooks/stripe.ts), which triggers Fiber
 * settlement — this component only needs to report that confirmation
 * succeeded, not to poll Fiber itself.
 */
export function StripeCardForm({
  clientSecret,
  onConfirmed,
}: {
  clientSecret: string;
  onConfirmed: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stripeRef = useRef<StripeInstance | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const [ready, setReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function mount() {
      if (!STRIPE_PUBLISHABLE_KEY) {
        setError("Stripe is not configured (missing VITE_STRIPE_PUBLISHABLE_KEY).");
        return;
      }
      const stripe = await getStripe(STRIPE_PUBLISHABLE_KEY);
      if (cancelled) return;

      const elements = stripe.elements({ clientSecret });
      elements.create("payment").mount(containerRef.current!);

      stripeRef.current = stripe;
      elementsRef.current = elements;
      setReady(true);
    }

    mount().catch((err) => setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [clientSecret]);

  async function handleSubmit() {
    if (!stripeRef.current || !elementsRef.current) return;
    setSubmitting(true);
    setError(null);

    const result = await stripeRef.current.confirmPayment({
      elements: elementsRef.current,
      confirmParams: { return_url: window.location.href },
      redirect: "if_required",
    });

    if (result.error) {
      setError(result.error.message);
      setSubmitting(false);
      return;
    }

    // Stripe's webhook (server-side) drives actual settlement; this just
    // moves the UI on to the status screen once the card charge is confirmed.
    onConfirmed();
  }

  return (
    <div>
      <div ref={containerRef} style={{ marginBottom: 16 }} />
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={!ready || submitting} onClick={handleSubmit}>
        {submitting ? "Confirming…" : "Confirm payment"}
      </button>
    </div>
  );
}
