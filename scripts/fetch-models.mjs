// Task 5.5: put the models the installers ship into models/ (CI and `npm run dist`).
// Skips files that are already there with the right SHA-256; fails on any mismatch,
// so an installer never ships a corrupt or swapped model. Uses the build machine's
// `tar` (bz2) to unpack; the app itself never runs this.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";
const TONE = "sherpa-onnx-streaming-t-one-russian-2025-09-08";
const FILES = {
  [`${TONE}/model.onnx`]: "5ded080e2a6c86ecc11bcb0902d77524eb3e8b0844cb0c0754347f5aafb4dabc",
  [`${TONE}/tokens.txt`]: "27f7b3ba2096c572375fba1a6b29af1f80d86e08a329940612908112695f97e0",
  [`${TONE}/LICENSE`]: "c8e6ecb86af681d9815d1ada7b1a7780ea5e5cb68a5df94fc800adab1a6ce027",
  "silero_vad.onnx": "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
};

const dir = "models";
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const ok = (rel) => existsSync(join(dir, rel)) && sha(join(dir, rel)) === FILES[rel];

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

mkdirSync(dir, { recursive: true });
if (!ok("silero_vad.onnx")) writeFileSync(join(dir, "silero_vad.onnx"), await download(`${BASE}/silero_vad.onnx`));
if (Object.keys(FILES).some((rel) => rel.startsWith(TONE) && !ok(rel))) {
  const tarball = join(dir, `${TONE}.tar.bz2`);
  writeFileSync(tarball, await download(`${BASE}/${TONE}.tar.bz2`));
  execFileSync("tar", ["-xjf", `${TONE}.tar.bz2`], { cwd: dir, stdio: "inherit" });
  rmSync(tarball);
}
const bad = Object.keys(FILES).filter((rel) => !ok(rel));
if (bad.length) {
  console.error(`model checksum mismatch or missing: ${bad.join(", ")}`);
  process.exit(1);
}
console.log("models ok");
