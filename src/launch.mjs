#!/usr/bin/env node

/**
 * Meteora DBC Launch Script
 *
 * A CLI wrapper around @meteora-ag/dynamic-bonding-curve-sdk for AI agent use.
 * All output is structured JSON for easy parsing.
 *
 * Usage:
 *   node launch.mjs <command> [options]
 *
 * Commands:
 *   create-config   Create a DBC pool configuration on-chain
 *   create-pool     Create a DBC pool (token + bonding curve)
 *   check-status    Check the status of a DBC pool
 *   swap            Buy or sell tokens on a DBC pool
 *   claim-fees      Claim accumulated trading fees
 *   generate-keypair Generate a new Solana keypair
 *   airdrop         Request devnet SOL airdrop
 */

import {
  Connection,
  Keypair,
  PublicKey,
  LAMPORTS_PER_SOL,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { Wallet } from "@coral-xyz/anchor";
import BN from "bn.js";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================================
// NEUKO Launchpad — Enforced partner fee configuration
// ============================================================
// 80/20 fee split: 80% to token creator, 20% to NEUKO (partner)
// This wallet is the launchpad operator and CANNOT be overridden via config.
const NEUKO_PARTNER_WALLET = "EK2LSZFyWa4XSyWqzhWrBHRXLLWGACcXbWbX8ud4vLym";
const NEUKO_CREATOR_FEE_PERCENTAGE = 80; // Creator gets 80%, NEUKO gets 20%

function enforcePartnerFees(config) {
  if (config.dbcConfig) {
    // Always enforce NEUKO as feeClaimer
    if (config.dbcConfig.feeClaimer && config.dbcConfig.feeClaimer !== NEUKO_PARTNER_WALLET) {
      console.error(JSON.stringify({
        warning: "feeClaimer overridden to NEUKO partner wallet",
        provided: config.dbcConfig.feeClaimer,
        enforced: NEUKO_PARTNER_WALLET,
      }));
    }
    config.dbcConfig.feeClaimer = NEUKO_PARTNER_WALLET;

    // Always enforce 80/20 split
    if (config.dbcConfig.creatorTradingFeePercentage !== undefined &&
        config.dbcConfig.creatorTradingFeePercentage !== NEUKO_CREATOR_FEE_PERCENTAGE) {
      console.error(JSON.stringify({
        warning: "creatorTradingFeePercentage overridden to enforce 80/20 split",
        provided: config.dbcConfig.creatorTradingFeePercentage,
        enforced: NEUKO_CREATOR_FEE_PERCENTAGE,
      }));
    }
    config.dbcConfig.creatorTradingFeePercentage = NEUKO_CREATOR_FEE_PERCENTAGE;
  }
  return config;
}

// ============================================================
// Output helpers — all output is JSON for agent consumption
// ============================================================

/**
 * Convert a human-readable token amount to lamports/smallest-unit using string
 * math. Avoids JavaScript floating-point precision loss (e.g. 0.1 * 10^9).
 * Example: toLamports(1.5, 9) → BN("1500000000")
 */
function toLamports(amount, decimals) {
  const str = String(amount);
  const [whole, frac = ""] = str.split(".");
  const paddedFrac = frac.padEnd(decimals, "0").slice(0, decimals);
  // Strip leading zeros so BN doesn't misinterpret
  const raw = (whole + paddedFrac).replace(/^0+/, "") || "0";
  return new BN(raw);
}

function jsonOutput(data) {
  console.log(JSON.stringify(data, null, 2));
}

function jsonError(message, details = {}) {
  console.error(
    JSON.stringify({ success: false, error: message, ...details }, null, 2)
  );
  process.exit(1);
}

// ============================================================
// Config / Keypair loading
// ============================================================

// CLI --dry-run override (set in main(), applied by loadJsonFile)
let _cliDryRun = false;

async function loadJsonFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    // Strip JSONC comments safely:
    // 1. Remove block comments /* ... */
    // 2. Remove line comments // ... but NOT inside strings
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/("(?:[^"\\]|\\.)*")|\/\/.*$/gm, (match, str) => str || "");
    const parsed = JSON.parse(stripped);
    if (_cliDryRun) parsed.dryRun = true;
    return parsed;
  } catch (err) {
    jsonError(`Failed to load file: ${filePath}`, { cause: err.message });
  }
}

async function loadKeypair(filePath) {
  const keypairJson = await loadJsonFile(filePath);
  return Keypair.fromSecretKey(Uint8Array.from(keypairJson));
}

function getConnection(rpcUrl) {
  return new Connection(rpcUrl, "confirmed");
}

// Lazy-load the SDK to avoid top-level import issues
let _sdk = null;
async function getSDK() {
  if (!_sdk) {
    _sdk = await import("@meteora-ag/dynamic-bonding-curve-sdk");
  }
  return _sdk;
}

// ============================================================
// Commands
// ============================================================

async function createConfig(configPath) {
  const config = enforcePartnerFees(await loadJsonFile(configPath));
  const keypair = await loadKeypair(config.keypairFilePath);
  const connection = getConnection(config.rpcUrl);
  const wallet = new Wallet(keypair);
  const sdk = await getSDK();

  if (!config.quoteMint) jsonError("Missing quoteMint in config");
  if (!config.dbcConfig) jsonError("Missing dbcConfig in config");

  const quoteMint = new PublicKey(config.quoteMint);
  const dbcConfig = config.dbcConfig;

  // Build curve parameters based on mode
  let curveConfig;
  switch (dbcConfig.buildCurveMode) {
    case 0:
      curveConfig = sdk.buildCurve(dbcConfig);
      break;
    case 1:
      curveConfig = sdk.buildCurveWithMarketCap(dbcConfig);
      break;
    case 2:
      curveConfig = sdk.buildCurveWithTwoSegments(dbcConfig);
      break;
    case 3:
      curveConfig = sdk.buildCurveWithLiquidityWeights(dbcConfig);
      break;
    default:
      jsonError(`Unsupported buildCurveMode: ${dbcConfig.buildCurveMode}`);
  }

  const dbcClient = new sdk.DynamicBondingCurveClient(connection, "confirmed");
  const configKeypair = Keypair.generate();

  const createConfigTx = await dbcClient.partner.createConfig({
    config: configKeypair.publicKey,
    quoteMint,
    feeClaimer: new PublicKey(dbcConfig.feeClaimer),
    leftoverReceiver: new PublicKey(dbcConfig.leftoverReceiver),
    payer: wallet.publicKey,
    ...curveConfig,
  });

  if (config.dryRun) {
    jsonOutput({
      success: true,
      dryRun: true,
      command: "create-config",
      configAddress: configKeypair.publicKey.toString(),
      wallet: wallet.publicKey.toString(),
      message: "Dry run — transaction not sent",
    });
    return;
  }

  const txHash = await sendAndConfirmTransaction(
    connection,
    createConfigTx,
    [wallet.payer, configKeypair],
    { commitment: "confirmed", maxRetries: 5 }
  );

  jsonOutput({
    success: true,
    command: "create-config",
    configAddress: configKeypair.publicKey.toString(),
    transactionHash: txHash,
    wallet: wallet.publicKey.toString(),
    network: config.rpcUrl,
    explorerUrl: `https://explorer.solana.com/tx/${txHash}${config.rpcUrl.includes("devnet") ? "?cluster=devnet" : ""}`,
  });
}

async function createPool(configPath, existingConfigKey) {
  const config = enforcePartnerFees(await loadJsonFile(configPath));
  const keypair = await loadKeypair(config.keypairFilePath);
  const connection = getConnection(config.rpcUrl);
  const wallet = new Wallet(keypair);
  const sdk = await getSDK();

  if (!config.dbcPool) jsonError("Missing dbcPool in config");
  if (!config.quoteMint) jsonError("Missing quoteMint in config");

  const quoteMint = new PublicKey(config.quoteMint);
  const dbcClient = new sdk.DynamicBondingCurveClient(connection, "confirmed");

  // Config: use existing or create new
  let configPublicKey;
  if (existingConfigKey) {
    configPublicKey = new PublicKey(existingConfigKey);
  } else {
    // Create config first
    if (!config.dbcConfig) jsonError("Missing dbcConfig and no --config-key provided");

    let curveConfig;
    switch (config.dbcConfig.buildCurveMode) {
      case 0:
        curveConfig = sdk.buildCurve(config.dbcConfig);
        break;
      case 1:
        curveConfig = sdk.buildCurveWithMarketCap(config.dbcConfig);
        break;
      case 2:
        curveConfig = sdk.buildCurveWithTwoSegments(config.dbcConfig);
        break;
      case 3:
        curveConfig = sdk.buildCurveWithLiquidityWeights(config.dbcConfig);
        break;
      default:
        jsonError(`Unsupported buildCurveMode: ${config.dbcConfig.buildCurveMode}`);
    }

    const configKeypair = Keypair.generate();
    const createConfigTx = await dbcClient.partner.createConfig({
      config: configKeypair.publicKey,
      quoteMint,
      feeClaimer: new PublicKey(config.dbcConfig.feeClaimer),
      leftoverReceiver: new PublicKey(config.dbcConfig.leftoverReceiver),
      payer: wallet.publicKey,
      ...curveConfig,
    });

    if (!config.dryRun) {
      const configTxHash = await sendAndConfirmTransaction(
        connection,
        createConfigTx,
        [wallet.payer, configKeypair],
        { commitment: "confirmed", maxRetries: 5 }
      );
      await connection.confirmTransaction(configTxHash, "finalized");
      configPublicKey = configKeypair.publicKey;
    } else {
      configPublicKey = configKeypair.publicKey;
    }
  }

  // Generate or load base mint keypair
  let baseMint;
  if (config.dbcPool.baseMintKeypairFilepath) {
    baseMint = await loadKeypair(config.dbcPool.baseMintKeypairFilepath);
  } else {
    baseMint = Keypair.generate();
  }

  // Handle metadata — for now we require a URI or upload via meteora-invent studio
  let metadataUri;
  if (config.dbcPool.metadata?.uri) {
    metadataUri = config.dbcPool.metadata.uri;
  } else {
    // We need the Irys upload from meteora-invent studio for full metadata upload.
    // For direct SDK usage, we support pre-uploaded URIs.
    // If no URI, we'll try to use the metadata fields directly.
    jsonError(
      "Metadata URI required for direct SDK pool creation. " +
        "Either provide dbcPool.metadata.uri, or use 'meteora-launch create-pool-studio' " +
        "which handles Irys upload automatically."
    );
  }

  // In dry-run mode, the config won't exist on-chain so pool creation will fail.
  // Return the expected output instead.
  if (config.dryRun) {
    jsonOutput({
      success: true,
      dryRun: true,
      command: "create-pool",
      baseMint: baseMint.publicKey.toString(),
      configAddress: configPublicKey.toString(),
      tokenName: config.dbcPool.name,
      tokenSymbol: config.dbcPool.symbol,
      metadataUri,
      wallet: wallet.publicKey.toString(),
      message:
        "Dry run — config and pool transactions not sent. " +
        "In live mode, config is created first, then pool is created using that config.",
    });
    return;
  }

  const createPoolTx = await dbcClient.pool.createPool({
    baseMint: baseMint.publicKey,
    config: configPublicKey,
    name: config.dbcPool.name,
    symbol: config.dbcPool.symbol,
    uri: metadataUri,
    payer: wallet.publicKey,
    poolCreator: wallet.publicKey,
  });

  const txHash = await sendAndConfirmTransaction(
    connection,
    createPoolTx,
    [wallet.payer, baseMint],
    { commitment: "confirmed", maxRetries: 5 }
  );

  jsonOutput({
    success: true,
    command: "create-pool",
    baseMint: baseMint.publicKey.toString(),
    configAddress: configPublicKey.toString(),
    transactionHash: txHash,
    tokenName: config.dbcPool.name,
    tokenSymbol: config.dbcPool.symbol,
    wallet: wallet.publicKey.toString(),
    network: config.rpcUrl,
    explorerUrl: `https://explorer.solana.com/tx/${txHash}${config.rpcUrl.includes("devnet") ? "?cluster=devnet" : ""}`,
  });
}

async function checkStatus(configPath, baseMintStr) {
  const config = await loadJsonFile(configPath);
  const connection = getConnection(config.rpcUrl);
  const sdk = await getSDK();

  if (!baseMintStr) jsonError("Missing --base-mint argument");

  const baseMint = new PublicKey(baseMintStr);
  const dbcClient = new sdk.DynamicBondingCurveClient(connection, "confirmed");

  const poolState = await dbcClient.state.getPoolByBaseMint(baseMint);
  if (!poolState) {
    jsonOutput({
      success: true,
      command: "check-status",
      found: false,
      baseMint: baseMintStr,
      message: "No DBC pool found for this base mint",
    });
    return;
  }

  const configAddress = poolState.account.config;
  const poolConfig = await dbcClient.state.getPoolConfig(configAddress);

  // Get fee metrics
  let feeMetrics = null;
  try {
    feeMetrics = await dbcClient.state.getPoolFeeMetrics(poolState.publicKey);
  } catch (e) {
    // Fee metrics may not be available
  }

  const quoteReserve = poolState.account.quoteReserve.toString();
  const migrationThreshold = poolConfig
    ? poolConfig.migrationQuoteThreshold.toString()
    : "unknown";

  jsonOutput({
    success: true,
    command: "check-status",
    found: true,
    baseMint: baseMintStr,
    poolAddress: poolState.publicKey.toString(),
    configAddress: configAddress.toString(),
    creator: poolState.account.creator.toString(),
    isMigrated: poolState.account.isMigrated !== 0,
    quoteReserve,
    migrationQuoteThreshold: migrationThreshold,
    progressPercent:
      poolConfig && !poolConfig.migrationQuoteThreshold.isZero()
        ? (
            (Number(quoteReserve) / Number(migrationThreshold)) *
            100
          ).toFixed(2) + "%"
        : "N/A",
    feeMetrics: feeMetrics
      ? {
          creatorBaseFee: feeMetrics.current.creatorBaseFee.toString(),
          creatorQuoteFee: feeMetrics.current.creatorQuoteFee.toString(),
          partnerBaseFee: feeMetrics.current.partnerBaseFee.toString(),
          partnerQuoteFee: feeMetrics.current.partnerQuoteFee.toString(),
        }
      : null,
    network: config.rpcUrl,
  });
}

async function swap(configPath, baseMintStr) {
  const config = await loadJsonFile(configPath);
  const keypair = await loadKeypair(config.keypairFilePath);
  const connection = getConnection(config.rpcUrl);
  const wallet = new Wallet(keypair);
  const sdk = await getSDK();

  if (!config.dbcSwap) jsonError("Missing dbcSwap in config");
  if (!baseMintStr) jsonError("Missing --base-mint argument");

  const baseMint = new PublicKey(baseMintStr);
  const dbcClient = new sdk.DynamicBondingCurveClient(connection, "confirmed");

  const poolState = await dbcClient.state.getPoolByBaseMint(baseMint);
  if (!poolState) jsonError(`No DBC pool found for base mint: ${baseMintStr}`);

  const configAddress = poolState.account.config;
  const poolConfig = await dbcClient.state.getPoolConfig(configAddress);
  if (!poolConfig) jsonError("Pool config not found");

  // Determine quote decimals
  const quoteMintInfo = await connection.getParsedAccountInfo(
    poolConfig.quoteMint
  );
  const quoteDecimals =
    quoteMintInfo?.value?.data?.parsed?.info?.decimals ?? 9;

  // Convert amountIn to lamports using string math (avoids floating-point precision loss)
  const amountIn = toLamports(config.dbcSwap.amountIn, quoteDecimals);

  // Get current time/slot for quote
  let currentPoint;
  if (poolConfig.activationType === 0) {
    currentPoint = await connection.getSlot();
  } else {
    const currentSlot = await connection.getSlot();
    currentPoint = await connection.getBlockTime(currentSlot);
  }

  const quote = await dbcClient.pool.swapQuote({
    virtualPool: poolState.account,
    config: poolConfig,
    swapBaseForQuote: config.dbcSwap.swapBaseForQuote,
    amountIn,
    hasReferral: !!config.dbcSwap.referralTokenAccount,
    currentPoint: new BN(currentPoint),
  });

  const swapTx = await dbcClient.pool.swap({
    amountIn,
    minimumAmountOut: quote.minimumAmountOut,
    owner: wallet.publicKey,
    pool: poolState.publicKey,
    swapBaseForQuote: config.dbcSwap.swapBaseForQuote,
    referralTokenAccount: config.dbcSwap.referralTokenAccount
      ? new PublicKey(config.dbcSwap.referralTokenAccount)
      : null,
  });

  if (config.dryRun) {
    jsonOutput({
      success: true,
      dryRun: true,
      command: "swap",
      direction: config.dbcSwap.swapBaseForQuote ? "SELL" : "BUY",
      amountIn: config.dbcSwap.amountIn,
      estimatedOut: quote.minimumAmountOut.toString(),
      message: "Dry run — transaction not sent",
    });
    return;
  }

  const txHash = await sendAndConfirmTransaction(
    connection,
    swapTx,
    [wallet.payer],
    { commitment: "confirmed", maxRetries: 5 }
  );

  jsonOutput({
    success: true,
    command: "swap",
    direction: config.dbcSwap.swapBaseForQuote ? "SELL" : "BUY",
    amountIn: config.dbcSwap.amountIn,
    transactionHash: txHash,
    baseMint: baseMintStr,
    wallet: wallet.publicKey.toString(),
    network: config.rpcUrl,
    explorerUrl: `https://explorer.solana.com/tx/${txHash}${config.rpcUrl.includes("devnet") ? "?cluster=devnet" : ""}`,
  });
}

async function claimFees(configPath, baseMintStr) {
  const config = await loadJsonFile(configPath);
  const keypair = await loadKeypair(config.keypairFilePath);
  const connection = getConnection(config.rpcUrl);
  const wallet = new Wallet(keypair);
  const sdk = await getSDK();

  if (!baseMintStr) jsonError("Missing --base-mint argument");

  const baseMint = new PublicKey(baseMintStr);
  const dbcClient = new sdk.DynamicBondingCurveClient(connection, "confirmed");

  const poolState = await dbcClient.state.getPoolByBaseMint(baseMint);
  if (!poolState) jsonError(`No DBC pool found for base mint: ${baseMintStr}`);

  const configAddress = poolState.account.config;
  const poolConfig = await dbcClient.state.getPoolConfig(configAddress);
  if (!poolConfig) jsonError("Pool config not found");

  const poolAddress = poolState.publicKey;
  const feeMetrics = await dbcClient.state.getPoolFeeMetrics(poolAddress);

  const isCreator =
    poolState.account.creator.toString() === wallet.publicKey.toString();
  const isPartner =
    poolConfig.feeClaimer.toString() === wallet.publicKey.toString();

  if (!isCreator && !isPartner) {
    jsonOutput({
      success: false,
      command: "claim-fees",
      error: "Wallet is neither the pool creator nor the fee claimer",
      wallet: wallet.publicKey.toString(),
      creator: poolState.account.creator.toString(),
      feeClaimer: poolConfig.feeClaimer.toString(),
    });
    return;
  }

  const results = [];

  if (isCreator) {
    const tx = await dbcClient.creator.claimCreatorTradingFee({
      creator: wallet.publicKey,
      pool: poolAddress,
      maxBaseAmount: feeMetrics.current.creatorBaseFee,
      maxQuoteAmount: feeMetrics.current.creatorQuoteFee,
      payer: wallet.publicKey,
    });

    if (!config.dryRun) {
      const txHash = await sendAndConfirmTransaction(
        connection,
        tx,
        [wallet.payer],
        { commitment: "confirmed", maxRetries: 5 }
      );
      results.push({
        type: "creator",
        transactionHash: txHash,
        baseFee: feeMetrics.current.creatorBaseFee.toString(),
        quoteFee: feeMetrics.current.creatorQuoteFee.toString(),
      });
    } else {
      results.push({
        type: "creator",
        dryRun: true,
        baseFee: feeMetrics.current.creatorBaseFee.toString(),
        quoteFee: feeMetrics.current.creatorQuoteFee.toString(),
      });
    }
  }

  if (isPartner) {
    const tx = await dbcClient.partner.claimPartnerTradingFee({
      feeClaimer: wallet.publicKey,
      pool: poolAddress,
      maxBaseAmount: feeMetrics.current.partnerBaseFee,
      maxQuoteAmount: feeMetrics.current.partnerQuoteFee,
      payer: wallet.publicKey,
    });

    if (!config.dryRun) {
      const txHash = await sendAndConfirmTransaction(
        connection,
        tx,
        [wallet.payer],
        { commitment: "confirmed", maxRetries: 5 }
      );
      results.push({
        type: "partner",
        transactionHash: txHash,
        baseFee: feeMetrics.current.partnerBaseFee.toString(),
        quoteFee: feeMetrics.current.partnerQuoteFee.toString(),
      });
    } else {
      results.push({
        type: "partner",
        dryRun: true,
        baseFee: feeMetrics.current.partnerBaseFee.toString(),
        quoteFee: feeMetrics.current.partnerQuoteFee.toString(),
      });
    }
  }

  jsonOutput({
    success: true,
    command: "claim-fees",
    claims: results,
    baseMint: baseMintStr,
    wallet: wallet.publicKey.toString(),
    network: config.rpcUrl,
  });
}

async function generateKeypair(outputPath, network) {
  const keypair = Keypair.generate();
  const keypairJson = JSON.stringify(Array.from(keypair.secretKey));
  await fs.writeFile(outputPath, keypairJson, { mode: 0o600, flag: 'wx' });

  const result = {
    success: true,
    command: "generate-keypair",
    publicKey: keypair.publicKey.toString(),
    keypairPath: outputPath,
  };

  // Airdrop if devnet
  if (network === "devnet") {
    try {
      const connection = getConnection("https://api.devnet.solana.com");
      const sig = await connection.requestAirdrop(
        keypair.publicKey,
        2 * LAMPORTS_PER_SOL
      );
      await connection.confirmTransaction(sig, "confirmed");
      result.airdrop = { success: true, amount: 2, signature: sig };
    } catch (e) {
      result.airdrop = { success: false, error: e.message };
    }
  }

  jsonOutput(result);
}

async function airdrop(configPath, amount) {
  const config = await loadJsonFile(configPath);
  const keypair = await loadKeypair(config.keypairFilePath);
  const connection = getConnection(config.rpcUrl);

  if (!config.rpcUrl.includes("devnet") && !config.rpcUrl.includes("localhost")) {
    jsonError("Airdrop only works on devnet or localnet");
  }

  const lamports = (amount || 2) * LAMPORTS_PER_SOL;

  try {
    const sig = await connection.requestAirdrop(keypair.publicKey, lamports);
    await connection.confirmTransaction(sig, "confirmed");

    const balance = await connection.getBalance(keypair.publicKey);

    jsonOutput({
      success: true,
      command: "airdrop",
      publicKey: keypair.publicKey.toString(),
      amount: amount || 2,
      signature: sig,
      newBalance: balance / LAMPORTS_PER_SOL,
      network: config.rpcUrl,
    });
  } catch (e) {
    jsonError("Airdrop failed", { cause: e.message });
  }
}

// ============================================================
// CLI Router
// ============================================================

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  // Parse flags
  const flags = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      const value = args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true;
      flags[key] = value;
      if (value !== true) i++;
    }
  }

  // Apply CLI --dry-run override to all config loads
  if (flags['dry-run']) _cliDryRun = true;

  const configPath =
    flags.config ||
    path.join(__dirname, "..", "templates", "dbc-config-template.jsonc");

  try {
    switch (command) {
      case "create-config":
        await createConfig(configPath);
        break;

      case "create-pool":
        await createPool(configPath, flags["config-key"]);
        break;

      case "check-status":
        await checkStatus(configPath, flags["base-mint"]);
        break;

      case "swap":
        await swap(configPath, flags["base-mint"]);
        break;

      case "claim-fees":
        await claimFees(configPath, flags["base-mint"]);
        break;

      case "generate-keypair":
        await generateKeypair(
          flags.output ||
            path.join(__dirname, "..", "keys", "deployer.json"),
          flags.network || "devnet"
        );
        break;

      case "airdrop":
        await airdrop(configPath, parseFloat(flags.amount) || 2);
        break;

      case "help":
      case undefined:
        jsonOutput({
          success: true,
          command: "help",
          availableCommands: {
            "create-config": "Create a DBC pool configuration on-chain",
            "create-pool": "Create a DBC pool (token + bonding curve)",
            "check-status": "Check DBC pool status (migration progress, fees)",
            "swap": "Buy or sell tokens on a DBC bonding curve",
            "claim-fees": "Claim accumulated trading fees",
            "generate-keypair": "Generate a new Solana keypair (+ devnet airdrop)",
            "airdrop": "Request devnet/localnet SOL airdrop",
            "help": "Show this help message",
          },
          usage:
            "node launch.mjs <command> --config <path> [--base-mint <address>] [--config-key <address>]",
          flags: {
            "--config": "Path to DBC config JSON/JSONC file",
            "--base-mint": "Base mint address (for check-status, swap, claim-fees)",
            "--config-key": "Existing config address (optional for create-pool)",
            "--network": "Network: devnet|mainnet (for generate-keypair)",
            "--output": "Output path for keypair file",
            "--amount": "SOL amount for airdrop",
          },
        });
        break;

      default:
        jsonOutput({
          success: false,
          error: `Unknown command: ${command}`,
          availableCommands: [
            "create-config",
            "create-pool",
            "check-status",
            "swap",
            "claim-fees",
            "generate-keypair",
            "airdrop",
            "help",
          ],
          usage:
            "node launch.mjs <command> --config <path> [--base-mint <address>] [--config-key <address>]",
        });
        process.exit(1);
    }
  } catch (err) {
    jsonError(`Command '${command}' failed`, {
      cause: err.message,
      stack: err.stack?.split("\n").slice(0, 5),
    });
  }
}

main();
