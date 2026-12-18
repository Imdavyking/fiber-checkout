import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve } from "@hono/node-server";
import "dotenv/config";
import { checkoutRoute } from "./routes/checkout.js";
import { paystackWebhook } from "./routes/webhooks/paystack.js";
import { stripeWebhook } from "./routes/webhooks/stripe.js";
import { sweepEscrows } from "./settlement/escrow.js";

const app = new Hono();

app.use("*", cors({ origin: "*", allowHeaders: ["content-type", "x-buyer-token"] }));

app.route("/", checkoutRoute);
app.route("/", paystackWebhook);
app.route("/", stripeWebhook);

app.get("/health", (c) => c.json({ ok: true }));

const port = Number(process.env.PORT ?? 8787);
console.log(`fiber-checkout api listening on :${port}`);
serve({ fetch: app.fetch, port });

// Expire overdue escrows and finish pending releases even when nobody is polling.
setInterval(() => {
  sweepEscrows().catch((err) => console.error("escrow sweep failed:", err));
}, 60_000).unref();
