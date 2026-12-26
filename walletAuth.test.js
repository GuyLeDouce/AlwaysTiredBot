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
test("paused verification cannot issue links, serve scripts or receive signatures", async (t) => {
  const { start, enabled } = require("./walletAuth");
  const prev = { ...process.env };
  t.after(() => {
    process.env = prev;
  });
  process.env.PORT = "0";
  process.env.VERIFY_ORIGIN =
    "https://alwaystiredbot-production.up.railway.app";
  process.env.HOLDER_VERIFY_MODE = "enabled";
  assert.equal(enabled(), false);
  process.env.VERIFY_ORIGIN = "https://verify.alwaystirednfts.com";
  assert.equal(enabled(), true);
  process.env.HOLDER_VERIFY_MODE = "paused";
  const { issue, server } = start(
    () => assert.fail(),
    () => assert.fail(),
  );
  t.after(() => server.close());
  assert.equal(issue, undefined);
  const url = "http://127.0.0.1:" + server.address().port;
  assert.match(await (await fetch(url)).text(), /paused/);
  assert.equal((await fetch(url + "/wallet.js")).status, 403);
  assert.equal((await fetch(url + "/auth", { method: "POST" })).status, 403);
  const panel = require("./holderPanel").panel(false);
  assert.equal(panel.components[0].components[0].disabled, true);
  assert.match(panel.embeds[0].description, /verification paused/);
});
