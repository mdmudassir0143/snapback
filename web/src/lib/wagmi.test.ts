import { describe, expect, it } from "vitest";
import { connectorPlan } from "./wagmi";

describe("connectorPlan", () => {
  it("local devnet offers only the dev wallet", () => {
    expect(connectorPlan("local")).toEqual(["dev-wallet"]);
    expect(connectorPlan("local", "some-id")).toEqual(["dev-wallet"]);
  });
  it("testnet without a WalletConnect id: browser wallets, Base Account, Safe", () => {
    expect(connectorPlan("testnet")).toEqual(["injected", "baseAccount", "safe"]);
  });
  it("testnet with a WalletConnect id adds WalletConnect", () => {
    expect(connectorPlan("testnet", "abc")).toEqual(["injected", "baseAccount", "safe", "walletConnect"]);
  });
  it("never offers the dev wallet on testnet", () => {
    expect(connectorPlan("testnet", "abc")).not.toContain("dev-wallet");
  });
});
