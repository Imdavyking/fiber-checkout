/**
 * Loads Stripe.js from Stripe's CDN on demand (no npm dependency — keeps the
 * bundle small since most checkouts in this demo go through Paystack/NGN).
 */

declare global {
  interface Window {
    Stripe?: (publishableKey: string) => StripeInstance;
  }
}

interface StripeInstance {
  elements(options: { clientSecret: string; appearance?: Record<string, unknown> }): StripeElements;
  confirmPayment(options: {
    elements: StripeElements;
    confirmParams: { return_url: string };
    redirect?: "if_required";
  }): Promise<{ error?: { message: string }; paymentIntent?: { status: string } }>;
}

interface StripeElements {
  create(type: "payment"): { mount(selector: string | HTMLElement): void };
}

let loadPromise: Promise<void> | null = null;

function loadStripeScript(): Promise<void> {
  if (window.Stripe) return Promise.resolve();
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://js.stripe.com/v3/";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load Stripe.js"));
    document.head.appendChild(script);
  });

  return loadPromise;
}

export async function getStripe(publishableKey: string): Promise<StripeInstance> {
  await loadStripeScript();
  if (!window.Stripe) throw new Error("Stripe.js did not load");
  return window.Stripe(publishableKey);
}

export type { StripeInstance, StripeElements };
