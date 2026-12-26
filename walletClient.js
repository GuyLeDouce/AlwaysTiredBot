if (location.pathname === "/home-base") { homeLogin(); } else {
const previewPath = location.pathname === "/preview";
const key = location.hash.slice(1);
history.replaceState(null, "", "/");
const el = (id) => document.getElementById(id);
const status = el("status"),
  wc = el("wc"),
  local = el("local"),
  sign = el("sign");
const origin = location.origin;
const handoff = el("handoff");
function walletReady() {
  if (!window.ethereum?.request || !config?.id || address) return;
  local.hidden = false;
  if (window.ethereum.isCoinbaseWallet)
    local.textContent = "Use browser wallet (Coinbase)";
}
window.addEventListener("ethereum#initialized", walletReady);
window.addEventListener("pageshow", walletReady);
document.addEventListener("visibilitychange", walletReady);
let config, provider, address, remote;
async function post(payload = {}) {
  const res = await fetch("/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, ...payload }),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error);
  return data;
}
function busy(flag) {
  for (const b of [wc, local, sign]) b.disabled = flag;
}
async function connect(useRemote) {
  busy(true);
  try {
    status.textContent = "Choose your Ethereum wallet.";
    if (useRemote) {
      const { EthereumProvider } =
        await import("@walletconnect/ethereum-provider");
      remote ??= await EthereumProvider.init({
        projectId: config.projectId,
        chains: [1],
        showQrModal: true,
        methods: ["personal_sign"],
        optionalMethods: ["personal_sign"],
        events: ["accountsChanged", "chainChanged"],
        metadata: {
          name: "Always Tired",
          description: "Discord holder verification",
          url: origin,
          icons: [origin + "/icon.svg"],
        },
      });
      provider = remote;
      if (!remote.session) await remote.connect();
    } else provider = window.ethereum;
    const accounts = await provider.request({
      method: useRemote ? "eth_accounts" : "eth_requestAccounts",
    });
    address = accounts[0];
    if (!address) throw Error();
    wc.hidden = local.hidden = true;
    if (handoff) handoff.hidden = true;
    if (key === "check") {
      status.textContent =
        "Connection successful. No Discord account was linked.";
      if (remote?.session) await remote.disconnect();
      return;
    }
    sign.hidden = false;
    status.textContent =
      "Connected · " +
      address.slice(0, 6) +
      "…" +
      address.slice(-4) +
      ". Confirm your Discord ID before signing.";
  } catch {
    status.textContent =
      "Connection cancelled or unavailable. Try again from your wallet browser.";
  } finally {
    busy(false);
  }
}
sign.onclick = async () => {
  busy(true);
  try {
    const { message } = await post({ address });
    const hex =
      "0x" +
      Array.from(new TextEncoder().encode(message), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join("");
    if (previewPath !== !!config.preview) throw Error();
    status.textContent = config.preview
      ? "Check for a warning and cancel in MetaMask. Do not sign."
      : "Confirm the message in your wallet.";
    const sig = await provider.request({
      method: "personal_sign",
      params: [hex, address],
    });
    if (config.preview) {
      status.textContent =
        "Test ended. No signature submitted. Close this tab.";
      return;
    }
    await post({ address, sig });
    sign.hidden = true;
    status.textContent =
      "Verified. Return to Discord and choose Refresh Roles.";
    if (remote?.session) remote.disconnect().catch(() => {});
  } catch (e) {
    status.textContent = config?.preview
      ? "Test ended. No signature submitted. Close this tab."
      : e.code === 4001
        ? "Signature cancelled. You can retry."
        : e.message?.startsWith("Already verified")
          ? e.message
          : "Verification incomplete. Start again in Discord if the link expired.";
  } finally {
    if (config?.preview) {
      sign.hidden = true;
      if (remote?.session) remote.disconnect().catch(() => {});
    }
    busy(false);
  }
};
wc.onclick = () => connect(true);
local.onclick = () => connect(false);
async function init() {
  if (previewPath) {
    document.querySelector("h1").textContent = "MetaMask warning test";
    document.querySelector("main p").textContent =
      "Look for a warning, then cancel. Do not sign or acknowledge any alert.";
    document.querySelector("main > small").textContent =
      "This test cannot link a wallet or change roles.";
    sign.textContent = "Open prompt to inspect";
  }
  if (key === "check") {
    document.querySelector("h1").textContent = "WalletConnect test";
    document.querySelector("main p").textContent =
      "Check wallet compatibility without signing or linking a Discord account.";
    try {
      config = await post();
      wc.hidden = !config.projectId;
      status.textContent = wc.hidden
        ? "WalletConnect unavailable."
        : "This test disconnects after pairing.";
    } catch {
      status.textContent = "Test unavailable.";
    }
    return;
  }
  if (!/^[a-f0-9]{48}$/.test(key)) {
    status.textContent =
      "Missing private code. Go back to Discord and tap Verify Wallet. Use Copy private link on the page to switch browsers.";
    return;
  }
  try {
    config = await post();
    if (previewPath !== !!config.preview) throw Error();
    document.querySelector("section").hidden = false;
    document.querySelector("strong").textContent = config.id;
    wc.hidden = !config.projectId;
    walletReady();
    for (const ms of [300, 1000, 3000]) setTimeout(walletReady, ms);
    if (handoff && !previewPath && location.pathname === "/") {
      handoff.hidden = false;
      el("copy").onclick = async () => {
        const feedback = el("feedback");
        if (Date.now() >= config.expires) {
          feedback.textContent = "Expired. Request a new link in Discord.";
          return;
        }
        try {
          await navigator.clipboard.writeText(origin + "/#" + key);
          feedback.textContent = "Copied. Paste only in your wallet’s dapp browser. Never share it.";
        } catch {
          feedback.textContent = "Copy blocked. Long-press Verify Wallet in your private Discord reply and copy that link.";
        }
      };
    }
    status.textContent =
      wc.hidden && local.hidden
        ? "Open your private Discord link in a wallet browser."
        : "Use this link within five minutes. Keep it private.";
  } catch {
    status.textContent = "Link unavailable. Request a new one in Discord.";
  }
}
init();
}
async function homeLogin(){
 const key=location.hash.slice(1);
 history.replaceState(null,"","/home-base");
 const msg=document.querySelector("#msg"),pair=document.querySelector("#pair"),login=document.querySelector("#login");
 async function request(data={}){
   const res=await fetch("/base/wallet",{method:"POST",headers:{"Content-Type":"text/plain"},body:JSON.stringify({key,...data})});
   if(!res.ok)throw Error();
   return res.json();
 }
 let cfg,p,address;
 const fail=()=>{msg.textContent="Session expired or unavailable. Return to Home Base to start again."};
 try{cfg=await request()}catch{return fail()}
 const wc=cfg.mode==="wc";
 pair.textContent=wc?"Connect with WalletConnect":"Use browser wallet";
 pair.hidden=false;msg.textContent="This session lasts five minutes.";
 pair.onclick=async()=>{
   pair.disabled=true;
   try{
     if(wc){
       const {EthereumProvider}=await import("@walletconnect/ethereum-provider");
       p??=await EthereumProvider.init({projectId:cfg.projectId,chains:[1],showQrModal:true,methods:["personal_sign"],optionalMethods:["personal_sign"],events:["accountsChanged","chainChanged"],metadata:{name:"Always Tired",description:"Home Base sign-in",url:location.origin,icons:[location.origin+"/icon.svg"]}});
       if(!p.session)await p.connect();
     }else p=window.ethereum;
     const [a]=await p.request({method:wc?"eth_accounts":"eth_requestAccounts"});
     if(!/^0x[0-9a-f]{40}$/i.test(a))throw Error();
     address=a;
     pair.hidden=true;login.hidden=false;
     msg.textContent="Confirm this account before signing: "+a;
   }catch{msg.textContent="Wallet unavailable or connection cancelled. Retry or return to Home Base.";pair.disabled=false}
 };
 login.onclick=async()=>{
   login.disabled=true;
   try{
     const chain=wc?p.chainId:await p.request({method:"eth_chainId"});
     if(Number(chain)!==1){msg.textContent="Switch to Ethereum mainnet and try again.";login.disabled=false;return}
     const {message}=await request({address});
     const hex="0x"+Array.from(new TextEncoder().encode(message),b=>b.toString(16).padStart(2,"0")).join("");
     const signature=await p.request({method:"personal_sign",params:[hex,address]});
     const {url}=await request({address,signature});
     if(wc&&p.session)await Promise.race([p.disconnect().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,1500))]);
     location.replace(url);
   }catch{msg.textContent="Sign-in cancelled or incomplete. Return to Home Base and retry. Never override a warning."}
 };
}
