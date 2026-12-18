import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { checkoutRoute } from "./routes/checkout.js";
import { paystackWebhook } from "./routes/webhooks/paystack.js";
import { stripeWebhook } from "./routes/webhooks/stripe.js";
import "dotenv/config";


const app = new Hono();

app.route("/", checkoutRoute);
app.route("/", paystackWebhook);
app.route("/", stripeWebhook);

app.get("/health", (c) => c.json({ ok: true }));

const port = Number(process.env.PORT ?? 8787);
console.log(`fiber-checkout api listening on :${port}`);
serve({ fetch: app.fetch, port });
