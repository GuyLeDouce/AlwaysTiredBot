# Discord holder roles

Add Wallet and /verify open a private Discord form for a public Ethereum address. The bot checks NFT ownership at that address. Anyone can paste a public address, so this cannot prove that a member controls it. Keep sensitive access and payouts independent of these roles. Duplicate links across accounts are blocked. Moderators should review disputed links.

Refresh Roles or /holders checks all linked addresses. Manage Wallets or /holders remove:ADDRESS removes an address. Addresses from the previous signed flow are imported once. Legacy image lookup links remain separate.

Configure HOLDER_RPC_URL for Ethereum mainnet and HOLDER_NFT_KEY for Alchemy. No public web server is necessary. Keep HOLDER_ROLES_LIVE=false while MEE6 handles roles. Before cutover check the bot role hierarchy and test role changes in isolation. Run node --test *.test.js.
