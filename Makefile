.PHONY: test demo devnet solver deploy verify report web

test:        ## Foundry unit + fuzz tests
	cd contracts && forge test

demo:        ## local devnet, all six scenarios, latency report, solver bot, web app (no faucets)
	./scripts/demo.sh

devnet:      ## local devnet + Reactive emulator only
	./scripts/local-devnet.sh

deploy:      ## deploy and wire on Lasna + Base Sepolia + Unichain Sepolia (needs .env)
	./scripts/deploy-testnet.sh

verify:      ## (re)verify deployed sources on Sourcify (+ Basescan/Uniscan with ETHERSCAN_API_KEY)
	./scripts/verify-testnet.sh

report:      ## latency table from harness/runs/testnet
	cd harness && pnpm report

solver:      ## reference solver bot (SNAPBACK_NETWORK=local for the devnet)
	cd harness && pnpm solver

web:         ## site + wallet app on http://localhost:5174
	cd web && pnpm dev
