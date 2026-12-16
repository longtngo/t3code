import { describe, expect, it } from "@effect/vitest";
import { EnvironmentNotRegisteredError } from "@t3tools/client-runtime/connection";
import { isTransportConnectionErrorMessage } from "@t3tools/client-runtime/errors";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import {
  CommandId,
  EnvironmentAuthorizationError,
  EnvironmentId,
  MessageId,
  OrchestrationDispatchCommandError,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { mSource } from "gt-react-native";
import { AtomRegistry } from "effect/reactivity";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Socket from "effect/socket/Socket";
import { onTestFinished, vi } from "vite-plus/test";

const outboxFiles = vi.hoisted(() => new Map<string, string | Error>());

vi.mock("expo-file-system", () => {
  class Directory {
    create() {}

    list() {
      return Array.from(outboxFiles.keys(), (name) => new File(name));
    }
  }

  class File {
    readonly name: string;
    readonly parentDirectory = new Directory();

    constructor(...parts: [string] | [Directory, string]) {
      this.name = parts.length === 1 ? parts[0] : parts[1];
    }

    get exists() {
      return outboxFiles.has(this.name);
    }

    create() {
      outboxFiles.set(this.name, "");
    }

    write(contents: string) {
      outboxFiles.set(this.name, contents);
    }

    moveSync(file: File) {
      const contents = outboxFiles.get(this.name);
      if (contents === undefined) throw new Error("Missing file");
      outboxFiles.set(file.name, contents);
      outboxFiles.delete(this.name);
    }

    delete() {
      outboxFiles.delete(this.name);
    }

    async text(): Promise<string> {
      const contents = outboxFiles.get(this.name);
      if (contents instanceof Error) throw contents;
      if (contents === undefined) throw new Error("Missing file");
      return contents;
    }
  }

  return {
    File,
    Directory,
    Paths: { document: "/documents" },
  };
});

import {
  decodeQueuedThreadMessage,
  encodeQueuedThreadMessage,
  isQueuedThreadCreationSendable,
  MAX_QUEUED_TURN_AGE_MS,
  resolveThreadOutboxDeliveryAction,
  resolveThreadOutboxDispatchStep,
  resolveThreadOutboxFailureAction,
  resolveQueuedThreadSettings,
  shouldRetryThreadOutboxDelivery,
  type QueuedThreadMessage,
} from "./thread-outbox-model";
import { createThreadOutboxManager, ThreadOutboxManagerError } from "./thread-outbox-manager";
import { expoThreadOutboxStorage, type ThreadOutboxStorage } from "./thread-outbox-storage";

function queuedMessage(input: {
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly messageId: string;
  readonly createdAt: string;
}): QueuedThreadMessage {
  return {
    environmentId: EnvironmentId.make(input.environmentId ?? "environment-1"),
    threadId: ThreadId.make(input.threadId ?? "thread-1"),
    messageId: MessageId.make(input.messageId),
    commandId: CommandId.make(`command-${input.messageId}`),
    text: input.messageId,
    attachments: [],
    createdAt: input.createdAt,
  };
}

/** A queued message shaped for the delivery-action tests. */
function deliverySubject(input: {
  readonly isCreation: boolean;
  readonly createdAt?: string;
}): QueuedThreadMessage {
  const base = queuedMessage({
    messageId: "message-delivery",
    createdAt: input.createdAt ?? "2026-01-01T00:00:00.000Z",
  });
  return input.isCreation
    ? {
        ...base,
        creation: {
          projectId: ProjectId.make("project-1"),
          workspaceMode: "local",
          branch: null,
          worktreePath: null,
        },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        text: "queued task",
      }
    : base;
}

describe("thread outbox", () => {
  it.each(["read", "json", "schema"] as const)(
    "recovers usable messages without permitting cleanup after a record %s failure",
    async (failure) => {
      onTestFinished(() => outboxFiles.clear());
      const first = queuedMessage({
        messageId: "message-1",
        createdAt: "2026-06-08T10:00:01.000Z",
      });
      const second = queuedMessage({
        environmentId: "environment-2",
        messageId: "message-2",
        createdAt: "2026-06-08T10:00:02.000Z",
      });
      outboxFiles.set(
        "message-2.json",
        failure === "read"
          ? new Error("storage unavailable")
          : failure === "json"
            ? "{"
            : JSON.stringify({ ...second, schemaVersion: 999 }),
      );
      outboxFiles.set("message-1.json", JSON.stringify(encodeQueuedThreadMessage(first)));
      const unreadable = outboxFiles.get("message-2.json");

      await expect(expoThreadOutboxStorage.load()).resolves.toMatchObject({
        messages: [first],
        errors: [{ operation: "read-message", fileName: "message-2.json" }],
      });

      const registry = AtomRegistry.make();
      onTestFinished(() => registry.dispose());
      const manager = createThreadOutboxManager({
        registry,
        storage: expoThreadOutboxStorage,
        warn: () => {},
      });
      await expect(manager.load()).resolves.toBe(false);
      const recovered = registry.get(manager.queuedMessagesByThreadKeyAtom)[
        "environment-1:thread-1"
      ]![0]!;
      expect(recovered).toEqual(first);
      await expect(manager.confirmQueued(recovered)).resolves.toBe(true);
      const edited = { ...recovered, text: "Edited after recovery" };
      await expect(manager.update(edited)).resolves.toBe(true);
      const beforeRetry = registry.get(manager.queuedMessagesByThreadKeyAtom);
      await expect(manager.load()).resolves.toBe(false);
      expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toBe(beforeRetry);
      await expect(manager.clearEnvironment(first.environmentId)).rejects.toMatchObject({
        operation: "clear-environment-load",
      });
      expect(outboxFiles.get("message-2.json")).toBe(unreadable);
      expect(outboxFiles.has("message-1.json")).toBe(true);

      await expect(manager.remove(edited)).resolves.toBe(edited);
      expect(outboxFiles.has("message-1.json")).toBe(false);

      outboxFiles.set("message-2.json", JSON.stringify(encodeQueuedThreadMessage(second)));
      await expect(manager.load()).resolves.toBe(true);
      expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
        "environment-2:thread-1": [second],
      });
      await expect(expoThreadOutboxStorage.load()).resolves.toEqual({
        messages: [second],
        errors: [],
      });
    },
  );

  // regression: #29729 Cursor runs its own Fast default when the turn carries no fastMode
  it("sends the Fast off the picker shows for a model without a Fast selection", () => {
    const cursor = { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2.5" };
    const providers = [
      {
        instanceId: cursor.instanceId,
        showInteractionModeToggle: true,
        models: [
          {
            slug: cursor.model,
            capabilities: {
              optionDescriptors: [
                { id: "fastMode", label: "Fast", type: "boolean", currentValue: true } as const,
              ],
            },
          },
        ],
      },
    ];
    const thread = {
      modelSelection: cursor,
      runtimeMode: "full-access",
      interactionMode: "default",
    } as const;
    const message = queuedMessage({ messageId: "fast", createdAt: "2026-11-03T10:00:00.000Z" });
    const fastOn = { ...cursor, options: [{ id: "fastMode", value: true }] };

    expect(resolveQueuedThreadSettings(message, thread, providers).modelSelection.options).toEqual([
      { id: "fastMode", value: false },
    ]);
    expect(
      resolveQueuedThreadSettings({ ...message, modelSelection: fastOn }, thread, providers)
        .modelSelection,
    ).toEqual(fastOn);
  });

  it("keeps atom state aligned with durable writes and removals", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const removalCause = new Error("remove failed");
    let failRemoval = true;
    const storage: ThreadOutboxStorage = {
      load: async () => ({ messages: [...stored.values()], errors: [] }),
      write: async (message) => {
        stored.set(message.messageId, message);
      },
      remove: async (message) => {
        if (failRemoval) {
          throw removalCause;
        }
        stored.delete(message.messageId);
      },
    };
    const manager = createThreadOutboxManager({ registry, storage });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await manager.enqueue(message);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [message],
    });

    await expect(manager.remove(message)).rejects.toEqual(
      new ThreadOutboxManagerError({
        operation: "remove",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        cause: removalCause,
      }),
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [message],
    });

    failRemoval = false;
    await manager.remove(message);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("rolls an enqueued message back out when the durable write fails", async () => {
    const registry = AtomRegistry.make();
    const writeCause = new Error("disk full");
    const manager = createThreadOutboxManager({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async () => {
          throw writeCause;
        },
        remove: async () => undefined,
      },
    });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await expect(manager.enqueue(message)).rejects.toEqual(
      new ThreadOutboxManagerError({
        operation: "enqueue",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        cause: writeCause,
      }),
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("updates a queued message in place but never resurrects a removed one", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const storage: ThreadOutboxStorage = {
      load: async () => ({ messages: [...stored.values()], errors: [] }),
      write: async (message) => {
        stored.set(message.messageId, message);
      },
      remove: async (message) => {
        stored.delete(message.messageId);
      },
    };
    const manager = createThreadOutboxManager({ registry, storage });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await manager.enqueue(message);
    const edited = { ...message, text: "edited" };
    await expect(manager.update(edited)).resolves.toBe(true);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    expect(stored.get(message.messageId)).toEqual(edited);

    await manager.remove(edited);
    await expect(manager.update({ ...message, text: "stale flush" })).resolves.toBe(false);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    expect(stored.size).toBe(0);
    registry.dispose();
  });

  it("composes concurrent modifications of one message instead of rejecting the later one", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const manager = createThreadOutboxManager({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async (message) => {
          stored.set(message.messageId, message);
        },
        remove: async () => undefined,
      },
    });
    const message = queuedMessage({
      messageId: "message-two-uploads",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    await manager.enqueue(message);

    // Two attachments finishing together each record their upload on the same message.
    const results = await Promise.all([
      manager.modify(message.messageId, (current) => ({ ...current, text: `${current.text} a` })),
      manager.modify(message.messageId, (current) => ({ ...current, text: `${current.text} b` })),
    ]);

    expect(results).toEqual([true, true]);
    const composed = { ...message, text: `${message.text} a b` };
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [composed],
    });
    expect(stored.get(message.messageId)).toEqual(composed);
    await manager.remove(composed);
    await expect(manager.modify(message.messageId, (current) => current)).resolves.toBe(false);
    registry.dispose();
  });

  it("rejects a stale revision before its payload reaches durable storage", async () => {
    const registry = AtomRegistry.make();
    const writes: string[] = [];
    const manager = createThreadOutboxManager({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async (message) => {
          writes.push(message.text);
        },
        remove: async () => undefined,
      },
    });
    const original = queuedMessage({
      messageId: "message-edit-race",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const edited = { ...original, text: "keep my changes" };

    await manager.enqueue(original);
    const revision = manager.revisionOf(original.messageId);
    await manager.update(edited);

    await expect(manager.update({ ...original, text: "stale upload" }, revision)).resolves.toBe(
      false,
    );
    expect(writes).toEqual([original.text, "keep my changes"]);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    registry.dispose();
  });

  it("refuses to remove a message that was rewritten after the removal decision", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const manager = createThreadOutboxManager({
      registry,
      storage: {
        load: async () => ({ messages: [...stored.values()], errors: [] }),
        write: async (message) => {
          stored.set(message.messageId, message);
        },
        remove: async (message) => {
          stored.delete(message.messageId);
        },
      },
    });
    const original = queuedMessage({
      messageId: "message-remove-race",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const edited = { ...original, text: "edited while restoring" };

    await manager.enqueue(original);
    const revision = manager.revisionOf(original.messageId);
    await manager.update(edited);

    await expect(manager.remove(original, revision)).resolves.toBe(null);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    expect(stored.get(original.messageId)).toEqual(edited);

    await expect(manager.remove(edited, manager.revisionOf(edited.messageId))).resolves.toEqual(
      edited,
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("retries instead of parking a file message while the server config loads", () => {
    expect(
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
        serverConfig: null,
      }),
    ).toEqual({ step: "retry" });
  });

  it("gates a sending file message on the server's file support and limit", () => {
    const unsupported = resolveThreadOutboxDispatchStep({
      deliveryAction: "send",
      fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
      serverConfig: { maxFileUploadBytes: undefined },
    });
    expect(unsupported.step === "restore" && unsupported.reason(mSource)).toBe(
      "This server does not support file attachments.",
    );
    const oversized = resolveThreadOutboxDispatchStep({
      deliveryAction: "send",
      fileAttachments: [{ name: "big.zip", sizeBytes: 2 * 1024 * 1024 }],
      serverConfig: { maxFileUploadBytes: 1024 * 1024 },
    });
    expect(oversized.step === "restore" && oversized.reason(mSource)).toBe(
      "'big.zip' exceeds the 1 MB attachment limit.",
    );
    expect(
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
        serverConfig: { maxFileUploadBytes: 1024 * 1024 },
      }),
    ).toEqual({ step: "send" });
  });

  it("only removes a missing-thread message after shell synchronization is live", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: false, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: false,
        shellStatus: "synchronizing",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: false, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("remove");
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: false, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("send");
  });

  it("removes a missing-thread message only after a settled family read when idle children can be omitted", () => {
    const missing = {
      message: deliverySubject({ isCreation: false, createdAt: "2026-01-01T00:00:00.000Z" }),
      threadExists: false,
      shellStatus: "live",
      environmentConnected: true,
      nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
    } as const;
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "pending" })).toBe("wait");
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "failed" })).toBe("wait");
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "settled" })).toBe("remove");
  });

  // Connectivity is the only gate on an existing thread. A message sent while a
  // turn is running still goes out immediately and is queued server-side; the
  // FIFO ordering that produces is pinned by ClaudeAdapter's queued-follow-up
  // tests, which is the only layer that can actually observe it.
  it("sends existing-thread messages whenever connected, and waits when not", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: false, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("send");
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: false, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: true,
        shellStatus: "live",
        environmentConnected: false,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("wait");
  });

  it("sends queued creations once connected and live, removing already-created ones", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: true, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: false,
        shellStatus: "cached",
        environmentConnected: false,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: true, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: false,
        shellStatus: "synchronizing",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: true, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("send");
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: true, createdAt: "2026-01-01T00:00:00.000Z" }),
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
      }),
    ).toBe("remove");
  });

  // Mobile's queue is durable and only removed on delivery, so without an age bound
  // a turn queued months ago would land verbatim in a thread that has moved on.
  it("retires a queued turn once it is older than the age bound", () => {
    // Pinned literally, not derived: every other assertion here computes its
    // timestamps FROM the constant, so they hold just as well if the bound
    // becomes twelve milliseconds or twelve years. Web's equivalent test has
    // exactly that gap - it never imports its own constant.
    expect(MAX_QUEUED_TURN_AGE_MS).toBe(12 * 60 * 60 * 1000);

    const queuedAt = "2026-01-01T00:00:00.000Z";
    const justInside = Date.parse(queuedAt) + MAX_QUEUED_TURN_AGE_MS - 1_000;
    const justOutside = Date.parse(queuedAt) + MAX_QUEUED_TURN_AGE_MS + 1_000;

    const action = (nowMs: number) =>
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: false, createdAt: queuedAt }),
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
        nowMs,
      });

    // Positive control: the same call sends while the turn is fresh, so
    // "remove" below is the age doing the work and not the other inputs.
    expect(action(justInside)).toBe("send");
    expect(action(justOutside)).toBe("remove");
  });

  // Pending tasks are the one thing in this queue the user can see and edit,
  // and editing deliberately preserves the original createdAt so the command
  // id stays stable. Expiring them would silently delete work still listed on
  // the home screen, and re-date the ones the user had just touched.
  it("never retires a queued pending task, however old", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: true, createdAt: "2020-01-01T00:00:00.000Z" }),
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:00.000Z"),
      }),
    ).toBe("send");
  });

  // An unparsable timestamp must not read as "infinitely old" and silently
  // eat the turn.
  it("keeps a queued turn whose timestamp cannot be parsed", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        message: deliverySubject({ isCreation: false, createdAt: "not-a-date" }),
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
        nowMs: Date.parse("2026-01-01T00:00:00.000Z"),
      }),
    ).toBe("send");
  });

  it("round-trips queued PR checkout sources and gates incomplete creations from sending", () => {
    const base = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const creationMessage = {
      ...base,
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      creation: {
        projectId: ProjectId.make("project-1"),
        workspaceMode: "worktree",
        branch: "fork/feature",
        worktreePath: null,
        startFromOrigin: false,
        pullRequestReference: "https://github.com/acme/repo/pull/123",
      },
    } satisfies QueuedThreadMessage;

    expect(decodeQueuedThreadMessage(encodeQueuedThreadMessage(creationMessage))).toEqual(
      creationMessage,
    );
    expect(isQueuedThreadCreationSendable(creationMessage)).toBe(true);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        creation: { ...creationMessage.creation, branch: null },
      }),
    ).toBe(false);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        creation: { ...creationMessage.creation, branch: "" },
      }),
    ).toBe(false);
    const plainFolderCreation = {
      ...creationMessage,
      creation: {
        ...creationMessage.creation,
        branch: null,
        repositories: ["/workspace/api"],
        startsFromRepositoryDefaults: true,
      },
    } satisfies QueuedThreadMessage;
    expect(decodeQueuedThreadMessage(encodeQueuedThreadMessage(plainFolderCreation))).toEqual(
      plainFolderCreation,
    );
    expect(isQueuedThreadCreationSendable(plainFolderCreation)).toBe(true);
    expect(isQueuedThreadCreationSendable({ ...creationMessage, modelSelection: undefined })).toBe(
      false,
    );
    expect(isQueuedThreadCreationSendable(base)).toBe(false);
    expect(isQueuedThreadCreationSendable({ ...creationMessage, text: "  " })).toBe(false);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        text: "",
        attachments: [
          {
            id: "image-1",
            type: "image",
            name: "photo.png",
            mimeType: "image/png",
            sizeBytes: 3,
            fileUri: "file:///documents/t3-composer-attachments/photo.png",
            previewUri: "file:///documents/t3-composer-attachments/photo.png",
            uploadedAttachmentId: "pending-photo-png",
            uploadEnvironmentId: EnvironmentId.make("environment-1"),
          },
        ],
      }),
    ).toBe(true);
  });

  it("retries transport failures but drops deterministic command failures", () => {
    expect(shouldRetryThreadOutboxDelivery(new Error("Socket is not connected"))).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery({
        _tag: "ConnectionTransientError",
        message: "temporarily unavailable",
      }),
    ).toBe(true);
    expect(shouldRetryThreadOutboxDelivery(new Error("Thread no longer exists"))).toBe(false);
    expect(
      shouldRetryThreadOutboxDelivery(
        new OrchestrationDispatchCommandError({ message: "Thread no longer exists" }),
      ),
    ).toBe(false);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentAuthorizationError({
          message: "Missing scope",
          requiredScope: "orchestration:operate",
        }),
      ),
    ).toBe(false);
  });

  it("does not resend a settings change the server already rejected", () => {
    // A rejected command ID is answered from its receipt forever, so retrying it never succeeds.
    const rejected = new OrchestrationDispatchCommandError({
      message:
        "Command message-1:runtime-mode was previously rejected: Failed to dispatch orchestration command thread.runtime-mode.set (message-1:runtime-mode).",
    });
    expect(
      resolveThreadOutboxFailureAction({
        stage: "settings-sync",
        error: rejected,
        interrupted: false,
      }),
    ).toBe("restore");
  });

  it("retries every in-flight transport failure by tag, not by message text", () => {
    const socketReasons = [
      new Socket.SocketReadError({ cause: new Error("The network connection was lost.") }),
      new Socket.SocketWriteError({ cause: new Error("Broken pipe") }),
      new Socket.SocketCloseError({ code: 1006 }),
      new Socket.SocketOpenError({ kind: "Timeout", cause: new Error("timeout") }),
    ];
    for (const reason of socketReasons) {
      const error = new RpcClientError.RpcClientError({ reason });
      expect(isTransportConnectionErrorMessage(error.message)).toBe(
        reason._tag === "SocketCloseError" || reason._tag === "SocketOpenError",
      );
      expect(shouldRetryThreadOutboxDelivery(error)).toBe(true);
    }
    expect(
      shouldRetryThreadOutboxDelivery(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "Error decoding message",
            cause: new Error("Unexpected end of JSON input"),
          }),
        }),
      ),
    ).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentRpcUnavailableError({
          environmentId: "environment-1",
          message: "Home is not connected.",
        }),
      ),
    ).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentNotRegisteredError({ environmentId: EnvironmentId.make("environment-1") }),
      ),
    ).toBe(true);
  });
});
