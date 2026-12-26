# Always Tired holder preview

Use Verify Wallet or /verify to receive a private five-minute link. Confirm the Discord ID before signing the Ethereum login message. Standard Ethereum accounts are supported. Contract wallet signature checks are not included.

Wallet Lookup accepts a public address for one private result. No lookup is stored or used to grant roles. Members must verify each wallet again, including previous links. Manage Wallets and /holders remove:ADDRESS affect only the caller's signed wallets.

Run npm run build before npm start with Node 22.12+ and a single bot replica. Configure VERIFY_ORIGIN with the HTTPS origin, PORT for the web listener, WALLETCONNECT_PROJECT_ID with the public WalletConnect project ID, HOLDER_RPC_URL for Ethereum mainnet and HOLDER_NFT_KEY for Alchemy. Allow the exact origin in the WalletConnect dashboard. Without an ID only injected browser wallets are available. Login links expire on process restart.

Keep HOLDER_ROLES_LIVE=false during MEE6 testing. Use node --test *.test.js. Compare a multi-wallet collector, a nonholder and a holder with trait roles against independent holdings before enabling changes. Check bot role ordering and test role changes in isolation. MEE6-only assignments are not automatically migrated.
