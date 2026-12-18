import { useEffect, useState } from "react";
import { getPayment, type PaymentRecord } from "./api";

/**
 * Polls GET /v1/payments/:id until settlement resolves.
 *
 * There is no buyer-side signing step here (unlike an ERC-4337 UserOp flow) —
 * once the fiat charge clears, the treasury node pays the merchant's Fiber
 * invoice on its own. The buyer just watches it land.
 */
export function PaymentStatus({ paymentId, onRestart }: { paymentId: string; onRestart: () => void }) {
  const [payment, setPayment] = useState<PaymentRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      try {
        const p = await getPayment(paymentId);
        if (cancelled) return;
        setPayment(p);
        if (p.status === "PENDING_FIAT" || p.status === "FIAT_CONFIRMED" || p.status === "SETTLING") {
          timer = setTimeout(poll, 2000);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    }

    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [paymentId]);

  const dotClass =
    payment?.status === "SETTLED"
      ? "success"
      : payment?.status === "SETTLEMENT_FAILED" || payment?.status === "EXPIRED"
      ? "failed"
      : "pending";

  const label =
    payment?.status === "PENDING_FIAT"
      ? "Waiting for your payment to clear…"
      : payment?.status === "FIAT_CONFIRMED" || payment?.status === "SETTLING"
      ? "Payment received — settling to merchant on Fiber…"
      : payment?.status === "SETTLED"
      ? "Done — merchant has been paid."
      : payment?.status === "SETTLEMENT_FAILED"
      ? "Your payment cleared, but settlement needs attention. The merchant will be paid out manually."
      : payment?.status === "EXPIRED"
      ? "This invoice expired before payment was confirmed."
      : "Checking status…";

  return (
    <div className="card">
      <h1>Payment status</h1>
      <p className="subtitle">Order {paymentId}</p>

      <div className="status-row">
        <div className={`status-dot ${dotClass}`} />
        <span>{label}</span>
      </div>

      {payment && (
        <>
          <label>Invoice</label>
          <p className="hash">{payment.invoiceAddress}</p>
          {payment.settlementPaymentHash && (
            <>
              <label>Settlement payment hash</label>
              <p className="hash">{payment.settlementPaymentHash}</p>
            </>
          )}
        </>
      )}

      {error && <p className="error">{error}</p>}

      {(payment?.status === "SETTLED" ||
        payment?.status === "SETTLEMENT_FAILED" ||
        payment?.status === "EXPIRED") && (
        <button className="primary" style={{ marginTop: 20 }} onClick={onRestart}>
          New payment
        </button>
      )}
    </div>
  );
}
