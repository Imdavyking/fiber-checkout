const TTL_MS = 60_000;

type Entry<T> = { value: T; expires: number };
const store = new Map<string, Entry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Returns a cached value for `key` if still fresh. Otherwise runs `load` once,
 * even if many callers ask at the same moment, and caches the result.
 * Failures are not cached, so the next call retries.
 */
async function cached<T>(
  key: string,
  load: () => Promise<T>,
  ttlMs = TTL_MS,
): Promise<T> {
  const hit = store.get(key) as Entry<T> | undefined;
  if (hit && hit.expires > Date.now()) return hit.value;

  const pending = inFlight.get(key) as Promise<T> | undefined;
  if (pending) return pending;

  const p = load()
    .then((value) => {
      store.set(key, { value, expires: Date.now() + ttlMs });
      return value;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function fetchJson(
  url: string,
  headers: Record<string, string> = {},
): Promise<any> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok)
    throw new Error(`rate fetch failed: HTTP ${res.status} from ${url}`);
  return res.json();
}

/** CKB price in USD. CKB_USD_OVERRIDE (env) wins if set. */
export function ckbUsd(): Promise<number> {
  if (process.env.CKB_USD_OVERRIDE)
    return Promise.resolve(Number(process.env.CKB_USD_OVERRIDE));
  return cached("rate:ckb-usd", async () => {
    const key = process.env.COINGECKO_API_KEY;
    const data = await fetchJson(
      "https://api.coingecko.com/api/v3/simple/price?ids=nervos-network&vs_currencies=usd",
      key ? { "x-cg-demo-api-key": key } : {},
    );
    const value = data["nervos-network"]?.usd;
    if (typeof value !== "number" || value <= 0)
      throw new Error("no CKB/USD price");
    return value;
  });
}

/** NGN per 1 USD. USD_NGN_OVERRIDE (env) wins if set. */
export function ngnPerUsd(): Promise<number> {
  if (process.env.USD_NGN_OVERRIDE)
    return Promise.resolve(Number(process.env.USD_NGN_OVERRIDE));
  return cached("rate:usd-ngn", async () => {
    const data = await fetchJson("https://open.er-api.com/v6/latest/USD");
    const value = data?.rates?.NGN;
    if (typeof value !== "number" || value <= 0)
      throw new Error("no USD/NGN rate");
    return value;
  });
}

export type Quote = {
  shannons: bigint;
  ckb: number;
  ckbUsd: number;
  usdValue: number;
};

/**
 * Converts the buyer's price (minor units: kobo or cents) into CKB shannons.
 * Quotes are cached per currency and amount. Rounds up so the merchant never
 * receives less than quoted.
 */
export function quoteShannons(
  localCurrency: "NGN" | "USD",
  localAmountMinor: number,
): Promise<Quote> {
  return cached(`quote:${localCurrency}:${localAmountMinor}`, async () => {
    const major = localAmountMinor / 100;
    const usdValue =
      localCurrency === "USD" ? major : major / (await ngnPerUsd());
    const price = await ckbUsd();
    const ckb = usdValue / price;
    return {
      shannons: BigInt(Math.ceil(ckb * 1e8)),
      ckb,
      ckbUsd: price,
      usdValue,
    };
  });
}
