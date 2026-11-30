#!/usr/bin/env node
// Spike 1.7 (tasks.md): does mDNS discovery work between two laptops on a given
// network, and if not, does a direct TCP connection (the manual-IP fallback)?
// Zero deps: a minimal mDNS PTR query/response on 224.0.0.251:5353 via dgram,
// so the test hits the same multicast group/port that real mDNS uses (APs that
// filter mDNS filter exactly that).
//
//   laptop A: node spike-1.7.mjs announce        # answers queries + TCP on 47800
//   laptop B: node spike-1.7.mjs browse          # finds A, then TCP-connects to it
//   laptop B: node spike-1.7.mjs connect <ip>    # manual-IP path only
//   one laptop: node spike-1.7.mjs scan          # any other device's mDNS reaches us?
//   one laptop + phone: announce, then open http://<ip>:47800 and
//     http://<hostname>.local:47800 in the phone browser (TCP + mDNS name)
//   anywhere: node spike-1.7.mjs --selftest      # offline packet check
//
// Record per network: browse found yes/no (+ time), TCP ok/fail, both IPs.

import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";

const GROUP = "224.0.0.251";
const MDNS_PORT = 5353;
const TCP_PORT = 47800;
const SERVICE = "_iassist-spike._tcp.local";
const BROWSE_MS = 10000;

/** DNS wire-format name: length-prefixed labels + zero byte. */
export function encodeName(name) {
  const parts = name.split(".").map((l) => {
    const b = Buffer.from(l, "utf8");
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  return Buffer.concat([...parts, Buffer.from([0])]);
}

const u16 = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const u32 = (n) => Buffer.from([(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);

/** Query: one PTR question for SERVICE. */
export function buildQuery(name = SERVICE) {
  return Buffer.concat([u16(0), u16(0), u16(1), u16(0), u16(0), u16(0), encodeName(name), u16(12), u16(1)]);
}

/** Response: one PTR answer SERVICE -> <instance>.SERVICE. */
export function buildResponse(instance) {
  const rdata = encodeName(`${instance}.${SERVICE}`);
  return Buffer.concat([
    u16(0), u16(0x8400), u16(0), u16(1), u16(0), u16(0),
    encodeName(SERVICE), u16(12), u16(1), u32(120), u16(rdata.length), rdata,
  ]);
}

const isResponse = (buf) => buf.length > 12 && (buf[2] & 0x80) !== 0;
// shortcut: substring match instead of a DNS parser, enough for one known name.
const mentionsService = (buf) => buf.includes(encodeName(SERVICE));

function ipv4Addrs() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === "IPv4" && !a.internal)
    .map((a) => a.address);
}

function openSocket() {
  const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
  return new Promise((resolve, reject) => {
    sock.once("error", reject);
    sock.bind(MDNS_PORT, () => {
      if (!ipv4Addrs().length) console.log("WARNING: no external IPv4 interface - not on a network?");
      // Join on every interface: docker/VPN adapters otherwise steal the default.
      for (const a of ipv4Addrs()) {
        try { sock.addMembership(GROUP, a); } catch (e) { console.log(`join ${a} failed: ${e.message}`); }
      }
      sock.setMulticastTTL(255);
      resolve(sock);
    });
  });
}

function sendAll(sock, buf) {
  for (const a of ipv4Addrs()) {
    sock.setMulticastInterface(a);
    sock.send(buf, MDNS_PORT, GROUP);
  }
}

async function announce() {
  const instance = os.hostname().replace(/\./g, "-");
  // HTTP reply so a phone browser can act as the second peer (client-isolation check).
  const body = `iassist-ok ${instance}\n`;
  net.createServer((c) => c.once("data", () => c.end(`HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\n\r\n${body}`)))
    .listen(TCP_PORT, () =>
    console.log(`TCP listening on ${TCP_PORT}; my IPv4: ${ipv4Addrs().join(", ") || "none"}`),
  );
  const sock = await openSocket();
  sock.on("message", (buf, rinfo) => {
    if (isResponse(buf) || !mentionsService(buf)) return;
    console.log(`${new Date().toISOString()} query from ${rinfo.address} -> answering`);
    sendAll(sock, buildResponse(instance));
  });
  console.log(`announcing ${instance}.${SERVICE}; Ctrl+C to stop`);
}

function tcpCheck(ip) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const c = net.connect({ host: ip, port: TCP_PORT, timeout: 3000 }, () => c.write("GET / HTTP/1.0\r\n\r\n"));
    c.once("data", (d) => { console.log(`TCP ${ip}:${TCP_PORT} OK in ${Date.now() - t0} ms: ${String(d).split("\r\n\r\n").pop().trim()}`); c.end(); resolve(true); });
    c.once("timeout", () => { console.log(`TCP ${ip}:${TCP_PORT} TIMEOUT (client isolation / firewall?)`); c.destroy(); resolve(false); });
    c.once("error", (e) => { console.log(`TCP ${ip}:${TCP_PORT} FAIL: ${e.code || e.message}`); resolve(false); });
  });
}

async function browse() {
  const own = new Set(ipv4Addrs());
  const sock = await openSocket();
  const t0 = Date.now();
  const found = await new Promise((resolve) => {
    sock.on("message", (buf, rinfo) => {
      if (isResponse(buf) && mentionsService(buf) && !own.has(rinfo.address)) resolve(rinfo.address);
    });
    const tick = setInterval(() => sendAll(sock, buildQuery()), 1000);
    sendAll(sock, buildQuery());
    setTimeout(() => { clearInterval(tick); resolve(null); }, BROWSE_MS);
  });
  sock.close();
  if (!found) {
    console.log(`mDNS: NOT FOUND in ${BROWSE_MS} ms. Try: node spike-1.7.mjs connect <peer ip>`);
    process.exitCode = 1;
    return;
  }
  console.log(`mDNS: found peer ${found} in ${Date.now() - t0} ms`);
  if (!(await tcpCheck(found))) process.exitCode = 1;
}

/** One-laptop check: does ANY other device's mDNS traffic reach us? */
async function scan() {
  const own = new Set(ipv4Addrs());
  const sock = await openSocket();
  const seen = new Map(); // ip -> packet count
  sock.on("message", (_buf, rinfo) => {
    if (own.has(rinfo.address)) return;
    if (!seen.has(rinfo.address)) console.log(`mDNS from ${rinfo.address}`);
    seen.set(rinfo.address, (seen.get(rinfo.address) ?? 0) + 1);
  });
  sendAll(sock, buildQuery("_services._dns-sd._udp.local")); // DNS-SD meta-query: every service answers
  await new Promise((r) => setTimeout(r, BROWSE_MS));
  sock.close();
  console.log(seen.size
    ? `inbound mDNS OK: ${seen.size} other device(s): ${[...seen.keys()].join(", ")}`
    : `inbound mDNS: NOTHING from other devices in ${BROWSE_MS} ms (filtered, or nobody announces)`);
  if (!seen.size) process.exitCode = 1;
}

function selftest() {
  const assert = (c, m) => { if (!c) throw new Error("selftest failed: " + m); };
  const q = buildQuery();
  const r = buildResponse("laptop-a");
  assert(!isResponse(q) && mentionsService(q), "query is a query for SERVICE");
  assert(isResponse(r) && mentionsService(r), "response is a response for SERVICE");
  assert(!mentionsService(Buffer.from("_other._tcp.local")), "no false match");
  assert(encodeName("a.bc").equals(Buffer.from([1, 97, 2, 98, 99, 0])), "name encoding");
  console.log("selftest ok");
}

const [mode, arg] = process.argv.slice(2);
if (mode === "--selftest") selftest();
else if (mode === "announce") await announce();
else if (mode === "browse") await browse();
else if (mode === "scan") await scan();
else if (mode === "connect" && arg) process.exitCode = (await tcpCheck(arg)) ? 0 : 1;
else console.log("usage: node spike-1.7.mjs announce | browse | scan | connect <ip> | --selftest");
