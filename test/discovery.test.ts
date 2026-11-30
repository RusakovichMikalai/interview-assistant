import { describe, expect, it } from "vitest";
import type { NetworkInterfaceInfo } from "node:os";
import {
  PAIRING_PORT,
  buildQuery,
  buildResponse,
  isQueryForService,
  localAddresses,
  parseManualAddress,
  parseResponse,
} from "../src/main/pairing/discovery";

const v4 = (address: string, internal = false) =>
  ({ address, family: "IPv4", internal, netmask: "", mac: "", cidr: null }) as NetworkInterfaceInfo;

describe("discovery (9.2)", () => {
  it("lists the cable (link-local) address first, virtual adapters last", () => {
    const list = localAddresses({
      lo: [v4("127.0.0.1", true)],
      wlp2s0: [v4("10.20.0.7")],
      cscotun0: [v4("10.99.1.2")],
      docker0: [v4("172.17.0.1")],
      enp3s0: [v4("169.254.12.5")],
      "Ethernet 2": [v4("192.168.1.4")],
    });
    expect(list.map((a) => [a.name, a.kind])).toEqual([
      ["enp3s0", "cable"],
      ["Ethernet 2", "wired"],
      ["wlp2s0", "wifi"],
      ["cscotun0", "virtual"],
      ["docker0", "virtual"],
    ]);
  });

  it("does not treat a virtual adapter with a self-assigned address as the cable", () => {
    const list = localAddresses({ "vEthernet (WSL)": [v4("169.254.3.3")], "Wi-Fi": [v4("192.168.0.9")] });
    expect(list.map((a) => a.kind)).toEqual(["wifi", "virtual"]);
  });

  it("parses a manual IPv4 address with an optional port", () => {
    expect(parseManualAddress(" 169.254.12.5 ")).toEqual({ host: "169.254.12.5", port: PAIRING_PORT });
    expect(parseManualAddress("10.0.0.2:5000")).toEqual({ host: "10.0.0.2", port: 5000 });
    for (const bad of ["", "host.local", "300.1.1.1", "10.0.0.2:0", "10.0.0.2:70000", "1.2.3", "10.0.0.2:"]) {
      expect(parseManualAddress(bad)).toBeNull();
    }
  });

  it("round-trips the mDNS query and response", () => {
    expect(isQueryForService(buildQuery())).toBe(true);
    const res = buildResponse("laptop-a");
    expect(isQueryForService(res)).toBe(false);
    expect(parseResponse(res)).toBe("laptop-a");
    expect(parseResponse(buildQuery())).toBeNull();
  });

  it("rejects truncated or foreign responses without throwing", () => {
    const res = buildResponse("laptop-a");
    for (let n = 0; n < res.length; n++) expect(parseResponse(res.subarray(0, n))).toBeNull();
    const foreign = Buffer.from(res);
    foreign[13] ^= 0xff;
    expect(parseResponse(foreign)).toBeNull();
  });
});
