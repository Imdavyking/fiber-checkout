import { useState } from "react";
import { Checkout } from "./Checkout";
import { PaymentStatus } from "./PaymentStatus";
import { StripeCardForm } from "./StripeCardForm";

type Stage =
  | { kind: "checkout" }
  | { kind: "stripe-card"; paymentId: string; clientSecret: string }
  | { kind: "status"; paymentId: string };

export function App() {
  const [stage, setStage] = useState<Stage>({ kind: "checkout" });

  return (
    <div className="page">
      {stage.kind === "checkout" && (
        <Checkout
          onStarted={(paymentId) => setStage({ kind: "status", paymentId })}
          onStripeCardNeeded={(paymentId, clientSecret) =>
            setStage({ kind: "stripe-card", paymentId, clientSecret })
          }
        />
      )}

      {stage.kind === "stripe-card" && (
        <div className="card">
          <h1>Card details</h1>
          <p className="subtitle">Settled to the merchant on Fiber once this clears.</p>
          <StripeCardForm
            clientSecret={stage.clientSecret}
            onConfirmed={() => setStage({ kind: "status", paymentId: stage.paymentId })}
          />
        </div>
      )}

      {stage.kind === "status" && (
        <PaymentStatus paymentId={stage.paymentId} onRestart={() => setStage({ kind: "checkout" })} />
      )}
    </div>
  );
}
