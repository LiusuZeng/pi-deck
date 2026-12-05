import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import {
  appSettingsPatchSchema,
  appSettingsSchema,
  ipcChannels,
} from "../../shared/ipcSchemas.js";
import { JsonlRpcDeliveryError } from "../pi/jsonlClient.js";
import { registerValidatedIpc } from "./registerIpc.js";
import { WorkflowStartNotAcceptedError } from "../workflows/agentWorkflowRuntime.js";

const electronMock = vi.hoisted(() => {
  const handlers = new Map<
    string,
    (event: unknown, payload: unknown) => Promise<unknown>
  >();
  return {
    handlers,
    ipcMain: {
      handle: vi.fn(
        (
          channel: string,
          handler: (event: unknown, payload: unknown) => Promise<unknown>,
        ) => {
          handlers.set(channel, handler);
        },
      ),
    },
  };
});

vi.mock("electron", () => ({
  ipcMain: electronMock.ipcMain,
}));

describe("registerValidatedIpc", () => {
  it("returns structured validation errors for invalid IPC payloads without invoking the handler", async () => {
    const errors: string[] = [];
    const handler = vi.fn(() => ({
      maxRunningSessions: 4,
      warmWorkerLimit: 1,
      enableLoginShellEnvCapture: true,
    }));

    registerValidatedIpc({
      channel: ipcChannels.settingsUpdate,
      requestSchema: appSettingsPatchSchema,
      responseSchema: appSettingsSchema,
      diagnostics: { recordError: (message) => errors.push(message) },
      handler,
    });

    const ipcHandler = electronMock.handlers.get(ipcChannels.settingsUpdate);
    expect(ipcHandler).toBeDefined();

    await expect(
      ipcHandler?.({}, { maxRunningSessions: 99 }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "IPC payload validation failed",
      },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(errors.join("\n")).toContain("IPC settings:update rejected");
  });

  it("preserves the typed pre-persistence rejection only for canonical start", async () => {
    const handler = () => {
      throw new WorkflowStartNotAcceptedError(
        "Workflow input is required: target",
      );
    };
    registerValidatedIpc({
      channel: ipcChannels.canonicalWorkflowStartRun,
      requestSchema: z.undefined(),
      responseSchema: z.void(),
      diagnostics: { recordError: () => undefined },
      handler,
    });
    registerValidatedIpc({
      channel: ipcChannels.chatPrompt,
      requestSchema: z.undefined(),
      responseSchema: z.void(),
      diagnostics: { recordError: () => undefined },
      handler,
    });

    await expect(
      electronMock.handlers.get(ipcChannels.canonicalWorkflowStartRun)?.(
        {},
        undefined,
      ),
    ).resolves.toEqual({
      ok: false,
      error: {
        code: "WORKFLOW_START_NOT_ACCEPTED",
        message: "Workflow input is required: target",
      },
    });
    await expect(
      electronMock.handlers.get(ipcChannels.chatPrompt)?.({}, undefined),
    ).resolves.toEqual({
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Workflow input is required: target",
      },
    });
  });

  it("carries unknown delivery classification for timed out RPC commands", async () => {
    registerValidatedIpc({
      channel: ipcChannels.chatPrompt,
      requestSchema: z.object({ runtimeId: z.string() }).strict(),
      responseSchema: z.void(),
      diagnostics: { recordError: () => undefined },
      handler: () => {
        throw new JsonlRpcDeliveryError(
          "RPC command timed out before response: prompt",
          "unknown",
        );
      },
    });

    const ipcHandler = electronMock.handlers.get(ipcChannels.chatPrompt);
    await expect(ipcHandler?.({}, { runtimeId: "runtime-1" })).resolves.toEqual(
      {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "RPC command timed out before response: prompt",
          deliveryStatus: "unknown",
        },
      },
    );
  });

  it("preserves unknown delivery classification across a module boundary", async () => {
    registerValidatedIpc({
      channel: ipcChannels.chatPrompt,
      requestSchema: z.object({ runtimeId: z.string() }).strict(),
      responseSchema: z.void(),
      diagnostics: { recordError: () => undefined },
      handler: () => {
        // A cross-realm Electron error can retain its own fields without
        // inheriting this main process's Error.prototype.
        throw {
          message: "RPC command timed out before response: prompt",
          deliveryStatus: "unknown",
        };
      },
    });

    const ipcHandler = electronMock.handlers.get(ipcChannels.chatPrompt);
    await expect(ipcHandler?.({}, { runtimeId: "runtime-1" })).resolves.toEqual(
      {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "RPC command timed out before response: prompt",
          deliveryStatus: "unknown",
        },
      },
    );
  });

  it("validates handler responses before returning success", async () => {
    registerValidatedIpc({
      channel: ipcChannels.appGetVersion,
      requestSchema: z.undefined(),
      responseSchema: z.string(),
      diagnostics: { recordError: () => undefined },
      handler: () => "0.1.0",
    });

    const ipcHandler = electronMock.handlers.get(ipcChannels.appGetVersion);
    await expect(ipcHandler?.({}, undefined)).resolves.toEqual({
      ok: true,
      data: "0.1.0",
    });
  });
});
