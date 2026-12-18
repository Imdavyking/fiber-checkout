import { useEffect, useState } from "react";
import {
  getPayment,
  releasePayment,
  cancelPayment,
  type PaymentStatus as Payment,
} from "./api";

const KEY_STORAGE = "merchantKey";

function readKey(): string {
  try {
    return sessionStorage.getItem(KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

function writeKey(value: string) {
  try {
    if (value) sessionStorage.setItem(KEY_STORAGE, value);
    else sessionStorage.removeItem(KEY_STORAGE);
  } catch {
    /* storage blocked: the key stays in component state only */
  }
}

function initialPaymentId(): string {
  const query = window.location.hash.split("?")[1] ?? "";
  const fromLink = new URLSearchParams(query).get("payment");
  if (fromLink) return fromLink;
  try {
    return sessionStorage.getItem("paymentId") ?? "";
  } catch {
    return "";
  }
}

/**
 * Demo merchant view. In production this is a merchant dashboard (or a
 * delivery webhook) calling /release; here it lets the demo finish at SETTLED.
 * The merchant API key is typed in, kept only in sessionStorage, and sent as a
 * header, so it is never part of the public bundle.
 */
export function MerchantPage() {
  const [key, setKey] = useState(readKey);
  const [paymentId, setPaymentId] = useState(initialPaymentId);
  const [payment, setPayment] = useState<Payment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(id = paymentId) {
    if (!id.trim()) return;
    setError(null);
    try {
      setPayment(await getPayment(id.trim()));
    } catch (err) {
      setPayment(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (paymentId) void load(paymentId);
    // Load once for a payment passed in by link; later loads are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(kind: "release" | "cancel") {
    setBusy(true);
    setError(null);
    try {
      const fn = kind === "release" ? releasePayment : cancelPayment;
      setPayment(await fn(paymentId.trim(), key));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const locked = payment?.status === "FUNDS_LOCKED";
  const canAct = locked && key.length > 0 && !busy;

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
        <h1>Merchant orders</h1>
        <p className="mb-4 text-sm text-gray-500">
          Mark an order fulfilled to release the escrowed CKB to your node.
        </p>

        <label className="mb-1 block text-sm font-semibold">
          Merchant API key
        </label>
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            writeKey(e.target.value);
          }}
          className="mb-3 w-full rounded-lg border border-gray-300 p-2 text-sm"
        />

        <label className="mb-1 block text-sm font-semibold">Payment ID</label>
        <div className="mb-3 flex gap-2">
          <input
            value={paymentId}
            onChange={(e) => setPaymentId(e.target.value)}
            className="w-full rounded-lg border border-gray-300 p-2 font-mono text-xs"
          />
          <button
            type="button"
            onClick={() => load()}
            className="cursor-pointer rounded-lg border border-gray-300 px-3 text-sm font-semibold"
          >
            Load
          </button>
        </div>

        {payment && (
          <p className="mb-3 text-sm">
            Status: <strong>{payment.status.replace(/_/g, " ").toLowerCase()}</strong>
          </p>
        )}

        {payment?.status === "SETTLED" && (
          <p className="mb-3 text-sm text-green-700">
            Order fulfilled. The merchant has been paid.
          </p>
        )}
        {payment && !locked && payment.status !== "SETTLED" && (
          <p className="mb-3 text-sm text-gray-500">
            Nothing to fulfil yet: funds must be locked in escrow first.
          </p>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            disabled={!canAct}
            onClick={() => act("release")}
            className="flex-1 cursor-pointer rounded-lg bg-green-600 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Working…" : "Mark fulfilled"}
          </button>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => act("cancel")}
            className="flex-1 cursor-pointer rounded-lg border border-gray-300 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Cancel order
          </button>
        </div>

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <p className="mt-4 text-sm">
          <a href="#/" className="text-blue-600 hover:underline">
            ← Back to checkout
          </a>
        </p>
      </div>
    </div>
  );
}
