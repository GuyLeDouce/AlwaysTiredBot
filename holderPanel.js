const channelId = "948591828784005190";
const rules = [
  ["1057581539933831199", "1/1"],
  ["1018447056257417218", "skin", "fire"],
  ["1004829062558130288", "skin", "rainbow"],
  ["1102228170796695552", "skin", "electro"],
  ["1245834621736980572", "hat", "pomade"],
  ["1274706144920862762", "hands", "coffee", "jedicoffee"],
  ["1274706144920862762", "hat", "coffeehat", "coffee", "coffeetogo"],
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
    const k = normalize(a.trait_type).replace(/^hats$/, "hat"),
      v = normalize(a.value);
    if (!k || !v) throw Error("Incomplete attribute");
    keys.add(k);
    if (
      (["1/1", "oneofone", "1of1", "1on1"].includes(k) &&
        !["none", "false", "no", "0"].includes(v)) ||
      ["1/1", "oneofone", "1of1", "1on1"].includes(v)
    )
      found.add(all[0]);
    for (const [id, type, ...values] of rules)
      if (k === type && values.some((x) => v === x || v === x + k))
        found.add(id);
  }
  if (!found.has(all[0]) && !["skin", "clothes"].every((k) => keys.has(k)))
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
const cache = new Map();
let database, root;
const misses = {};
function note(s) {
  misses[s] = (misses[s] || 0) + 1;
}
async function resolve(nft, item) {
  const token = BigInt(item.tokenId).toString();
  const key = nft.target + ":" + token;
  try {
    return traits(item.raw?.metadata?.attributes);
  } catch {}
  if (cache.has(key)) return cache.get(key);
  const contract = new (require("ethers").Contract)(
    nft.target,
    ["function tokenURI(uint256) view returns(string)"],
    nft.runner,
  );
  const uri = root ? root + token : await contract.tokenURI(token);
  const match = uri.match(
    /^(?:ipfs:\/\/(?:ipfs\/)?|https:\/\/[^/]+\/ipfs\/)([a-zA-Z0-9]+\/[a-zA-Z0-9_.-]+)$/,
  );
  if (!match) throw Error("Unsupported token URI");
  for (const gateway of [
    "https://ipfs.io/ipfs/",
    "https://always-tired.mypinata.cloud/ipfs/",
    "https://gateway.pinata.cloud/ipfs/",
    "https://dweb.link/ipfs/",
    "https://ipfs.filebase.io/ipfs/",
    "https://w3s.link/ipfs/",
  ]) {
    try {
      const res = await fetch(gateway + match[1], {
        signal: AbortSignal.timeout(6000),
        redirect: "follow",
      });
      if (!res.ok) {
        note(new URL(gateway).hostname + res.status);
        continue;
      }
      const found = traits((await res.json()).attributes);
      cache.set(key, found);
      return found;
    } catch (e) {
      note(new URL(gateway).hostname + e.name);
    }
  }
  throw Error("Missing metadata");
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
      for (const id of await resolve(nft, item)) matches.add(id);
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
  const paused = !require("./walletAuth").enabled();
  return {
    embeds: [
      {
        title: "☾  Always Tired  •  Holder roles",
        color: 0xb9a6ff,
        description:
          (live ? "" : "**Role updates are paused.**\n\n") +
          (paused
            ? "**Wallet verification paused**\nCancel any outstanding signing requests. Never bypass a wallet warning."
            : "**1 · Open Home Base**\nTap **Verify Wallet**, then **Open Home Base** in the reply only you can see. Use the same browser throughout. Finish within 14 minutes or start again here.\n\n**2 · Connect both accounts in either order**\nUse your Discord account and WalletConnect or browser wallet sign-in. Expect Discord to request your identity and your wallet to request a free sign-in message. Wallet-only access works on the site but won’t grant roles.\n\n**3 · Confirm your accounts**\nCheck the Discord ID and wallet address, then tap **Link wallet & refresh roles**. Wait for the success screen. You’ll return here for a private receipt, even if nothing changed. If your phone stays on the site, tap **Open Discord app** or come back here and use **Refresh Roles**.\n\n**Stay safe**\nOnly use alwaystirednfts.com, verify.alwaystirednfts.com and Discord’s own login. Cancel any warning, payment, transaction or token approval. Never share a seed phrase, login link or QR code.") +
          "\n\n**Refresh Roles** · Recheck all linked wallets without signing. Discord grants every qualifying holder tier and trait role. Roles can change when NFTs move. Home Base shows your highest tier.\n**Manage Wallets** · View or unlink wallets.\n**Wallet Lookup** · Check a public address without linking it or earning roles.",
      },
    ],
    components: [
      {
        type: 1,
        components: [
          paused ? "Verification Paused" : "Verify Wallet",
          "Refresh Roles",
          "Manage Wallets",
          "Wallet Lookup",
        ].map((label, i) => ({
          type: 2,
          label,
          disabled: paused && i === 0,
          style: [paused ? 2 : 3, 1, 2, 2][i],
          custom_id: ["at:verify", "at:holders", "at:manage", "at:lookup"][i],
        })),
      },
    ],
    allowedMentions: { parse: [] },
  };
}
async function publish(...args) {
  database = args[3];
  try {
    return await post(...args);
  } catch (e) {
    if (![50001, 50013].includes(e.code)) throw e;
    console.warn("Holder panel awaiting channel permissions", e.code);
    setTimeout(
      () =>
        publish(...args).catch((e) =>
          console.warn("Holder retry failed", e.code),
        ),
      180000,
    ).unref();
  }
}
async function post(client, guildId, live, query, roles) {
  const c = await client.channels.fetch(channelId);
  if (c.guildId !== guildId) throw Error("Wrong server");
  const serverRoles = await c.guild.roles.fetch();
  if (c.guild.members) {
    const bot = await c.guild.members.fetchMe();
    const permissions = c.permissionsFor(bot);
    console.log(
      "Holder permission audit",
      JSON.stringify({
        name: c.name,
        manage: bot.permissions.has("ManageRoles"),
        top: bot.roles.highest.position,
        missing: permissions.missing([
          "ViewChannel",
          "ReadMessageHistory",
          "SendMessages",
          "EmbedLinks",
        ]),
      }),
    );
  }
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
    const supply = Number(await nft.totalSupply());
    const contract = new (require("ethers").Contract)(
      nft.target,
      ["function tokenURI(uint256) view returns(string)"],
      nft.runner,
    );
    const version = "v1:" + nft.target + ":" + (await contract.tokenURI(150));
    await database(
      "CREATE TABLE IF NOT EXISTS at_trait_cache(version text PRIMARY KEY, results jsonb NOT NULL)",
    );
    const [saved] = await database(
      "SELECT results FROM at_trait_cache WHERE version=$1",
      [version],
    );
    const results = saved?.results || {};
    const restore = () => {
      for (const [token, ids] of Object.entries(results))
        cache.set(nft.target + ":" + token, new Set(ids));
    };
    restore();
    const report = () =>
      console.log(
        "Holder coverage",
        Object.keys(results).length,
        "of",
        supply,
        "role counts",
        all
          .map(
            (id) =>
              Object.values(results).filter((ids) => ids.includes(id)).length,
          )
          .join(","),
      );
    if (Object.keys(results).length === supply) {
      report();
      return;
    }
    const base = (await contract.tokenURI(150)).replace(/\/150$/, "/");
    if (
      base.endsWith("/") &&
      (await contract.tokenURI(1)) === base + "1" &&
      (await contract.tokenURI(supply)) === base + supply
    )
      root = base;
    let startToken;
    const seen = new Set(),
      missing = [];
    if (root && saved && results[1] && results[supply]) {
      for (let i = 1; i <= supply; i++) {
        seen.add(String(i));
        if (!results[i]) missing.push({ tokenId: i });
      }
    } else
      for (let i = 0; i < 85; i++) {
        const data = await api("getNFTsForContract", {
          contractAddress: nft.target,
          withMetadata: "true",
          limit: 100,
          ...(startToken ? { startToken } : {}),
        });
        for (const item of data.nfts) {
          const token = BigInt(item.tokenId).toString();
          if (
            seen.has(token) ||
            item.contract.address.toLowerCase() !== nft.target.toLowerCase()
          )
            throw Error("Invalid inventory");
          seen.add(token);
          if (!results[token])
            try {
              results[token] = [...traits(item.raw?.metadata?.attributes)];
            } catch {
              missing.push(item);
            }
        }
        startToken = data.pageKey;
        if (!startToken) break;
        await new Promise((r) => setTimeout(r, 350));
      }
    if (seen.size !== supply) throw Error("Incomplete collection");
    const save = async () =>
      database(
        "INSERT INTO at_trait_cache VALUES ($1,$2) ON CONFLICT(version) DO UPDATE SET results=excluded.results",
        [version, JSON.stringify(results)],
      );
    restore();
    await save();
    console.log("Holder fallback queue", missing.length, !!root);
    async function worker() {
      while (missing.length) {
        const item = missing.shift();
        try {
          results[BigInt(item.tokenId).toString()] = [
            ...(await resolve(nft, item)),
          ];
        } catch (e) {
          note(e.code || e.message.slice(0, 20));
        }
        if (missing.length % 50 === 0)
          console.log(
            "Holder remaining",
            missing.length,
            JSON.stringify(misses),
          );
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
    await save();
    report();
    console.log("Holder gateway stats", JSON.stringify(misses));
  } catch (e) {
    console.warn("Holder coverage check failed", e.code || e.name);
  }
}
module.exports = { publish, all, traits, lookup, panel, inspect };
