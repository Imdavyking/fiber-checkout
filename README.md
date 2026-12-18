# Fiber Checkout

Pay a merchant in local currency (card, bank transfer) and have them receive
CKB instantly — settled over a [Fiber Network](https://www.fiber.world)
payment channel (CKB only for now; UDT/stablecoin support is optional, see
`infra/fnn/README.md`), with no wallet, gas, or chain exposure for the buyer at all.

Built for the **"Show Me the Use Case" Fiber Network Product Hackathon**
(Dec 4–18, 2026). Focus area: merchant/commerce checkout.

## Links

- **Live demo:** https://fiber-checkout-delta.vercel.app/
- **Video demo:** https://youtube.com/shorts/L-Fjwh61h3A

The demo runs on the Fiber testnet. The hosted page needs the Fiber nodes and
API running to complete a payment, so the video shows the full Fiber flow.

## Team

- **Team name:** [Xavier]
- **Members:** David (Alxion)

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

## Who it's for

**First audience: small online merchants who already hold or want CKB.** For
example, freelancers and digital-goods or service sellers in the Nervos and
CKB community who want to sell to customers in other countries and be paid in
CKB, without asking those customers to use crypto.

Our interviews with people who trade and use crypto support this: they prefer
to keep their money in crypto, while their customers often pay in naira. We
have not run a pilot yet, so we don't know how many would switch their
checkout. The first goal is to test that.

**How we would reach them:**

- Start inside the CKB and Nervos community, where merchants already hold CKB
  and understand why instant settlement is useful.
- Run a small pilot with a handful of merchants, each with their own Fiber
  node, and collect feedback on settlement speed, cash-out, and what stops
  them from using it.
- Share the working demo and the video in CKB community channels, and ask
  pilot merchants for introductions to other sellers.
- Use what the pilot shows to decide whether to move to stablecoin settlement
  and a cash-out path, or to change the audience.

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

### Optional: pay in CKB directly

Buyers who already have a Fiber-capable wallet can skip the card or bank
step and pay the merchant's invoice themselves. On the checkout page, choose
**CKB · Fiber** under "Pay with" (card or bank stays the default). The status
page then shows the merchant's Fiber invoice to copy and pay. There is no
treasury step in this path. The API checks the merchant's invoice when the
status page polls, and marks the payment settled once the invoice is paid.
Invoices expire after 15 minutes, and the status page keeps polling for about
16 minutes for these payments.

We tested this on the Fiber testnet by paying the merchant's invoice from the
treasury node and confirming the checkout page marked it paid. The demo's
nodes run locally and don't announce a public address, so a buyer's own node
can't reach them yet. A real pilot would need a publicly reachable merchant
node.

This path reintroduces the wallet requirement that the card and bank path
avoids, so it is an option for crypto-native buyers, not the main flow.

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
- Card and bank payments poll the status page for about 2 minutes. CKB-direct
  payments poll for about 16 minutes, just past the invoice's 15-minute life.
  After that the page needs a refresh.
- The CKB-direct path has been tested only by paying from our own treasury
  node, not from an external buyer wallet. We have not tested whether an
  outside Fiber node can route a payment to the demo merchant node.
- Settlement also fails if the treasury's channel to the merchant doesn't have
  enough outbound CKB for the amount, so demo amounts are limited by that
  channel's balance.

## Market research and product-market fit

**Interviews.** We interviewed people who trade and use crypto.
The finding was consistent:
they prefer to keep their money in crypto, but their customers often want to
pay in naira. That gap is what Fiber Checkout targets. The customer pays in
naira by card or bank, and the merchant receives crypto.

**What we haven't done.** We have not run a pilot, so we don't yet know how
many of these people would move their checkout to this product. Product-market
fit is not proven. The rest of this section gives background evidence and a
list of what we still need to learn.

**Background evidence**

- Moving money across borders into Africa is expensive. The World Bank's
  Remittance Prices Worldwide database puts the average cost of sending $200
  to Sub-Saharan Africa at 8.46% in Q3 2025 ([summary in African Exponent](https://www.africanexponent.com/chart-of-the-day-sending-200-home-to-sub-saharan-africa-costs-8-46-percent/)).
  This figure is for personal remittances, not merchant payments, so we use
  it only as a sign that cross-border transfers are costly, not as a measure
  of our market.

**Alternatives a merchant has today**

- Take card or bank payments through Paystack or Stripe into a single local
  account. This is simple, and it is our main competition. Fiber Checkout only
  adds value for a merchant who specifically wants to be paid in CKB.
- Ask buyers to pay in crypto directly. This avoids bank accounts but excludes
  buyers who don't use crypto.

**What we still need to learn**

- Whether the people we interviewed prefer to be paid in CKB or a
  stablecoin, and how many would actually switch their checkout.
- Whether instant settlement matters enough to them to change how they take
  payments.
- Whether a merchant who receives CKB can cash it out where they live.
- Whether the platform's price and FX risk on each payment is manageable.

## Go-to-market

1. **Pilot (now):** run the checkout for a handful of merchants in the CKB
   and Nervos community, each with their own Fiber node. Measure how many
   payments settle, how long they take, and what merchants say stops them.
2. **Stablecoin settlement:** add UDT channels so merchants can be paid in a
   stable asset, which most merchants will prefer to CKB price risk.
3. **Cash-out and compliance:** work with local off-ramp partners and get
   regulatory advice before the platform handles local currency for
   merchants in more countries.

**Revenue (proposal, not built):** a small percentage fee on each payment,
taken by the platform on top of the quoted amount. The rate is not decided.

**Acquisition:** see "Who it's for" above. We would start with community
channels and pilot merchants' introductions, and decide on paid channels only
after the pilot shows merchants want the product.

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
