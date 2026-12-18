import { FiberClient } from "./client";

/**
 * Two fnn nodes for the demo, pre-connected with a funded channel between them:
 *
 *  - merchantNode: run by (or on behalf of) the merchant. Issues invoices.
 *  - treasuryNode: run by the platform. Holds UDT/stablecoin liquidity and pays
 *    the merchant's invoice the moment the buyer's local-currency payment clears.
 *
 * The buyer never runs a node or holds a channel — that's the whole point.
 */
export const merchantNode = new FiberClient(
  process.env.MERCHANT_FNN_RPC_URL ?? "http://127.0.0.1:8227"
);

export const treasuryNode = new FiberClient(
  process.env.TREASURY_FNN_RPC_URL ?? "http://127.0.0.1:8228"
);

/** The UDT (stablecoin) type script used for invoices/payments, from env/config. */
export const UDT_TYPE_SCRIPT = process.env.UDT_TYPE_SCRIPT_JSON
  ? JSON.parse(process.env.UDT_TYPE_SCRIPT_JSON)
  : undefined;

export const FIBER_CURRENCY = (process.env.FIBER_CURRENCY as "Fibb" | "Fibt" | "Fibd") ?? "Fibt";
