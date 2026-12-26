const test = require("node:test"),
  assert = require("node:assert/strict");
const { traits, all, lookup, publish } = require("./holderPanel");
const { applyTier } = require("./verification");
function attrs(skin = "Blue", hat = "Cap", hands = "Empty", clothes = "Shirt") {
  return ["Skin", "Hat", "Hands", "Clothes"].map((trait_type, i) => ({
    trait_type,
    value: [skin, hat, hands, clothes][i],
  }));
}
test("all trait groups and shared coffee role", () => {
  assert.deepEqual(
    [...traits([{ trait_type: "1/1", value: "Special" }])],
    [all[0]],
  );
  for (const [i, v] of ["Fire", "Rainbow", "Electro"].entries())
    assert.deepEqual([...traits(attrs(v))], [all[i + 1]]);
  for (const h of ["Coffee", "Jedi Coffee"])
    assert.deepEqual([...traits(attrs(undefined, undefined, h))], [all[5]]);
  assert.deepEqual([...traits(attrs(undefined, "Coffeehat"))], [all[5]]);
  assert.deepEqual(
    [...traits(attrs("Blue", "Pomade", "Bat", "Poker"))],
    [all[4], all[6], all[7]],
  );
  assert.throws(() => traits([{ trait_type: "Hat", value: "Pomade" }]));
});
test("paginated inventory, stale and incomplete results", async () => {
  const nft = { target: "contract", ownerOf: async () => "abc" };
  const read = async (_, p) => ({
    ownedNfts: [
      {
        tokenId: p.pageKey ? 2 : 1,
        contract: { address: nft.target },
        raw: {
          metadata: { attributes: attrs(p.pageKey ? "Fire" : "Rainbow") },
        },
      },
    ],
    pageKey: p.pageKey ? undefined : "next",
  });
  assert.equal((await lookup(nft, "abc", 2n, 10, read)).size, 2);
  await assert.rejects(lookup(nft, "abc", 3n, 10, read));
  await assert.rejects(lookup(nft, "def", 2n, 10, read));
});
test("unavailable traits preserved, sold traits removed", async () => {
  const cache = new Set(["staff", ...all]);
  const m = {
    roles: { cache, add: (x) => cache.add(x), remove: (x) => cache.delete(x) },
  };
  await applyTier(m, 0n, null);
  assert.equal(cache.size, 9);
  await applyTier(m, 0n, new Set());
  assert.deepEqual([...cache], ["staff"]);
});
test("preview panel persists and updates in place", async () => {
  let saved,
    posts = 0,
    edits = 0;
  const msg = {
    id: "123",
    edit: async () => {
      edits++;
      return msg;
    },
  };
  const chan = {
    guildId: "guild",
    guild: {
      roles: {
        fetch: async () => new Map(all.map((x) => [x, { editable: true }])),
      },
    },
    messages: { fetch: async () => msg },
    send: async (data) => {
      posts++;
      assert.equal(data.components[0].components.length, 4);
      assert.match(data.embeds[0].description, /Role updates are paused/);
      return msg;
    },
  };
  const q = async (s, p) => {
    if (s.startsWith("INSERT")) saved = p[1];
    return saved ? [{ message: saved }] : [];
  };
  for (let n = 0; n < 2; n++)
    await publish(
      { channels: { fetch: async () => chan } },
      "guild",
      false,
      q,
      [],
    );
  assert.equal(posts, 1);
  assert.equal(edits, 1);
});
test("published keys, optional hands and unrelated Fire attributes", () => {
  assert.deepEqual(
    [...traits([{ trait_type: "1 on 1", value: "TV Head" }])],
    [all[0]],
  );
  const base = [
    { trait_type: "Skin", value: "Pale" },
    { trait_type: "Clothes", value: "Coffee Sick" },
    { trait_type: "Cheeks", value: "Fire" },
  ];
  assert.equal(traits(base).size, 0);
  for (const [value, id] of [
    ["Pomade", 4],
    ["Coffee to go", 5],
    ["Coffeehat", 5],
  ])
    assert.deepEqual(
      [...traits([...base, { trait_type: "Hats", value }])],
      [all[id]],
    );
});
test("community panel explains confirmation, safety and receipt recovery",()=>{
 const {execFileSync}=require("node:child_process")
 const text=execFileSync(process.execPath,['-e','process.stdout.write(require("./holderPanel").panel(true).embeds[0].description)'],{cwd:__dirname,env:{...process.env,HOLDER_VERIFY_MODE:"enabled",VERIFY_ORIGIN:"https://verify.alwaystirednfts.com"}}).toString()
 for(const word of ['Link wallet & refresh roles','Refresh Roles','Cancel any warning','nothing changed','either order'])assert.ok(text.includes(word))
 assert.doesNotMatch(text,/beta|pilot|test|preview|\\n/i)
 assert.ok(text.length<4096)
})
