import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

export const MERCHANT_KEY_HEADER = "x-merchant-api-key";

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Gates merchant-only actions (escrow release / cancel) behind a shared API
 * key sent in the `X-Merchant-API-Key` header.
 *
 * Fails closed: if MERCHANT_API_KEY is not configured, these routes return 503
 * instead of silently falling back to being open. The key is read per request
 * so tests (and key rotation via restart) behave predictably.
 *
 * Comparison is constant-time over SHA-256 digests, which also makes the
 * buffers equal length for timingSafeEqual.
 */
export const requireMerchantKey: MiddlewareHandler = async (c, next) => {
  const expected = process.env.MERCHANT_API_KEY;
  if (!expected) {
    console.error("MERCHANT_API_KEY is not set; refusing merchant action");
    return c.json({ error: "merchant_auth_not_configured" }, 503);
  }
  const provided = c.req.header(MERCHANT_KEY_HEADER);
  if (!provided || !timingSafeEqual(digest(provided), digest(expected))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await next();
};
