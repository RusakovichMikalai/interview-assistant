import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";

// LAN discovery and manual address (device-pairing spec, task 9.2). The HOST
// answers mDNS PTR queries for SERVICE; the VIEWER queries and collects the
// HOSTs that answer. When discovery finds nothing, the user types the HOST
// address shown on the HOST screen. Per spike 1.7 / design D4 the office path is
// a direct cable with link-local (169.254.x) addresses, so the cable interface
// is listed first everywhere an address is shown or picked.
//
// Wire format comes from spike 1.7 (zero-dep minimal mDNS on 224.0.0.251:5353).

export const PAIRING_PORT = 47800;
export const SERVICE = "_iassist._tcp.local";
const GROUP = "224.0.0.251";
const MDNS_PORT = 5353;
const TTL_S = 120;

// ---- local interfaces ----------------------------------------------------

/** cable = link-local (direct cable, D4); wired/wifi by name; virtual = VPN, docker, VM. */
export type LinkKind = "cable" | "wired" | "wifi" | "virtual";

export interface LocalAddress {
  name: string;
  address: string;
  kind: LinkKind;
}

const RANK: Record<LinkKind, number> = { cable: 0, wired: 1, wifi: 2, virtual: 3 };
const VIRTUAL = /^(lo|docker|br-|veth|virbr|vbox|vmnet|tun|tap|utun|cscotun|wg|zt|tailscale)|vethernet|virtualbox|vmware|vpn|anyconnect|hyper-v/i;
const WIFI = /^(wl|wifi|wi-fi|wlan|wireless)|беспровод/i;

export const isLinkLocal = (ip: string): boolean => ip.startsWith("169.254.");

export function linkKind(name: string, address: string): LinkKind {
  // Virtual first: a VM/VPN adapter may also self-assign 169.254.x.
  if (VIRTUAL.test(name)) return "virtual";
  if (isLinkLocal(address)) return "cable";
  return WIFI.test(name) ? "wifi" : "wired";
}

/** External IPv4 addresses, cable first, then wired, Wi-Fi, virtual (stable within a kind). */
export function localAddresses(
  ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): LocalAddress[] {
  const out: LocalAddress[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) {
      if (a.family === "IPv4" && !a.internal) out.push({ name, address: a.address, kind: linkKind(name, a.address) });
    }
  }
  return out.sort((x, y) => RANK[x.kind] - RANK[y.kind]);
}

// ---- manual address --------------------------------------------------------

export interface HostAddress {
  host: string;
  port: number;
}

/** Parses user input "a.b.c.d" or "a.b.c.d:port"; null when invalid. IPv4 only (D4 link is IPv4 link-local). */
export function parseManualAddress(input: string): HostAddress | null {
  const m = /^([\d.]+)(?::(\d{1,5}))?$/.exec(input.trim());
  if (!m || !net.isIPv4(m[1])) return null;
  const port = m[2] === undefined ? PAIRING_PORT : Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

// ---- mDNS wire format ------------------------------------------------------

/** DNS wire-format name: length-prefixed labels + zero byte. */
export function encodeName(name: string): Buffer {
  const parts = name.split(".").map((l) => {
    const b = Buffer.from(l, "utf8");
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  return Buffer.concat([...parts, Buffer.from([0])]);
}

const u16 = (n: number) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const u32 = (n: number) => Buffer.from([(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
const SERVICE_NAME = encodeName(SERVICE);

/** Query: one PTR question for SERVICE. */
export function buildQuery(): Buffer {
  return Buffer.concat([u16(0), u16(0), u16(1), u16(0), u16(0), u16(0), SERVICE_NAME, u16(12), u16(1)]);
}

/** Response: one PTR answer SERVICE -> <instance>.SERVICE. */
export function buildResponse(instance: string): Buffer {
  const label = Buffer.from(instance, "utf8").subarray(0, 63);
  const rdata = Buffer.concat([Buffer.from([label.length]), label, SERVICE_NAME]);
  return Buffer.concat([
    u16(0), u16(0x8400), u16(0), u16(1), u16(0), u16(0),
    SERVICE_NAME, u16(12), u16(1), u32(TTL_S), u16(rdata.length), rdata,
  ]);
}

const isResponse = (buf: Buffer) => buf.length > 12 && (buf[2] & 0x80) !== 0;

export function isQueryForService(buf: Buffer): boolean {
  return !isResponse(buf) && buf.includes(SERVICE_NAME);
}

/**
 * Instance name from a response built by buildResponse, else null.
 * shortcut: reads only our own fixed layout (no name compression, one answer);
 * switch to a real DNS parser if we ever browse third-party responders.
 */
export function parseResponse(buf: Buffer): string | null {
  if (!isResponse(buf)) return null;
  const at = 12;
  if (!buf.subarray(at, at + SERVICE_NAME.length).equals(SERVICE_NAME)) return null;
  const rd = at + SERVICE_NAME.length + 10; // type, class, ttl, rdlength
  const len = buf[rd];
  if (len === undefined || len === 0 || len > 63 || rd + 1 + len > buf.length) return null;
  if (!buf.subarray(rd + 1 + len).equals(SERVICE_NAME)) return null;
  return buf.subarray(rd + 1, rd + 1 + len).toString("utf8");
}

// ---- mDNS sockets ----------------------------------------------------------

/** Multicast-capable addresses: virtual adapters (VPN, docker) would steal or leak the query. */
const multicastAddrs = () => localAddresses().filter((a) => a.kind !== "virtual").map((a) => a.address);

async function openSocket() {
  const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
  await new Promise<void>((resolve, reject) => {
    sock.once("error", reject);
    sock.bind(MDNS_PORT, () => resolve());
  });
  sock.setMulticastTTL(255);
  const joined = new Set<string>();
  // Called again on every tick: the cable is often plugged in after the app starts.
  const join = () => {
    for (const a of multicastAddrs()) {
      if (joined.has(a)) continue;
      try {
        sock.addMembership(GROUP, a);
        joined.add(a);
      } catch {
        // Interface went down between listing and join; retried next tick.
      }
    }
  };
  const sendAll = (buf: Buffer) => {
    for (const a of multicastAddrs()) {
      try {
        sock.setMulticastInterface(a);
        sock.send(buf, MDNS_PORT, GROUP);
      } catch {
        // Same race as join.
      }
    }
  };
  join();
  return { sock, join, sendAll };
}

/** HOST: answer discovery queries until the returned stop() is called. */
export async function announce(instance: string = os.hostname().replace(/\./g, "-")): Promise<() => void> {
  const { sock, join, sendAll } = await openSocket();
  sock.on("message", (buf) => {
    if (isQueryForService(buf)) sendAll(buildResponse(instance));
  });
  const tick = setInterval(join, 3000);
  return () => {
    clearInterval(tick);
    sock.close();
  };
}

export interface FoundHost {
  instance: string;
  address: string;
  /** shortcut: fixed PAIRING_PORT, no SRV record; add SRV when the port becomes configurable. */
  port: number;
}

/** VIEWER: query for timeoutMs, return answering HOSTs, cable (link-local) addresses first. */
export async function browse(timeoutMs = 3000): Promise<FoundHost[]> {
  const own = new Set(localAddresses().map((a) => a.address));
  const { sock, join, sendAll } = await openSocket();
  const found = new Map<string, FoundHost>();
  sock.on("message", (buf, rinfo) => {
    const instance = parseResponse(buf);
    if (instance !== null && !own.has(rinfo.address)) found.set(rinfo.address, { instance, address: rinfo.address, port: PAIRING_PORT });
  });
  const query = buildQuery();
  sendAll(query);
  const tick = setInterval(() => {
    join();
    sendAll(query);
  }, 1000);
  await new Promise((r) => setTimeout(r, timeoutMs));
  clearInterval(tick);
  sock.close();
  return [...found.values()].sort((a, b) => Number(isLinkLocal(b.address)) - Number(isLinkLocal(a.address)));
}
