/**
 * Boundary validation for request bodies. Hand-rolled to avoid a dependency.
 * Each validator returns either the typed value or a list of field errors.
 */

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export interface CheckoutInput {
  merchantId: string;
  email: string;
  localCurrency: "NGN" | "USD";
  localAmount: number; // kobo for NGN, cents for USD
  provider: "paystack" | "stripe" | "ckb";
  description?: string;
  callbackUrl?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Each local currency is served by exactly one provider, so the server enforces the pairing. */
const PROVIDER_FOR_CURRENCY: Record<
  CheckoutInput["localCurrency"],
  CheckoutInput["provider"]
> = {
  NGN: "paystack",
  USD: "stripe",
};

export function parseCheckoutInput(body: unknown): Result<CheckoutInput> {
  const errors: string[] = [];
  if (typeof body !== "object" || body === null) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }
  const b = body as Record<string, unknown>;

  if (typeof b.merchantId !== "string" || b.merchantId.trim() === "") {
    errors.push("merchantId is required");
  }

  if (typeof b.email !== "string" || !EMAIL_RE.test(b.email)) {
    errors.push("email must be a valid address");
  }

  if (b.localCurrency !== "NGN" && b.localCurrency !== "USD") {
    errors.push('localCurrency must be "NGN" or "USD"');
  }

  if (
    typeof b.localAmount !== "number" ||
    !Number.isSafeInteger(b.localAmount) ||
    b.localAmount <= 0
  ) {
    errors.push(
      "localAmount must be a positive integer in minor units (kobo or cents)",
    );
  }

  if (
    b.provider !== "paystack" &&
    b.provider !== "stripe" &&
    b.provider !== "ckb"
  ) {
    errors.push('provider must be "paystack", "stripe" or "ckb"');
  } else if (
    b.provider !== "ckb" &&
    (b.localCurrency === "NGN" || b.localCurrency === "USD") &&
    b.provider !== PROVIDER_FOR_CURRENCY[b.localCurrency]
  ) {
    // Card and bank providers are fixed per currency. CKB works with either currency.
    errors.push(
      `provider must be "${PROVIDER_FOR_CURRENCY[b.localCurrency]}" for ${b.localCurrency}`,
    );
  }

  if (
    b.description !== undefined &&
    (typeof b.description !== "string" || b.description.length > 200)
  ) {
    errors.push("description must be a string of at most 200 characters");
  }

  if (b.callbackUrl !== undefined) {
    if (typeof b.callbackUrl !== "string") {
      errors.push("callbackUrl must be a string");
    } else {
      try {
        const u = new URL(b.callbackUrl);
        if (u.protocol !== "https:" && u.protocol !== "http:")
          errors.push("callbackUrl must be http(s)");
      } catch {
        errors.push("callbackUrl must be a valid URL");
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      merchantId: (b.merchantId as string).trim(),
      email: b.email as string,
      localCurrency: b.localCurrency as CheckoutInput["localCurrency"],
      localAmount: b.localAmount as number,
      provider: b.provider as CheckoutInput["provider"],
      description: b.description as string | undefined,
      callbackUrl: b.callbackUrl as string | undefined,
    },
  };
}
