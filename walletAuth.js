const { getAddress, verifyMessage } = require("ethers");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const random = () => randomBytes(24).toString("hex");
function sessions(origin, clock = Date.now) {
  const entries = new Map();
  function issue(id) {
    for (const [key, v] of entries)
      if (v.id === id || clock() >= v.expires) entries.delete(key);
    const key = random(),
      start = clock();
    entries.set(key, { id, start, expires: start + 300000, nonce: random() });
    return origin + "/#" + key;
  }
  function get(key) {
    const v = entries.get(key);
    if (!v || clock() >= v.expires) throw Error("expired");
    return v;
  }
  function message(key, address) {
    const v = get(key);
    return [
      new URL(origin).host +
        " wants you to sign in with your Ethereum account:",
      getAddress(address),
      "",
      "Verify Always Tired holder roles for Discord ID " +
        v.id +
        ". Cancel if this is not your ID.",
      "",
      "URI: " + origin + "/",
      "Version: 1",
      "Chain ID: 1",
      "Nonce: " + v.nonce,
      "Issued At: " + new Date(v.start).toISOString(),
      "Expiration Time: " + new Date(v.expires).toISOString(),
    ].join("\n");
  }
  function consume(key, address, sig) {
    const v = get(key);
    if (verifyMessage(message(key, address), sig) !== getAddress(address))
      throw Error("invalid");
    entries.delete(key);
    return v.id;
  }
  return { issue, get, message, consume };
}
const schema = `CREATE TABLE IF NOT EXISTS at_signed_users(discord_id text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS at_signed_wallets(address text PRIMARY KEY,discord_id text NOT NULL,verified_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS at_signed_user_idx ON at_signed_wallets(discord_id);
CREATE TABLE IF NOT EXISTS at_staff_wallets(
 address text PRIMARY KEY,discord_id text NOT NULL,approved_at timestamptz NOT NULL DEFAULT now(),revoked_at timestamptz
);
CREATE OR REPLACE VIEW at_holder_wallets AS
 SELECT address,discord_id,verified_at,false AS staff FROM at_signed_wallets
 UNION ALL SELECT address,discord_id,approved_at,true FROM at_staff_wallets a
 WHERE revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM at_signed_wallets s WHERE s.address=a.address)`;
async function save(query, id, address) {
  const rows = await query(
    `WITH linked AS (
 INSERT INTO at_signed_wallets(address,discord_id) VALUES ($2,$1)
 ON CONFLICT(address) DO UPDATE SET verified_at=now() WHERE at_signed_wallets.discord_id=excluded.discord_id RETURNING discord_id
 ), retired AS (
 UPDATE at_staff_wallets SET revoked_at=now() WHERE address=$2 AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM linked)
 ) INSERT INTO at_signed_users SELECT discord_id FROM linked ON CONFLICT(discord_id) DO UPDATE SET discord_id=excluded.discord_id RETURNING discord_id`,
    [id, getAddress(address).toLowerCase()],
  );
  return !!rows.length;
}
function enabled() {
  return (
    process.env.HOLDER_VERIFY_MODE === "enabled" &&
    process.env.VERIFY_ORIGIN === "https://verify.alwaystirednfts.com"
  );
}
function previewAllowed(id, now = Date.now()) {
  return (
    process.env.HOLDER_VERIFY_MODE === "paused" &&
    process.env.HOLDER_ROLES_LIVE === "false" &&
    process.env.VERIFY_ORIGIN === "https://verify.alwaystirednfts.com" &&
    typeof id === "string" &&
    /^\d{17,20}$/.test(id) &&
    id === process.env.HOLDER_TEST_USER &&
    now < Date.parse(process.env.HOLDER_TEST_UNTIL)
  );
}
function start(query, sync, receipts) {
  const active = enabled();
  const preview = !active && previewAllowed(process.env.HOLDER_TEST_USER);
  const pilot = preview && process.env.HOLDER_TEST_SIGN === "true";
  if (!active && !preview) {
    const server = http.createServer((req, res) => {
      res.writeHead(req.method === "GET" && req.url === "/" ? 200 : 403, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(
        "Always Tired wallet verification is paused. Do not connect or sign. Close any outstanding wallet requests.",
      );
    });
    server.listen(Number(process.env.PORT || 3000));
    console.log(
      "Verification paused. No wallet connections or proofs accepted.",
    );
    return { server };
  }
  const origin = new URL(process.env.VERIFY_ORIGIN).origin;
  if (!origin.startsWith("https://")) throw Error("HTTPS required");
  const project = process.env.WALLETCONNECT_PROJECT_ID || "";
  const projectId = /^[0-9a-f]{32}$/i.test(project) ? project : "";
  const auth = sessions(origin);
  const base = active ? require("./homeBase").homeBase(query,projectId,Date.now,{
    member:receipts?.member,
    async link(id,address,receiptKey) {
      if(!enabled() || !await receipts.member(id)) throw Error("Unavailable");
      if(receiptKey && !receipts.belongsTo(receiptKey,id))return "mismatch";
      if(!await save(query,id,address)) return "conflict";
      try {
        const capture={};
        const report=await sync(id,null,false,capture);
        if(receiptKey && capture.content){
          const receipt=await receipts.deliver(receiptKey,id,capture.content);
          return {result:"synced",receipt,summary:capture.summary};
        }
        return report.startsWith("Preview") || report.includes("Trait data unavailable") ? "pending" : "synced";
      } catch { return "pending"; }
    }
  }) : null;
  const assets = new Map([
    ["/", ["text/html; charset=utf-8", "verify.html"]],
    ["/wallet.js", ["application/javascript", "wallet.js"]],
    ["/icon.svg", ["image/svg+xml", "icon.svg"]],
  ]);
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https: wss:; img-src 'self' https: data: blob:; frame-src https://*.walletconnect.com https://*.reown.com; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    );
    function send(status, data) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    if (req.headers.host !== new URL(origin).host)
      return send(403, { error: "Invalid verification domain." });
    if (base && req.method==="GET" && req.url.split("?")[0]==="/discord/callback")
      return base.callback(req,res);
    if (base && req.url.startsWith("/base/")) return base(req,res,send);
    if (base && req.url === "/home-base" && req.method==="GET") {
      res.setHeader("X-Robots-Tag","noindex");
      return fs.readFile(__dirname+"/homeBase.html",(err,buf)=>{
        if(err) return send(503,{});
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});res.end(buf);
      });
    }
    if (preview) {
      if (req.url === "/" || !previewAllowed(process.env.HOLDER_TEST_USER)) {
        res.writeHead(req.method === "GET" && req.url === "/" ? 200 : 403, {
          "Content-Type": "text/plain; charset=utf-8",
        });
        return res.end(
          "Always Tired wallet verification is paused. Do not connect or sign. Close any outstanding wallet requests.",
        );
      }
      if (req.method === "GET" && req.url === (pilot ? "/pilot" : "/preview"))
        req.url = "/";
    }
    if (req.method === "GET" && assets.has(req.url)) {
      const [type, file] = assets.get(req.url);
      return fs.readFile(__dirname + "/" + file, (err, buf) => {
        if (err) return send(503, { error: "Unavailable" });
        res.writeHead(200, { "Content-Type": type });
        res.end(buf);
      });
    }
    if (
      req.method !== "POST" ||
      req.url !== "/auth" ||
      req.headers.origin !== origin ||
      req.headers["content-type"] !== "application/json"
    )
      return send(403, { error: "Invalid request." });
    try {
      let body = "";
      for await (const piece of req) {
        body += piece;
        if (body.length > 2048)
          return send(413, { error: "Request too large." });
      }
      const { key, address, sig } = JSON.parse(body);
      if (preview && (key === "check" || (!pilot && sig !== undefined)))
        return send(403, { error: "Verification paused." });
      if (key === "check" && !address && !sig) return send(200, { projectId });
      const { id, expires } = auth.get(key);
      if (preview && !previewAllowed(id))
        return send(403, { error: "Verification paused." });
      if (!address)
        return send(200, {
          id,
          expires,
          projectId,
          preview: preview && !pilot,
        });
      if (preview && !pilot)
        return send(200, {
          message: auth.message(key, address),
          preview: true,
        });
      if (!sig) return send(200, { message: auth.message(key, address) });
      auth.consume(key, address, sig);
      if (pilot) {
        const linked = await query(
          "SELECT 1 FROM at_signed_wallets WHERE discord_id=$1 AND address=$2",
          [id, getAddress(address).toLowerCase()],
        );
        if (!linked.length || !previewAllowed(id))
          return send(403, { error: "Use your previously verified wallet." });
        try {
          await sync(id, null, true);
          return send(200, { ok: true });
        } catch {
          return send(503, {
            error: "Role check incomplete. Return to Discord.",
          });
        }
      }
      try {
        if (!(await save(query, id, address)))
          return send(409, {
            error:
              "Already verified on another Discord account. Disconnect there first.",
          });
      } catch {
        return send(503, {
          error: "Could not save. Start again from Discord.",
        });
      }
      send(200, { ok: true });
      sync(id).catch(() => console.warn("Holder refresh pending"));
    } catch {
      send(400, {
        error: "Invalid or expired proof. Use Verify Wallet in Discord again.",
      });
    }
  });
  server.listen(Number(process.env.PORT || 3000));
  if (preview) {
    console.log(
      pilot
        ? "Private signed role test only."
        : "Private prompt test only. Proof processing disabled.",
      process.env.HOLDER_TEST_UNTIL,
    );
    return {
      server,
      preview: !pilot,
      issue: (id) =>
        previewAllowed(id)
          ? auth.issue(id).replace("/#", pilot ? "/pilot#" : "/preview#")
          : null,
    };
  }
  console.log(
    "Signed holder verification ready. WalletConnect configured:",
    !!projectId,
  );
  return { issue: auth.issue, websiteEnabled: !!receipts?.member, server };
}
module.exports = { previewAllowed, enabled, sessions, start, schema, save };
