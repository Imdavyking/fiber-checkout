import { useEffect, useState } from "react";
import { getPayment, type PaymentStatus as Payment } from "./api";

const DONE = ["SETTLED", "SETTLEMENT_FAILED"];

export function PaymentStatus({ paymentId }: { paymentId: string }) {
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let attempts = 0;

    async function poll() {
      try {
        const p = await getPayment(paymentId);
        if (stopped) return;
        setPayment(p);
        if (DONE.includes(p.status) || attempts++ > 60) return; // stop at a final state or after ~2 min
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

  if (error) return <p className="error">{error}</p>;
  if (!payment) return <p>Loading payment…</p>;

  return (
    <div className="card">
      <h1>Payment {payment.status}</h1>
      <pre>{JSON.stringify(payment, null, 2)}</pre>
    </div>
  );
}
