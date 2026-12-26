const test = require("node:test"),
  assert = require("node:assert/strict");
const { tier, applyTier, parseAddress, walletForm } = require("./verification");
test("address modal accepts only a public Ethereum address", () => {
  const address = "0x3CCBd9C381742c04D81332b5db461951672F6A99";
  assert.equal(parseAddress(" " + address + " "), address.toLowerCase());
  for (const bad of [
    "",
    "0x123",
    "0x" + "0".repeat(40),
    "0x" + "f".repeat(64),
    address.replace("CC", "cc"),
  ])
    assert.equal(parseAddress(bad), null);
  const modal = walletForm();
  assert.equal(modal.custom_id, "at:paste");
  assert.equal(modal.components.length, 1);
  assert.equal(modal.components[0].components[0].max_length, 44);
});
test("12 tiers and upper limits", () => {
  assert.equal(tier(0n), undefined);
  const starts = [1, 3, 6, 11, 20, 40, 100, 200, 300, 400, 500, 600];
  assert.equal(new Set(starts.map(tier)).size, 12);
  starts.forEach((n, i) =>
    assert.equal(tier(BigInt(n)), tier((starts[i + 1] || 10001) - 1)),
  );
});
test("change tier and remove on sale, preserve other roles", async () => {
  const cache = new Set(["team", tier(200)]);
  const member = {
    roles: { cache, add: (r) => cache.add(r), remove: (r) => cache.delete(r) },
  };
  await applyTier(member, 2n);
  assert.deepEqual([...cache], ["team", tier(2)]);
  await applyTier(member, 0n);
  assert.deepEqual([...cache], ["team"]);
});
test("191 earns seven tiers, preserves traits and supports upgrades and sales", async () => {
  const { all } = require("./holderPanel");
  const starts = [1, 3, 6, 11, 20, 40, 100, 200, 300, 400, 500, 600];
  const cache = new Set(["team", ...all, tier(191)]);
  let writes = 0;
  const member = {
    roles: {
      cache,
      add: (r) => {
        writes++;
        cache.add(r);
      },
      remove: (r) => {
        writes++;
        cache.delete(r);
      },
    },
  };
  for (const n of [191, 191, 600, 599, 200, 199, 40, 3, 0, ...starts]) {
    await applyTier(member, BigInt(n), new Set(all));
    assert.deepEqual(
      cache,
      new Set(["team", ...all, ...starts.filter((x) => x <= n).map(tier)]),
    );
    if (n === 191) assert.equal(writes, 6);
  }
});
test("private receipt is account-bound, single-use and only names managed roles",async()=>{
 const {roleReceipt,receiptStore}=require('./verification')
 const a='1013395565280755762',b='1015765847157002402',c='1018447056257417218'
 const same=new Set([a,c,'staff'])
 assert.match(roleReceipt(1,same,same),/Roles unchanged/)
 const msg=roleReceipt(3,same,new Set([a,b]))
 assert.ok(msg.includes('Added** <@&'+b+'>')&&msg.includes('Removed** <@&'+c+'>')&&msg.includes('Unchanged** <@&'+a+'>'))
 assert.ok(!msg.includes('staff'))
 const store=receiptStore(), edits=[]
 const key=store.issue({user:{id:'me'},editReply:r=>edits.push(r)})
 assert.equal(store.belongsTo(key,'other'),false)
 assert.equal(store.belongsTo(key,'me'),true)
 assert.equal(await store.deliver(key,'other',msg),'unavailable')
 assert.equal(await store.deliver(key,'me',msg),'delivered')
 assert.equal(await store.deliver(key,'me',msg),'unavailable')
 assert.equal(edits.length,1)
 assert.equal(edits[0].embeds[0].description,msg)
 assert.deepEqual(edits[0].allowedMentions,{parse:[]})
 const sent=[]
 const fresh=store.issue({user:{id:'me'},followUp:async r=>sent.push(r),editReply:async()=>{}})
 assert.equal(await store.deliver(fresh,'me',roleReceipt(1,same,same)),'delivered')
 assert.equal(sent[0].flags,64)
 assert.match(sent[0].embeds[0].title,/verification successful/)
 assert.match(sent[0].embeds[0].description,/Roles unchanged/)
 assert.deepEqual(sent[0].allowedMentions,{parse:[]})
 const expired=store.issue({user:{id:'me'},editReply:()=>{throw Error()}})
 assert.equal(await store.deliver(expired,'me',msg),'unavailable')
})
test('staff attribution refuses wrong account, expired instruction and conflicts before role sync',async()=>{
 const {applyAttribution}=require('./verification')
 const input={server:'guild',id:'123456789123456789',address:'0x'+'1'.repeat(40),username:'member',expires:Date.now()+60000}
 const run=(name,opts={})=>applyAttribution(JSON.stringify({...input,...opts}),'guild',async id=>({id,user:{username:name}}),async()=>[],()=>assert.fail('unexpected role sync'))
 assert.match(await run('other'),/mismatch/)
 assert.match(await run('member',{expires:1}),/expired/)
 assert.match(await run('member'),/conflict/)
})
