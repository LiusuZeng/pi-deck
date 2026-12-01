export const DEFAULT_RESTART_TIMEOUT_MS = 15_000;
export const RESTART_MECHANISM = "verified-main-pid-controlled-crash-sigkill";

/**
 * Cause the explicit abrupt interruption used only by the unfinished-work
 * CRASH/RESTART acceptance case. This is not a graceful application quit.
 *
 * All process access is injected so authorization and the crash receipt can be
 * tested without sending a real signal. `identity` must be captured from the
 * owned Electron child before any signal is sent.
 */
export async function restartOwnedElectron({
  child,
  identity,
  readSnapshot,
  signal,
  sameIdentity = defaultSameIdentity,
  timeoutMs = DEFAULT_RESTART_TIMEOUT_MS,
}) {
  if (typeof readSnapshot !== "function" || typeof signal !== "function") {
    throw restartError("SM016_RESTART_PORTS_INVALID");
  }
  if (!validIdentity(identity))
    throw restartError("SM016_RESTART_IDENTITY_UNAVAILABLE");
  if (!childMatchesIdentity(child, identity) || !childIsLive(child)) {
    throw restartError("SM016_RESTART_CHILD_NOT_LIVE");
  }

  let rows;
  try {
    rows = await readSnapshot();
  } catch (error) {
    throw restartError("SM016_RESTART_SNAPSHOT_UNAVAILABLE", error);
  }
  const row = rows?.find((candidate) => candidate?.pid === identity.pid);
  if (!sameIdentity(identity, row) || row.pgid !== identity.pgid) {
    throw restartError("SM016_RESTART_IDENTITY_STALE");
  }

  // Install the receipt observer before the only authorized signal. A child
  // which exits during verification is never authorized by a stale object.
  const exit = observeExit(child);
  if (!childMatchesIdentity(child, identity) || !childIsLive(child)) {
    exit.remove();
    throw restartError("SM016_RESTART_CHILD_NOT_LIVE");
  }
  let latestRows;
  try {
    latestRows = await readSnapshot();
  } catch (error) {
    exit.remove();
    throw restartError("SM016_RESTART_SNAPSHOT_UNAVAILABLE", error);
  }
  const latestRow = latestRows?.find(
    (candidate) => candidate?.pid === identity.pid,
  );
  if (!sameIdentity(identity, latestRow) || latestRow.pgid !== identity.pgid) {
    exit.remove();
    throw restartError("SM016_RESTART_IDENTITY_STALE");
  }
  if (!childMatchesIdentity(child, identity) || !childIsLive(child)) {
    exit.remove();
    throw restartError("SM016_RESTART_CHILD_NOT_LIVE");
  }

  try {
    // Deliberately use only the positive, freshly kernel-verified main PID.
    // Never signal identity.pgid or attempt a graceful-quit fallback.
    await signal(identity.pid, "SIGKILL");
  } catch (error) {
    exit.remove();
    throw restartError("SM016_RESTART_SIGNAL_FAILED", error);
  }

  let exitResult;
  try {
    exitResult = await withTimeout(
      exit.promise,
      timeoutMs,
      restartError("SM016_CLOSE_TIMEOUT"),
    );
  } finally {
    exit.remove();
  }

  if (exitResult === undefined)
    throw restartError("SM016_RESTART_EXIT_RECEIPT_MISSING");
  const observed = {
    code: exitResult.code,
    signal: exitResult.signal,
  };
  const childReceipt = {
    code: child.exitCode,
    signal: child.signalCode,
  };
  if (
    !isControlledCrashReceipt(observed) ||
    !isControlledCrashReceipt(childReceipt)
  ) {
    const error = restartError(
      "SM016_RESTART_UNEXPECTED_EXIT",
      `Electron controlled crash receipt must be code=null,signal=SIGKILL (observed=${formatExit(observed)}, child=${formatExit(childReceipt)})`,
    );
    error.exit = observed;
    throw error;
  }

  return {
    mechanism: RESTART_MECHANISM,
    identity: {
      pid: identity.pid,
      pgid: identity.pgid,
      startMicros: identity.startMicros,
    },
    receipt: {
      kind: "controlled-crash",
      code: observed.code,
      signal: observed.signal,
    },
  };
}

function observeExit(child) {
  if (!childIsLive(child)) {
    return {
      promise: Promise.resolve({
        code: child?.exitCode,
        signal: child?.signalCode,
      }),
      remove() {},
    };
  }
  let listener;
  const promise = new Promise((resolve) => {
    listener = (code, signal) => resolve({ code, signal });
    child.once("exit", listener);
  });
  return {
    promise,
    remove() {
      if (listener !== undefined) child.removeListener?.("exit", listener);
    },
  };
}

function childMatchesIdentity(child, identity) {
  return child?.pid === identity?.pid;
}

function childIsLive(child) {
  return Boolean(
    child &&
    child.exitCode === null &&
    child.signalCode === null &&
    child.killed !== true,
  );
}

function validIdentity(identity) {
  return (
    Number.isSafeInteger(identity?.pid) &&
    identity.pid > 0 &&
    Number.isSafeInteger(identity?.pgid) &&
    identity.pgid > 0 &&
    Number.isSafeInteger(identity?.startMicros) &&
    identity.startMicros > 0
  );
}

function defaultSameIdentity(identity, row) {
  return Boolean(
    row && identity.pid === row.pid && identity.startMicros === row.startMicros,
  );
}

function isControlledCrashReceipt(receipt) {
  return receipt.code === null && receipt.signal === "SIGKILL";
}

function withTimeout(promise, timeoutMs, timeoutError) {
  const boundedMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError), boundedMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function restartError(code, causeOrMessage) {
  const message =
    causeOrMessage instanceof Error
      ? `${code}: ${causeOrMessage.message}`
      : causeOrMessage
        ? `${code}: ${String(causeOrMessage)}`
        : code;
  const error = new Error(message);
  error.code = code;
  if (causeOrMessage instanceof Error) error.cause = causeOrMessage;
  return error;
}

function formatExit(receipt) {
  return `code=${receipt.code ?? "null"},signal=${receipt.signal ?? "null"}`;
}
