import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { captureProcess } from "./parallel-runtime.mjs";

// Pure local mock: reproduces the observer's EOF shutdown without real Pi,
// Electron, credentials, process-group signals, or provider use.
const delayedVersion = `
  process.stdin.resume();
  process.stdin.on('end', () => setTimeout(() => process.exit(42), 100));
  setTimeout(() => { process.stdout.write('0.85.0\\n'); process.exit(0); }, 300);
`;
test("ignored stdin reproduces early EOF shutdown", async () => {
  const child = spawn(process.execPath, ["-e", delayedVersion], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(code, 42);
});
test("the actual version capture helper keeps stdin open until normal exit", async () => {
  const result = await captureProcess(
    process.execPath,
    ["-e", delayedVersion],
    process.env,
    2000,
  );
  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, "0.85.0\n");
});
