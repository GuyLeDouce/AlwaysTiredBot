const ui = require("./holderPanel");
const { getAddress, Contract, JsonRpcProvider } = require("ethers");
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
const enabled = !!process.env.HOLDER_RPC_URL;
const commands = enabled
  ? [
      new SlashCommandBuilder()
        .setName("verify")
        .setDescription(
          "Paste your Ethereum address to check Always Tired roles",
        ),
      new SlashCommandBuilder()
        .setName("holders")
        .setDescription("Check linked wallets and refresh your holder role")
        .addStringOption((o) =>
          o.setName("remove").setDescription("Disconnect this linked address"),
        ),
    ]
  : [];
function parseAddress(input) {
  const raw = input.trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(raw) || /^0x0{40}$/.test(raw)) return null;
  try {
    return getAddress(raw).toLowerCase();
  } catch {
    return null;
  }
}
function walletForm() {
  return {
    custom_id: "at:paste",
    title: "Add a wallet",
    components: [
      {
        type: 1,
        components: [
          {
            type: 4,
            style: 1,
            custom_id: "address",
            label: "Public Ethereum address",
            placeholder: "0x…",
            required: true,
            min_length: 42,
            max_length: 44,
          },
        ],
      },
    ],
  };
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

  const query = (sql, args) => pool.query(sql, args).then((r) => r.rows);
  let ready = false;
  async function sync(id) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [id]);
      const { rows } = await db.query(
        "SELECT address FROM at_holder_addresses WHERE discord_id=$1",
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
      : (i.isButton() || i.isModalSubmit()) && i.customId.startsWith("at:")
        ? i.customId.slice(3)
        : null;
    if (
      i.guildId !== guildId ||
      !action ||
      (!["verify", "holders", "manage", "paste"].includes(action) &&
        !action.startsWith("remove:"))
    )
      return;
    try {
      if (action === "verify") return await i.showModal(walletForm());
      await i.deferReply({ ephemeral: true });
      const id = i.user.id;
      if (!ready)
        return await i.editReply(
          "Verification is starting. Try again shortly.",
        );
      if (action === "manage") {
        const wallets = await query(
          "SELECT address FROM at_holder_addresses WHERE discord_id=$1 ORDER BY address",
          [id],
        );
        return await i.editReply({
          content: wallets.length
            ? wallets
                .slice(0, 35)
                .map((x) => x.address)
                .join("\n") +
              "\nDisconnect below or use /holders remove:ADDRESS."
            : "No linked wallets. Choose Add Wallet.",
          components: wallets.slice(0, 5).map(({ address }) => ({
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
      if (action === "paste") {
        const address = parseAddress(i.fields.getTextInputValue("address"));
        if (!address)
          return await i.editReply(
            "Enter a valid public Ethereum address starting with 0x. Check the spelling and capitalization.",
          );
        const saved = await query(
          `WITH linked AS (
          INSERT INTO at_holder_addresses(address,discord_id) VALUES($2,$1)
          ON CONFLICT(address) DO UPDATE SET discord_id=excluded.discord_id WHERE at_holder_addresses.discord_id=excluded.discord_id RETURNING discord_id
        ) INSERT INTO at_role_users SELECT discord_id FROM linked
        ON CONFLICT(discord_id) DO UPDATE SET discord_id=excluded.discord_id RETURNING discord_id`,
          [id, address],
        );
        if (!saved.length)
          return await i.editReply(
            "That address is linked to another account. Contact a moderator if it belongs to you.",
          );
        return await i.editReply("Wallet linked.\n" + (await sync(id)));
      }
      const remove = action.startsWith("remove:")
        ? action.slice(7)
        : i.options?.getString("remove");
      if (remove) {
        const deleted = await query(
          "DELETE FROM at_holder_addresses WHERE discord_id=$1 AND address=$2 RETURNING address",
          [id, remove.trim().toLowerCase()],
        );
        if (!deleted.length)
          return await i.editReply(
            "That wallet is not linked to your account.",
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
        `CREATE TABLE IF NOT EXISTS at_role_users(discord_id text PRIMARY KEY);
        DO $$ BEGIN
          IF to_regclass('at_holder_addresses') IS NULL THEN
            CREATE TABLE at_holder_addresses(address text PRIMARY KEY,discord_id text NOT NULL,linked_at timestamptz DEFAULT now());
            IF to_regclass('at_verified') IS NOT NULL THEN
              INSERT INTO at_holder_addresses SELECT address,discord_id,verified_at FROM at_verified;
            END IF;
          END IF;
        END $$;
        CREATE INDEX IF NOT EXISTS at_holder_addresses_user ON at_holder_addresses(discord_id)`,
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
}
module.exports = {
  commands,
  install,
  parseAddress,
  walletForm,
  tier,
  applyTier,
};
