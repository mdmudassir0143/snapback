"use client";
import { useAccount, useBalance, useReadContracts } from "wagmi";
import { tokenAbi } from "@/generated/abis";
import { useNetwork } from "@/hooks/useNetwork";
import { eth, tusd } from "@/lib/format";
import { CHAIN_NAME } from "@/lib/networks";

function ChainBalance({ chainId, token }: { chainId: number; token: `0x${string}` }) {
  const { address } = useAccount();
  const t = useReadContracts({ allowFailure: false, query: { enabled: !!address }, contracts: address ? [{ address: token, abi: tokenAbi, functionName: "balanceOf", args: [address], chainId }] : [] });
  const g = useBalance({ address, chainId, query: { enabled: !!address } });
  const v = (t.data?.[0] as bigint | undefined);
  return (
    <div className="flex items-baseline gap-3">
      <span className="text-ink-2">{CHAIN_NAME[chainId]}</span>
      <span className="font-medium tabular-nums">{v === undefined ? "–" : tusd(v)} tUSD</span>
      <span className="tabular-nums text-ink-2">{g.data ? eth(g.data.value) : "–"} ETH</span>
    </div>
  );
}

/** The connected account's tUSD and gas on both chains. */
export function Balances() {
  const { net } = useNetwork();
  const { address } = useAccount();
  if (!net || !address) return null;
  return (
    <div className="flex flex-wrap gap-x-8 gap-y-1 text-[13px]">
      {net.sides.map((s) => <ChainBalance key={s.chain.id} chainId={s.chain.id} token={s.token} />)}
    </div>
  );
}
