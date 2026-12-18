# Fiber Checkout

Pay a merchant in local currency (card, bank transfer) and have them receive
CKB instantly — settled over a [Fiber Network](https://www.fiber.world)
payment channel (CKB only for now; UDT/stablecoin support is optional, see
`infra/fnn/README.md`), with no wallet, gas, or chain exposure for the buyer at all.

Built for the **"Show Me the Use Case" Fiber Network Product Hackathon**
(Dec 4–18, 2026). Focus area: merchant/commerce checkout.

## The problem

A merchant who wants to sell goods or services in another country has two
options, and both have problems:

1. **Open a bank account in that country** to receive its currency. This
   means a local account for every market, which is slow and costly to set
   up, and many small merchants can't do it at all.
2. **Let buyers pay in crypto.** This avoids the bank account, but buyers in
   that country often don't understand crypto, so they don't use the
   platform. The merchant gets paid in theory and sells nothing in practice.

So a merchant who wants to diversify is stuck between needing a bank in every
country and needing buyers who already use crypto. Fiber Checkout is an
attempt to remove that choice: the buyer pays in their own currency by card or
bank transfer, and the merchant receives crypto without having to ask the
buyer to use it.

## The idea

A buyer never needs a wallet, never signs anything on-chain, and never holds
CKB or a stablecoin. They pay the way they already pay — card or bank
transfer, in their own currency. The moment that payment clears, a
platform-run **treasury node** pays the merchant's Fiber invoice directly
over a pre-funded channel. The merchant sees CKB land in seconds.


## How it works

```
Buyer                    API (this repo)              Fiber Network
  │                             │                             │
  │  1. Starts checkout         │                             │
  │ ───────────────────────────>│                             │
  │                             │  2. new_invoice              │
  │                             │ ───────────────────────────>│  (merchant node)
  │                             │<─── invoice_address ─────────│
  │  3. Pays via Paystack/      │                             │
  │     Stripe (local currency) │                             │
  │ ─── redirected to provider ─┤                             │
  │                             │<── webhook: charge succeeded ┤ (Paystack/Stripe)
  │                             │  4. send_payment(invoice)    │
  │                             │ ───────────────────────────>│  (treasury node)
  │                             │<──── payment Success ─────────│
  │  5. Polls payment status    │                             │
  │ ───────────────────────────>│                             │
  │<──── "Merchant paid" ────────┤                             │
```

Two Fiber nodes run this: a **merchant node** that issues invoices, and a
**treasury node**, funded with CKB liquidity, that pays those invoices
the instant fiat clears. The buyer interacts with neither directly.

## Milestones

**Today (this submission):** CKB only. The treasury pays the merchant's CKB
invoice over a pre-funded CKB channel. The merchant node and treasury node run
locally, and the merchant is fixed for the demo.

**Next: stablecoin settlement.** The platform converts the buyer's local
currency to a stablecoin, and the treasury pays the merchant's invoice in that
stablecoin over a UDT-funded channel. Merchants can then be paid in a stable
asset instead of CKB, which removes most of the price risk. This needs:

- a UDT channel between the treasury and each merchant node
  (see `infra/fnn/README.md`, and `UDT_TYPE_SCRIPT_JSON` in the API config)
- a conversion step that prices the local amount in the stablecoin
- a check of the treasury's stablecoin liquidity before the payment is sent

**Later: merchant cash-out.** Getting a merchant from CKB or a stablecoin into
local currency is not built yet. It depends on a local off-ramp in each
country and on regulatory review of the platform acting as a payment or FX
intermediary there.

**Known limitations today:**

- Settlement fails if the treasury has no liquidity in the invoiced asset,
  for example a CKB-only channel can't pay a UDT invoice.
- Each merchant needs its own node and a funded channel to the treasury.
  Only one merchant is configured.
- Payment data is stored in a JSON file, so it is single-process only.

## Repo layout

```
apps/
  api/   Hono + TypeScript backend: checkout endpoint, Paystack/Stripe
         webhooks, the Fiber settlement engine, a JSON-file payment store.
  web/   React/Vite checkout UI: currency/provider picker, payment-status
         polling screen.
infra/
  fnn/   README for standing up two local fnn nodes (merchant + treasury)
         connected by a funded channel, plus a curl-only sanity check of
         the Fiber leg before wiring in fiat at all.
```

## Running it

> **Windows:** use WSL (Ubuntu). The commands here are bash, not PowerShell.

1. **Stand up the Fiber side first** — follow `infra/fnn/README.md` (it starts
   with downloading `fnn` and the config template from a Fiber release; Docker
   is optional and `docker-compose.yml` is untested) to run
   the merchant and treasury nodes and open a funded channel between them.
   Confirm the curl sanity check at the bottom of that doc works before
   moving on.

2. **Configure the API**

   ```bash
   cd apps/api
   cp .env.example .env   # fill in MERCHANT_FNN_RPC_URL, TREASURY_FNN_RPC_URL,
                           # PAYSTACK_SECRET_KEY,
                           # STRIPE_WEBHOOK_SECRET, STRIPE_SECRET_KEY
   yarn install
   yarn dev
   ```

3. **Expose the webhook endpoints** (Paystack/Stripe need a public URL in
   dev — e.g. `ngrok http 8787`) and point each provider's dashboard at
   `/webhooks/paystack` and `/webhooks/stripe`.

4. **Run the checkout UI**

   ```bash
   cd apps/web
   cp .env.example .env
   yarn install
   yarn dev
   ```

   Open the printed localhost URL, pick a currency, pay, and watch the
   status screen move from `PENDING_FIAT` → `FIAT_CONFIRMED` → `SETTLED` as
   the treasury node pays the merchant's invoice.