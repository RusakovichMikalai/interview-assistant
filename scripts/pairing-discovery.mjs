// Task 9.2 verify: mDNS discovery + manual IP between HOST and VIEWER on a real
// link (direct cable per design D4, or home Wi-Fi), using the real discovery
// module. Build first, then run:
//
//   npm run build:main
//   HOST:   node scripts/pairing-discovery.mjs host      # prints addresses, answers mDNS, TCP on 47800
//   VIEWER: node scripts/pairing-discovery.mjs viewer    # browses, then TCP-connects to the first HOST
//   VIEWER: node scripts/pairing-discovery.mjs viewer <ip[:port]>   # manual-IP path only
//
// Pass: the HOST lists the cable interface first; the VIEWER finds the HOST
// (cable address first) and the TCP check says OK; the manual path says OK.

import net from "node:net";
import d from "../dist/main/pairing/discovery.js";

const [mode, arg] = process.argv.slice(2);

function printAddresses() {
  for (const a of d.localAddresses()) console.log(`  ${a.kind.padEnd(7)} ${a.address.padEnd(16)} ${a.name}`);
}

function tcpCheck({ host, port }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const c = net.connect({ host, port, timeout: 3000 }, () => {
      console.log(`TCP ${host}:${port} OK in ${Date.now() - t0} ms`);
      c.end();
      resolve(true);
    });
    c.once("timeout", () => (console.log(`TCP ${host}:${port} TIMEOUT`), c.destroy(), resolve(false)));
    c.once("error", (e) => (console.log(`TCP ${host}:${port} FAIL: ${e.code || e.message}`), resolve(false)));
  });
}

if (mode === "host") {
  console.log("HOST addresses (show the first one for manual entry):");
  printAddresses();
  net.createServer((c) => c.end()).listen(d.PAIRING_PORT, () => console.log(`TCP listening on ${d.PAIRING_PORT}`));
  await d.announce();
  console.log(`announcing ${d.SERVICE}; Ctrl+C to stop`);
} else if (mode === "viewer" && arg) {
  const addr = d.parseManualAddress(arg);
  if (!addr) {
    console.log(`invalid address: ${arg}`);
    process.exitCode = 1;
  } else process.exitCode = (await tcpCheck(addr)) ? 0 : 1;
} else if (mode === "viewer") {
  console.log("VIEWER addresses:");
  printAddresses();
  const t0 = Date.now();
  const hosts = await d.browse();
  if (!hosts.length) {
    console.log(`mDNS: nothing found in ${Date.now() - t0} ms. Retry with: viewer <HOST ip>`);
    process.exitCode = 1;
  } else {
    for (const h of hosts) console.log(`mDNS: ${h.instance} at ${h.address}:${h.port}`);
    process.exitCode = (await tcpCheck({ host: hosts[0].address, port: hosts[0].port })) ? 0 : 1;
  }
} else console.log("usage: node scripts/pairing-discovery.mjs host | viewer [ip[:port]]");
