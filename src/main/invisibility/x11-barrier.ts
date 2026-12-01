// Pointer barrier for the Linux band (task 8.12) over the raw X11 protocol, so no
// external program or native addon is needed. X11 drops a barrier when the client
// that created it disconnects: the socket held here lives in the Electron main
// process, so quit and crash both lift the barrier.

import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { Duplex } from "node:stream";
import type { Barrier } from "./share-band";

const pad4 = (n: number): number => (4 - (n % 4)) % 4;

export interface XAuth {
  name: string;
  data: Buffer;
}

/** Display number from `$DISPLAY` (":0", ":1.0", "unix:0"). Undefined for TCP displays.
 *  shortcut: TCP displays (ssh -X, "host:0") unsupported; local session only. */
export function displayNumber(display: string | undefined): string | undefined {
  const m = /^(?:unix)?:(\d+)(?:\.\d+)?$/.exec(display ?? "");
  return m?.[1];
}

/** MIT-MAGIC-COOKIE-1 for the display from an .Xauthority file. Prefers this host's
 *  entry, then a wildcard one. Entry: family u16, then four u16-length strings
 *  (address, display number, auth name, auth data), all big-endian. */
export function findCookie(file: Buffer, display: string, host: string): XAuth | undefined {
  let off = 0;
  let wild: XAuth | undefined;
  const str = (): Buffer => {
    const len = file.readUInt16BE(off);
    const out = file.subarray(off + 2, off + 2 + len);
    off += 2 + len;
    return out;
  };
  while (off + 2 <= file.length) {
    const family = file.readUInt16BE(off);
    off += 2;
    const address = str().toString();
    const number = str().toString();
    const name = str().toString();
    const data = Buffer.from(str());
    if (name !== "MIT-MAGIC-COOKIE-1" || (number !== "" && number !== display)) continue;
    const auth = { name, data };
    if (family === 0xffff) wild ??= auth;
    else if (family === 256 && address === host) return auth;
  }
  return wild;
}

export function setupRequest(auth?: XAuth): Buffer {
  const name = Buffer.from(auth?.name ?? "");
  const data = auth?.data ?? Buffer.alloc(0);
  const head = Buffer.alloc(12);
  head.write("l", 0); // little-endian client
  head.writeUInt16LE(11, 2);
  head.writeUInt16LE(name.length, 6);
  head.writeUInt16LE(data.length, 8);
  return Buffer.concat([head, name, Buffer.alloc(pad4(name.length)), data, Buffer.alloc(pad4(data.length))]);
}

export function queryExtensionRequest(name: string): Buffer {
  const n = Buffer.from(name);
  const req = Buffer.concat([Buffer.alloc(8), n, Buffer.alloc(pad4(n.length))]);
  req.writeUInt8(98, 0);
  req.writeUInt16LE(req.length / 4, 2);
  req.writeUInt16LE(n.length, 4);
  return req;
}

export function xfixesVersionRequest(major: number): Buffer {
  const req = Buffer.alloc(12);
  req.writeUInt8(major, 0);
  req.writeUInt16LE(3, 2);
  req.writeUInt32LE(5, 4); // barriers need XFIXES 5.0
  return req;
}

export function createBarrierRequest(major: number, id: number, root: number, b: Barrier): Buffer {
  const req = Buffer.alloc(28);
  req.writeUInt8(major, 0);
  req.writeUInt8(31, 1); // CreatePointerBarrier
  req.writeUInt16LE(7, 2);
  req.writeUInt32LE(id, 4);
  req.writeUInt32LE(root, 8);
  req.writeInt16LE(b.x1, 12);
  req.writeInt16LE(b.y1, 14);
  req.writeInt16LE(b.x2, 16);
  req.writeInt16LE(b.y2, 18);
  req.writeUInt32LE(b.directions, 20);
  // pad u16 at 24, num_devices u16 at 26 = 0: all pointer devices
  return req;
}

const GET_INPUT_FOCUS = Buffer.from([43, 0, 1, 0]);

/** Await exact byte counts from a stream. */
function reader(sock: Duplex): (n: number) => Promise<Buffer> {
  let buf = Buffer.alloc(0);
  let failure: Error | undefined;
  let want: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void } | undefined;
  const pump = (): void => {
    if (!want || buf.length < want.n) return;
    const w = want;
    want = undefined;
    const out = buf.subarray(0, w.n);
    buf = buf.subarray(w.n);
    w.resolve(out);
  };
  sock.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    pump();
  });
  const fail = (e: Error): void => {
    failure ??= e;
    want?.reject(failure);
    want = undefined;
  };
  sock.on("error", fail);
  sock.on("close", () => fail(new Error("X server closed the connection")));
  return (n) =>
    new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      want = { n, resolve, reject };
      pump();
    });
}

/** Next reply, throwing on an X error; events are skipped (none are selected). */
async function reply(read: (n: number) => Promise<Buffer>): Promise<Buffer> {
  for (;;) {
    const head = await read(32);
    if (head[0] === 0) throw new Error(`X error code ${head[1]} on request ${head.readUInt8(10)}.${head.readUInt16LE(8)}`);
    if (head[0] !== 1) continue;
    const extra = head.readUInt32LE(4) * 4;
    return extra ? Buffer.concat([head, await read(extra)]) : head;
  }
}

export interface BarrierHandle {
  /** Lift the barriers by closing the X connection. */
  close(): void;
}

export interface HoldOptions {
  connect?: () => Duplex;
  auth?: XAuth;
  /** Called if the connection drops while held (the barriers are gone then). */
  onLost?: (reason: string) => void;
}

function defaultConnect(): Duplex {
  const n = displayNumber(process.env.DISPLAY);
  if (n === undefined) throw new Error(`unsupported DISPLAY "${process.env.DISPLAY ?? ""}"`);
  return net.createConnection(`/tmp/.X11-unix/X${n}`);
}

function defaultAuth(): XAuth | undefined {
  const n = displayNumber(process.env.DISPLAY);
  try {
    const file = fs.readFileSync(process.env.XAUTHORITY ?? path.join(os.homedir(), ".Xauthority"));
    return n === undefined ? undefined : findCookie(file, n, os.hostname());
  } catch {
    return undefined; // no cookie file: the server may still allow the local user
  }
}

/** Connect to the X server and create the barriers. Resolves once the server has
 *  accepted them (a round-trip after the last create surfaces any X error). */
export async function holdBarriers(barriers: Barrier[], opts: HoldOptions = {}): Promise<BarrierHandle> {
  const sock = (opts.connect ?? defaultConnect)();
  const read = reader(sock);
  try {
    sock.write(setupRequest("auth" in opts ? opts.auth : defaultAuth()));
    const head = await read(8);
    const body = await read(head.readUInt16LE(6) * 4);
    if (head[0] !== 1) throw new Error(`X server refused the connection: ${body.subarray(0, head[1]).toString() || "authentication"}`);
    // body offsets are the setup reply offsets minus the 8-byte head
    const idBase = body.readUInt32LE(4);
    const idMask = body.readUInt32LE(8);
    const vendorLen = body.readUInt16LE(16);
    const formats = body.readUInt8(21);
    const root = body.readUInt32LE(32 + vendorLen + pad4(vendorLen) + 8 * formats);

    sock.write(queryExtensionRequest("XFIXES"));
    const ext = await reply(read);
    if (!ext[8]) throw new Error("XFIXES extension missing");
    const major = ext[9];
    sock.write(xfixesVersionRequest(major));
    const ver = await reply(read);
    if (ver.readUInt32LE(8) < 5) throw new Error(`XFIXES 5 needed for pointer barriers, server has ${ver.readUInt32LE(8)}`);

    barriers.forEach((b, i) => sock.write(createBarrierRequest(major, idBase | ((i + 1) & idMask), root, b)));
    sock.write(GET_INPUT_FOCUS);
    await reply(read);
  } catch (e) {
    sock.destroy();
    throw e;
  }
  let closing = false;
  sock.on("close", () => {
    if (!closing) opts.onLost?.("X connection closed");
  });
  return {
    close: () => {
      closing = true;
      sock.destroy();
    },
  };
}
