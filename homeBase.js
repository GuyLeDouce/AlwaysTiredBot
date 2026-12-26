const { randomBytes } = require("node:crypto");
const { getAddress, verifyMessage } = require("ethers");
const site = "https://alwaystirednfts.com";
const host = "verify.alwaystirednfts.com";
const token = () => randomBytes(32).toString("hex");

// Ordinary wallet sessions stay read-only. Discord identity must come from OAuth, never from the request body.
function homeBase(query, projectId, now = Date.now, accounts = {}) {
  const states = new Map();
  function put(value, ms) {
    const id = token();
    states.set(id, { ...value, expires: now() + ms });
    return id;
  }
  const client_id="1331728588394856498";
  const redirect_uri="https://"+host+"/discord/callback";
  async function callback(req,res) {
    const params=new URL(req.url,redirect_uri).searchParams;
    const key=params.get("state"), r=states.get(key);
    function done(path) {
      res.writeHead(303,{Location:(r?.source||site)+"/#discord/"+path});
      res.end();
    }
    if (!r || r.stage!=="oauth" || r.expires<=now()) return done("expired");
    states.delete(key);
    if (!params.get("code")) return done("cancelled");
    try {
      const request=accounts.request || fetch;
      const tokenResponse=await request("https://discord.com/api/v10/oauth2/token",{
        method:"POST",signal:AbortSignal.timeout(8000),
        body:new URLSearchParams({grant_type:"authorization_code",client_id,redirect_uri,
          code:params.get("code"),code_verifier:r.verifier})});
      if(!tokenResponse.ok) throw Error();
      const {access_token}=await tokenResponse.json();
      if(!access_token) throw Error();
      const me=await request("https://discord.com/api/v10/users/@me",{
        headers:{Authorization:"Bearer "+access_token},signal:AbortSignal.timeout(8000)});
      if(!me.ok) throw Error();
      const {id}=await me.json();
      if(typeof id!=="string" || !/^\d{17,20}$/.test(id) || (!r.siteLogin && !await accounts.member(id))) return done("restricted");
      return done(put({stage:"authorized",siteLogin:r.siteLogin,id,source:r.source,secret:r.secret},90000));
    } catch { return done("failed"); }
  }
  const handle = async (req, res, send) => {
    const source=req.headers.origin;
    const allowed=[site,"https://www.alwaystirednfts.com"];
    const fromSite = ["/base/start","/base/return","/base/oauth","/base/discord","/base/link"].includes(req.url);
    if (req.method !== "POST" || (fromSite ? !allowed.includes(source) : source!=="https://"+host) ||
        req.headers["content-type"] !== "text/plain") return send(403, {});
    if (fromSite) res.setHeader("Access-Control-Allow-Origin",source);
    for (const [k,r] of states) if (r.expires <= now()) states.delete(k);
    try {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1200) return send(413,{});
      }
      const {key, proof, address, signature, mode, testing, linkable, discord, receiptKey, siteLogin} = JSON.parse(raw);
      if (req.url === "/base/oauth") {
        if(!accounts.member || states.size>=256) return send(503,{});
        const verifier=token(), secret=token();
        const state=put({verifier,secret,source,stage:"oauth",siteLogin:siteLogin===true},300000);
        const code_challenge=require("node:crypto").createHash("sha256").update(verifier).digest("base64url");
        const params=new URLSearchParams({response_type:"code",client_id,redirect_uri,scope:"identify",
          code_challenge,code_challenge_method:"S256",state});
        return send(200,{secret,url:"https://discord.com/oauth2/authorize?"+params});
      }
      if (req.url === "/base/discord") {
        const r=states.get(key);
        if(r?.stage!=="authorized" || r.secret!==proof || r.source!==source) return send(403,{});
        states.delete(key);
        const result={discord:put({stage:"discord",source,id:r.id},900000),id:r.id};
        if(r.siteLogin){
          // Only a redeemed OAuth session may read its own verified wallet list.
          const rows=await query("SELECT address FROM at_holder_wallets WHERE discord_id=$1 ORDER BY verified_at DESC, address ASC",[r.id]);
          result.wallets=rows.map(row=>row.address.toLowerCase());
        }
        return send(200,result);
      }
      if (req.url === "/base/link") {
        const d=states.get(discord), w=states.get(proof);
        if (d?.stage!=="discord" || w?.stage!=="signed" ||
            d.source!==source || w.source!==source || w.address!==address) return send(403,{});
        states.delete(discord);
        states.delete(proof);
        try {
          const key=typeof receiptKey==="string" && /^[a-f0-9]{48}$/.test(receiptKey)?receiptKey:null;
          const result=await accounts.link(d.id,address,key);
          if(typeof result==="object")return send(200,result);
          return send(200,{result});
        } catch { return send(503,{}); }
      }
      if (req.url === "/base/start") {
        if (states.size >= 512 || !projectId) return send(503,{});
        const secret = token();
        return send(200,{key:put({source,secret,stage:"ready",linkable:(linkable===true || testing===true) && !!accounts.member,mode:mode==="local"?"local":"wc"},300000),secret});
      }
      const r = states.get(key);
      if (!r || r.expires <= now()) return send(410,{});
      if (req.url === "/base/return" && r.stage==="done" && r.source===source && r.secret===proof) {
        states.delete(key);
        const result={address:r.address,matched:r.matched};
        if(r.linkable) result.walletProof=put({stage:"signed",source,address:r.address.toLowerCase()},900000);
        return send(200,result);
      }
      if (req.url!=="/base/wallet" || r.stage!=="ready") return send(403,{});
      if (!address) return send(200,{projectId,mode:r.mode});
      const wallet = getAddress(address);
      if (!signature) {
        r.address=wallet;
        r.message=[host+" wants you to sign in with your Ethereum account:",wallet,"",
          r.linkable ? "Sign in to Always Tired Home Base. Discord linking and role updates require separate confirmation on the website." : "Open my Always Tired Home Base and check my existing Discord match. No changes to roles or wallet links.","",
          "URI: https://"+host+"/home-base","Version: 1","Chain ID: 1","Nonce: "+token(),
          "Issued At: "+new Date(now()).toISOString(),"Expiration Time: "+new Date(r.expires).toISOString()].join("\n");
        return send(200,{message:r.message});
      }
      states.delete(key);
      if (!r.message || r.address!==wallet || verifyMessage(r.message,signature)!==wallet) return send(403,{});
      const rows=await query("SELECT 1 FROM at_signed_wallets WHERE address=$1 LIMIT 1",[wallet.toLowerCase()]);
      const code=put({source:r.source,stage:"done",linkable:r.linkable,secret:r.secret,address:wallet,matched:rows.length===1},90000);
      return send(200,{url:r.source+"/#profile/"+code});
    } catch { return send(400,{}); }
  };
  return Object.assign(handle,{callback});
}
module.exports={homeBase};
