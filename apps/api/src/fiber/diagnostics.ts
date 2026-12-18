import type { FiberChannel, FiberClient } from "./client.js";

function toBig(value: string | undefined): bigint {
  try {
    return value ? BigInt(value) : 0n;
  } catch {
    return 0n;
  }
}

/**
 * fnn has printed channel states both as `CHANNEL_READY` and `ChannelReady`
 * across versions, so compare with case and punctuation ignored.
 */
function isReady(channel: FiberChannel): boolean {
  return channel.state?.state_name?.replace(/[^a-z]/gi, "").toLowerCase() === "channelready";
}

function assetLabel(channel: FiberChannel): string {
  const udt = channel.funding_udt_type_script;
  if (!udt) return "CKB";
  return `UDT(${(udt.args ?? "").slice(0, 12)})`;
}

/**
 * One-line, human-readable snapshot of a Fiber node: its public key and how much
 * liquidity each channel can actually send or receive, grouped by asset.
 *
 * Meant to be appended to settlement errors so an operator can see *why* a
 * payment could not be routed without shelling into the node. Balances are in
 * base units (shannons for CKB, token base units for UDTs).
 *
 * Never throws: if the node is unreachable the snapshot says so instead, so a
 * diagnostics failure can never replace the original settlement error.
 */
export async function describeNode(node: FiberClient): Promise<string> {
  const [infoResult, channelsResult] = await Promise.allSettled([
    node.nodeInfo(),
    node.listChannels(),
  ]);

  const parts: string[] = [];

  if (infoResult.status === "fulfilled") {
    const info = infoResult.value;
    const pubkey = info.node_id ?? info.pubkey ?? info.public_key ?? "unknown";
    parts.push(`pubkey=${pubkey}`);
    if (info.version) parts.push(`version=${info.version}`);
    if (info.peers_count) parts.push(`peers=${toBig(info.peers_count)}`);
  } else {
    parts.push(`node_info unavailable (${reason(infoResult.reason)})`);
  }

  if (channelsResult.status === "fulfilled") {
    const channels = channelsResult.value.channels ?? [];
    const ready = channels.filter(isReady);
    parts.push(`channels=${ready.length} ready / ${channels.length} total`);

    const outbound = new Map<string, bigint>();
    for (const c of ready) {
      const asset = assetLabel(c);
      outbound.set(asset, (outbound.get(asset) ?? 0n) + toBig(c.local_balance));
    }
    parts.push(
      outbound.size
        ? `outbound=${[...outbound].map(([asset, amt]) => `${asset}:${amt}`).join(",")}`
        : "outbound=none",
    );

    for (const c of channels) {
      const peer = c.pubkey ?? c.peer_id ?? "unknown";
      parts.push(
        `[${c.channel_id.slice(0, 10)}… peer=${peer} state=${c.state?.state_name ?? "unknown"} ` +
          `asset=${assetLabel(c)} local=${toBig(c.local_balance)} remote=${toBig(c.remote_balance)}]`,
      );
    }
  } else {
    parts.push(`list_channels unavailable (${reason(channelsResult.reason)})`);
  }

  return parts.join(" ");
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
