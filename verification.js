const auth = require("./walletAuth");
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
        .setDescription("Sign a free message to verify an Always Tired wallet"),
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
    title: "Look up an Ethereum wallet",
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
  let ready = false,
    service;
  async function sync(id, lookupAddress = null,pilot=false) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [id]);
      const { rows } = lookupAddress
        ? { rows: [{ address: lookupAddress }] }
        : await db.query(
            "SELECT address FROM at_signed_wallets WHERE discord_id=$1",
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
      if(pilot){
        if(live||lookupAddress||count!==191n||rows.length!==1||!matches||!ui.all.every(r=>matches.has(r)))throw Error("pilot holdings")
        const guild=await client.guilds.fetch(guildId)
        const defs=await guild.roles.fetch()
        const bot=await guild.members.fetchMe({force:true})
        const fetchMember=()=>guild.members.fetch({user:id,force:true})
        const target=await fetchMember()
        const held=m=>roles.filter(r=>m.roles.cache.has(r))
        const other=m=>[...m.roles.cache.keys()].filter(r=>!roles.includes(r)).sort().join(',')
        const before=other(target)
        const eligible=tier(count)
        console.log('Pilot preflight',String(count),blockTag,bot.roles.highest.position,held(target).map(r=>defs.get(r).name).join(', '),matches.size)
        if(target.user.username!=='guyledouce'||!roles.concat(ui.all).every(r=>defs.get(r)?.editable)||!target.roles.cache.has(eligible)||!ui.all.every(r=>target.roles.cache.has(r))||held(target).some(r=>roles.indexOf(r)>roles.indexOf(eligible)))throw Error("pilot guard")
        const audit=async label=>{
          const now=await fetchMember()
          const ok=held(now).length===1&&held(now)[0]===eligible&&before===other(now)
          console.log('Pilot readback',label,ok,held(now).map(r=>defs.get(r).name).join(', '),'traits',ui.all.filter(r=>now.roles.cache.has(r)).length,'other unchanged',before===other(now))
          return ok
        }
        await applyTier(target,count,matches)
        if(await audit("immediate")){
          let writes=0
          const again=await fetchMember()
          await applyTier({roles:{cache:again.roles.cache,add:()=>writes++,remove:()=>writes++}},count,matches)
          console.log("Pilot second pass planned writes",writes)
        }
        for(const seconds of [30,90])setTimeout(()=>audit(seconds).catch(e=>console.warn('Pilot read failed',e.code)),seconds*1000).unref()
      }
      if (live && !lookupAddress) {
        const guild = await client.guilds.fetch(guildId);
        const member = await guild.members.fetch({ user: id, force: true });
        await applyTier(member, count, matches);
        if (!rows.length)
          await db.query("DELETE FROM at_signed_users WHERE discord_id=$1", [
            id,
          ]);
      }
      await db.query("COMMIT");
      return (
        (lookupAddress
          ? "Lookup only • No wallet linked.\n"
          : live
            ? ""
            : "Preview only • ") +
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
      (!["verify", "holders", "manage", "paste", "lookup"].includes(action) &&
        !action.startsWith("remove:"))
    )
      return;
    try {
      if (action === "lookup") return await i.showModal(walletForm());
      await i.deferReply({ ephemeral: true });
      const id = i.user.id;
      if (!ready)
        return await i.editReply(
          "Verification is starting. Try again shortly.",
        );
      if (action === "verify") {
        if (!service)
          return await i.editReply(
            "Verification unavailable. Please try again later.",
          );
        return await i.editReply({
          content:
            "Open your private link within five minutes. Sign only for Discord ID " +
            id +
            ". Never share this link. No transaction or approval is required.",
          components: [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 5,
                  label: "Verify Wallet",
                  url: service.issue(id),
                },
              ],
            },
          ],
        });
      }
      if (action === "manage") {
        const wallets = await query(
          "SELECT address FROM at_signed_wallets WHERE discord_id=$1 ORDER BY address",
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
        return await i.editReply(await sync(id, address));
      }
      const remove = action.startsWith("remove:")
        ? action.slice(7)
        : i.options?.getString("remove");
      if (remove) {
        const deleted = await query(
          "DELETE FROM at_signed_wallets WHERE discord_id=$1 AND address=$2 RETURNING address",
          [id, remove.trim().toLowerCase()],
        );
        if (!deleted.length)
          return await i.editReply(
            "That wallet is not linked to your account.",
          );
      }
      const users = await query(
        "SELECT 1 FROM at_signed_users WHERE discord_id=$1",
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
      await query(auth.schema);
      if (process.env.VERIFY_ORIGIN) service = auth.start(query, sync);
      ready = true;
      ui.inspect(nft).then(async()=>{
        if(live)return
        const guild=await client.guilds.fetch(guildId)
        const users=await query("SELECT DISTINCT discord_id FROM at_signed_wallets")
        for(const {discord_id} of users){
          const m=await guild.members.fetch({user:discord_id,force:true}).catch(()=>null)
          if(m?.user.username==="guyledouce")return sync(discord_id,null,true)
        }
        console.warn("Pilot user not found")
      }).catch(e=>console.warn("Pilot stopped",e.code|| (e.message.startsWith("pilot")?e.message:e.name)))
      ui.publish(client, guildId, live, query, roles).catch((e) =>
        console.warn("Holder panel failed", e.code || e.name),
      );
      async function sweep() {
        try {
          for (const { discord_id } of await query(
            "SELECT discord_id FROM at_signed_users",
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
