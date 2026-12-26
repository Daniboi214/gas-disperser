import { readFileSync } from 'node:fs';
import { JsonRpcProvider, Wallet, parseEther, formatEther, getAddress } from 'ethers';

function usage() {
  console.log(`EVM gas distributor\n\nUsage:\n  npm start -- --rpc <url> --wallets <file.csv> --amount <native-coin> [--send]\n\nOptions:\n  --rpc       RPC URL for the selected EVM chain (required)\n  --wallets   CSV file with one address per line; header 'address' is accepted\n  --amount    Native coin amount per destination, in whole/fractional coin units\n  --send      Broadcast transactions. Without this flag, only dry-runs.\n  --help      Show this help\n\nEnvironment:\n  FUNDER_PRIVATE_KEY   Private key of the funding wallet (required to send; never put it in a file)\n  MAX_TOTAL_NATIVE     Optional spending cap for this run, in native coin units\n`);
}

function argsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--send' || key === '--help') out[key.slice(2)] = true;
    else if (key.startsWith('--')) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value for ${key}`);
      out[key.slice(2)] = argv[++i];
    } else throw new Error(`Unexpected argument: ${key}`);
  }
  return out;
}

async function main() {
  const args = argsOf(process.argv.slice(2));
  if (args.help) return usage();
  if (!args.rpc || !args.wallets || !args.amount) throw new Error('Provide --rpc, --wallets, and --amount.');
  const amount = Number(args.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('--amount must be a positive number.');
  const recipients = readFileSync(args.wallets, 'utf8').split(/\r?\n/)
    .map(s => s.trim().split(',')[0].trim())
    .filter(s => s && s.toLowerCase() !== 'address' && !s.startsWith('#'))
    .map(getAddress);
  if (!recipients.length) throw new Error('No recipient addresses found.');
  if (new Set(recipients).size !== recipients.length) throw new Error('Duplicate addresses found; remove duplicates before proceeding.');

  const provider = new JsonRpcProvider(args.rpc);
  const network = await provider.getNetwork();
  const chainId = network.chainId;
  const value = parseEther(String(amount));
  const total = value * BigInt(recipients.length);
  const cap = process.env.MAX_TOTAL_NATIVE;
  if (cap && total > parseEther(cap)) throw new Error(`Run exceeds MAX_TOTAL_NATIVE (${cap}).`);

  let signer;
  if (args.send) {
    if (!process.env.FUNDER_PRIVATE_KEY) throw new Error('Set FUNDER_PRIVATE_KEY in the environment before using --send.');
    signer = new Wallet(process.env.FUNDER_PRIVATE_KEY, provider);
    const [balance, fee] = await Promise.all([provider.getBalance(signer.address), provider.getFeeData()]);
    const feePerGas = fee.maxFeePerGas ?? fee.gasPrice;
    if (!feePerGas) throw new Error('RPC did not return usable gas fee data.');
    const estimatedFees = feePerGas * 21000n * BigInt(recipients.length);
    if (balance < total + estimatedFees) throw new Error(`Funder balance too low. Need about ${formatEther(total + estimatedFees)} native coin including estimated fees.`);
    console.log(`Funding account: ${signer.address}`);
  }
  console.log(`Chain ID: ${chainId}\nRecipients: ${recipients.length}\nEach: ${amount}\nTotal value: ${formatEther(total)}\nMode: ${args.send ? 'SEND' : 'DRY RUN'}`);
  for (const address of recipients) console.log(`  ${address}  <=  ${amount}`);
  if (!args.send) return console.log('\nDry run only. Add --send to broadcast transactions.');

  for (const [index, to] of recipients.entries()) {
    const tx = await signer.sendTransaction({ to, value });
    console.log(`[${index + 1}/${recipients.length}] sent ${amount} to ${to}: ${tx.hash}`);
    const receipt = await tx.wait();
    if (receipt.status !== 1) throw new Error(`Transaction failed: ${tx.hash}`);
    console.log(`  confirmed in block ${receipt.blockNumber}`);
  }
  console.log('Distribution complete.');
}

main().catch(error => { console.error(`Error: ${error.shortMessage || error.message || error}`); process.exitCode = 1; });
