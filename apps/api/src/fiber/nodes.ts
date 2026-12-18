import { FiberClient } from "./client.js";

/**
 * Two fnn nodes for the demo, pre-connected with a funded channel between them:
 *
 *  - merchantNode: run by (or on behalf of) the merchant. Issues invoices.
 *  - treasuryNode: run by the platform. Holds CKB liquidity and pays
 *    the merchant's invoice the moment the buyer's local-currency payment clears.
 *
 * The buyer never runs a node or holds a channel — that's the whole point.
 */
export const merchantNode = new FiberClient(
  process.env.MERCHANT_FNN_RPC_URL ?? "http://127.0.0.1:8227",
);

export const treasuryNode = new FiberClient(
  process.env.TREASURY_FNN_RPC_URL ?? "http://127.0.0.1:8327",
);

/**
 * Optional UDT type script. Leave UDT_TYPE_SCRIPT_JSON unset to invoice and pay in
 * native CKB (amounts in shannons: 1 CKB = 100_000_000 shannons).
 */
export const UDT_TYPE_SCRIPT = process.env.UDT_TYPE_SCRIPT_JSON
  ? JSON.parse(process.env.UDT_TYPE_SCRIPT_JSON)
  : undefined;

export const FIBER_CURRENCY =
  (process.env.FIBER_CURRENCY as "Fibb" | "Fibt" | "Fibd") ?? "Fibt";
