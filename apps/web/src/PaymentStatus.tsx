import { useEffect, useState } from "react";
import { confirmPayment, getPayment, type PaymentStatus as BasePayment } from "./api";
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

const FINAL = ["SETTLED", "SETTLEMENT_FAILED", "EXPIRED", "REFUND_DUE"];
/** Waiting on a person (delivery) rather than the network, so we keep polling slowly with no cut-off. */
const WAITING_ON_DELIVERY = ["IN_ESCROW", "RELEASING"];

const STEPS = [
  { label: "Payment received" },
  { label: "Bank confirmed" },
  { label: "Paying merchant" },
  { label: "Merchant paid" },
];

/** Card/bank payments are held in escrow until delivery is confirmed. */
const ESCROW_STEPS = [
  { label: "Payment received" },
  { label: "Locked for the merchant" },
  { label: "Delivery confirmed" },
  { label: "Merchant paid" },
];

/** How many steps are complete for each status (failed/expired handled separately). */
const PROGRESS: Record<string, number> = {
  PENDING_FIAT: 0,
  FIAT_CONFIRMED: 2,
  SETTLING: 3,
  SETTLED: 4,
  SETTLEMENT_FAILED: 3,
};

const ESCROW_PROGRESS: Record<string, number> = {
  PENDING_FIAT: 0,
  FIAT_CONFIRMED: 1,
  SETTLING: 1,
  IN_ESCROW: 2,
  RELEASING: 3,
  SETTLED: 4,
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
    body: "Your payment cleared. Sending funds to the merchant now.",
  },
  SETTLING: {
    tone: "progress",
    title: "Settling",
    body: "Sending funds to the merchant now.",
  },
  IN_ESCROW: {
    tone: "success",
    title: "Payment secured",
    body: "Your money is locked for the merchant and can't be spent until you confirm delivery.",
  },
  RELEASING: {
    tone: "progress",
    title: "Releasing payment",
    body: "Delivery confirmed. Paying the merchant now.",
  },
  REFUND_DUE: {
    tone: "failed",
    title: "Refund due",
    body: "Delivery wasn't confirmed in time, so the lock was cancelled. Your payment will be refunded.",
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
};

/** What the merchant (or courier) should read instead of the buyer's wording. */
const MERCHANT_COPY: Record<string, { tone: string; title: string; body: string }> = {
  PENDING_FIAT: { tone: "pending", title: "Waiting for the buyer", body: "The buyer hasn't paid yet. Don't deliver." },
  FIAT_CONFIRMED: { tone: "progress", title: "Buyer paid", body: "Locking the funds on your node now. Wait for the next step." },
  SETTLING: { tone: "progress", title: "Locking funds", body: "Locking the funds on your node now. Wait for the next step." },
  IN_ESCROW: {
    tone: "success",
    title: "Funds locked: safe to deliver",
    body: "The payment is locked on your node. Deliver the order, then enter the buyer's delivery code to receive it.",
  },
  RELEASING: { tone: "progress", title: "Releasing", body: "Delivery confirmed. The payment is being released to you." },
  SETTLED: { tone: "success", title: "You've been paid", body: "The payment has been released to your node." },
  REFUND_DUE: { tone: "failed", title: "Cancelled: don't deliver", body: "The lock was cancelled and the buyer will be refunded." },
  SETTLEMENT_FAILED: { tone: "failed", title: "Payment problem", body: "The funds weren't locked. Don't deliver until this is resolved." },
};

function formatMoney(amount: number | undefined, currency: "NGN" | "USD" | undefined) {
  if (amount == null || !currency) return "—";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount / 100);
}

function formatDate(iso: string | undefined) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}

function shorten(value: string, head = 10, tail = 6) {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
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

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="ps-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function PaymentStatus({
  paymentId,
  buyerToken,
  role = "buyer",
  onReset,
}: {
  paymentId: string;
  /** Secret from checkout, kept in this browser. Lets the buyer see the delivery code and confirm. */
  buyerToken?: string;
  role?: "buyer" | "merchant";
  onReset?: () => void;
}) {
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [code, setCode] = useState("");

  async function release(opts: { token?: string; code?: string }) {
    setBusy(true);
    setActionError(null);
    try {
      setPayment(await confirmPayment(paymentId, opts));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let stopped = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      let delay = 2000;
      try {
        const p = await getPayment(paymentId, buyerToken);
        if (stopped) return;
        setPayment(p);
        if (FINAL.includes(p.status)) return;
        if (WAITING_ON_DELIVERY.includes(p.status)) {
          delay = 4000; // waiting on delivery can take hours: no cut-off
        } else if (attempts++ > 60) {
          return; // stop after ~2 min if the network step never finishes
        }
      } catch (err) {
        if (stopped) return;
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
      timer = setTimeout(poll, delay);
    }

    poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [paymentId, buyerToken]);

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

  const isCkbPending = payment.provider === "ckb" && payment.status === "PENDING_FIAT";
  const copy = isCkbPending
    ? {
        tone: "pending",
        title: "Waiting for your payment",
        body: "Pay the invoice below from a Fiber wallet. This page updates when it's paid.",
      }
    : (role === "merchant" ? MERCHANT_COPY[payment.status] : undefined) ??
      COPY[payment.status] ?? {
        tone: "pending",
        title: payment.status.replace(/_/g, " ").toLowerCase(),
        body: "",
      };
  const isEscrow = !!payment.escrow;
  const steps = isEscrow ? ESCROW_STEPS : STEPS;
  const done = (isEscrow ? ESCROW_PROGRESS : PROGRESS)[payment.status] ?? 0;
  const failed = ["SETTLEMENT_FAILED", "EXPIRED", "REFUND_DUE"].includes(payment.status);
  const isLive = !FINAL.includes(payment.status);
  const inEscrow = payment.status === "IN_ESCROW";
  const merchantLink = `${window.location.origin}/?merchant=${payment.id}`;

  return (
    <div className="ps-shell">
      <article className="ps-card" aria-live="polite">
        <header className={`ps-banner ps-${copy.tone}`}>
          <span className="ps-icon" aria-hidden>
            {copy.tone === "success" ? "✓" : copy.tone === "failed" ? "!" : ""}
            {copy.tone === "pending" || copy.tone === "progress" ? <span className="ps-spinner" /> : null}
          </span>
          <div>
            <h1>{copy.title}</h1>
            <p>{copy.body}</p>
          </div>
        </header>

        <section className="ps-amount">
          <div className="ps-amount-main">{formatMoney(payment.localAmount, payment.localCurrency)}</div>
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
            {steps.map((step, i) => {
              const state = i < done ? "done" : i === done && isLive ? "current" : "todo";
              return (
                <li key={step.label} className={`ps-step ps-step-${state}`}>
                  <span className="ps-dot">{state === "done" ? "✓" : i + 1}</span>
                  <span className="ps-step-label">{step.label}</span>
                </li>
              );
            })}
          </ol>
        )}

        <dl className="ps-details">
          <Row label="Status">{payment.status.replace(/_/g, " ").toLowerCase()}</Row>
          <Row label="Created">{formatDate(payment.createdAt)}</Row>
          <Row label="Last updated">{formatDate(payment.updatedAt)}</Row>
          {payment.providerReference && (
            <Row label="Reference">
              <code>{payment.providerReference}</code> <CopyButton value={payment.providerReference} />
            </Row>
          )}
          {payment.settlementPaymentHash && (
            <Row label="Transfer ID">
              <code title={payment.settlementPaymentHash}>{shorten(payment.settlementPaymentHash)}</code>{" "}
              <CopyButton value={payment.settlementPaymentHash} />
            </Row>
          )}
        </dl>

        {inEscrow && role === "buyer" && (
          <section className="px-6 pb-6">
            {payment.deliveryCode ? (
              <>
                <p className="mb-2 text-sm text-[var(--ps-muted)]">
                  When your order arrives, tap the button, or give this code to the courier or merchant.
                </p>
                <div className="rounded-lg border border-[var(--ps-border)] bg-[var(--ps-bg)] py-4 text-center font-mono text-3xl font-bold tracking-[0.3em]">
                  {payment.deliveryCode}
                </div>
                <button
                  type="button"
                  disabled={busy || !buyerToken}
                  onClick={() => release({ token: buyerToken })}
                  className="mt-3 w-full cursor-pointer rounded-lg bg-blue-600 py-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-default disabled:opacity-60"
                >
                  {busy ? "Releasing…" : "I got it: release payment"}
                </button>
              </>
            ) : (
              <p className="text-sm text-[var(--ps-muted)]">
                Open this page in the browser you paid from to see your delivery code and confirm delivery.
              </p>
            )}
            {payment.escrow && (
              <p className="mt-3 text-xs text-[var(--ps-muted)]">
                If delivery isn't confirmed by {formatDate(payment.escrow.holdExpiresAt)}, the lock is cancelled and
                you are refunded.
              </p>
            )}
            <div className="mt-3 text-xs text-[var(--ps-muted)]">
              Merchant link: <code className="break-all">{merchantLink}</code> <CopyButton value={merchantLink} />
            </div>
          </section>
        )}

        {inEscrow && role === "merchant" && (
          <section className="px-6 pb-6">
            <label htmlFor="ps-code" className="mb-2 block text-sm text-[var(--ps-muted)]">
              Delivery code from the buyer
            </label>
            <input
              id="ps-code"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              placeholder="6 digits"
              // Inline because the global input rule in styles.css would otherwise win over utility classes.
              style={{ background: "var(--ps-bg)", color: "var(--ps-text)", borderColor: "var(--ps-border)" }}
              className="w-full rounded-lg border px-3 py-3 text-center font-mono text-xl tracking-[0.3em]"
            />
            <button
              type="button"
              disabled={busy || code.length !== 6}
              onClick={() => release({ code })}
              className="mt-3 w-full cursor-pointer rounded-lg bg-blue-600 py-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-default disabled:opacity-60"
            >
              {busy ? "Releasing…" : "Confirm delivery and receive payment"}
            </button>
          </section>
        )}

        {actionError && <p className="px-6 pb-4 text-sm text-red-500">{actionError}</p>}

        {isCkbPending && payment.invoiceAddress && (
          <section className="px-6 pb-6">
            <p className="mb-2 text-sm text-gray-500">
              Copy this invoice into your Fiber wallet. It expires in 15 minutes.
            </p>
            <div className="break-all rounded-lg border border-gray-300 bg-gray-50 p-3 font-mono text-xs text-gray-900">
              {payment.invoiceAddress}
            </div>
            <div className="mt-2 text-right">
              <CopyButton value={payment.invoiceAddress} />
            </div>
          </section>
        )}

        {!isLive && onReset && role === "buyer" && (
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

        {payment.settlementError && role === "buyer" && (
          <details className="ps-tech">
            <summary>Technical details</summary>
            <pre>{payment.settlementError}</pre>
          </details>
        )}
      </article>
    </div>
  );
}
