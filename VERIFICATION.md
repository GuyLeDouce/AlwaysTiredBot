# Always Tired holder verification

Keep VERIFY_ORIGIN unset to disable. For preview, set VERIFY_ORIGIN to a dedicated HTTPS origin without a path and HOLDER_RPC_URL to an Ethereum mainnet RPC. Route the origin to PORT (default 3000). Use the bot's existing PostgreSQL connection. Run node --test verification.test.js.

Use /verify once per wallet. Open the private link in an injected wallet browser and confirm your Discord ID before signing. Links expire after five minutes, on restart or on reissue. Only standard Ethereum signing accounts are supported. /holders refreshes totals and /holders remove:ADDRESS disconnects one wallet. Legacy lookup addresses never establish ownership.

Preview writes verified links but leaves roles alone. Test with a holder and nonholder, two accounts attempting the same wallet, wallet removal and an RPC outage. Before enabling writes, place the bot above the 12 holder tiers with Manage Roles. Disable overlapping MEE6 rules at cutover. Set HOLDER_ROLES_LIVE=true and restart for hourly updates plus immediate sync. Existing MEE6-only members retain roles until verified or manually reviewed. No trait or staff roles are managed. Disable writes by removing HOLDER_ROLES_LIVE and restarting. Existing assignments remain.

Use one bot instance. Limit requests at the HTTPS proxy. Review database retention and restrict access to wallet associations.
