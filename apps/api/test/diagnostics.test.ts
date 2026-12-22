import { test } from "node:test";
import assert from "node:assert/strict";
import type { FiberClient } from "../src/fiber/client.js";
import { describeNode } from "../src/fiber/diagnostics.js";

const PUBKEY = "02aa11bb22cc33dd44ee55ff66778899aabbccddeeff00112233445566778899aa";

function fakeNode(overrides: Partial<Record<"nodeInfo" | "listChannels", () => Promise<unknown>>>) {
  return {
    nodeInfo: async () => ({ node_id: PUBKEY, version: "0.6.1", peers_count: "0x1" }),
    listChannels: async () => ({ channels: [] }),
    ...overrides,
  } as unknown as FiberClient;
}

test("reports pubkey and per-channel balances, grouped by asset", async () => {
  const out = await describeNode(
    fakeNode({
      listChannels: async () => ({
        channels: [
          {
            channel_id: "0xabcdef1234567890",
            pubkey: "03peer",
            state: { state_name: "CHANNEL_READY" },
            funding_udt_type_script: null,
            local_balance: "0x0",
            remote_balance: "0xba43b7400",
          },
        ],
      }),
    }),
  );

  assert.match(out, new RegExp(`pubkey=${PUBKEY}`));
  assert.match(out, /channels=1 ready \/ 1 total/);
  assert.match(out, /outbound=CKB:0/);
  assert.match(out, /local=0 remote=50000000000/);
});

test("counts ChannelReady (no underscores) as ready, as fnn actually prints it", async () => {
  const out = await describeNode(
    fakeNode({
      listChannels: async () => ({
        channels: [
          { channel_id: "0x9223a4c6aa", state: { state_name: "ChannelReady" }, local_balance: "0x232247c1b" },
        ],
      }),
    }),
  );

  assert.match(out, /channels=1 ready \/ 1 total/);
  assert.match(out, /outbound=CKB:9431186459/);
});

test("sums outbound liquidity across ready channels only", async () => {
  const out = await describeNode(
    fakeNode({
      listChannels: async () => ({
        channels: [
          { channel_id: "0x1111111111", state: { state_name: "CHANNEL_READY" }, funding_udt_type_script: { args: "0xdeadbeefcafe00" }, local_balance: "0x64" },
          { channel_id: "0x2222222222", state: { state_name: "ChannelReady" }, funding_udt_type_script: { args: "0xdeadbeefcafe00" }, local_balance: "0x32" },
          { channel_id: "0x3333333333", state: { state_name: "AWAITING_CHANNEL_READY" }, local_balance: "0x9999" },
        ],
      }),
    }),
  );

  assert.match(out, /channels=2 ready \/ 3 total/);
  assert.match(out, /outbound=UDT\(0xdeadbeefca\):150/);
});

test("never throws when the node is unreachable", async () => {
  const out = await describeNode(
    fakeNode({
      nodeInfo: async () => {
        throw new Error("connect ECONNREFUSED");
      },
      listChannels: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    }),
  );

  assert.match(out, /node_info unavailable \(connect ECONNREFUSED\)/);
  assert.match(out, /list_channels unavailable \(connect ECONNREFUSED\)/);
});
