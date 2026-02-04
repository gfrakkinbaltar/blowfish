#!/usr/bin/env bash
#
# blowfish CLI — Agent-friendly wrapper for Meteora DBC token launches
#
# Usage:
#   meteora-launch <command> [options]
#
# Commands:
#   create-config     Create a DBC configuration on-chain
#   create-pool       Create a DBC pool (includes config creation if needed)
#   check-status      Check pool status (migration progress, fees, etc.)
#   swap              Buy or sell tokens on a DBC pool
#   claim-fees        Claim accumulated trading fees
#   generate-keypair  Generate a new Solana keypair (+ optional devnet airdrop)
#   airdrop           Request devnet/localnet SOL airdrop
#   create-pool-studio  Create pool via meteora-invent studio (handles Irys upload)
#   help              Show this help message
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_DIR="$(dirname "$SCRIPT_DIR")"
LAUNCH_SCRIPT="$SCRIPT_DIR/launch.mjs"
METEORA_INVENT_DIR="${METEORA_INVENT_DIR:-./meteora-invent}"

# Default config path
DEFAULT_CONFIG="$SKILL_DIR/templates/dbc-config-template.jsonc"

# ============================================================
# Helpers
# ============================================================

show_help() {
  cat <<'EOF'
meteora-launch — Meteora DBC Token Launch CLI

COMMANDS:
  create-config         Create a DBC pool configuration on-chain
  create-pool           Create a DBC pool (token + bonding curve)
  create-pool-studio    Create pool via meteora-invent studio (handles image upload)
  check-status          Check DBC pool status
  swap                  Buy or sell tokens on a DBC bonding curve
  claim-fees            Claim accumulated trading fees
  generate-keypair      Generate a Solana keypair (with optional devnet airdrop)
  airdrop               Request devnet SOL airdrop
  help                  Show this help message

OPTIONS:
  --config <path>       Path to DBC config JSON/JSONC file (default: templates/dbc-config-template.jsonc)
  --base-mint <addr>    Base mint address (required for check-status, swap, claim-fees)
  --config-key <addr>   Existing config address (optional for create-pool)
  --network <net>       Network: devnet|mainnet (default: devnet)
  --output <path>       Output path for keypair (default: keys/deployer.json)
  --amount <num>        Amount for airdrop (default: 2 SOL)
  --dry-run             Simulate without executing transactions

EXAMPLES:
  # Generate a keypair and get devnet SOL
  meteora-launch generate-keypair --network devnet

  # Create a pool config + pool in one step
  meteora-launch create-pool --config my-token-config.json

  # Check pool progress
  meteora-launch check-status --config my-token-config.json --base-mint <MINT_ADDRESS>

  # Buy tokens
  meteora-launch swap --config my-token-config.json --base-mint <MINT_ADDRESS>

  # Claim trading fees
  meteora-launch claim-fees --config my-token-config.json --base-mint <MINT_ADDRESS>
EOF
}

# ============================================================
# Studio integration — uses meteora-invent's full pipeline
# ============================================================

create_pool_studio() {
  local config_file="${1:-}"

  if [ -z "$config_file" ]; then
    echo '{"success": false, "error": "Missing --config flag for studio pool creation"}'
    exit 1
  fi

  if [ ! -d "$METEORA_INVENT_DIR" ]; then
    echo '{"success": false, "error": "meteora-invent not found at '"$METEORA_INVENT_DIR"'. Clone it first: git clone https://github.com/MeteoraAg/meteora-invent.git"}'
    exit 1
  fi

  # Copy config to studio config location
  cp "$config_file" "$METEORA_INVENT_DIR/studio/config/dbc_config.jsonc"

  # Run the studio create-pool command
  cd "$METEORA_INVENT_DIR"
  pnpm studio dbc-create-pool 2>&1
}

# ============================================================
# Main router
# ============================================================

COMMAND="${1:-help}"
shift || true

# Parse flags
CONFIG=""
BASE_MINT=""
CONFIG_KEY=""
NETWORK="devnet"
OUTPUT=""
AMOUNT=""
DRY_RUN=""

while [ $# -gt 0 ]; do
  case "$1" in
    --config)
      CONFIG="$2"
      shift 2
      ;;
    --base-mint)
      BASE_MINT="$2"
      shift 2
      ;;
    --config-key)
      CONFIG_KEY="$2"
      shift 2
      ;;
    --network)
      NETWORK="$2"
      shift 2
      ;;
    --output)
      OUTPUT="$2"
      shift 2
      ;;
    --amount)
      AMOUNT="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    *)
      echo '{"success": false, "error": "Unknown option: '"$1"'"}'
      exit 1
      ;;
  esac
done

# Build node args
NODE_ARGS=()
[ -n "$CONFIG" ] && NODE_ARGS+=(--config "$CONFIG")
[ -n "$BASE_MINT" ] && NODE_ARGS+=(--base-mint "$BASE_MINT")
[ -n "$CONFIG_KEY" ] && NODE_ARGS+=(--config-key "$CONFIG_KEY")
[ -n "$NETWORK" ] && NODE_ARGS+=(--network "$NETWORK")
[ -n "$OUTPUT" ] && NODE_ARGS+=(--output "$OUTPUT")
[ -n "$AMOUNT" ] && NODE_ARGS+=(--amount "$AMOUNT")
[ -n "$DRY_RUN" ] && NODE_ARGS+=(--dry-run)

case "$COMMAND" in
  create-config|create-pool|check-status|swap|claim-fees|generate-keypair|airdrop)
    node "$LAUNCH_SCRIPT" "$COMMAND" "${NODE_ARGS[@]}"
    ;;
  create-pool-studio)
    create_pool_studio "$CONFIG"
    ;;
  help|--help|-h)
    show_help
    ;;
  *)
    echo '{"success": false, "error": "Unknown command: '"$COMMAND"'", "hint": "Run: meteora-launch help"}'
    exit 1
    ;;
esac
