import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "fiber-escrow-test-"));
process.env.DATABASE_PATH = join(dir, "payments.json");
// Nothing listens here, so any accidental real RPC fails fast instead of hanging.
process.env.MERCHANT_FNN_RPC_URL = "http://127.0.0.1:9";
process.env.TREASURY_FNN_RPC_URL = "http://127.0.0.1:9";

const { PaymentsStore, toPublicPayment } = await import("../src/db/payments.js");
const { hashPreimage, newHoldSecret, newBuyerToken, sha256Hex } = await import("../src/fiber/hold.js");
const { lockInEscrow, releaseEscrow, refreshEscrow, expireEscrow } = await import("../src/settlement/escrow.js");
const { checkoutRoute } = await import("../src/routes/checkout.js");
type Deps = import("../src/settlement/escrow.js").EscrowDeps;

type InvoiceStatus = "Open" | "Received" | "Paid" | "Cancelled" | "Expired";

/** A merchant node that enforces the real rule: settle only works if sha256(preimage) == the invoice's hash. */
function fakeNetwork(opts: { holdAfterPolls?: number; settleFailures?: number } = {}) {
  const state = {
    status: "Open" as InvoiceStatus,
    sent: 0,
    settleCalls: 0,
    cancelCalls: 0,
    polls: 0,
    settleFailuresLeft: opts.settleFailures ?? 0,
    hash: "",
  };
  const deps: Deps = {
    merchantNode: {
      async getInvoice() {
        state.polls++;
        if (state.status === "Open" && state.sent > 0 && state.polls > (opts.holdAfterPolls ?? 0)) {
          state.status = "Received"; // the treasury's payment arrived and is held
        }
        return { invoice_address: "fibt1fake", status: state.status };
      },
      async settleInvoice(hash: string, preimage: string) {
        state.settleCalls++;
        if (state.settleFailuresLeft > 0) {
          state.settleFailuresLeft--;
          throw new Error("rpc unreachable");
        }
        if (hashPreimage(preimage) !== hash) throw new Error("HashMismatch");
        if (state.status !== "Received") throw new Error("InvoiceStillOpen");
        state.status = "Paid";
      },
      async cancelInvoice() {
        state.cancelCalls++;
        if (state.status === "Paid") throw new Error("already paid");
        state.status = "Cancelled";
      },
    },
    treasuryNode: {
      async sendPayment() {
        state.sent++;
        return { payment_hash: "0xtreasury", status: "Inflight" as const };
      },
      async getPayment() {
        return { payment_hash: "0xtreasury", status: "Inflight" as const };
      },
    },
    describeTreasury: async () => "pubkey=02test",
    sleep: async () => {},
    lockTimeoutMs: 200,
    releaseTimeoutMs: 200,
    pollMs: 0,
  };
  return { state, deps };
}

let counter = 0;
function makeConfirmedPayment(holdMs = 60_000) {
  const id = `esc-${++counter}`;
  const secret = newHoldSecret();
  const buyerToken = newBuyerToken();
  const now = new Date().toISOString();
  PaymentsStore.create({
    id,
    merchantId: "tunde",
    localCurrency: "NGN",
    localAmount: 1_000_000, // NGN 10,000 in kobo
    udtAmountBaseUnits: "500000000",
    invoiceAddress: "fibt1fake",
    invoicePaymentHash: secret.paymentHash,
    provider: "paystack",
    status: "FIAT_CONFIRMED",
    escrow: {
      preimage: secret.preimage,
      buyerTokenHash: sha256Hex(buyerToken),
      deliveryCode: "123456",
      codeAttempts: 0,
      holdExpiresAt: new Date(Date.now() + holdMs).toISOString(),
    },
    createdAt: now,
    updatedAt: now,
  });
  return { id, secret, buyerToken };
}

test("hash helper matches sha256 of the raw preimage bytes", () => {
  // sha256 of 32 zero bytes
  assert.equal(
    hashPreimage("0x" + "00".repeat(32)),
    "0x66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925",
  );
  const s = newHoldSecret();
  assert.equal(hashPreimage(s.preimage), s.paymentHash);
});

test("locking puts the payment IN_ESCROW only once the merchant's invoice reads Received", async () => {
  const { id } = makeConfirmedPayment();
  const { state, deps } = fakeNetwork({ holdAfterPolls: 2 });

  const result = await lockInEscrow(PaymentsStore.get(id)!, deps);

  assert.equal(result?.status, "IN_ESCROW");
  assert.equal(state.sent, 1);
  assert.equal(state.status, "Received"); // visible to the merchant, but not Paid
  assert.equal(state.settleCalls, 0); // the merchant cannot open it
  assert.ok(result?.escrow?.lockedAt);
  assert.equal(result?.settlementPaymentHash, "0xtreasury");
});

test("a duplicate lock sends nothing a second time", async () => {
  const { id } = makeConfirmedPayment();
  const { state, deps } = fakeNetwork();
  await lockInEscrow(PaymentsStore.get(id)!, deps);
  const again = await lockInEscrow(PaymentsStore.get(id)!, deps);
  assert.equal(again, null);
  assert.equal(state.sent, 1);
});

test("if the hold never shows up, the payment is flagged for a human, not silently stuck", async () => {
  const { id } = makeConfirmedPayment();
  const { deps } = fakeNetwork({ holdAfterPolls: 1_000_000 });
  deps.sleep = async () => new Promise((r) => setTimeout(r, 5));
  const result = await lockInEscrow(PaymentsStore.get(id)!, deps);
  assert.equal(result?.status, "SETTLEMENT_FAILED");
  assert.match(result?.settlementError ?? "", /Timed out/);
});

test("confirming delivery releases the CKB to the merchant exactly once", async () => {
  const { id } = makeConfirmedPayment();
  const { state, deps } = fakeNetwork();
  await lockInEscrow(PaymentsStore.get(id)!, deps);

  const [a, b] = await Promise.all([releaseEscrow(id, "buyer", deps), releaseEscrow(id, "delivery_code", deps)]);

  assert.ok(a.ok && b.ok);
  assert.equal(state.settleCalls, 1); // double tap or buyer + courier at once: one settle
  assert.equal(state.status, "Paid");
  assert.equal(PaymentsStore.get(id)?.status, "SETTLED");

  const third = await releaseEscrow(id, "buyer", deps);
  assert.ok(third.ok);
  assert.equal(state.settleCalls, 1);
});

test("release is refused before the CKB is locked", async () => {
  const { id } = makeConfirmedPayment(); // still FIAT_CONFIRMED
  const { state, deps } = fakeNetwork();
  const r = await releaseEscrow(id, "buyer", deps);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "not_in_escrow");
  assert.equal(state.settleCalls, 0);
});

test("a failed release goes back to IN_ESCROW and can be retried", async () => {
  const { id } = makeConfirmedPayment();
  const { state, deps } = fakeNetwork({ settleFailures: 1 });
  await lockInEscrow(PaymentsStore.get(id)!, deps);

  const first = await releaseEscrow(id, "buyer", deps);
  assert.equal(first.ok, false);
  assert.equal(PaymentsStore.get(id)?.status, "IN_ESCROW");

  const retry = await releaseEscrow(id, "buyer", deps);
  assert.ok(retry.ok);
  assert.equal(PaymentsStore.get(id)?.status, "SETTLED");
  assert.equal(state.settleCalls, 2);
});

test("an overdue hold is cancelled and the buyer is owed a refund; a late confirm is refused", async () => {
  const { id } = makeConfirmedPayment(60_000);
  const { state, deps } = fakeNetwork();
  await lockInEscrow(PaymentsStore.get(id)!, deps);

  // Move the deadline into the past.
  const p = PaymentsStore.get(id)!;
  PaymentsStore.transition(id, ["IN_ESCROW"], "IN_ESCROW", {
    escrow: { ...p.escrow!, holdExpiresAt: new Date(Date.now() - 1000).toISOString() },
  });

  const refreshed = await refreshEscrow(PaymentsStore.get(id)!, deps);
  assert.equal(refreshed.status, "REFUND_DUE");
  assert.equal(state.cancelCalls, 1);
  assert.equal(state.status, "Cancelled");

  const late = await releaseEscrow(id, "buyer", deps);
  assert.equal(late.ok, false);
  assert.equal(state.settleCalls, 0);

  // Expiring twice does not cancel twice.
  assert.equal(await expireEscrow(PaymentsStore.get(id)!, deps), null);
  assert.equal(state.cancelCalls, 1);
});

test("payment that clears after the escrow window sends nothing and is refunded", async () => {
  const { id } = makeConfirmedPayment(-1000);
  const { state, deps } = fakeNetwork();
  const r = await lockInEscrow(PaymentsStore.get(id)!, deps);
  assert.equal(r?.status, "REFUND_DUE");
  assert.equal(state.sent, 0);
});

test("public view never contains the preimage; the delivery code only goes to the buyer", () => {
  const { id } = makeConfirmedPayment();
  const p = PaymentsStore.get(id)!;
  const anon = JSON.stringify(toPublicPayment(p, false));
  assert.ok(!anon.includes(p.escrow!.preimage));
  assert.ok(!anon.includes(p.escrow!.buyerTokenHash));
  assert.ok(!anon.includes("123456"));
  const buyer = toPublicPayment(p, true);
  assert.equal(buyer.deliveryCode, "123456");
  assert.ok(!JSON.stringify(buyer).includes(p.escrow!.preimage));
});

test("HTTP: wrong delivery codes are rate limited, and the code never leaks without the token", async () => {
  const { id, buyerToken } = makeConfirmedPayment();
  const { deps } = fakeNetwork();
  await lockInEscrow(PaymentsStore.get(id)!, deps);

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    checkoutRoute.request(`/v1/payments/${id}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  assert.equal((await post({})).status, 401);

  for (let i = 0; i < 5; i++) {
    const r = await post({ code: "000000" });
    assert.equal(r.status, 403);
  }
  assert.equal((await post({ code: "123456" })).status, 429); // locked, even for the right code

  const anon = await (await checkoutRoute.request(`/v1/payments/${id}`)).text();
  assert.ok(!anon.includes("123456"));
  assert.ok(!anon.includes("preimage"));

  const asBuyer = await (await checkoutRoute.request(`/v1/payments/${id}`, { headers: { "x-buyer-token": buyerToken } })).json();
  assert.equal((asBuyer as { deliveryCode?: string }).deliveryCode, "123456");

  const bad = await checkoutRoute.request(`/v1/payments/${id}`, { headers: { "x-buyer-token": "nope" } });
  assert.equal(((await bad.json()) as { deliveryCode?: string }).deliveryCode, undefined);
});
