// Small in-process EVM (ethereumjs) used by the tests and the browser demo.
// It is a local simulation: no network, no real assets.
import { createVM } from "@ethereumjs/vm";
import { Common, Mainnet, Hardfork } from "@ethereumjs/common";
import { createAddressFromString, createAccount, hexToBytes, bytesToHex } from "@ethereumjs/util";
import { createBlock } from "@ethereumjs/block";
import { Interface } from "ethers";

export async function localChain() {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Cancun });
  const vm = await createVM({ common });
  let number = 1, time = 1_800_000_000, index = 0;
  const logs = [];
  const addr = (a) => createAddressFromString(a);

  async function fund(account) {
    await vm.stateManager.putAccount(addr(account), createAccount({ balance: 10n ** 20n }));
  }

  async function run(from, to, data) {
    const block = createBlock({ header: { number, timestamp: time, gasLimit: 30_000_000n } }, { common });
    const res = await vm.evm.runCall({
      block, caller: addr(from), origin: addr(from), to: to ? addr(to) : undefined,
      data: hexToBytes(data), gasLimit: 15_000_000n,
    });
    return res;
  }

  function fail(res, iface) {
    const ret = bytesToHex(res.execResult.returnValue);
    let name = res.execResult.exceptionError.error;
    try { name = iface.parseError(ret)?.name ?? name; } catch {}
    const e = new Error(name);
    e.reason = name;
    throw e;
  }

  async function deploy(from, artifact, args = []) {
    const iface = new Interface(artifact.abi);
    const res = await run(from, null, artifact.bytecode + iface.encodeDeploy(args).slice(2));
    if (res.execResult.exceptionError) fail(res, iface);
    const address = res.createdAddress.toString();

    const call = async (sender, fn, ...params) => {
      const data = iface.encodeFunctionData(fn, params);
      const readOnly = ["view", "pure"].includes(iface.getFunction(fn).stateMutability);
      const out = await run(sender, address, data);
      if (out.execResult.exceptionError) fail(out, iface);
      if (!readOnly) {
        for (const [a, topics, body] of out.execResult.logs ?? []) {
          const parsed = iface.parseLog({ topics: topics.map((t) => bytesToHex(t)), data: bytesToHex(body) });
          if (parsed) logs.push({ address: bytesToHex(a), block: number, index: index++, name: parsed.name, args: parsed.args });
        }
        number++; time += 3;
      }
      const result = iface.decodeFunctionResult(fn, bytesToHex(out.execResult.returnValue));
      return { result, gas: out.execResult.executionGasUsed };
    };
    const events = (name) => logs.filter((l) => l.address === address.toLowerCase() && l.name === name);
    return { address, call, events, iface };
  }

  return {
    fund, deploy,
    get blockNumber() { return number; },
    get timestamp() { return time; },
    mine(blocks, seconds = blocks * 3) { number += blocks; time += seconds; },
  };
}
