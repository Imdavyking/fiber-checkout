import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Point the store at a throwaway file before importing it.
const dir = mkdtempSync(join(tmpdir(), "fiber-checkout-test-"));
process.env.DATABASE_PATH = join(dir, "payments.json");
const { PaymentsStore } = await import("../src/db/payments.js");
const { parseCheckoutInput } = await import("../src/validation.js");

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
  const first = PaymentsStore.transition("p1", ["PENDING_FIAT"], "FIAT_CONFIRMED");
  assert.equal(first?.status, "FIAT_CONFIRMED");

  // A second attempt from PENDING_FIAT must be refused: this is the duplicate-webhook case.
  const second = PaymentsStore.transition("p1", ["PENDING_FIAT"], "FIAT_CONFIRMED");
  assert.equal(second, null);
  assert.equal(PaymentsStore.get("p1")?.status, "FIAT_CONFIRMED");
});

test("transition returns null for a missing payment", () => {
  assert.equal(PaymentsStore.transition("nope", ["PENDING_FIAT"], "FIAT_CONFIRMED"), null);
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

test.after(() => rmSync(dir, { recursive: true, force: true }));
