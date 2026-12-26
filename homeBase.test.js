const test=require('node:test'), assert=require('node:assert/strict')
const {Wallet}=require('ethers')
const {homeBase}=require('./homeBase')
const site='https://alwaystirednfts.com',wallet='https://verify.alwaystirednfts.com'
test('Home Base public sign-in, no linking or writes',async t=>{
 const a=Wallet.createRandom(),b=Wallet.createRandom()
 let time=Date.now(),calls=0
 const route=homeBase(async(sql,args)=>{
   calls++;assert.equal(sql,'SELECT 1 FROM at_signed_wallets WHERE address=$1 LIMIT 1')
   assert.equal(args.length,1);return args[0]===a.address.toLowerCase()?[{}]:[]
 },'demo',()=>time)
 function post(path,body={},origin=path==='wallet'?wallet:site){
   const req={url:'/base/'+path,method:'POST',headers:{origin,'content-type':'text/plain'},async *[Symbol.asyncIterator](){yield JSON.stringify(body)}}
   return route(req,{setHeader(){}},(status,data)=>({status,...data}))
 }
 assert.equal((await post('start',{},wallet)).status,403)
 for(const w of [a,b]){
   const {key,secret}=await post('start')
   const address=w.address
   const {message}=await post('wallet',{key,address})
   assert.match(message,/^verify\.alwaystirednfts\.com wants/);assert(message.includes(address))
   const proof={key,address,signature:await w.signMessage(message)}
   const {url}=await post('wallet',proof)
   assert.equal((await post('wallet',proof)).status,410)
   assert(url.startsWith(site+'/'));const code=url.split('#profile/')[1]
   assert.equal((await post('return',{key:code,proof:secret},'https://www.alwaystirednfts.com')).status,403)
   assert.equal((await post('return',{key:code,proof:'bad'})).status,403)
   assert.deepEqual(await post('return',{key:code,proof:secret}),{status:200,address,matched:w===a})
   assert.equal((await post('return',{key:code,proof:secret})).status,410)
 }
 const {key}=await post('start')
 const {message}=await post('wallet',{key,address:a.address})
 assert.equal((await post('wallet',{key,address:a.address,signature:await b.signMessage(message)})).status,403)
 const fresh=await post('start')
 time+=301000
 assert.equal((await post('wallet',{key:fresh.key})).status,410)
 assert.equal(calls,2)
})
test('Community Discord OAuth and wallet proofs work in either order',async()=>{
 const id='826581856400179210', a=Wallet.createRandom()
 const second="123456789012345678"
 let user=id,links=0,time=Date.now(),challenge
 let reads=0
 const route=homeBase(async(sql,params)=>{
   if(sql.startsWith("SELECT 1"))return []
   reads++
   assert.match(sql,/WHERE discord_id=\$1 ORDER BY verified_at DESC/)
   assert.deepEqual(params,[user])
   return user===id?[{address:a.address},{address:'0x'+'b'.repeat(40)}]:[]
 },'demo',()=>time,{member:async who=>[id,second].includes(who),
  async request(url,opts){
   if(url.endsWith('/token')){
    assert.equal(require('node:crypto').createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),challenge)
    return {ok:true,json:async()=>({access_token:'test'})}
   }
   assert.equal(opts.headers.Authorization,'Bearer test')
   return {ok:true,json:async()=>({id:user})}
  },
  async link(who,address,key){assert.equal(key,links===0?'a'.repeat(48):null);assert.equal(who,links===0?id:second);assert.equal(address,a.address.toLowerCase());links++;return 'synced'}
 })
 function post(path,data={},origin=path==='wallet'?wallet:site){
  return route({url:'/base/'+path,headers:{origin,'content-type':'text/plain'},method:'POST',async *[Symbol.asyncIterator](){yield JSON.stringify(data)}},{setHeader(){}},(status,x)=>({status,...x}))
 }
 async function oauth(siteLogin=false){
  const {secret,url}=await post('oauth',{siteLogin}),params=new URL(url).searchParams
  challenge=params.get('code_challenge')
  assert.equal(params.get('scope'),'identify')
  let location
  async function cb(state){
   await route.callback({url:'/discord/callback?code=mock&state='+state},{writeHead(_,h){location=h.Location},end(){}})
   return location.split('/').pop()
  }
  assert.equal(await cb('invalid'),'expired')
  const key=await cb(params.get('state'))
  assert.equal(await cb(params.get('state')),'expired')
  if(!siteLogin&&![id,second].includes(user)){assert.equal(key,'restricted');return}
  assert.equal((await post('discord',{key,proof:'wrong'})).status,403)
  const d=await post('discord',{key,proof:secret,id})
  assert.equal(d.id,user)
  if(siteLogin)assert.deepEqual(d.wallets,user===id?[a.address.toLowerCase(),'0x'+'b'.repeat(40)]:[])
  else assert.equal(d.wallets,undefined)
  assert.equal((await post('discord',{key,proof:secret,id})).status,403)
  return d.discord
 }
 async function sign(){
  const {key,secret}=await post('start',{linkable:true}),address=a.address
  const {message}=await post('wallet',{key,address})
  const {url}=await post('wallet',{key,address,signature:await a.signMessage(message)})
  return (await post('return',{key:url.split('/').pop(),proof:secret})).walletProof
 }
 user='888888888888888888';await oauth();await oauth(true)
 user=second;await oauth(true)
 user=id;await oauth(true)
 assert.equal(reads,3)
 assert.equal(links,0)
 for(const first of [true,false]){
  user=first?id:second
  let discord,proof
  if(first)discord=await oauth()
  proof=await sign()
  if(!first)discord=await oauth()
  const pair={id:"999999999999999999",discord,proof,receiptKey:first?'a'.repeat(48):undefined,address:a.address.toLowerCase()}
  assert.equal((await post('link',{...pair,address:'wrong'})).status,403)
  assert.equal((await post('link',pair,'https://www.alwaystirednfts.com')).status,403)
  assert.equal((await post('link',pair)).result,'synced')
  assert.equal((await post('link',pair)).status,403)
 }
 const discord=await oauth(),proof=await sign()
 time+=901000
 assert.equal((await post('link',{discord,proof,address:a.address.toLowerCase()})).status,403)
 assert.equal(links,2)
})
