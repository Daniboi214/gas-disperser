import React, { useEffect, useMemo, useState } from 'react';
import { BrowserProvider, Contract, ContractFactory, formatEther, getAddress, parseEther } from 'ethers';
import artifact from './contract-artifact.json';

const MAX_RECIPIENTS = 200;
const STORAGE_KEY = 'native-disperser-contracts-v1';

function loadContracts() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); }
  catch { return {}; }
}

function parseRecipients(raw) {
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const addresses = [];
  for (const line of lines) {
    const cell = line.split(',')[0].trim();
    if (!cell || cell.toLowerCase() === 'address' || cell.startsWith('#')) continue;
    addresses.push(getAddress(cell));
  }
  if (!addresses.length) throw new Error('Paste at least one wallet address.');
  if (addresses.length > MAX_RECIPIENTS) throw new Error(`This batch is over the ${MAX_RECIPIENTS} recipient limit. Split it into smaller batches.`);
  if (new Set(addresses.map(a => a.toLowerCase())).size !== addresses.length) throw new Error('Duplicate wallet addresses found. Remove duplicates before continuing.');
  return addresses;
}

export default function App() {
  const [provider, setProvider] = useState(null);
  const [account, setAccount] = useState('');
  const [chainId, setChainId] = useState('');
  const [networkName, setNetworkName] = useState('');
  const [contracts, setContracts] = useState(loadContracts);
  const [contractAddress, setContractAddress] = useState('');
  const [rawAddresses, setRawAddresses] = useState('');
  const [amountEach, setAmountEach] = useState('');
  const [status, setStatus] = useState('Connect a wallet to get started.');
  const [busy, setBusy] = useState(false);
  const [txHash, setTxHash] = useState('');

  const recipients = useMemo(() => {
    try { return parseRecipients(rawAddresses); } catch { return []; }
  }, [rawAddresses]);
  const total = useMemo(() => {
    try { return amountEach && recipients.length ? formatEther(parseEther(amountEach) * BigInt(recipients.length)) : '0'; }
    catch { return '0'; }
  }, [amountEach, recipients.length]);

  async function refreshWallet(p = provider) {
    if (!p) return;
    const accounts = await p.send('eth_accounts', []);
    const net = await p.getNetwork();
    setAccount(accounts[0] || '');
    setChainId(net.chainId.toString());
    setNetworkName(net.name && net.name !== 'unknown' ? net.name : `Chain ${net.chainId}`);
    const saved = loadContracts()[net.chainId.toString()] || '';
    setContractAddress(saved);
  }

  useEffect(() => {
    if (!window.ethereum) return;
    const p = new BrowserProvider(window.ethereum);
    setProvider(p);
    refreshWallet(p).catch(() => {});
    const onAccounts = () => refreshWallet(p).catch(() => {});
    const onChain = () => refreshWallet(p).catch(() => {});
    window.ethereum.on?.('accountsChanged', onAccounts);
    window.ethereum.on?.('chainChanged', onChain);
    return () => {
      window.ethereum.removeListener?.('accountsChanged', onAccounts);
      window.ethereum.removeListener?.('chainChanged', onChain);
    };
  }, []);

  async function connect() {
    if (!window.ethereum) throw new Error('Install or open an EVM wallet extension such as MetaMask.');
    const p = provider || new BrowserProvider(window.ethereum);
    setProvider(p);
    await p.send('eth_requestAccounts', []);
    await refreshWallet(p);
    setStatus('Wallet connected.');
  }

  async function deploy() {
    setBusy(true); setTxHash('');
    try {
      if (!provider || !account) throw new Error('Connect your wallet first.');
      setStatus('Confirm the contract deployment in your wallet…');
      const signer = await provider.getSigner();
      const factory = new ContractFactory(artifact.abi, artifact.bytecode, signer);
      const instance = await factory.deploy();
      setTxHash(instance.deploymentTransaction()?.hash || '');
      setStatus('Deployment submitted. Waiting for confirmation…');
      await instance.waitForDeployment();
      const address = await instance.getAddress();
      const next = { ...loadContracts(), [chainId]: address };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setContracts(next); setContractAddress(address);
      setStatus(`Disperser deployed on ${networkName}.`);
    } catch (error) { setStatus(error.shortMessage || error.message || 'Deployment failed.'); }
    finally { setBusy(false); }
  }

  async function distribute() {
    setBusy(true); setTxHash('');
    try {
      if (!provider || !account) throw new Error('Connect your wallet first.');
      if (!contractAddress) throw new Error('Deploy or enter the disperser contract address for this chain.');
      const list = parseRecipients(rawAddresses);
      const each = parseEther(amountEach);
      if (each <= 0n) throw new Error('Amount per wallet must be greater than zero.');
      const value = each * BigInt(list.length);
      const signer = await provider.getSigner();
      const contract = new Contract(getAddress(contractAddress), artifact.abi, signer);
      const estimatedGas = await contract.disperse.estimateGas(list, each, { value });
      const balance = await provider.getBalance(account);
      const fee = await provider.getFeeData();
      const feePerGas = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
      if (balance < value + estimatedGas * feePerGas) throw new Error(`Funder balance is too low for ${formatEther(value)} plus estimated network fees.`);
      setStatus(`Confirm the ${list.length}-wallet batch in your wallet…`);
      const tx = await contract.disperse(list, each, { value, gasLimit: estimatedGas * 120n / 100n });
      setTxHash(tx.hash);
      setStatus('Batch submitted. Waiting for confirmation…');
      const receipt = await tx.wait();
      if (receipt.status !== 1) throw new Error('Batch transaction failed.');
      setStatus(`Complete: ${list.length} wallets funded on ${networkName}.`);
    } catch (error) { setStatus(error.shortMessage || error.reason || error.message || 'Distribution failed.'); }
    finally { setBusy(false); }
  }

  function updateContract(value) {
    setContractAddress(value);
    if (!chainId) return;
    const next = { ...loadContracts(), [chainId]: value };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setContracts(next);
  }

  const parsedError = (() => { try { parseRecipients(rawAddresses); return ''; } catch (e) { return rawAddresses.trim() ? e.message : ''; } })();
  const amountValid = (() => { try { return parseEther(amountEach) > 0n; } catch { return false; } })();

  return <main className="shell">
    <header className="topbar"><a className="brand" href="#top"><span className="brand-mark">D</span><span>disperse<span className="brand-dot">.</span></span></a><div className="top-right"><span className="network-pill"><i />{account ? networkName : 'Wallet not connected'}</span><button className="connect small" onClick={() => connect().catch(e => setStatus(e.message))}>{account ? `${account.slice(0, 6)}…${account.slice(-4)}` : 'Connect wallet'}</button></div></header>
    <section className="hero" id="top"><div className="eyebrow"><span className="eyebrow-line" />NATIVE TOKEN DISTRIBUTOR</div><h1>Fund wallets.<br /><em>In one transaction.</em></h1><p className="hero-copy">Send the same amount of native gas coin to a list of EVM wallets with one batch transaction.</p></section>
    <section className="workspace">
      <div className="form-panel">
        <div className="section-head"><div><span className="step">01</span><h2>Recipients</h2></div><span className="count">{recipients.length} / {MAX_RECIPIENTS}</span></div>
        <label htmlFor="addresses">Wallet addresses <span>one per line, or CSV</span></label>
        <textarea id="addresses" value={rawAddresses} onChange={e => setRawAddresses(e.target.value)} placeholder={'0x742d35Cc6634C0532925a3b844Bc454e4438f44e\n0x...'} spellCheck="false" />
        {parsedError && <p className="inline-error">{parsedError}</p>}
        <div className="section-head amount-head"><div><span className="step">02</span><h2>Amount per wallet</h2></div><span className="unit">native coin</span></div>
        <div className="amount-box"><input inputMode="decimal" type="number" min="0" step="any" value={amountEach} onChange={e => setAmountEach(e.target.value)} placeholder="0.002" /><span className="coin-chip">{networkName || 'EVM'}</span></div>
        <div className="contract-row"><div><span className="step">03</span><h2>Disperser contract</h2></div><button className="text-button" onClick={() => deploy().catch(e => setStatus(e.message))} disabled={busy || !account}>{contracts[chainId] ? 'Deploy new' : 'Deploy contract'}</button></div>
        <input className="contract-input" value={contractAddress} onChange={e => updateContract(e.target.value)} placeholder={account ? 'Contract address for this chain' : 'Connect wallet first'} spellCheck="false" />
        <div className="actions"><button className="submit" onClick={() => distribute().catch(e => setStatus(e.message))} disabled={busy || !account || !recipients.length || !amountValid || !contractAddress}>{busy ? <><span className="spinner" />Processing…</> : 'Review & disperse'}<span aria-hidden="true">↗</span></button></div>
        <p className="status" role="status">{status}</p>
      </div>
      <aside className="summary-panel">
        <div className="summary-top"><span className="summary-label">DISTRIBUTION SUMMARY</span><span className="summary-icon">↗</span></div>
        <div className="summary-main"><span className="summary-caption">Total to send</span><div className="total">{total}<small> {networkName || 'coin'}</small></div></div>
        <div className="summary-line"><span>Recipients</span><strong>{recipients.length}</strong></div>
        <div className="summary-line"><span>Per wallet</span><strong>{amountEach || '—'} {networkName || ''}</strong></div>
        <div className="summary-line"><span>Network</span><strong>{networkName || 'Connect wallet'}</strong></div>
        <div className="summary-line"><span>Approvals</span><strong>1 batch transaction</strong></div>
        <div className="summary-note"><span className="note-icon">i</span><p>Every recipient transfer succeeds together, or the entire batch reverts. Network fees are separate from the amount sent.</p></div>
        {txHash && <div className="tx-box"><span>Latest transaction</span><code>{txHash}</code></div>}
      </aside>
    </section>
    <footer><span>DISPERSE <b>·</b> EVM GAS DISTRIBUTOR</span><span>Runs from your wallet. No keys stored.</span></footer>
  </main>;
}

