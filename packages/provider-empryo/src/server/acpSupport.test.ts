import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { acpRequestError, makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as Effect from "effect/Effect";

import {
  applyEmpryoModelSelection,
  empryoApprovalsForPolicy,
  empryoPermissionDisposition,
  empryoPromptFailure,
  requireEmpryoApprovals,
} from "./acpSupport.ts";

const policy = (runtimeMode: RuntimeMode, extra: Record<string, unknown> = {}) => ({
  runtimeMode,
  interactionMode: "default" as const,
  cwd: "/repo",
  ...extra,
});
const request: EffectAcpSchema.RequestPermissionRequest = {
  sessionId: "session",
  toolCall: { toolCallId: "call", title: "rm -rf build", kind: "execute" },
  options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }],
};

describe("Empryo permissions", () => {
  it.each([
    ["approval-required", "ask"],
    ["auto-accept-edits", "ask"],
    ["auto", "review"],
    ["full-access", "full"],
  ] as const)("runs %s with Empryo's %s approvals", (runtimeMode, approvals) => {
    assert.equal(empryoApprovalsForPolicy(policy(runtimeMode)), approvals);
  });

  it("sends what Empryo asks to the user and keeps an explicit policy supervised", () => {
    assert.equal(empryoPermissionDisposition(policy("auto"), request), "ask");
    const readOnly = policy("full-access", {
      approvalPolicy: "never",
      sandboxPolicy: { type: "readOnly" },
    });
    assert.equal(empryoApprovalsForPolicy(readOnly), "ask");
    assert.equal(empryoPermissionDisposition(readOnly, request), "deny");
  });

  it.effect("refuses an Empryo without the approvals option", () =>
    Effect.gen(function* () {
      const { runtime } = yield* makeFakeAcpRuntime({ configOptions: [] });
      const error = yield* Effect.flip(requireEmpryoApprovals(runtime));
      assert.include(error.message, "permission modes");
    }),
  );
});

describe("Empryo models", () => {
  const select = (model: string) => ({ instanceId: ProviderInstanceId.make("empryo"), model });
  const configOptions = [
    {
      id: "model",
      name: "Model",
      type: "select" as const,
      currentValue: "local/a",
      options: [{ value: "local/a", name: "A" }],
    },
  ];

  it.effect("fails Default when its lookup fails and skips only the running model", () =>
    Effect.gen(function* () {
      const { runtime, controller } = yield* makeFakeAcpRuntime({ configOptions });
      const error = yield* Effect.flip(
        applyEmpryoModelSelection(runtime, select("default"), Effect.undefined),
      );
      assert.equal(error._tag, "AcpRequestError");
      assert.equal(
        yield* applyEmpryoModelSelection(runtime, select("default"), Effect.succeed("local/a")),
        "local/a",
      );
      assert.deepEqual(controller.configWrites(), []);
    }),
  );

  it.effect("lets Empryo judge a custom model it did not list", () =>
    Effect.gen(function* () {
      const writes: Array<unknown> = [];
      const { runtime } = yield* makeFakeAcpRuntime({
        configOptions,
        onSetConfigOption: (_id, value, _controller, options) =>
          Effect.sync(() => {
            writes.push([value, options?.allowUnlistedValue]);
            return { configOptions };
          }),
      });
      yield* applyEmpryoModelSelection(runtime, select("local/custom"), Effect.undefined);
      assert.deepEqual(writes, [["local/custom", true]]);
    }),
  );
});

describe("Empryo failures", () => {
  it("maps a failed prompt without repeating the agent's text", () => {
    const failure = (code: number) =>
      empryoPromptFailure(acpRequestError({ code, message: "HTTP 401 from private.example" }));
    assert.include(failure(-32000).message, "sign in");
    assert.equal(failure(-32603).message, "Provider turn failed.");
    assert.equal(failure(-32603).code, "-32603");
  });
});
