import { afterEach, describe, expect, it } from "vitest";
import * as net from "node:net";
import { displayNumber, findCookie, holdBarriers, setupRequest } from "../src/main/invisibility/x11-barrier";

const ROOT = 0x1e5;
const XFIXES = 140;

type Created = { id: number; window: number; x1: number; y1: number; x2: number; y2: number; directions: number };

/** Minimal X server: setup, QueryExtension, XFIXES QueryVersion, CreatePointerBarrier, GetInputFocus. */
function fakeX(opts: { version?: number; barrierError?: boolean } = {}) {
  const created: Created[] = [];
  let closed = false;
  const server = net.createServer((c) => {
    let buf = Buffer.alloc(0);
    let setup = false;
    let seq = 0;
    const reply = (fill: (r: Buffer) => void): void => {
      const r = Buffer.alloc(32);
      r[0] = 1;
      r.writeUInt16LE(seq, 2);
      fill(r);
      c.write(r);
    };
    c.on("close", () => (closed = true));
    c.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (!setup) {
        if (buf.length < 12) return;
        const len = 12 + buf.readUInt16LE(6) + ((4 - (buf.readUInt16LE(6) % 4)) % 4) + buf.readUInt16LE(8) + ((4 - (buf.readUInt16LE(8) % 4)) % 4);
        if (buf.length < len) return;
        buf = buf.subarray(len);
        setup = true;
        const r = Buffer.alloc(80); // 40-byte fixed part, no vendor, no formats, one 40-byte screen
        r[0] = 1;
        r.writeUInt16LE(11, 2);
        r.writeUInt16LE((80 - 8) / 4, 6);
        r.writeUInt32LE(0x04000000, 12);
        r.writeUInt32LE(0x001fffff, 16);
        r[28] = 1;
        r.writeUInt32LE(ROOT, 40);
        c.write(r);
      }
      while (buf.length >= 4 && buf.length >= buf.readUInt16LE(2) * 4) {
        const req = buf.subarray(0, buf.readUInt16LE(2) * 4);
        buf = buf.subarray(req.length);
        seq++;
        if (req[0] === 98) reply((r) => ((r[8] = 1), (r[9] = XFIXES)));
        else if (req[0] === XFIXES && req[1] === 0) reply((r) => r.writeUInt32LE(opts.version ?? 5, 8));
        else if (req[0] === XFIXES && req[1] === 31) {
          if (opts.barrierError) {
            const e = Buffer.alloc(32);
            e[1] = 2; // BadValue
            e.writeUInt16LE(seq, 2);
            e.writeUInt16LE(31, 8);
            e[10] = XFIXES;
            c.write(e);
          }
          created.push({
            id: req.readUInt32LE(4), window: req.readUInt32LE(8),
            x1: req.readInt16LE(12), y1: req.readInt16LE(14), x2: req.readInt16LE(16), y2: req.readInt16LE(18),
            directions: req.readUInt32LE(20),
          });
        } else if (req[0] === 43) reply(() => {});
      }
    });
  });
  const ready = new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as net.AddressInfo).port)));
  return { ready, created, isClosed: () => closed, server };
}

let srv: ReturnType<typeof fakeX> | undefined;
afterEach(() => srv?.server.close());

const B = { x1: 1920, y1: 150, x2: 3840, y2: 150, directions: 2 };
let port = 0;
const connect = () => net.createConnection(port, "127.0.0.1");
const start = async (o?: Parameters<typeof fakeX>[0]) => {
  srv = fakeX(o);
  port = await srv.ready;
};

describe("X11 pointer barrier without external programs (8.12)", () => {
  it("creates the barriers on the root window and lifts them by closing the connection", async () => {
    await start();
    const h = await holdBarriers([B, { ...B, y1: -5, directions: 4 }], { connect, auth: undefined });
    expect(srv!.created).toEqual([
      { id: 0x04000001, window: ROOT, ...B },
      { id: 0x04000002, window: ROOT, ...B, y1: -5, directions: 4 },
    ]);
    h.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(srv!.isClosed()).toBe(true);
  });

  it("rejects when the server has no XFIXES 5", async () => {
    await start({ version: 4 });
    await expect(holdBarriers([B], { connect, auth: undefined })).rejects.toThrow(/XFIXES 5 needed/);
  });

  it("rejects on an X error from CreatePointerBarrier", async () => {
    await start({ barrierError: true });
    await expect(holdBarriers([B], { connect, auth: undefined })).rejects.toThrow(/X error code 2 on request 140.31/);
  });
});

describe("X11 connection details", () => {
  it("parses local display names only", () => {
    expect(displayNumber(":0")).toBe("0");
    expect(displayNumber(":1.0")).toBe("1");
    expect(displayNumber("unix:2")).toBe("2");
    expect(displayNumber("host:0")).toBeUndefined();
    expect(displayNumber(undefined)).toBeUndefined();
  });

  it("picks this host's MIT cookie for the display, else a wildcard one", () => {
    const entry = (family: number, addr: string, num: string, name: string, data: number[]) => {
      const s = (b: Buffer) => Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);
      return Buffer.concat([Buffer.from([family >> 8, family & 255]), s(Buffer.from(addr)), s(Buffer.from(num)), s(Buffer.from(name)), s(Buffer.from(data))]);
    };
    const file = Buffer.concat([
      entry(0xffff, "", "0", "MIT-MAGIC-COOKIE-1", [9]),
      entry(256, "other", "0", "MIT-MAGIC-COOKIE-1", [8]),
      entry(256, "me", "1", "MIT-MAGIC-COOKIE-1", [7]),
      entry(256, "me", "0", "MIT-MAGIC-COOKIE-1", [1, 2]),
    ]);
    expect(findCookie(file, "0", "me")?.data).toEqual(Buffer.from([1, 2]));
    expect(findCookie(file, "0", "nobody")?.data).toEqual(Buffer.from([9]));
    expect(findCookie(file, "5", "me")).toBeUndefined();
  });

  it("pads auth name and data in the setup request", () => {
    const req = setupRequest({ name: "MIT-MAGIC-COOKIE-1", data: Buffer.alloc(16, 1) });
    expect(req[0]).toBe(0x6c);
    expect(req.readUInt16LE(2)).toBe(11);
    expect(req.length).toBe(12 + 20 + 16);
  });
});
