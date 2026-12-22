# Fiber Checkout

Pay a merchant in local currency (card, bank transfer) and have them receive
CKB over a [Fiber Network](https://www.fiber.world) payment channel (CKB only
for now; UDT/stablecoin support is optional, see `infra/fnn/README.md`), with no
wallet, gas, or chain exposure for the buyer at all. The money is held in an
escrow "envelope" on the merchant's node and released only when delivery is
confirmed.

Built for the **"Show Me the Use Case" Fiber Network Product Hackathon**
(Dec 4–18, 2026). Focus area: merchant/commerce checkout.

## Links

- **Live demo:** https://fiber-checkout-delta.vercel.app/
- **Video demo:** https://youtube.com/shorts/L-Fjwh61h3A

The demo runs on the Fiber testnet. The hosted page needs the Fiber nodes and
API running to complete a payment, so the video shows the full Fiber flow.

## Team

- **Team name:** [fill in]
- **Members:** David (Alxion), developer [add other members if any]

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
CKB or a stablecoin. They pay the way they already pay: card or bank
transfer, in their own currency. A platform-run **treasury node** then locks
the same value in CKB on the merchant's node, like a sealed envelope. The
merchant can see it is there, so it is safe to deliver, but cannot open it.
When delivery is confirmed, the envelope opens and the CKB is the merchant's.

Example: Ada pays 10,000 naira by card for an order from Tunde.

1. The checkout company receives Ada's naira.
2. The treasury locks the same value in CKB on Tunde's node. Tunde sees the
   payment is there, but cannot touch it.
3. Tunde delivers. Ada taps "I got it", or gives the courier her 6-digit
   delivery code and Tunde enters it.
4. The envelope opens and the CKB is Tunde's.

If delivery is never confirmed, the lock is cancelled, the CKB goes back to
the treasury, and Ada is refunded.

## How it works

```
Buyer (Ada)              API (this repo)              Fiber Network
  │                             │                             │
  │  1. Starts checkout         │                             │
  │ ───────────────────────────>│  2. new_invoice(payment_hash)│
  │                             │ ───────────────────────────>│  (merchant node: a HOLD invoice,
  │                             │<─── invoice_address ─────────│   the API keeps the preimage)
  │  3. Pays via Paystack/      │                             │
  │     Stripe (local currency) │                             │
  │ ─── redirected to provider ─┤                             │
  │                             │<── webhook: charge succeeded ┤ (Paystack/Stripe)
  │                             │  4. send_payment(invoice)    │
  │                             │ ───────────────────────────>│  (treasury node pays)
  │                             │  merchant invoice = Received │  CKB is LOCKED: the merchant
  │                             │<─────────────────────────────│  sees it but cannot settle it
  │  5. Status: IN_ESCROW       │                             │
  │<───── delivery code ─────────┤                             │
  │                             │                             │
  │  6. "I got it"  (or the merchant enters the code)          │
  │ ───────────────────────────>│  7. settle_invoice(preimage) │
  │                             │ ───────────────────────────>│  (merchant node: invoice Paid)
  │<──── "Merchant paid" ────────┤                             │
```

Two Fiber nodes run this: a **merchant node** that issues the hold invoice,
and a **treasury node**, funded with CKB liquidity, that pays it. The buyer
interacts with neither directly.

### The envelope: a Fiber hold invoice

The envelope is a Fiber [hold invoice](https://fiber-docs-4xxqnbxyg-ckba-team.vercel.app/docs/concept/payments/hold-invoice).
The API creates the invoice with only a `payment_hash`, and keeps the secret
`preimage` itself. The merchant's node accepts the treasury's payment but
holds it, because it cannot settle without the preimage. `get_invoice` on the
merchant node reads `Received` while the CKB is locked.

| Status | Meaning |
|---|---|
| `PENDING_FIAT` | Waiting for the card or bank payment |
| `FIAT_CONFIRMED` / `SETTLING` | Payment cleared; locking the CKB on the merchant's node |
| `IN_ESCROW` | CKB locked and visible to the merchant. Safe to deliver |
| `RELEASING` | Delivery confirmed; the preimage was revealed |
| `SETTLED` | Merchant's invoice is `Paid` |
| `REFUND_DUE` | Hold cancelled or expired; the buyer's fiat must be refunded |
| `SETTLEMENT_FAILED` | Locking failed; needs a human |

**Who can release the envelope**

- **The buyer**, with the secret token that checkout stored in their browser
  ("I got it").
- **Anyone with the 6-digit delivery code**, which only the buyer can see. The
  merchant opens `/?merchant=<paymentId>` to see the lock and enter it. After 5
  wrong codes the code is locked and only the buyer can release.

**Deadline.** `ESCROW_HOLD_SECONDS` (default 12 hours, counted from checkout).
After that the API cancels the hold with `cancel_invoice`, the CKB returns to
the treasury, and the payment becomes `REFUND_DUE`. A background pass runs
every minute, and every status read also checks.

**Trust.** Fiber guarantees the CKB is locked and refundable. It does not
decide when it is released: the platform holds the preimage and reveals it on
confirmation, so the platform acts as the escrow agent. The merchant relies on
the platform to release after a valid confirmation.

### Optional: pay in CKB directly

Buyers who already have a Fiber-capable wallet can skip the card or bank
step and pay the merchant's invoice themselves. The checkout offers this as
an alternative to card or bank, and card or bank stays the default. There is
no treasury step in this path. The API checks the merchant's invoice when the
status page polls, and marks the payment settled once the invoice is paid.
Invoices expire after 15 minutes.

This path reintroduces the wallet requirement that the card and bank path
avoids, so it is an option for crypto-native buyers, not the main flow.

## Milestones

**Today (this submission):** CKB only. The treasury locks CKB on the merchant's
node over a pre-funded CKB channel and releases it on delivery confirmation.
The merchant node and treasury node run locally, and the merchant is fixed for
the demo.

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
- Escrow refunds are not automated. A `REFUND_DUE` payment means the CKB is
  back with the treasury, but someone must refund the buyer in Paystack or
  Stripe.
- The escrow flow needs a live check on a real node: the hold invoice sets
  `hash_algorithm` to `sha256`, and the node's TLC expiry must be longer than
  `ESCROW_HOLD_SECONDS`. Both are covered by unit tests against fake nodes
  only, not yet against `fnn`. See "Verifying the escrow on your nodes".
- The platform holds each payment's preimage in the JSON payment store, so
  that file must be protected like a secret.
- Payment data is stored in a JSON file, so it is single-process only.
- The status page stops polling after about 2 minutes. A CKB-direct buyer
  who pays after that needs to refresh the page.
- The CKB-direct path has not been tested end to end against live nodes.

## Market research and product-market fit

**Interviews.** We interviewed people who trade and use crypto.
[Team to add: how many people, and who they were.] The finding was consistent:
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

   Open the printed localhost URL, pick a currency and pay. The status
   screen moves from `PENDING_FIAT` to `IN_ESCROW`, where it shows your
   delivery code and an "I got it" button. Tap it (or open the merchant link
   and enter the code) and the status moves to `SETTLED`.

### Verifying the escrow on your nodes

Run this once against your real `fnn` nodes before relying on the flow.

1. Make a payment and stop at `IN_ESCROW`.
2. On the merchant node, `get_invoice` with the payment's `invoicePaymentHash`
   should read `Received`. The CKB is locked.
3. Confirm delivery, then run `get_invoice` again. It should read `Paid`.
4. For the refund path, set `ESCROW_HOLD_SECONDS=120`, pay, and wait. The
   payment should become `REFUND_DUE` and the invoice `Cancelled`, with the
   CKB back in the treasury channel (`list_channels`).

If step 3 fails with `HashMismatch`, your `fnn` version derives the payment
hash differently from SHA-256 and `hash_algorithm` needs changing.