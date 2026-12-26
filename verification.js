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
async function compareSignedRoles(client,guildId,nft,query){
 const guild=await client.guilds.fetch(guildId)
 const defs=await guild.roles.fetch()
 const managed=[...roles,...ui.all]
 const name=id=>defs.get(id)?.name||id
 const candidates=await query('SELECT discord_id FROM at_signed_wallets GROUP BY discord_id ORDER BY max(verified_at) DESC LIMIT 25')
 const people=[]
 for(const {discord_id} of candidates){
  const m=await guild.members.fetch({user:discord_id,force:true}).catch(()=>null)
  if(!m)continue
  const match=[m.displayName,m.user.username,m.user.globalName].some(n=>/guyledouce|hellscreeper|nelson evans/i.test(String(n).replace(/[^a-z ]/gi,'').replace(/guy le douce/i,'guyledouce')))
  if(match||m.id===guild.ownerId||candidates.length===1)people.push({m,match})
 }
 console.log('AT check scope',candidates.length,people.length)
 for(const {m,match} of people){
  if(!match&&people.some(x=>x.match))continue
  const wallets=await query('SELECT address FROM at_signed_wallets WHERE discord_id=$1',[m.id])
  const blockTag=await nft.runner.getBlockNumber()
  const actual=managed.filter(id=>m.roles.cache.has(id))
  const label=match?'matched handle':m.id===guild.ownerId?'guild owner':'sole signer'
  console.log('AT check member',label,m.user.username,'wallets',wallets.length,'roles',JSON.stringify(actual.map(name)))
  const counts=ui.all.map(()=>0)
  const [cached]=await query("SELECT results FROM at_trait_cache WHERE version LIKE 'v1:' || $1 || ':%' LIMIT 1",[nft.target])
  let sum=0n
  const matches=new Set()
  for(const {address} of wallets){
   const total=await nft.balanceOf(address,{blockTag})
   sum+=total
   console.log('AT check balance',String(total),'block',blockTag)
   const tokens=new Set()
   async function read(method,params){
    const url=new URL('https://eth-mainnet.g.alchemy.com/nft/v3/'+process.env.HOLDER_NFT_KEY+'/'+method)
    for(const [k,v] of Object.entries(params))url.searchParams.set(k,v)
    const response=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error'})
    if(!response.ok)throw Error('NFT HTTP '+response.status)
    const data=await response.json()
    for(const item of data.ownedNfts)tokens.add(BigInt(item.tokenId).toString())
    return data
   }
   try{
    for(const role of await ui.lookup(nft,address,total,blockTag,read))matches.add(role)
   }catch(e){
    console.log('AT check lookup retry',e.code||e.name,tokens.size)
    if(BigInt(tokens.size)!==total)throw e
    const {Contract}=require('ethers')
    const mc=new Contract('0xcA11bde05977b3631167028862bE2a173976CA11',['function aggregate3(tuple(address target,bool allowFailure,bytes callData)[] calls) view returns (tuple(bool success,bytes returnData)[])'],nft.runner)
    const ids=[...tokens]
    for(let j=0;j<ids.length;j+=80){
     const calls=ids.slice(j,j+80).map(t=>[nft.target,false,nft.interface.encodeFunctionData('ownerOf',[t])])
     const values=await mc.aggregate3(calls,{blockTag})
     if(values.length!==calls.length||values.some(x=>!x.success||nft.interface.decodeFunctionResult('ownerOf',x.returnData)[0].toLowerCase()!==address.toLowerCase()))throw Error('Owner mismatch')
    }
    for(const id of tokens)for(const r of cached.results[id])matches.add(r)
   }
   for(const token of tokens)for(const r of cached.results[token])counts[ui.all.indexOf(r)]++
  }
  const expected=[tier(sum),...matches].filter(Boolean)
  console.log('AT check result',JSON.stringify({sum:String(sum),tier:name(tier(sum)),counts,traits:ui.all.map(name),cacheAgrees:ui.all.every((r,i)=>matches.has(r)===(counts[i]>0)),missing:expected.filter(r=>!actual.includes(r)).map(name),extra:actual.filter(r=>!expected.includes(r)).map(name),unmanageable:managed.filter(r=>!defs.get(r)?.editable).map(name)}))
 }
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
  async function sync(id, lookupAddress = null) {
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
      ui.inspect(nft).then(()=>compareSignedRoles(client,guildId,nft,query)).catch(e=>console.warn("AT check failure",e.code||e.name));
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
