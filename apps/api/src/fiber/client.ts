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
      },
    ]);
  }

  /** Look up an invoice's current status by payment hash. */
  async getInvoice(paymentHash: string): Promise<{
    invoice_address: string;
    status: "Open" | "Received" | "Paid" | "Cancelled" | "Expired";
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
