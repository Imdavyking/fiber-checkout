/**
 * Minimal JSON-RPC 2.0 client for a Fiber Network Node (fnn).
 *
 * fnn exposes a plain HTTP JSON-RPC interface — no SDK is required.
 * This wraps the handful of methods a merchant checkout needs:
 *   - new_invoice   : merchant node creates an invoice for the buyer to pay
 *   - get_invoice   : poll/check invoice status (Open/Received/Paid/Cancelled/Expired)
 *   - send_payment  : platform/treasury node pays an invoice
 *   - get_payment   : poll/check payment status (Created/Inflight/Success/Failed)
 *
 * All amounts are hex-encoded u128 strings, as fnn's RPC expects.
 */

type FiberCurrency = "Fibb" | "Fibt" | "Fibd"; // mainnet / testnet / devnet

interface RpcResponse<T> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

export class FiberRpcError extends Error {
  constructor(public code: number, message: string, public data?: unknown) {
    super(message);
    this.name = "FiberRpcError";
  }
}

/** Subset of fnn's `node_info` response. Field names differ slightly between fnn versions. */
export interface FiberNodeInfo {
  node_id?: string;
  pubkey?: string;
  public_key?: string;
  node_name?: string | null;
  version?: string;
  addresses?: string[];
  channel_count?: string;
  pending_channel_count?: string;
  peers_count?: string;
}

/** Subset of an entry in fnn's `list_channels` response. Balances are hex-encoded u128 strings. */
export interface FiberChannel {
  channel_id: string;
  pubkey?: string;
  peer_id?: string;
  state?: { state_name?: string };
  funding_udt_type_script?: { args?: string } | null;
  local_balance?: string;
  remote_balance?: string;
  offered_tlc_balance?: string;
  received_tlc_balance?: string;
  enabled?: boolean;
}

export class FiberClient {
  private nextId = 1;

  constructor(private readonly rpcUrl: string) {}

  private async call<T>(method: string, params: unknown[]): Promise<T> {
    const res = await fetch(this.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.nextId++,
        method,
        params,
      }),
    });

    if (!res.ok) {
      throw new FiberRpcError(res.status, `HTTP ${res.status} from fnn RPC`);
    }

    const body = (await res.json()) as RpcResponse<T>;
    if (body.error) {
      throw new FiberRpcError(body.error.code, body.error.message, body.error.data);
    }
    return body.result as T;
  }

  /** Converts an integer amount (base units — shannons, or UDT base units) to the hex string fnn expects. */
  static toHexAmount(amount: bigint | number): string {
    return "0x" + BigInt(amount).toString(16);
  }

  /**
   * Create an invoice on the merchant's node for a checkout.
   * Pass `udtTypeScript` for a stablecoin/UDT amount; omit it to invoice in native CKB (shannons).
   */
  async newInvoice(opts: {
    amountBaseUnits: bigint | number;
    currency: FiberCurrency;
    description?: string;
    expirySeconds?: number;
    udtTypeScript?: Record<string, unknown>;
    /**
     * Hold invoice: pass only the hash of a preimage you keep. The node accepts and
     * HOLDS the incoming payment until settleInvoice(preimage) or cancelInvoice().
     */
    paymentHash?: string;
    hashAlgorithm?: "sha256" | "ckb_hash";
    /** TLC expiry for the final hop, in milliseconds. Left to the node's default when omitted. */
    finalExpiryDeltaMs?: number;
  }): Promise<{
    invoice_address: string;
    invoice: { currency: string; amount: string; data: { payment_hash: string } };
  }> {
    return this.call("new_invoice", [
      {
        amount: FiberClient.toHexAmount(opts.amountBaseUnits),
        currency: opts.currency,
        description: opts.description,
        expiry: opts.expirySeconds != null ? FiberClient.toHexAmount(opts.expirySeconds) : undefined,
        udt_type_script: opts.udtTypeScript,
        payment_hash: opts.paymentHash,
        hash_algorithm: opts.hashAlgorithm,
        final_expiry_delta:
          opts.finalExpiryDeltaMs != null ? FiberClient.toHexAmount(opts.finalExpiryDeltaMs) : undefined,
      },
    ]);
  }

  /** Release a held payment to this node by revealing the preimage. Only the node that issued the hold invoice can call this. */
  async settleInvoice(paymentHash: string, paymentPreimage: string): Promise<void> {
    await this.call("settle_invoice", [{ payment_hash: paymentHash, payment_preimage: paymentPreimage }]);
  }

  /** Reject a held payment so it returns to the sender. Allowed while the invoice is Open, Received or Expired. */
  async cancelInvoice(paymentHash: string): Promise<void> {
    await this.call("cancel_invoice", [{ payment_hash: paymentHash }]);
  }

  /** Look up an invoice's current status by payment hash. */
  async getInvoice(paymentHash: string): Promise<{
    invoice_address: string;
    // "Received" = a payment arrived and is held (hold invoices). Some docs call this "Accepted".
    status: "Open" | "Received" | "Accepted" | "Paid" | "Cancelled" | "Expired";
  }> {
    return this.call("get_invoice", [{ payment_hash: paymentHash }]);
  }

  /** Pay an invoice string from this node (the platform/treasury node calls this). */
  async sendPayment(invoiceAddress: string): Promise<{
    payment_hash: string;
    status: "Created" | "Inflight" | "Success" | "Failed";
  }> {
    return this.call("send_payment", [{ invoice: invoiceAddress }]);
  }

  /** This node's identity (public key) and general state. */
  async nodeInfo(): Promise<FiberNodeInfo> {
    return this.call("node_info", []);
  }

  /** This node's channels, including per-channel local/remote balances. */
  async listChannels(): Promise<{ channels: FiberChannel[] }> {
    return this.call("list_channels", [{}]);
  }

  /** Poll a payment's status by hash. Keep polling while Created/Inflight. */
  async getPayment(paymentHash: string): Promise<{
    payment_hash: string;
    status: "Created" | "Inflight" | "Success" | "Failed";
    failed_error?: string;
  }> {
    return this.call("get_payment", [{ payment_hash: paymentHash }]);
  }

  /** Poll until a payment resolves to Success or Failed, or timeout elapses. */
  async waitForPayment(
    paymentHash: string,
    { intervalMs = 1500, timeoutMs = 60_000 } = {}
  ): Promise<"Success" | "Failed"> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { status } = await this.getPayment(paymentHash);
      if (status === "Success" || status === "Failed") return status;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out waiting for payment ${paymentHash}`);
  }
}
