const test = require("node:test"),
  assert = require("node:assert/strict");
const { tier, applyTier, parseAddress, walletForm } = require("./verification");
test("address modal accepts only a public Ethereum address", () => {
  const address = "0x3CCBd9C381742c04D81332b5db461951672F6A99";
  assert.equal(parseAddress(" " + address + " "), address.toLowerCase());
  for (const bad of [
    "",
    "0x123",
    "0x" + "0".repeat(40),
    "0x" + "f".repeat(64),
    address.replace("CC", "cc"),
  ])
    assert.equal(parseAddress(bad), null);
  const modal = walletForm();
  assert.equal(modal.custom_id, "at:paste");
  assert.equal(modal.components.length, 1);
  assert.equal(modal.components[0].components[0].max_length, 44);
});
test("12 tiers and upper limits", () => {
  assert.equal(tier(0n), undefined);
  const starts = [1, 3, 6, 11, 20, 40, 100, 200, 300, 400, 500, 600];
  assert.equal(new Set(starts.map(tier)).size, 12);
  starts.forEach((n, i) =>
    assert.equal(tier(BigInt(n)), tier((starts[i + 1] || 10001) - 1)),
  );
});
test("change tier and remove on sale, preserve other roles", async () => {
  const cache = new Set(["team", tier(200)]);
  const member = {
    roles: { cache, add: (r) => cache.add(r), remove: (r) => cache.delete(r) },
  };
  await applyTier(member, 2n);
  assert.deepEqual([...cache], ["team", tier(2)]);
  await applyTier(member, 0n);
  assert.deepEqual([...cache], ["team"]);
});
test("stacked tiers collapse to one while traits and unrelated roles stay intact", async () => {
  const { all } = require("./holderPanel");
  const lower = [1, 3, 6, 11, 20, 40].map(tier);
  const keep = new Set(["team", ...all, tier(191)]);
  const cache = new Set([...keep, ...lower]);
  const removed = [];
  const member = {
    roles: {
      cache,
      add: () => assert.fail("unexpected add"),
      remove: (id) => {
        removed.push(id);
        cache.delete(id);
      },
    },
  };
  for (let pass = 0; pass < 2; pass++) {
    await applyTier(member, 191n, new Set(all));
    assert.deepEqual(removed, lower);
    assert.deepEqual(cache, keep);
  }
});
