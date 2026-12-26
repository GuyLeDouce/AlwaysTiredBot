const test = require("node:test");
const assert = require("node:assert/strict");
const { Wallet } = require("ethers");
const { sessions } = require("./walletAuth");
test("Ethereum login binds address, site, nonce and Discord ID, consumes once", async () => {
  let now = Date.now();
  const auth = sessions("https://test.invalid", () => now),
    owner = Wallet.createRandom();
  const issue = (id) => auth.issue(id).split("#")[1];
  const key = issue("123"),
    msg = auth.message(key, owner.address);
  assert.match(msg, /^test.invalid wants you to sign in/);
  assert.match(msg, /Discord ID 123/);
  assert(!msg.includes(key));
  const sig = await owner.signMessage(msg);
  assert.throws(() => auth.consume(issue("234"), owner.address, sig));
  assert.throws(() => auth.consume(key, Wallet.createRandom().address, sig));
  assert.equal(auth.consume(key, owner.address, sig), "123");
  assert.throws(() => auth.consume(key, owner.address, sig));
  const old = issue("123"),
    fresh = issue("123");
  assert.throws(() => auth.get(old));
  now += 300001;
  assert.throws(() => auth.get(fresh));
});
