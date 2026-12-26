const previewPath = location.pathname === "/preview";
const key = location.hash.slice(1);
history.replaceState(null, "", "/");
const el = (id) => document.getElementById(id);
const status = el("status"),
  wc = el("wc"),
  local = el("local"),
  sign = el("sign");
const origin = location.origin;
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
      "Start in Discord with Verify Wallet to get a private link.";
    return;
  }
  try {
    config = await post();
    if (previewPath !== !!config.preview) throw Error();
    document.querySelector("section").hidden = false;
    document.querySelector("strong").textContent = config.id;
    wc.hidden = !config.projectId;
    local.hidden = !window.ethereum;
    status.textContent =
      wc.hidden && local.hidden
        ? "Open your private Discord link in a wallet browser."
        : "Use this link within five minutes. Keep it private.";
  } catch {
    status.textContent = "Link unavailable. Request a new one in Discord.";
  }
}
init();
