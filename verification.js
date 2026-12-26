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
const thresholds = [1, 3, 6, 11, 20, 40, 100, 200, 300, 400, 500, 600];
const tiers = (n) => roles.filter((_, i) => n >= thresholds[i]);
const tier = (n) => tiers(n).at(-1);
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
  const earned = tiers(n);
  for (const role of earned)
    if (!member.roles.cache.has(role)) await member.roles.add(role);
  for (const role of roles)
    if (!earned.includes(role) && member.roles.cache.has(role))
      await member.roles.remove(role);
}
function roleReceipt(count,before,after) {
  const tracked=[...roles,...ui.all];
  const added=tracked.filter(r=>after.has(r)&&!before.has(r));
  const removed=tracked.filter(r=>before.has(r)&&!after.has(r));
  const kept=tracked.filter(r=>before.has(r)&&after.has(r));
  const lines=["**Always Tired • Wallet connected**",
    String(count)+" NFTs across linked wallets • "+(added.length||removed.length?"Roles updated":"Roles unchanged")];
  for(const [label,list] of [["Added",added],["Removed",removed],["Unchanged",kept]])
    if(list.length)lines.push("**"+label+"** "+list.map(r=>"<@&"+r+">").join(" "));
  if(lines.length===2)lines.push("No holder or trait roles.");
  return lines.join("\n");
}
function receiptEmbed(content){
  return {
    embeds:[{title:"✅ Discord verification successful",color:0x52be94,
      description:content,footer:{text:"Always Tired • Verified roles across linked wallets"},
      timestamp:new Date().toISOString()}],
    allowedMentions:{parse:[]}
  };
}
function receiptStore(){
  const entries=new Map();
  return {
    issue(i){
      const key=require("node:crypto").randomBytes(24).toString("hex");
      entries.set(key,i);
      setTimeout(()=>entries.delete(key),14*60000).unref();
      return key;
    },
    belongsTo(key,id){
      return entries.get(key)?.user.id===id;
    },
    async deliver(key,id,content){
      const i=entries.get(key);
      if(!i || i.user.id!==id || !content)return "unavailable";
      entries.delete(key);
      const payload=receiptEmbed(content);
      try{
        await i.followUp({...payload,flags:64});
        console.log("Private verification embed sent");
        i.editReply({content:"✅ Verified • See your private receipt below. Use Refresh Roles to check again.",components:[]}).catch(()=>{});
        return "delivered";
      }catch{
        try{
          await i.editReply({...payload,content:"",components:[]});
          console.log("Private verification embed fallback edited");
          return "delivered";
        }catch{
          console.warn("Private verification receipt unavailable");
          return "unavailable";
        }
      }
    }
  };
}
// This is an operator-only attribution, never evidence of signing authority.
async function applyAttribution(raw, guildId, fetchMember, query, sync) {
  const {server,id,username,address,expires}=JSON.parse(raw);
  if(server!==guildId || !/^\d{17,20}$/.test(id) || typeof id!=="string" ||
     !Number.isFinite(expires) || Date.now()>expires || !parseAddress(address))return "invalid or expired";
  const member=await fetchMember(id);
  if(member.id!==id || member.user.bot || member.user.username!==username)return "account mismatch";
  const wallet=address.toLowerCase();
  const rows=await query(
    `WITH added AS (
      INSERT INTO at_staff_wallets(address,discord_id)
      SELECT $2::text,$1::text WHERE NOT EXISTS (SELECT 1 FROM at_signed_wallets WHERE address=$2)
      ON CONFLICT(address) DO NOTHING RETURNING discord_id
    ) INSERT INTO at_signed_users SELECT discord_id FROM added
      ON CONFLICT(discord_id) DO UPDATE SET discord_id=excluded.discord_id RETURNING discord_id`,[id,wallet]);
  const linked=await query("SELECT address,staff FROM at_holder_wallets WHERE discord_id=$1 ORDER BY verified_at DESC, address ASC",[id]);
  const entry=linked.find(x=>x.address===wallet);
  if(!entry)return "conflict or previously disconnected";
  const capture={};
  await sync(id,null,false,capture);
  const status=entry.staff?(rows.length?"approved":"existing approval"):"already signed";
  return JSON.stringify({status,profileWallets:linked.length,roles:capture.summary||"pending"});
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
  const receipts=receiptStore();
  receipts.member=async id=>{
    const guild=await client.guilds.fetch(guildId);
    try{
      const member=await guild.members.fetch({user:id,force:true});
      return member.id===id && !member.user.bot;
    }catch(error){
      if(error.code===10007)return false;
      throw error;
    }
  };
  async function sync(id, lookupAddress = null, pilot = false, capture = null) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [id]);
      const { rows } = lookupAddress
        ? { rows: [{ address: lookupAddress }] }
        : await db.query(
            "SELECT address FROM at_holder_wallets WHERE discord_id=$1",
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
      if ((live || pilot) && !lookupAddress) {
        const guild = await client.guilds.fetch(guildId);
        const member = await guild.members.fetch({ user: id, force: true });
        if (
          pilot &&
          (!auth.previewAllowed(id) ||
            process.env.HOLDER_TEST_SIGN !== "true" ||
            !rows.length ||
            !matches)
        )
          throw Error("Private check unavailable");
        const before=capture && new Set(member.roles.cache.keys());
        await applyTier(member, count, matches);
        {
          const earned = tiers(count);
          const updated = await guild.members.fetch({ user: id, force: true });
          if (
            roles.some(
              (role) => updated.roles.cache.has(role) !== earned.includes(role),
            ) ||
            (matches &&
              [...ui.all].some(
                (role) => updated.roles.cache.has(role) !== matches.has(role),
              ))
          )
            throw Error("Role mismatch");
          if(capture && matches){
            capture.content=roleReceipt(count,before,updated.roles.cache);
            capture.summary={count:String(count),holders:earned.length,traits:matches.size,
              changed:[...roles,...ui.all].some(r=>before.has(r)!==updated.roles.cache.has(r))};
          }
          if (id === process.env.HOLDER_TEST_USER)
            console.log(
              "Holder tiers confirmed",
              String(count),
              earned.length,
              matches?.size,
            );
          if (pilot)
            console.log(
              "Private holder test verified",
              String(count),
              tier(count),
              [...matches].join(","),
            );
        }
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
        (tiers(count)
          .map((role) => "<@&" + role + ">")
          .join(" ") || "No holder tier") +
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
        if (service?.websiteEnabled) return await i.editReply({
          content: "Sign in with Discord and your wallet in either order. Check both accounts and choose **Link wallet & refresh roles** within 14 minutes. Your receipt will appear here, even if your roles stay the same. Don’t share this link. Cancel any wallet warning.",
          components: [{type:1,components:[{type:2,style:5,label:"Open Home Base",url:"https://alwaystirednfts.com/#verify/"+receipts.issue(i)}]}]
        });
        const url = service?.issue?.(id);
        if (!url)
          return await i.editReply(
            "Verification is paused. Cancel any wallet requests.",
          );
        return await i.editReply({
          content: service.preview
            ? "Private MetaMask test. Keep this link private. Cancel at the wallet prompt, even if there is no warning. Do not sign or override an alert."
            : "Open your private link within five minutes. Sign only for Discord ID " +
              id +
              ". Never share this link. No transaction or approval is required.",
          components: [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 5,
                  label: service.preview
                    ? "Test MetaMask prompt"
                    : "Verify Wallet",
                  url,
                },
              ],
            },
          ],
        });
      }
      if (action === "manage") {
        const wallets = await query(
          "SELECT address,staff FROM at_holder_wallets WHERE discord_id=$1 ORDER BY address",
          [id],
        );
        return await i.editReply({
          content: wallets.length
            ? wallets
                .slice(0, 35)
                .map((x) => x.address+(x.staff?" • Staff approved":""))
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
          `WITH removed AS (DELETE FROM at_signed_wallets WHERE discord_id=$1 AND address=$2 RETURNING address),
          revoked AS (UPDATE at_staff_wallets SET revoked_at=now() WHERE discord_id=$1 AND address=$2 AND revoked_at IS NULL RETURNING address)
          SELECT address FROM removed UNION SELECT address FROM revoked`,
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
      if(users.length && action==="holders" && live && service?.websiteEnabled){
        const capture={};
        const report=await sync(id,null,false,capture);
        return await i.editReply(capture.content?receiptEmbed(capture.content):report);
      }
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
      service = auth.start(query, sync, receipts);
      ready = true;
      ui.inspect(nft).catch(() => {});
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
      if(live && process.env.AT_HOLDER_ATTRIBUTION){
        try {
          const guild=await client.guilds.fetch(guildId);
          const result=await applyAttribution(process.env.AT_HOLDER_ATTRIBUTION,guildId,
            id=>guild.members.fetch({user:id,force:true}),query,sync);
          console.log("Staff attribution",result);
        } catch(e){console.warn("Staff attribution failed",e.code||e.name)}
      }
      if (live) sweep();
    } catch {
      console.error("Holder verification database setup failed");
    }
  });
}
module.exports = {
  applyAttribution,
  roleReceipt, receiptStore,
  commands,
  install,
  parseAddress,
  walletForm,
  tier,
  applyTier,
};
