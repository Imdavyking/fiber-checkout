# Running two fnn nodes locally (testnet)

This sets up the **merchant node** (issues invoices) and the **treasury
node** (holds CKB liquidity and pays those invoices), connected to
each other over a funded Fiber channel. The buyer never runs a node — that's
the whole design.

Commands below are bash (macOS, Linux, or **WSL on Windows** — they will not
work as-is in PowerShell). Run them from the repo root unless noted.

## 0. Get `fnn` and the config template

`config/testnet/config.yml` is **not part of this repo** — it ships with
Fiber itself. Download both the binaries and the source (for the template)
from the [Fiber releases page](https://github.com/nervosnetwork/fiber/releases):

```bash
mkdir -p ~/fiber-release && cd ~/fiber-release
V=v0.11.0-rc2   # or the latest release
curl -LO https://github.com/nervosnetwork/fiber/releases/download/$V/fnn_$V-x86_64-linux-portable.tar.gz
mkdir bin && tar -xzf fnn_$V-x86_64-linux-portable.tar.gz -C bin
curl -L -o src.tar.gz https://github.com/nervosnetwork/fiber/archive/refs/tags/$V.tar.gz
mkdir src && tar -xzf src.tar.gz -C src --strip-components=1
ls bin; ls src/config/testnet
```

Pick the archive for your platform (`aarch64-darwin`, `x86_64-darwin`,
`aarch64-linux`, ...). On WSL use the `x86_64-linux-portable` one. Put `bin`
on your `PATH`, or call `~/fiber-release/bin/fnn` directly. Docker is **not**
required for this path.

## 1. Lay out two node directories

```bash
mkdir -p infra/fnn/merchant-node infra/fnn/treasury-node
cp ~/fiber-release/src/config/testnet/config.yml infra/fnn/merchant-node/config.yml
cp ~/fiber-release/src/config/testnet/config.yml infra/fnn/treasury-node/config.yml
```

The merchant copy already has the right defaults (P2P `8228`, RPC `8227`).
Change only the treasury copy so the ports don't collide:

```bash
cd infra/fnn/treasury-node
# verify the line numbers first with: grep -n listening_addr config.yml
sed -i '4s#/tcp/8228#/tcp/8328#; 92s#127.0.0.1:8227#127.0.0.1:8327#' config.yml
```

| | RPC port | P2P port |
|---|---|---|
| merchant-node | 8227 | 8228 |
| treasury-node | 8327 | 8328 |

(Line numbers are from the v0.11.0-rc2 template; on another release edit the
`fiber.listening_addr` and `rpc.listening_addr` values by hand. The ports
match the `MERCHANT_FNN_RPC_URL` / `TREASURY_FNN_RPC_URL` defaults in
`apps/api/.env.example`.)

## 2. Generate or import a CKB key per node

Each node directory needs a `ckb/key` file: a raw 64-character hex private
key (no `0x` prefix). Generate one with `ckb-cli account new`, or reuse a
testnet account you already have. Without `ckb-cli`, a throwaway testnet key
is just random bytes:

```bash
mkdir -p infra/fnn/merchant-node/ckb infra/fnn/treasury-node/ckb
openssl rand -hex 32 > infra/fnn/merchant-node/ckb/key
openssl rand -hex 32 > infra/fnn/treasury-node/ckb/key
chmod 600 infra/fnn/*/ckb/key
```

Never reuse these on mainnet. Do this separately for `merchant-node` and
`treasury-node` — they must be different keys.

## 3. Start both nodes

```bash
# terminal 1
cd infra/fnn/merchant-node
FIBER_SECRET_KEY_PASSWORD='replace-me' RUST_LOG=info ~/fiber-release/bin/fnn -c config.yml -d .

# terminal 2
cd infra/fnn/treasury-node
FIBER_SECRET_KEY_PASSWORD='replace-me' RUST_LOG=info ~/fiber-release/bin/fnn -c config.yml -d .
```

On WSL, if `fnn` complains about key permissions, copy the node folders into
your Linux home (`~/`) and run them from there instead of `/mnt/c/...`.

If `fnn-cli` returns 503s against `127.0.0.1`, run
`export NO_PROXY=127.0.0.1,localhost` first.

## 4. Fund both nodes (CKB only)

This setup uses native CKB, so no stablecoin/UDT is needed. Get testnet CKB
from the [Nervos Pudge Faucet](https://faucet.nervos.org/) for **both** nodes'
on-chain addresses. Both need CKB: the treasury funds the channel, and the
merchant needs capacity to accept it. Wait for the faucet transactions to
confirm before opening a channel.

Rough sizing: the treasury should hold well over the channel amount in step 6
(channel funding plus on-chain fees), e.g. 1000+ CKB if you open a 500 CKB
channel. The merchant needs roughly 100+ CKB to accept the channel.

## 5. Connect the nodes to each other

```bash
cd merchant-node
~/fiber-release/bin/fnn-cli peer connect_peer \
  --address "/ip4/127.0.0.1/tcp/8328/p2p/<TREASURY_NODE_PEER_ID>"
```

Get `<TREASURY_NODE_PEER_ID>` from `./fnn-cli info` run against the treasury
node (`treasury-node`'s RPC port, 8327).

## 6. Open a funded channel (treasury → merchant)

Run this from the **treasury node**, so the treasury is the side that
initially owns the liquidity it will later pay out from. Amounts are in
shannons (1 CKB = 100,000,000 shannons):

```bash
curl -s http://127.0.0.1:8327 -H 'content-type: application/json' -d '{
  "jsonrpc":"2.0","id":1,"method":"open_channel",
  "params":[{
    "pubkey":"<MERCHANT_NODE_PUBKEY>",
    "funding_amount":"0xBA43B7400",
    "public":true
  }]
}'
```

`0xBA43B7400` is 500 CKB. Do **not** pass `funding_udt_type_script`: leaving it
out funds the channel in native CKB. (With `fnn-cli`, use the equivalent
`channel open_channel --pubkey ... --funding-amount ... --public true`.)

Confirm it reached `CHANNEL_READY`:

```bash
curl -s http://127.0.0.1:8327 -H 'content-type: application/json' -d '{
  "jsonrpc":"2.0","id":2,"method":"list_channels","params":[{}]
}'
```

## 7. Point the API at both nodes

In `apps/api/.env`:

```
MERCHANT_FNN_RPC_URL=http://127.0.0.1:8227
TREASURY_FNN_RPC_URL=http://127.0.0.1:8327
# UDT_TYPE_SCRIPT_JSON is intentionally left unset (CKB-only)
FIBER_CURRENCY=Fibt
```

## Sanity check without the fiat providers

Before wiring Paystack/Stripe at all, you can confirm the Fiber leg works
end to end directly against the nodes:

```bash
# On the merchant node, create an invoice
curl -s http://127.0.0.1:8227 -H 'content-type: application/json' -d '{
  "jsonrpc":"2.0","id":1,"method":"new_invoice",
  "params":[{"amount":"0x5f5e100","currency":"Fibt","description":"test"}]
}'

# Copy the returned invoice_address, then pay it from the treasury node
curl -s http://127.0.0.1:8327 -H 'content-type: application/json' -d '{
  "jsonrpc":"2.0","id":2,"method":"send_payment",
  "params":[{"invoice":"<invoice_address>"}]
}'

# Poll the payment hash returned above until status is Success or Failed
curl -s http://127.0.0.1:8327 -H 'content-type: application/json' -d '{
  "jsonrpc":"2.0","id":3,"method":"get_payment",
  "params":[{"payment_hash":"<payment_hash>"}]
}'
```

If that round-trip succeeds, the API's `FiberClient` (in
`apps/api/src/fiber/client.ts`) is talking to the exact same RPC methods, so
the full checkout flow should work once the fiat providers are configured.