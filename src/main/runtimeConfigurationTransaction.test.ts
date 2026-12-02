import { expect, it } from "vitest";
import {
  RuntimeConfigurationRetiredError,
  RuntimeConfigurationTransactionQueue,
} from "./runtimeConfigurationTransaction.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

it("orders model and thinking backend mutations on their shared runtime transaction boundary", async () => {
  const queue = new RuntimeConfigurationTransactionQueue();
  const first = deferred<void>();
  const calls: string[] = [];

  const model = queue.run("runtime-a", async () => {
    calls.push("set_model");
    await first.promise;
  });
  const thinking = queue.run("runtime-a", async () => {
    calls.push("set_thinking_level");
  });
  const otherRuntime = queue.run("runtime-b", async () => {
    calls.push("runtime-b:set_model");
  });

  await Promise.resolve();
  expect(calls).toContain("set_model");
  expect(calls).toContain("runtime-b:set_model");
  expect(calls).not.toContain("set_thinking_level");

  first.resolve();
  await Promise.all([model, thinking, otherRuntime]);
  expect(calls).toEqual([
    "set_model",
    "runtime-b:set_model",
    "set_thinking_level",
  ]);
});

it("rejects a late configuration completion after runtime retirement", async () => {
  const queue = new RuntimeConfigurationTransactionQueue();
  const mutation = deferred<string>();
  const pending = queue.run("runtime-a", () => mutation.promise);

  await Promise.resolve();
  queue.retire("runtime-a");
  mutation.resolve("backend replied after close");

  await expect(pending).rejects.toBeInstanceOf(
    RuntimeConfigurationRetiredError,
  );
});
