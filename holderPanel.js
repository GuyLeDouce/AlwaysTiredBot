const channelId = "948591828784005190";
const rules = [
  ["1057581539933831199", "1/1"],
  ["1018447056257417218", "skin", "fire"],
  ["1004829062558130288", "skin", "rainbow"],
  ["1102228170796695552", "skin", "electro"],
  ["1245834621736980572", "hat", "pomade"],
  ["1274706144920862762", "hands", "coffee", "jedicoffee"],
  ["1274706144920862762", "hat", "coffeehat", "coffee"],
  ["1236023424971837532", "hands", "bat"],
  ["1102229603352850482", "clothes", "poker"],
];
const all = [...new Set(rules.map((r) => r[0]))];
const normalize = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9/]/g, "");
function traits(attrs) {
  if (!Array.isArray(attrs) || !attrs.length) throw Error("Missing metadata");
  const found = new Set(),
    keys = new Set();
  for (const a of attrs) {
    const k = normalize(a.trait_type),
      v = normalize(a.value);
    if (!k || !v) throw Error("Incomplete attribute");
    keys.add(k);
    if (
      (["1/1", "oneofone", "1of1"].includes(k) &&
        !["none", "false", "no", "0"].includes(v)) ||
      ["1/1", "oneofone", "1of1"].includes(v)
    )
      found.add(all[0]);
    for (const [id, type, ...values] of rules)
      if (k === type && values.some((x) => v === x || v === x + k))
        found.add(id);
  }
  if (
    !found.has(all[0]) &&
    !["skin", "hands", "hat", "clothes"].every((k) => keys.has(k))
  )
    throw Error("Unknown trait schema");
  return found;
}
async function api(method, params) {
  const url = new URL(
    "https://eth-mainnet.g.alchemy.com/nft/v3/" +
      process.env.HOLDER_NFT_KEY +
      "/" +
      method,
  );
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  if (!res.ok) throw Error("NFT HTTP " + res.status);
  return res.json();
}
async function lookup(nft, owner, total, blockTag, read = api) {
  const matches = new Set(),
    ids = new Set(),
    seen = new Set();
  if (!total) return matches;
  let pageKey;
  do {
    const page = await read("getNFTsForOwner", {
      owner,
      "contractAddresses[]": nft.target,
      withMetadata: "true",
      pageSize: 100,
      ...(pageKey ? { pageKey } : {}),
    });
    for (const item of page.ownedNfts) {
      if (item.contract.address.toLowerCase() !== nft.target.toLowerCase())
        throw Error("Contract mismatch");
      const token = BigInt(item.tokenId).toString();
      if (ids.has(token)) throw Error("Duplicate NFT");
      ids.add(token);
      for (const id of traits(item.raw?.metadata?.attributes)) matches.add(id);
    }
    pageKey = page.pageKey;
    if (seen.has(pageKey) || ids.size > total || seen.size > 100)
      throw Error("Invalid pagination");
    seen.add(pageKey);
  } while (pageKey);
  if (BigInt(ids.size) !== total) throw Error("Incomplete inventory");
  const tokens = [...ids];
  for (let i = 0; i < tokens.length; i += 10) {
    const owners = await Promise.all(
      tokens.slice(i, i + 10).map((t) => nft.ownerOf(t, { blockTag })),
    );
    if (owners.some((o) => o.toLowerCase() !== owner.toLowerCase()))
      throw Error("Stale inventory");
  }
  return matches;
}
function panel(live) {
  return {
    embeds: [
      {
        title: "☾  Always Tired  •  Holder verification",
        color: 0xb9a6ff,
        description:
          (live
            ? ""
            : "**Preview • MEE6 still handles roles.**\nTesting here won’t change your roles.\n\n") +
          "**Verify Wallet**\nSign a free message for each wallet you own. Check your Discord ID before signing.\n\n**Refresh Roles**\nCheck your combined NFT count, holder tier and trait roles.\n\n**Manage Wallets**\nView or disconnect your wallets privately.\n\nNever share your seed phrase or approve a transaction.",
      },
    ],
    components: [
      {
        type: 1,
        components: ["Verify Wallet", "Refresh Roles", "Manage Wallets"].map(
          (label, i) => ({
            type: 2,
            label,
            style: [3, 1, 2][i],
            custom_id: ["at:verify", "at:holders", "at:manage"][i],
          }),
        ),
      },
    ],
    allowedMentions: { parse: [] },
  };
}
async function publish(client, guildId, live, query, roles) {
  const c = await client.channels.fetch(channelId);
  if (c.guildId !== guildId) throw Error("Wrong server");
  const serverRoles = await c.guild.roles.fetch();
  const missing = [...roles, ...all].filter((id) => !serverRoles.has(id));
  console.log(
    "Holder role audit missing:",
    missing.join(",") || "none",
    "unmanageable:",
    [...roles, ...all].filter((id) => !serverRoles.get(id)?.editable).length,
  );
  await query(
    "CREATE TABLE IF NOT EXISTS at_panels(channel text PRIMARY KEY,message text NOT NULL)",
  );
  const [saved] = await query(
    "SELECT message FROM at_panels WHERE channel=$1",
    [channelId],
  );
  const old = saved
    ? await c.messages.fetch(saved.message).catch((e) => {
        if (e.code !== 10008) throw e;
      })
    : null;
  const msg = old ? await old.edit(panel(live)) : await c.send(panel(live));
  await query(
    "INSERT INTO at_panels VALUES ($1,$2) ON CONFLICT(channel) DO UPDATE SET message=excluded.message",
    [channelId, msg.id],
  );
  console.log("Holder panel ready", msg.url);
}
async function inspect(nft) {
  try {
    console.log("Holder RPC supply", String(await nft.totalSupply()));
  } catch (e) {
    console.warn("Holder RPC failed", e.code);
  }
  try {
    const data = await api("getNFTsForContract", {
      contractAddress: nft.target,
      withMetadata: "true",
      limit: 100,
    });
    const attrs = data.nfts.map((x) => x.raw?.metadata?.attributes);
    console.log(
      "Holder trait sample",
      JSON.stringify(attrs[0])?.slice(0, 650),
      "valid",
      attrs.filter((a) => {
        try {
          traits(a);
          return true;
        } catch {
          return false;
        }
      }).length,
    );
  } catch (e) {
    console.warn(
      "Holder metadata unavailable",
      e.message.startsWith("NFT HTTP") ? e.message : "response error",
    );
  }
}
module.exports = { publish, all, traits, lookup, panel, inspect };
