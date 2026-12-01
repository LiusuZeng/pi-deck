#!/usr/bin/env node
/** Offline-only fixture for sm016-observer-self-test.mjs. No network or Pi. */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

if (process.argv.includes("--orphan-holds-stdio")) {
  if (process.env.SM016_FIXTURE_CHILD_PID)
    writeFileSync(process.env.SM016_FIXTURE_CHILD_PID, `${process.pid}\n`, {
      mode: 0o600,
    });
  process.on("SIGTERM", () => undefined);
  process.on("SIGINT", () => undefined);
  setInterval(() => undefined, 1_000);
} else if (process.argv.includes("--fork-holds-stdio")) {
  // Keep inherited stdio open after this direct target exits. The child ignores
  // TERM, so the observer must KILL its owned detached process group.
  spawn(process.execPath, [process.argv[1], "--orphan-holds-stdio"], {
    stdio: "inherit",
    env: process.env,
  });
  setTimeout(() => process.exit(0), 200);
} else if (process.argv.includes("--version")) {
  process.stdout.write("0.85.0\n");
  process.exit(0);
}
if (
  !process.argv.includes("--orphan-holds-stdio") &&
  !process.argv.includes("--fork-holds-stdio") &&
  process.argv.includes("--exit-7")
) {
  process.stdout.write("fixture-error-path\n");
  process.exit(7);
}
if (process.argv.includes("--self-term"))
  setTimeout(() => process.kill(process.pid, "SIGTERM"), 25);
if (
  !process.argv.includes("--orphan-holds-stdio") &&
  !process.argv.includes("--fork-holds-stdio") &&
  (process.argv.includes("--hold") || process.argv.includes("--hold-output"))
) {
  if (process.argv.includes("--hold-output"))
    setInterval(() => process.stdout.write("fixture-tick\n"), 20);
  process.on("SIGTERM", () => process.exit(0));
  process.on("SIGINT", () => process.exit(0));
  setInterval(() => undefined, 1_000);
} else if (
  !process.argv.includes("--orphan-holds-stdio") &&
  !process.argv.includes("--fork-holds-stdio")
) {
  let pending = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    pending += chunk;
    let newline;
    while ((newline = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      if (!line) continue;
      const request = JSON.parse(line);
      const command =
        request.type === "command" ? request.command : request.type;
      const message = request.message ?? request.params?.message;
      if (command === "steer")
        emit({ type: "queue_update", steering: [message], followUp: [] });
      if (command === "follow_up") {
        emit({
          type: "queue_update",
          steering: ["SM016_STEER_OFFLINE\nMULTILINE 😊"],
          followUp: [message, "PRIVATE_QUEUE_TEXT"],
        });
        emit({ type: "queue_update", steering: [], followUp: [] });
      }
      const responseCommand =
        message === "MISMATCH_COMMAND" ? "prompt" : command;
      const success = message !== "ERROR_RESPONSE";
      // Real Pi 0.85 response envelope, deliberately split across arbitrary bytes.
      emit({
        id: request.id,
        type: "response",
        command: responseCommand,
        success,
        ...(success ? { data: { ok: true } } : { error: "fixture failure" }),
      });
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

function emit(record) {
  const bytes = Buffer.from(`${JSON.stringify(record)}\n`);
  const split = Math.min(5, bytes.length);
  process.stdout.write(bytes.subarray(0, split));
  process.stdout.write(bytes.subarray(split));
}
