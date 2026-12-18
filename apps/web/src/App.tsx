import { useState } from "react";
import { Checkout } from "./Checkout";
import { PaymentStatus } from "./PaymentStatus";

export  function App() {
  const [paymentId] = useState(() => sessionStorage.getItem("paymentId"));

  if (paymentId) return <PaymentStatus paymentId={paymentId} />;
  return <Checkout onStarted={() => {}} onStripeCardNeeded={() => {}} />;
}
