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
test("private prompt is time-limited, account-bound and cannot save signatures", async (t) => {
  const { start, previewAllowed } = require("./walletAuth");
  const prev = { ...process.env };
  t.after(() => {
    process.env = prev;
  });
  const id = "123456789012345678",
    origin = "https://verify.alwaystirednfts.com",
    end = Date.now() + 300000;
  Object.assign(process.env, {
    PORT: "0",
    VERIFY_ORIGIN: origin,
    HOLDER_VERIFY_MODE: "paused",
    HOLDER_ROLES_LIVE: "false",
    HOLDER_TEST_USER: id,
    HOLDER_TEST_UNTIL: new Date(end).toISOString(),
  });
  assert(!previewAllowed(id, end));
  const { issue, server } = start(
    () => assert.fail(),
    () => assert.fail(),
  );
  t.after(() => server.close());
  assert.equal(issue("987654321098765432"), null);
  const url = issue(id);
  assert(url.startsWith(origin + "/preview#"));
  const key = url.split("#")[1];
  const post = (data) =>
    new Promise((resolve, reject) => {
      const req = require("node:http").request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          path: "/auth",
          method: "POST",
          headers: {
            Host: new URL(origin).host,
            origin,
            "Content-Type": "application/json",
          },
        },
        (res) => {
          let raw = "";
          res.on("data", (d) => (raw += d));
          res.on("end", () =>
            resolve({ status: res.statusCode, ...JSON.parse(raw) }),
          );
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(data));
    });
  assert.equal((await post({ key: "check" })).status, 403);
  assert.equal((await post({ key: "wrong" })).status, 400);
  assert.equal((await post({ key })).preview, true);
  const w = Wallet.createRandom(),
    address = w.address;
  const { message } = await post({ key, address });
  assert(message.includes(id) && message.startsWith(new URL(origin).host));
  assert.equal(
    (await post({ key, address, sig: await w.signMessage(message) })).status,
    403,
  );
});

test("signed pilot restricts user, wallet and replay", async (t) => {
  const { start, previewAllowed } = require("./walletAuth");
  const prev = { ...process.env };
  t.after(() => {
    process.env = prev;
  });
  const id = "123456789012345678",
    origin = "https://verify.alwaystirednfts.com",
    end = Date.now() + 300000;
  Object.assign(process.env, {
    PORT: "0",
    HOLDER_TEST_SIGN: "true",
    VERIFY_ORIGIN: origin,
    HOLDER_VERIFY_MODE: "paused",
    HOLDER_ROLES_LIVE: "false",
    HOLDER_TEST_USER: id,
    HOLDER_TEST_UNTIL: new Date(end).toISOString(),
  });
  assert(!previewAllowed(id, end));
  let calls = 0,
    linked = false;
  const { issue, server } = start(
    async (sql, args) => {
      assert.equal(args[0], id);
      return linked ? [{}] : [];
    },
    async (...args) => {
      assert.deepEqual(args, [id, null, true]);
      calls++;
    },
  );
  t.after(() => server.close());
  assert.equal(issue("987654321098765432"), null);
  const url = issue(id);
  assert(url.startsWith(origin + "/pilot#"));
  const key = url.split("#")[1];
  const post = (data) =>
    new Promise((resolve, reject) => {
      const req = require("node:http").request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          path: "/auth",
          method: "POST",
          headers: {
            Host: new URL(origin).host,
            origin,
            "Content-Type": "application/json",
          },
        },
        (res) => {
          let raw = "";
          res.on("data", (d) => (raw += d));
          res.on("end", () =>
            resolve({ status: res.statusCode, ...JSON.parse(raw) }),
          );
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(data));
    });
  assert.equal((await post({ key: "check" })).status, 403);
  assert.equal((await post({ key: "wrong" })).status, 400);
  assert.equal((await post({ key })).preview, false);
  const w = Wallet.createRandom(),
    address = w.address;
  const { message } = await post({ key, address });
  assert(message.includes(id) && message.startsWith(new URL(origin).host));
  const proof = { key, address, sig: await w.signMessage(message) };
  assert.equal((await post(proof)).status, 403);
  assert.equal(calls, 0);
  linked = true;
  proof.key = issue(id).split("#")[1];
  proof.sig = await w.signMessage(
    (await post({ key: proof.key, address })).message,
  );
  assert.equal((await post(proof)).status, 200);
  assert.equal((await post(proof)).status, 400);
  assert.equal(calls, 1);
});
