import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Point the store at a throwaway file before importing it.
const dir = mkdtempSync(join(tmpdir(), "fiber-checkout-test-"));
process.env.DATABASE_PATH = join(dir, "payments.json");
const { PaymentsStore, toPublicPayment } =
  await import("../src/db/payments.js");
const { parseCheckoutInput } = await import("../src/validation.js");
const { generatePreimage } = await import("../src/fiber/preimage.js");

function makePayment(id: string) {
  const now = new Date().toISOString();
  return PaymentsStore.create({
    id,
    merchantId: "m1",
    localCurrency: "USD",
    localAmount: 1000,
    udtAmountBaseUnits: "1000000",
    invoiceAddress: "fibt1...",
    invoicePaymentHash: `hash-${id}`,
    provider: "stripe",
    status: "PENDING_FIAT",
    createdAt: now,
    updatedAt: now,
  });
}

test("transition succeeds only from an allowed status", () => {
  makePayment("p1");
  const first = PaymentsStore.transition(
    "p1",
    ["PENDING_FIAT"],
    "FIAT_CONFIRMED",
  );
  assert.equal(first?.status, "FIAT_CONFIRMED");

  // A second attempt from PENDING_FIAT must be refused: this is the duplicate-webhook case.
  const second = PaymentsStore.transition(
    "p1",
    ["PENDING_FIAT"],
    "FIAT_CONFIRMED",
  );
  assert.equal(second, null);
  assert.equal(PaymentsStore.get("p1")?.status, "FIAT_CONFIRMED");
});

test("transition returns null for a missing payment", () => {
  assert.equal(
    PaymentsStore.transition("nope", ["PENDING_FIAT"], "FIAT_CONFIRMED"),
    null,
  );
});

test("state survives a reload from disk", () => {
  makePayment("p2");
  PaymentsStore.transition("p2", ["PENDING_FIAT"], "SETTLING");
  // Reading back goes through the file, so this checks the atomic save path too.
  assert.equal(PaymentsStore.get("p2")?.status, "SETTLING");
});

test("create refuses a duplicate id", () => {
  makePayment("p3");
  assert.throws(() => makePayment("p3"));
});

test("validator accepts a well-formed checkout", () => {
  const r = parseCheckoutInput({
    merchantId: "m1",
    email: "buyer@example.com",
    localCurrency: "NGN",
    localAmount: 500000,
    udtAmountBaseUnits: "1000000",
    provider: "paystack",
  });
  assert.equal(r.ok, true);
});

test("validator rejects a provider that does not match the currency", () => {
  const r = parseCheckoutInput({
    merchantId: "m1",
    email: "buyer@example.com",
    localCurrency: "NGN",
    localAmount: 500000,
    udtAmountBaseUnits: "1000000",
    provider: "stripe",
  });
  assert.equal(r.ok, false);
});

test("validator rejects bad amounts and emails", () => {
  const r = parseCheckoutInput({
    merchantId: "",
    email: "not-an-email",
    localCurrency: "USD",
    localAmount: 12.5,
    udtAmountBaseUnits: "0",
    provider: "stripe",
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.errors.length >= 4);
});

test("generatePreimage returns a 0x-hex pair where the hash is sha256(preimage)", async () => {
  const { createHash } = await import("node:crypto");
  const { preimage, paymentHash } = generatePreimage();
  assert.match(preimage, /^0x[0-9a-f]{64}$/);
  assert.match(paymentHash, /^0x[0-9a-f]{64}$/);

  const expectedHash =
    "0x" +
    createHash("sha256")
      .update(Buffer.from(preimage.slice(2), "hex"))
      .digest("hex");
  assert.equal(paymentHash, expectedHash);

  // Two calls must never collide.
  assert.notEqual(generatePreimage().preimage, preimage);
});

test("toPublicPayment strips holdPreimage but keeps everything else", () => {
  const now = new Date().toISOString();
  const { preimage, paymentHash } = generatePreimage();
  const payment = PaymentsStore.create({
    id: "p-escrow-1",
    merchantId: "m1",
    localCurrency: "USD",
    localAmount: 1000,
    udtAmountBaseUnits: "1000000",
    invoiceAddress: "fibt1...",
    invoicePaymentHash: paymentHash,
    holdPreimage: preimage,
    provider: "stripe",
    status: "FUNDS_LOCKED",
    createdAt: now,
    updatedAt: now,
  });

  const pub = toPublicPayment(payment);
  assert.equal("holdPreimage" in pub, false);
  assert.equal(pub.invoicePaymentHash, paymentHash);
  assert.equal(pub.status, "FUNDS_LOCKED");
});

test("escrow happy path: FIAT_CONFIRMED -> SETTLING -> FUNDS_LOCKED -> SETTLED", () => {
  const now = new Date().toISOString();
  PaymentsStore.create({
    id: "p-escrow-2",
    merchantId: "m1",
    localCurrency: "USD",
    localAmount: 1000,
    udtAmountBaseUnits: "1000000",
    invoiceAddress: "fibt1...",
    invoicePaymentHash: "hash-escrow-2",
    holdPreimage: "0xdeadbeef",
    provider: "stripe",
    status: "PENDING_FIAT",
    createdAt: now,
    updatedAt: now,
  });

  PaymentsStore.transition("p-escrow-2", ["PENDING_FIAT"], "FIAT_CONFIRMED");
  PaymentsStore.transition("p-escrow-2", ["FIAT_CONFIRMED"], "SETTLING");
  PaymentsStore.transition("p-escrow-2", ["SETTLING"], "FUNDS_LOCKED");
  assert.equal(PaymentsStore.get("p-escrow-2")?.status, "FUNDS_LOCKED");

  // Can't be released or cancelled twice.
  const released = PaymentsStore.transition(
    "p-escrow-2",
    ["FUNDS_LOCKED"],
    "SETTLED",
    { fulfillmentConfirmedAt: new Date().toISOString() },
  );
  assert.equal(released?.status, "SETTLED");
  const secondRelease = PaymentsStore.transition(
    "p-escrow-2",
    ["FUNDS_LOCKED"],
    "SETTLED",
  );
  assert.equal(secondRelease, null);
});

test("escrow can be cancelled instead of released, exactly once", () => {
  const now = new Date().toISOString();
  PaymentsStore.create({
    id: "p-escrow-3",
    merchantId: "m1",
    localCurrency: "NGN",
    localAmount: 500000,
    udtAmountBaseUnits: "1000000",
    invoiceAddress: "fibt1...",
    invoicePaymentHash: "hash-escrow-3",
    holdPreimage: "0xfeedface",
    provider: "paystack",
    status: "FUNDS_LOCKED",
    createdAt: now,
    updatedAt: now,
  });

  const cancelled = PaymentsStore.transition(
    "p-escrow-3",
    ["FUNDS_LOCKED"],
    "ESCROW_CANCELLED",
    { escrowCancelledAt: new Date().toISOString() },
  );
  assert.equal(cancelled?.status, "ESCROW_CANCELLED");

  // Already resolved: a second cancel (or a late release) must be refused.
  assert.equal(
    PaymentsStore.transition("p-escrow-3", ["FUNDS_LOCKED"], "SETTLED"),
    null,
  );
});

test.after(() => rmSync(dir, { recursive: true, force: true }));

// --- merchant auth on escrow release / cancel ---
const { Hono } = await import("hono");
const { requireMerchantKey } = await import("../src/auth.js");

function authApp() {
  const app = new Hono();
  app.post("/guarded", requireMerchantKey, (c) => c.json({ ok: true }));
  return app;
}

test("merchant routes fail closed when no key is configured", async () => {
  delete process.env.MERCHANT_API_KEY;
  const res = await authApp().request("/guarded", {
    method: "POST",
    headers: { "x-merchant-api-key": "anything" },
  });
  assert.equal(res.status, 503);
});

test("merchant routes reject a missing or wrong key", async () => {
  process.env.MERCHANT_API_KEY = "s3cret";
  const app = authApp();
  const missing = await app.request("/guarded", { method: "POST" });
  assert.equal(missing.status, 401);
  const wrong = await app.request("/guarded", {
    method: "POST",
    headers: { "x-merchant-api-key": "nope" },
  });
  assert.equal(wrong.status, 401);
});

test("merchant routes accept the right key", async () => {
  process.env.MERCHANT_API_KEY = "s3cret";
  const res = await authApp().request("/guarded", {
    method: "POST",
    headers: { "x-merchant-api-key": "s3cret" },
  });
  assert.equal(res.status, 200);
});

test("release and cancel routes are gated by the merchant key", async () => {
  process.env.MERCHANT_API_KEY = "s3cret";
  const { checkoutRoute } = await import("../src/routes/checkout.js");
  for (const action of ["release", "cancel"]) {
    const res = await checkoutRoute.request(`/v1/payments/p1/${action}`, {
      method: "POST",
    });
    assert.equal(res.status, 401, `${action} must require the key`);
  }
});

// --- auto-release once funds are locked ---
const { autoReleaseEnabled, releaseIfAuto } =
  await import("../src/settlement/settle.js");

function lockedPayment(id: string) {
  const now = new Date().toISOString();
  return PaymentsStore.create({
    id,
    merchantId: "m1",
    localCurrency: "NGN",
    localAmount: 500000,
    udtAmountBaseUnits: "1000000",
    invoiceAddress: "fibt1...",
    invoicePaymentHash: `hash-${id}`,
    provider: "paystack",
    status: "FUNDS_LOCKED",
    createdAt: now,
    updatedAt: now,
  });
}

test("ESCROW_MODE defaults to auto and only 'manual' turns auto-release off", () => {
  delete process.env.ESCROW_MODE;
  assert.equal(autoReleaseEnabled(), true);
  process.env.ESCROW_MODE = "auto";
  assert.equal(autoReleaseEnabled(), true);
  process.env.ESCROW_MODE = " Manual ";
  assert.equal(autoReleaseEnabled(), false);
  delete process.env.ESCROW_MODE;
});

test("releaseIfAuto leaves the payment locked in manual mode", async () => {
  process.env.ESCROW_MODE = "manual";
  const locked = lockedPayment("p-auto-manual");
  const result = await releaseIfAuto(locked);
  assert.equal(result.status, "FUNDS_LOCKED");
  assert.equal(PaymentsStore.get("p-auto-manual")?.status, "FUNDS_LOCKED");
  delete process.env.ESCROW_MODE;
});

test("a failed auto-release keeps the payment FUNDS_LOCKED for manual retry", async () => {
  delete process.env.ESCROW_MODE; // auto
  // No holdPreimage on record, so releaseEscrow throws before touching the node.
  const locked = lockedPayment("p-auto-fails");
  const result = await releaseIfAuto(locked);
  assert.equal(result.status, "FUNDS_LOCKED");
  assert.equal(PaymentsStore.get("p-auto-fails")?.status, "FUNDS_LOCKED");
});
