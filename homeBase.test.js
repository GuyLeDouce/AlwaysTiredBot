const test=require('node:test'), assert=require('node:assert/strict')
const {Wallet}=require('ethers')
const {homeBase}=require('./homeBase')
const site='https://always-tired-studio-2612.magnificentheron3.chatgpt.site',wallet='https://verify.alwaystirednfts.com'
test('Home Base private sign-in, no linking or writes',async t=>{
 const old=process.env.HOLDER_TEST_USER
 t.after(()=>{if(old===undefined)delete process.env.HOLDER_TEST_USER;else process.env.HOLDER_TEST_USER=old})
 const id=process.env.HOLDER_TEST_USER='826581856400179210'
 const a=Wallet.createRandom(),b=Wallet.createRandom()
 let time=Date.now(),calls=0
 const route=homeBase(async(sql,args)=>{
   calls++;assert.equal(sql,'SELECT 1 FROM at_signed_wallets WHERE address=$1 AND discord_id=$2 LIMIT 1')
   assert.equal(args[1],id);return args[0]===a.address.toLowerCase()?[{}]:[]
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
   const code=url.split('#profile/')[1]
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
