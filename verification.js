const ui = require("./holderPanel");
const { randomBytes } = require("node:crypto");
const { createServer } = require("node:http");
const {
  verifyMessage,
  getAddress,
  Contract,
  JsonRpcProvider,
} = require("ethers");
const { SlashCommandBuilder, Events } = require("discord.js");
const roles = [
  "1013395565280755762",
  "1015765847157002402",
  "974449851855147019",
  "1015766735774826496",
  "1016353953509818529",
  "1016964237047898142",
  "1043632470555377764",
  "1053999679421022269",
  "1059738403232546889",
  "1062468800349474976",
  "1150726781087780905",
  "1150726996205244446",
];
const tier = (n) =>
  roles[
    [1, 3, 6, 11, 20, 40, 100, 200, 300, 400, 500, 600].filter((x) => n >= x)
      .length - 1
  ];
const enabled = !!process.env.VERIFY_ORIGIN;
const commands = enabled
  ? [
      new SlashCommandBuilder()
        .setName("verify")
        .setDescription("Prove wallet ownership for Always Tired holder roles"),
      new SlashCommandBuilder()
        .setName("holders")
        .setDescription("Check verified wallets and refresh your holder role")
        .addStringOption((o) =>
          o
            .setName("remove")
            .setDescription("Disconnect this verified address"),
        ),
    ]
  : [];
function challenges(origin) {
  const pending = new Map();
  function issue(id) {
    for (const [key, v] of pending)
      if (v.id === id || v.until <= Date.now()) pending.delete(key);
    const key = randomBytes(24).toString("hex");
    pending.set(key, { id, until: Date.now() + 300000 });
    return key;
  }
  function message(key, address) {
    const v = pending.get(key);
    if (!v || v.until <= Date.now()) throw Error("Expired");
    return [
      origin + " wants you to verify an Ethereum wallet for Always Tired.",
      getAddress(address),
      "",
      "Link to Discord user " +
        v.id +
        " for holder roles only. Cancel if this is not your Discord ID.",
      "Chain ID: 1",
      "Nonce: " + key,
      "Expires: " + new Date(v.until).toISOString(),
    ].join("\n");
  }
  function consume(key, address, sig) {
    if (verifyMessage(message(key, address), sig) !== getAddress(address))
      throw Error("Invalid signature");
    const { id } = pending.get(key);
    pending.delete(key);
    return id;
  }
  return { issue, message, consume };
}
async function applyTier(member, n, traits = null) {
  if (traits)
    for (const role of ui.all) {
      if (traits.has(role) && !member.roles.cache.has(role))
        await member.roles.add(role);
      else if (!traits.has(role) && member.roles.cache.has(role))
        await member.roles.remove(role);
    }
  const next = tier(n);
  if (next && !member.roles.cache.has(next)) await member.roles.add(next);
  for (const role of roles)
    if (role !== next && member.roles.cache.has(role))
      await member.roles.remove(role);
}
function install(client, pool, guildId, contract) {
  if (!enabled) return;
  const origin = new URL(process.env.VERIFY_ORIGIN).origin;
  if (!origin.startsWith("https://") || !process.env.HOLDER_RPC_URL)
    throw Error("Verification needs HTTPS and an Ethereum RPC");
  const rpc = new JsonRpcProvider(process.env.HOLDER_RPC_URL, 1);
  const nft = new Contract(
    contract,
    [
      "function ownerOf(uint256) view returns(address)",
      "function totalSupply() view returns(uint256)",
      "function balanceOf(address) view returns (uint256)",
    ],
    rpc,
  );
  const live = process.env.HOLDER_ROLES_LIVE === "true";
  const proof = challenges(origin);
  const query = (sql, args) => pool.query(sql, args).then((r) => r.rows);
  let ready = false;
  async function sync(id) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [id]);
      const { rows } = await db.query(
        "SELECT address FROM at_verified WHERE discord_id=$1",
        [id],
      );
      const blockTag = rows.length ? await rpc.getBlockNumber() : 0;
      let count = 0n,
        matches = new Set();
      for (const row of rows) {
        const total = await nft.balanceOf(row.address, { blockTag });
        count += total;
        if (matches)
          try {
            for (const role of await ui.lookup(
              nft,
              row.address,
              total,
              blockTag,
            ))
              matches.add(role);
          } catch {
            matches = null;
          }
      }
      if (live) {
        const guild = await client.guilds.fetch(guildId);
        const member = await guild.members.fetch({ user: id, force: true });
        await applyTier(member, count, matches);
        if (!rows.length)
          await db.query("DELETE FROM at_role_users WHERE discord_id=$1", [id]);
      }
      await db.query("COMMIT");
      return (
        (live ? "" : "Preview only • ") +
        count +
        " Always Tired NFTs • " +
        (tier(count) ? "<@&" + tier(count) + ">" : "No holder tier") +
        "\n" +
        (matches
          ? "Trait roles • " +
            ([...matches].map((r) => "<@&" + r + ">").join(" ") || "None")
          : "Trait data unavailable. Existing trait roles unchanged.")
      );
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    } finally {
      db.release();
    }
  }
  client.on("interactionCreate", async (i) => {
    const action = i.isChatInputCommand()
      ? i.commandName
      : i.isButton() && i.customId.startsWith("at:")
        ? i.customId.slice(3)
        : null;
    if (
      i.guildId !== guildId ||
      !action ||
      (!["verify", "holders", "manage"].includes(action) &&
        !action.startsWith("remove:"))
    )
      return;
    try {
      await i.deferReply({ ephemeral: true });
      const id = i.user.id;
      if (!ready)
        return await i.editReply(
          "Verification is starting. Try again shortly.",
        );
      if (action === "manage") {
        const wallets = await query(
          "SELECT address FROM at_verified WHERE discord_id=$1 ORDER BY address",
          [id],
        );
        return await i.editReply({
          content: wallets.length
            ? wallets
                .slice(0, 35)
                .map((x) => x.address)
                .join("\n") +
              "\nDisconnect below or use /holders remove:ADDRESS."
            : "No verified wallets. Choose Verify Wallet.",
          components: wallets
            .slice(0, 5)
            .map(({ address }) => ({
              type: 1,
              components: [
                {
                  type: 2,
                  style: 4,
                  custom_id: "at:remove:" + address,
                  label: "Disconnect " + address,
                },
              ],
            })),
        });
      }
      if (action === "verify")
        return await i.editReply(
          "Open in your wallet browser within 5 minutes. Keep this link private. Only sign for Discord ID " +
            id +
            ". No transaction or approval.\n[Verify wallet](" +
            origin +
            "/#" +
            proof.issue(id) +
            ")",
        );
      const remove = action.startsWith("remove:")
        ? action.slice(7)
        : i.options?.getString("remove");
      if (remove) {
        const deleted = await query(
          "DELETE FROM at_verified WHERE discord_id=$1 AND address=$2 RETURNING address",
          [id, remove.trim().toLowerCase()],
        );
        if (!deleted.length)
          return await i.editReply(
            "That wallet is not verified on your account.",
          );
      }
      const users = await query(
        "SELECT 1 FROM at_role_users WHERE discord_id=$1",
        [id],
      );
      await i.editReply(
        users.length ? await sync(id) : "Use /verify to connect a wallet.",
      );
    } catch {
      await i
        .editReply("Refresh unavailable. Check /holders again shortly.")
        .catch(() => {});
    }
  });
  client.once(Events.ClientReady, async () => {
    try {
      await query(
        "CREATE TABLE IF NOT EXISTS at_role_users(discord_id text PRIMARY KEY); CREATE TABLE IF NOT EXISTS at_verified(address text PRIMARY KEY,discord_id text NOT NULL,verified_at timestamptz DEFAULT now()); CREATE INDEX IF NOT EXISTS at_by_user ON at_verified(discord_id)",
      );
      ready = true;
      ui.inspect(nft).catch(() => {});
      ui.publish(client, guildId, live, query, roles).catch((e) =>
        console.warn("Holder panel failed", e.code || e.name),
      );
      async function sweep() {
        try {
          for (const { discord_id } of await query(
            "SELECT discord_id FROM at_role_users",
          )) {
            await sync(discord_id).catch(() =>
              console.warn("Holder refresh failed", discord_id),
            );
          }
        } catch {
          console.warn("Holder sweep unavailable");
        } finally {
          setTimeout(sweep, 3600000).unref();
        }
      }
      if (live) sweep();
    } catch {
      console.error("Holder verification database setup failed");
    }
  });
  const page = require("node:fs").readFileSync(__dirname + "/verify.html");
  createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    );
    function send(code, body) {
      res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(body);
    }
    if (req.method === "GET" && req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(page);
    }
    if (
      !ready ||
      req.method !== "POST" ||
      req.headers.origin !== origin ||
      req.url !== "/proof"
    )
      return send(403, "Unavailable");
    try {
      let body = "";
      for await (const part of req) {
        body += part;
        if (body.length > 2048) return send(413, "Too large");
      }
      const { key, address, sig } = JSON.parse(body);
      if (!sig) return send(200, proof.message(key, address));
      const id = proof.consume(key, address, sig);
      const saved = await query(
        `WITH linked AS (
    INSERT INTO at_verified(address,discord_id) VALUES($2,$1)
    ON CONFLICT(address) DO UPDATE SET verified_at=now() WHERE at_verified.discord_id=excluded.discord_id RETURNING discord_id
   ) INSERT INTO at_role_users SELECT discord_id FROM linked
   ON CONFLICT(discord_id) DO UPDATE SET discord_id=excluded.discord_id RETURNING discord_id`,
        [id, getAddress(address).toLowerCase()],
      );
      if (!saved.length)
        return send(
          409,
          "Already linked elsewhere. Disconnect with /holders on the original account.",
        );
      try {
        await sync(id);
        send(
          200,
          "Verified. " +
            (live ? "Role check complete." : "Preview mode. Roles unchanged.") +
            " Return to Discord and use /holders.",
        );
      } catch {
        send(200, "Wallet verified. Retry the role check with /holders.");
      }
    } catch {
      send(400, "Verification failed. Start again with /verify.");
    }
  }).listen(process.env.PORT || 3000);
}
module.exports = { commands, install, challenges, tier, applyTier };
