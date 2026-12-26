const test = require("node:test"),
  assert = require("node:assert/strict");
const { Wallet } = require("ethers");
const { tier, applyTier, challenges } = require("./verification");
test("signer, session binding, expiry and replay", async () => {
  const w = Wallet.createRandom(),
    p = challenges("https://example.org");
  const k = p.issue("123"),
    sig = await w.signMessage(p.message(k, w.address));
  assert.throws(() => p.consume(k, Wallet.createRandom().address, sig));
  assert.throws(() => p.consume(p.issue("456"), w.address, sig));
  assert.equal(p.consume(k, w.address, sig), "123");
  assert.throws(() => p.consume(k, w.address, sig));
  const other = p.issue("123");
  p.issue("123");
  assert.throws(() => p.message(other, w.address));
  const time = Date.now,
    key = p.issue("999");
  try {
    Date.now = () => time() + 300001;
    assert.throws(() => p.message(key, w.address));
  } finally {
    Date.now = time;
  }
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
