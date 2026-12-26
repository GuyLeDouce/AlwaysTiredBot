const { randomBytes } = require("node:crypto");
const { getAddress, verifyMessage } = require("ethers");
const site = "https://always-tired-studio-2612.magnificentheron3.chatgpt.site";
const host = "verify.alwaystirednfts.com";
const token = () => randomBytes(32).toString("hex");

// A separate, short-lived read-only preview. No Discord writes, role sync or account creation.
function homeBase(query, projectId, now = Date.now) {
  const states = new Map();
  function put(value, ms) {
    const id = token();
    states.set(id, { ...value, expires: now() + ms });
    return id;
  }
  return async (req, res, send) => {
    const fromSite = ["/base/start","/base/return"].includes(req.url);
    if (req.method !== "POST" || req.headers.origin !== (fromSite ? site : "https://" + host) ||
        req.headers["content-type"] !== "text/plain") return send(403, {});
    if (fromSite) res.setHeader("Access-Control-Allow-Origin",site);
    for (const [k,r] of states) if (r.expires <= now()) states.delete(k);
    try {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1200) return send(413,{});
      }
      const {key, proof, address, signature, mode} = JSON.parse(raw);
      if (req.url === "/base/start") {
        if (states.size >= 128 || !projectId) return send(503,{});
        const secret = token();
        return send(200,{key:put({secret,stage:"ready",mode:mode==="local"?"local":"wc"},300000),secret});
      }
      const r = states.get(key);
      if (!r || r.expires <= now()) return send(410,{});
      if (req.url === "/base/return" && r.stage==="done" && r.secret===proof) {
        states.delete(key);
        return send(200,{address:r.address,matched:r.matched});
      }
      if (req.url!=="/base/wallet" || r.stage==="done") return send(403,{});
      if (!address) return send(200,{projectId,mode:r.mode});
      const wallet = getAddress(address);
      if (!signature) {
        r.address=wallet;
        r.message=[host+" wants you to sign in with your Ethereum account:",wallet,"",
          "Open my private Always Tired Home Base preview and check my existing Discord match. No changes to roles or wallet links.","",
          "URI: https://"+host+"/home-base","Version: 1","Chain ID: 1","Nonce: "+token(),
          "Issued At: "+new Date(now()).toISOString(),"Expiration Time: "+new Date(r.expires).toISOString()].join("\n");
        return send(200,{message:r.message});
      }
      states.delete(key);
      if (!r.message || r.address!==wallet || verifyMessage(r.message,signature)!==wallet) return send(403,{});
      const owner=process.env.HOLDER_TEST_USER;
      if (owner!=="826581856400179210") return send(503,{});
      const rows=await query("SELECT 1 FROM at_signed_wallets WHERE address=$1 AND discord_id=$2 LIMIT 1",[wallet.toLowerCase(),owner]);
      const code=put({stage:"done",secret:r.secret,address:wallet,matched:rows.length===1},90000);
      return send(200,{url:site+"/#profile/"+code});
    } catch { return send(400,{}); }
  };
}
module.exports={homeBase};
