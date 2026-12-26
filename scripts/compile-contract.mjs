import { readFileSync, writeFileSync } from 'node:fs';
import solc from 'solc';

const source = readFileSync(new URL('../contracts/NativeDisperser.sol', import.meta.url), 'utf8');
const input = {
  language: 'Solidity',
  sources: { 'NativeDisperser.sol': { content: source } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } }
};
const output = JSON.parse(solc.compile(JSON.stringify(input)));
for (const issue of output.errors ?? []) {
  if (issue.severity === 'error') console.error(issue.formattedMessage);
}
if ((output.errors ?? []).some(issue => issue.severity === 'error')) process.exit(1);
const contract = output.contracts['NativeDisperser.sol'].NativeDisperser;
writeFileSync(new URL('../src/contract-artifact.json', import.meta.url), JSON.stringify({ abi: contract.abi, bytecode: `0x${contract.evm.bytecode.object}` }));
console.log(`Compiled NativeDisperser (${solc.version()}).`);
