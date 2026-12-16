import { assert, it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { OrchestrationProjectShell } from "./orchestrationProject.ts";
import { ApplicationProjectMetaUpdatedPayload } from "./applicationEvent.ts";
import { OrchestrationV2CheckpointJson } from "./orchestrationV2.ts";

import {
  ProjectFaviconPath,
  ProjectReadFileInput,
  ProjectReadTrustedFileInput,
  ReceivedProjectIcon,
} from "./project.ts";

describe("project file path inputs", () => {
  const decodeRead = Schema.decodeUnknownSync(ProjectReadFileInput);
  const decodeTrusted = Schema.decodeUnknownSync(ProjectReadTrustedFileInput);

  it("reads the file that was asked for, spaces and all", () => {
    // The failure this guards is silent: a trimming schema turns a request for
    // `notes ` into a request for `notes`, and on POSIX both can exist, so the
    // read succeeds against the wrong file instead of failing.
    expect(decodeTrusted({ path: "/tmp/notes " }).path).toBe("/tmp/notes ");
    expect(decodeRead({ cwd: "/w", relativePath: "docs/notes " }).relativePath).toBe("docs/notes ");
  });

  it("keeps a leading space, which is a name too", () => {
    // Relative, deliberately: `.trim()` only touches the ends of the whole
    // string, so an absolute path with an interior space would pass under the
    // old schema too and assert nothing.
    expect(decodeRead({ cwd: "/w", relativePath: " leading/notes.md" }).relativePath).toBe(
      " leading/notes.md",
    );
  });

  it("accepts a path past the old 512-character ceiling", () => {
    const deep = `/${Array.from({ length: 120 }, (_, index) => `segment-${String(index)}`).join("/")}`;
    expect(deep.length).toBeGreaterThan(512);
    expect(decodeTrusted({ path: deep }).path).toBe(deep);
  });

  it("still refuses an empty path", () => {
    expect(() => decodeTrusted({ path: "" })).toThrow();
  });
});

const decodeFaviconPath = Schema.decodeUnknownEffect(ProjectFaviconPath);

effectIt.effect("project favicon paths accept only supported image files", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* decodeFaviconPath("brand/icon.svg"), "brand/icon.svg");
    assert.strictEqual(
      yield* decodeFaviconPath("Resources/AppIcon.icns"),
      "Resources/AppIcon.icns",
    );
    assert.strictEqual((yield* Effect.exit(decodeFaviconPath(".env")))._tag, "Failure");
  }),
);

effectIt.effect("project favicon paths keep edge whitespace in file names", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* decodeFaviconPath(" logo.png"), " logo.png");
    assert.strictEqual((yield* Effect.exit(decodeFaviconPath("   ")))._tag, "Failure");
    const shell = yield* decodeProjectShell({
      id: "project-1",
      title: "Project",
      workspaceRoot: "/tmp/project",
      defaultModelSelection: null,
      scripts: [],
      faviconPath: " logo.png",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.strictEqual(shell.faviconPath, " logo.png");
  }),
);
const decodeReceivedIcon = Schema.decodeUnknownEffect(ReceivedProjectIcon);
const decodeProjectShell = Schema.decodeUnknownEffect(OrchestrationProjectShell);

effectIt.effect("an icon kind from a newer server shows the default icon", () =>
  Effect.gen(function* () {
    assert.isNull(yield* decodeReceivedIcon({ kind: "image", url: "https://example.com/a.png" }));
    const shell = yield* decodeProjectShell({
      id: "project-1",
      title: "Project",
      workspaceRoot: "/tmp/project",
      defaultModelSelection: null,
      scripts: [],
      projectIcon: { kind: "image", url: "https://example.com/a.png" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.isNull(shell.projectIcon);
    const broken = yield* Effect.exit(decodeReceivedIcon({ kind: "emoji" }));
    assert.strictEqual(broken._tag, "Failure");
  }),
);

// The fork's workspace members were retired at the 61st reconcile. Stored project rows, project
// events, checkpoints and client caches written before then can still carry `members` or
// `memberStates`; decoding ignores those keys rather than failing.
const decodeStoredShell = Schema.decodeUnknownEffect(OrchestrationProjectShell);
const decodeStoredMetaUpdated = Schema.decodeUnknownEffect(ApplicationProjectMetaUpdatedPayload);
// As the projection store reads a checkpoint row: JSON text.
const decodeStoredCheckpoint = Schema.decodeEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointJson),
);

describe("payloads written while workspace members existed", () => {
  const member = { id: "m-1", path: "/work/api", title: "api", integrationBranch: "main" };

  effectIt.effect("still decode, dropping the retired keys", () =>
    Effect.gen(function* () {
      const shell = yield* decodeStoredShell({
        id: "project-1",
        title: "Project",
        workspaceRoot: "/tmp/project",
        defaultModelSelection: null,
        scripts: [],
        members: [member],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      assert.notProperty(shell, "members");

      const metaUpdated = yield* decodeStoredMetaUpdated({
        projectId: "project-1",
        members: [member],
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      assert.notProperty(metaUpdated, "members");

      const checkpoint = yield* decodeStoredCheckpoint(
        JSON.stringify({
          id: "checkpoint-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          runId: null,
          nodeId: "node-1",
          parentCheckpointId: null,
          ordinalWithinScope: 0,
          appRunOrdinal: null,
          ref: "refs/t3/checkpoint-1",
          status: "ready",
          files: [],
          memberStates: [{ memberId: "m-1", headSha: "abc", isDirty: false }],
          capturedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
      assert.notProperty(checkpoint, "memberStates");
    }),
  );
});
