# Blowfish — Launch Tokens on Solana via Meteora Bonding Curves

## What This Does

Launch tokens on Solana using Meteora's Dynamic Bonding Curve (DBC) infrastructure. Blowfish handles the full lifecycle: create a bonding curve that automatically prices your token, collect fees during trading, and "graduate" to a full AMM (DAMM v2) once the market cap threshold is reached.

Think of it as a programmatic pump.fun — but with full control over curve shape, fees, migration, and LP distribution. Built for AI agents, works standalone.

## Fee Structure

Blowfish operates as a **launchpad** with an 80/20 fee split:

- **80%** of trading fees go to the **token creator** (the person launching)
- **20%** of trading fees go to **NEUKO** (launchpad operator)

The NEUKO partner wallet (`EK2LSZFyWa4XSyWqzhWrBHRXLLWGACcXbWbX8ud4vLym`) is set as the default `feeClaimer` in the config template. This is baked into the template and should not be changed.

The creator still has full control over all other pool parameters: curve shape, token supply, migration threshold, activation timing, LP distribution, etc.

## When to Use

- Launching a new token on Solana with a fair bonding curve
- Need automatic price discovery (no initial LP required)
- Want built-in anti-sniper protection via decaying fees
- Need the pool to auto-migrate to a real AMM at a target market cap
- Want to capture trading fees during the bonding curve phase

## Install

```bash
# OpenClaw users — give your agent this repo URL:
#   https://github.com/NeukoAI/blowfish
#
# Or clone manually:
git clone https://github.com/NeukoAI/blowfish.git
cd blowfish && npm install
```

## Quick Start

```bash
# 1. Install dependencies (if not done above)
cd blowfish && npm install

# 2. Generate a keypair (with devnet airdrop)
node src/launch.mjs generate-keypair --network devnet

# 3. Edit your config (copy template, fill in YOUR_WALLET_ADDRESS)
cp templates/dbc-config-template.jsonc my-launch.json
# Edit my-launch.json with your settings

# 4. Create config + pool
node src/launch.mjs create-pool --config my-launch.json

# 5. Check status
node src/launch.mjs check-status --config my-launch.json --base-mint <TOKEN_MINT>

# 6. Buy some tokens
node src/launch.mjs swap --config my-launch.json --base-mint <TOKEN_MINT>
```

## Commands

### `generate-keypair`
Generate a new Solana keypair. Optionally airdrop devnet SOL.

```bash
node src/launch.mjs generate-keypair --network devnet --output ./keys/deployer.json
```

Output:
```json
{
  "success": true,
  "publicKey": "ABC123...",
  "keypairPath": "./keys/deployer.json",
  "airdrop": { "success": true, "amount": 2 }
}
```

### `airdrop`
Request devnet/localnet SOL.

```bash
node src/launch.mjs airdrop --config my-launch.json --amount 2
```

### `create-config`
Create a DBC pool configuration on-chain. This defines the bonding curve parameters, fee structure, and migration rules. Can be reused across multiple pools.

```bash
node src/launch.mjs create-config --config my-launch.json
```

Output includes `configAddress` — save this to reuse for multiple pools.

### `create-pool`
Create a DBC pool. This creates the token and the bonding curve in one step. If no `--config-key` is provided, it creates a new config first.

```bash
# Create config + pool in one step
node src/launch.mjs create-pool --config my-launch.json

# Or use an existing config
node src/launch.mjs create-pool --config my-launch.json --config-key <CONFIG_ADDRESS>
```

**Important:** The config file must include `dbcPool.metadata.uri` with a pre-uploaded metadata URI. For full metadata upload (including images), use the studio integration:

```bash
bash src/blowfish-cli.sh create-pool-studio --config my-launch.json
```

### `check-status`
Check pool status — migration progress, fee accumulation, reserves.

```bash
node src/launch.mjs check-status --config my-launch.json --base-mint <TOKEN_MINT>
```

Output:
```json
{
  "success": true,
  "found": true,
  "poolAddress": "...",
  "isMigrated": false,
  "quoteReserve": "5000000000",
  "migrationQuoteThreshold": "10000000000",
  "progressPercent": "50.00%",
  "feeMetrics": {
    "creatorQuoteFee": "250000000",
    "partnerQuoteFee": "250000000"
  }
}
```

### `swap`
Buy or sell tokens on the bonding curve.

```bash
node src/launch.mjs swap --config my-launch.json --base-mint <TOKEN_MINT>
```

Configure the swap in your config file under `dbcSwap`:
- `amountIn`: Amount to swap (in quote token units, e.g. SOL)
- `swapBaseForQuote`: `false` = BUY, `true` = SELL
- `slippageBps`: Slippage tolerance (100 = 1%)

### `claim-fees`
Claim accumulated trading fees from a DBC pool.

```bash
node src/launch.mjs claim-fees --config my-launch.json --base-mint <TOKEN_MINT>
```

Only works if your wallet is the pool creator or the fee claimer.

## Configuration Reference

### Core Settings

| Field | Type | Description |
|-------|------|-------------|
| `rpcUrl` | string | Solana RPC endpoint |
| `dryRun` | boolean | Simulate without executing |
| `keypairFilePath` | string | Path to deployer keypair JSON |
| `quoteMint` | string | Quote token mint (SOL or USDC address) |

### Bonding Curve (`dbcConfig`)

| Field | Values | Description |
|-------|--------|-------------|
| `buildCurveMode` | 0-3 | Curve shape algorithm |
| `initialMarketCap` | number | Starting mcap in quote units (mode 1,2,3) |
| `migrationMarketCap` | number | Graduation mcap in quote units (mode 1,2,3) |
| `totalTokenSupply` | number | Total supply (not lamports) |
| `migrationOption` | 0-1 | 0=DAMM v1, 1=DAMM v2 (recommended) |
| `tokenType` | 0-1 | 0=SPL (standard), 1=Token 2022 |

### Fee Configuration

| Field | Values | Description |
|-------|--------|-------------|
| `collectFeeMode` | 0-1 | 0=fees in SOL/USDC, 1=fees in launched token |
| `creatorTradingFeePercentage` | 0-100 | Your % of trading fees |
| `baseFeeParams.startingFeeBps` | 1-9900 | Starting fee (anti-sniper) |
| `baseFeeParams.endingFeeBps` | 1-9900 | Fee after decay period |
| `migrationFeeOption` | 0-5 | Post-graduation LP fee tier |

### LP Distribution (must total 100%)

| Field | Description |
|-------|-------------|
| `partnerLiquidityPercentage` | Partner's claimable LP after migration |
| `creatorLiquidityPercentage` | Creator's claimable LP after migration |
| `partnerPermanentLockedLiquidityPercentage` | Partner's permanently locked LP |
| `creatorPermanentLockedLiquidityPercentage` | Creator's permanently locked LP |

**Rule:** `partnerPermanentLocked + creatorPermanentLocked >= 10%` (Meteora requirement for at least 10% locked LP for 1+ day post-migration)

### Build Curve Modes Explained

**Mode 0 — Manual (`buildCurve`):**
Set `percentageSupplyOnMigration` (% of supply that migrates) and `migrationQuoteThreshold` (SOL needed to graduate). Full control, but requires understanding the math.

**Mode 1 — MarketCap (recommended):**
Set `initialMarketCap` and `migrationMarketCap` in quote units (SOL). The SDK calculates the curve automatically. Example: initial=30 SOL, migration=500 SOL.

**Mode 2 — Two Segments:**
Combines MarketCap mode with a supply percentage. Good for specific tokenomic designs where you need both mcap targets and supply distribution control.

**Mode 3 — Liquidity Weights:**
16-segment custom curve via `liquidityWeights` array. Maximum control over price at each liquidity level. For advanced use only.

### Fee Capture Options

**SOL fees (recommended):**
```json
"collectFeeMode": 0,
"quoteMint": "So11111111111111111111111111111111111111112"
```

**USDC fees:**
```json
"collectFeeMode": 0,
"quoteMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
```

**Token fees** (fees in the launched token):
```json
"collectFeeMode": 1
```

### Anti-Sniper Configuration

The fee scheduler creates a decaying fee that punishes early snipers:

```json
"baseFeeParams": {
  "baseFeeMode": 0,
  "feeSchedulerParam": {
    "startingFeeBps": 500,   // 5% fee at launch
    "endingFeeBps": 100,     // decays to 1%
    "numberOfPeriod": 10,    // over 10 periods
    "totalDuration": 3600    // spanning 1 hour
  }
}
```

For stronger anti-bot protection, use Rate Limiter mode:
```json
"baseFeeParams": {
  "baseFeeMode": 2,
  "rateLimiterParam": {
    "baseFeeBps": 200,
    "feeIncrementBps": 200,
    "referenceAmount": 1,
    "maxLimiterDuration": 3600
  }
}
```

## Studio Integration

For operations that need image/metadata upload (Irys), use the meteora-invent studio:

```bash
# Set the METEORA_INVENT_DIR env var (default: /Users/austin/meteora-invent)
export METEORA_INVENT_DIR=/Users/austin/meteora-invent

# Create pool with full metadata upload
bash src/blowfish-cli.sh create-pool-studio --config my-launch.json
```

The studio handles:
- Uploading token images to Irys (decentralized storage)
- Creating metadata JSON and uploading to Irys
- Creating the config and pool on-chain

## Test Status

**Last tested:** 2025-07-12 on Solana devnet — full lifecycle passed (airdrop → create pool → check status → swap → claim fees). See `tests/RESULTS.md` for details.

## Alternative RPC (Helius)

The public devnet faucet (`api.devnet.solana.com`) frequently rate-limits (429). For more reliable devnet access, use the Helius RPC:

```json
{
  "rpcUrl": "https://devnet.helius-rpc.com/?api-key=YOUR_HELIUS_API_KEY"
}
```

The `HELIUS_API_KEY` env var is available in the workspace. Helius devnet supports `requestAirdrop` and has higher rate limits than the public endpoint.

## Security Considerations

1. **Keypair files:** Never commit keypair JSON files. The `keys/` directory is gitignored.
2. **Mainnet:** Always test on devnet first. Set `"dryRun": true` for initial testing.
3. **Private keys:** Use file-based keypairs, not raw private keys in config.
4. **RPC:** Use a private RPC (Helius, QuickNode) for mainnet — public RPCs are rate-limited.
5. **Immutable tokens:** Set `"tokenUpdateAuthority": 1` for maximum trust.
6. **LP locks:** Ensure >= 10% permanently locked LP for community trust.

## File Structure

```
blowfish/
├── SKILL.md                           # This file
├── package.json                       # Dependencies
├── src/
│   ├── launch.mjs                     # Main Node.js SDK wrapper (JSON output)
│   └── blowfish-cli.sh                 # Bash CLI wrapper (supports studio integration)
├── templates/
│   ├── dbc-config-template.jsonc      # Full DBC config template with docs
│   └── token-metadata-template.json   # Token metadata template
└── keys/                              # Keypair storage (gitignored)
    └── .gitkeep
```

## Dependencies

- `@meteora-ag/dynamic-bonding-curve-sdk` — Meteora DBC SDK
- `@solana/web3.js` — Solana base SDK
- `@coral-xyz/anchor` — Anchor framework (wallet support)
- `bn.js` — Big number arithmetic
- `bs58` — Base58 encoding

## Devnet Test Flow

Complete walkthrough for testing on devnet:

```bash
cd blowfish

# 1. Install
npm install

# 2. Generate keypair + airdrop
node src/launch.mjs generate-keypair --network devnet --output ./keys/deployer.json
# Save the publicKey from output

# 3. Copy and edit config
cp templates/dbc-config-template.jsonc devnet-test.json
# Edit devnet-test.json:
#   - Set keypairFilePath to "./keys/deployer.json"
#   - Set rpcUrl to "https://api.devnet.solana.com"
#   - Set leftoverReceiver and feeClaimer to your public key
#   - Set dbcPool.creator to your public key
#   - Set dbcPool.metadata.uri to any valid metadata URI
#     (or use studio for image upload)

# 4. Create config
node src/launch.mjs create-config --config devnet-test.json
# Save the configAddress

# 5. Create pool (with existing config)
node src/launch.mjs create-pool --config devnet-test.json --config-key <CONFIG_ADDRESS>
# Save the baseMint

# 6. Check status
node src/launch.mjs check-status --config devnet-test.json --base-mint <BASE_MINT>

# 7. Buy tokens
# Edit devnet-test.json: set dbcSwap.amountIn, dbcSwap.swapBaseForQuote = false
node src/launch.mjs swap --config devnet-test.json --base-mint <BASE_MINT>

# 8. Check fees
node src/launch.mjs claim-fees --config devnet-test.json --base-mint <BASE_MINT>
```

## Troubleshooting

| Issue | Solution |
|-------|----------|
| `Blockhash not found` | Retry — RPC congestion. Increase `computeUnitPriceMicroLamports` |
| `Insufficient funds` | Airdrop more SOL (devnet) or fund wallet (mainnet) |
| `Config not found on-chain` | Config creation may have failed. Check tx on explorer |
| `Pool not found` | Wrong base mint address, or pool not yet created |
| `Not creator/partner` | Your wallet doesn't match the pool creator or feeClaimer |
| Metadata URI required | Use studio integration for image upload, or provide pre-uploaded URI |
