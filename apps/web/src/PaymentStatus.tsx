import { useEffect, useState } from "react";
import {
  getPayment,
  releasePayment,
  cancelPayment,
  type PaymentStatus as BasePayment,
} from "./api";
import "./PaymentStatus.css";

/** Fields the API returns beyond the minimal shape in api.ts. */
interface Payment extends BasePayment {
  merchantId?: string;
  localCurrency?: "NGN" | "USD";
  localAmount?: number; // kobo (NGN) or cents (USD)
  invoiceAddress?: string;
  provider?: "paystack" | "stripe" | "ckb";
  providerReference?: string;
  createdAt?: string;
  updatedAt?: string;
}

// FUNDS_LOCKED is deliberately not final: the payment is live in escrow and
// waiting on an explicit /release or /cancel call, not on anything Fiber
// will resolve by itself.
const FINAL = ["SETTLED", "SETTLEMENT_FAILED", "EXPIRED", "ESCROW_CANCELLED"];

const STEPS = [
  { label: "Payment received" },
  { label: "Bank confirmed" },
  { label: "Funds locked (escrow)" },
  { label: "Merchant paid" },
];

/** How many steps are complete for each status (failed/expired handled separately). */
const PROGRESS: Record<string, number> = {
  PENDING_FIAT: 0,
  FIAT_CONFIRMED: 2, // bank confirmed; now locking funds (step 2 current)
  SETTLING: 2, // still locking funds
  FUNDS_LOCKED: 3, // funds locked; now awaiting release (step 3 current)
  SETTLED: 4,
  SETTLEMENT_FAILED: 2,
  ESCROW_CANCELLED: 3,
};

const COPY: Record<string, { tone: string; title: string; body: string }> = {
  PENDING_FIAT: {
    tone: "pending",
    title: "Waiting for payment",
    body: "We're waiting for your payment to clear. This page updates automatically.",
  },
  FIAT_CONFIRMED: {
    tone: "progress",
    title: "Payment confirmed",
    body: "Your payment cleared. Locking funds into the merchant's hold invoice now.",
  },
  SETTLING: {
    tone: "progress",
    title: "Locking funds",
    body: "Sending funds into escrow now.",
  },
  FUNDS_LOCKED: {
    tone: "progress",
    title: "Funds locked in escrow",
    body: "The payment is locked, not spent. It releases to the merchant once fulfillment is confirmed — or returns to escrow's sender if cancelled.",
  },
  SETTLED: {
    tone: "success",
    title: "Payment complete",
    body: "The merchant has been paid. Thank you!",
  },
  SETTLEMENT_FAILED: {
    tone: "failed",
    title: "Settlement delayed",
    body: "Your payment was received, but the transfer to the merchant didn't complete. Our team will finish it manually.",
  },
  EXPIRED: {
    tone: "failed",
    title: "Payment expired",
    body: "This payment request has expired. Please start a new checkout.",
  },
  ESCROW_CANCELLED: {
    tone: "failed",
    title: "Payment cancelled",
    body: "The hold was released back without paying the merchant. If you were charged, our team will issue a refund.",
  },
};

function formatMoney(
  amount: number | undefined,
  currency: "NGN" | "USD" | undefined,
) {
  if (amount == null || !currency) return "—";
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
  }).format(amount / 100);
}

function formatDate(iso: string | undefined) {
  return iso
    ? new Date(iso).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
}

function shorten(value: string, head = 10, tail = 6) {
  return value.length <= head + tail + 1
    ? value
    : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="ps-copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable; nothing to do */
        }
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="ps-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function PaymentStatus({
  paymentId,
  onReset,
}: {
  paymentId: string;
  onReset?: () => void;
}) {
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [escrowBusy, setEscrowBusy] = useState(false);
  const [escrowError, setEscrowError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let attempts = 0;

    async function poll() {
      try {
        const p = await getPayment(paymentId);
        if (stopped) return;
        setPayment(p);
        // Stop at a final state, or after ~2 min for card/bank payments.
        // CKB invoices live for 15 min, so keep polling for ~16 min.
        const maxAttempts = (p as Payment).provider === "ckb" ? 480 : 60;
        if (FINAL.includes(p.status) || attempts++ > maxAttempts) return;
      } catch (err) {
        if (stopped) return;
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
      setTimeout(poll, 2000);
    }

    poll();
    return () => {
      stopped = true;
    };
  }, [paymentId]);

  async function handleRelease() {
    setEscrowBusy(true);
    setEscrowError(null);
    try {
      setPayment(await releasePayment(paymentId));
    } catch (err) {
      setEscrowError(err instanceof Error ? err.message : String(err));
    } finally {
      setEscrowBusy(false);
    }
  }

  async function handleCancel() {
    setEscrowBusy(true);
    setEscrowError(null);
    try {
      setPayment(await cancelPayment(paymentId));
    } catch (err) {
      setEscrowError(err instanceof Error ? err.message : String(err));
    } finally {
      setEscrowBusy(false);
    }
  }

  if (error) {
    return (
      <div className="ps-shell">
        <div className="ps-card">
          <div className="ps-banner ps-failed">
            <h1>We couldn't load this payment</h1>
            <p>{error}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!payment) {
    return (
      <div className="ps-shell">
        <div className="ps-card ps-loading">
          <span className="ps-spinner" aria-hidden />
          <p>Loading payment…</p>
        </div>
      </div>
    );
  }

  const isCkbPending =
    payment.provider === "ckb" && payment.status === "PENDING_FIAT";
  const copy = isCkbPending
    ? {
        tone: "pending",
        title: "Waiting for your payment",
        body: "Pay the invoice below from a Fiber wallet. This page updates when it's paid.",
      }
    : (COPY[payment.status] ?? {
        tone: "pending",
        title: payment.status.replace(/_/g, " ").toLowerCase(),
        body: "",
      });
  const done = PROGRESS[payment.status] ?? 0;
  const failed =
    payment.status === "SETTLEMENT_FAILED" ||
    payment.status === "EXPIRED" ||
    payment.status === "ESCROW_CANCELLED";
  const isLive = !FINAL.includes(payment.status);

  return (
    <div className="ps-shell">
      <article className="ps-card" aria-live="polite">
        <header className={`ps-banner ps-${copy.tone}`}>
          <span className="ps-icon" aria-hidden>
            {copy.tone === "success" ? "✓" : copy.tone === "failed" ? "!" : ""}
            {copy.tone === "pending" || copy.tone === "progress" ? (
              <span className="ps-spinner" />
            ) : null}
          </span>
          <div>
            <h1>{copy.title}</h1>
            <p>{copy.body}</p>
          </div>
        </header>

        <section className="ps-amount">
          <div className="ps-amount-main">
            {formatMoney(payment.localAmount, payment.localCurrency)}
          </div>
          <div className="ps-amount-sub">
            {payment.merchantId ? `Paid to ${payment.merchantId}` : "Payment"}
            {payment.provider === "ckb"
              ? " · via Fiber (CKB)"
              : payment.provider
                ? ` · via ${payment.provider === "paystack" ? "Paystack" : "Stripe"}`
                : ""}
          </div>
        </section>

        {!failed && payment.provider !== "ckb" && (
          <ol className="ps-steps" aria-label="Payment progress">
            {STEPS.map((step, i) => {
              const state =
                i < done ? "done" : i === done && isLive ? "current" : "todo";
              return (
                <li key={step.label} className={`ps-step ps-step-${state}`}>
                  <span className="ps-dot">
                    {state === "done" ? "✓" : i + 1}
                  </span>
                  <span className="ps-step-label">{step.label}</span>
                </li>
              );
            })}
          </ol>
        )}

        <dl className="ps-details">
          <Row label="Status">
            {payment.status.replace(/_/g, " ").toLowerCase()}
          </Row>
          <Row label="Created">{formatDate(payment.createdAt)}</Row>
          <Row label="Last updated">{formatDate(payment.updatedAt)}</Row>
          {payment.providerReference && (
            <Row label="Reference">
              <code>{payment.providerReference}</code>{" "}
              <CopyButton value={payment.providerReference} />
            </Row>
          )}
          {payment.settlementPaymentHash && (
            <Row label="Transfer ID">
              <code title={payment.settlementPaymentHash}>
                {shorten(payment.settlementPaymentHash)}
              </code>{" "}
              <CopyButton value={payment.settlementPaymentHash} />
            </Row>
          )}
        </dl>

        {isCkbPending && payment.invoiceAddress && (
          <section className="px-6 pb-6">
            <p className="mb-2 text-sm text-gray-500">
              Copy this invoice into your Fiber wallet. It expires in 15
              minutes.
            </p>
            <div className="break-all rounded-lg border border-gray-300 bg-gray-50 p-3 font-mono text-xs text-gray-900">
              {payment.invoiceAddress}
            </div>
            <div className="mt-2 text-right">
              <CopyButton value={payment.invoiceAddress} />
            </div>
          </section>
        )}

        {payment.status === "FUNDS_LOCKED" && (
          <section className="px-6 pb-6">
            <p className="mb-2 text-sm text-gray-500">
              Funds are locked, not yet paid out. In production this would
              release automatically once fulfillment is confirmed (shipment,
              delivery, a merchant dashboard action) — here, trigger it
              directly:
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={escrowBusy}
                onClick={handleRelease}
                className="flex-1 cursor-pointer rounded-lg bg-green-600 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50"
              >
                {escrowBusy ? "Working…" : "Release to merchant"}
              </button>
              <button
                type="button"
                disabled={escrowBusy}
                onClick={handleCancel}
                className="flex-1 cursor-pointer rounded-lg border border-gray-300 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {escrowBusy ? "Working…" : "Cancel escrow"}
              </button>
            </div>
            {escrowError && (
              <p className="mt-2 text-sm text-red-600">{escrowError}</p>
            )}
          </section>
        )}

        {!isLive && onReset && (
          <div className="px-6 pb-6">
            <button
              type="button"
              onClick={onReset}
              className="w-full cursor-pointer rounded-lg bg-blue-600 py-3 text-sm font-semibold text-white hover:bg-blue-700"
            >
              Start a new payment
            </button>
          </div>
        )}

        {payment.settlementError && (
          <details className="ps-tech">
            <summary>Technical details</summary>
            <pre>{payment.settlementError}</pre>
          </details>
        )}
      </article>
    </div>
  );
}
