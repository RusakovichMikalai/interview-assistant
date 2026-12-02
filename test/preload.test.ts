import { beforeAll, describe, expect, it, vi } from "vitest";

// Task 11.4: the preload bridge forwards only allowlisted channels.
const ipc = vi.hoisted(() => ({ invoke: vi.fn(async () => "ok"), on: vi.fn(), send: vi.fn() }));
const exposed = vi.hoisted(() => ({}) as Record<string, any>);
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => (exposed[key] = api) },
  ipcRenderer: ipc,
}));

describe("preload bridge", () => {
  beforeAll(async () => {
    await import("../src/main/preload");
  });

  it("forwards an allowlisted invoke", async () => {
    await expect(exposed.app.invoke("toggle-hide")).resolves.toBe("ok");
    expect(ipc.invoke).toHaveBeenCalledWith("toggle-hide");
  });

  it("rejects an unknown invoke channel without touching IPC", async () => {
    ipc.invoke.mockClear();
    await expect(exposed.app.invoke("settings:secret")).rejects.toThrow(/not allowed/);
    expect(ipc.invoke).not.toHaveBeenCalled();
  });

  it("subscribes an allowlisted event and drops the IPC event object", () => {
    const cb = vi.fn();
    exposed.app.on("protection", cb);
    const [channel, listener] = ipc.on.mock.calls[0] as [string, (e: unknown, p: unknown) => void];
    expect(channel).toBe("protection");
    listener({ sender: "secret" }, { hidden: true });
    expect(cb).toHaveBeenCalledWith({ hidden: true });
  });

  it("rejects an unknown event channel", () => {
    ipc.on.mockClear();
    expect(() => exposed.app.on("ipc-internal", () => {})).toThrow(/not allowed/);
    expect(ipc.on).not.toHaveBeenCalled();
  });

  it("sends only the capture page channels (4.2)", () => {
    const frame = new Uint8Array(4);
    exposed.app.send("capture-pcm", 1, frame);
    expect(ipc.send).toHaveBeenCalledWith("capture-pcm", 1, frame);
    ipc.send.mockClear();
    expect(() => exposed.app.send("settings-save", {})).toThrow(/not allowed/);
    expect(ipc.send).not.toHaveBeenCalled();
  });
});
