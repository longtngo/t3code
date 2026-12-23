import { describe, expect, it } from "vite-plus/test";

import {
  fileRoutePathSegments,
  isBrowserPreviewFile,
  isImagePreviewFile,
  isVideoPreviewFile,
  rendersFromAssetUrl,
  resolveFileLinkPath,
  resolveMarkdownFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "./filePath";

describe("resolveFileLinkPath", () => {
  it.each([
    ["/home/maria/project", "~/.agents/AGENTS.md", "/home/maria/.agents/AGENTS.md"],
    ["C:\\Users\\maria\\project", "~\\.agents\\AGENTS.md", "C:\\Users\\maria\\.agents\\AGENTS.md"],
  ])("expands a home link from %s", (cwd, path, expected) => {
    expect(resolveFileLinkPath(cwd, path)).toBe(expected);
    expect(fileRoutePathSegments(expected).join("/")).toBe(expected);
  });

  it("resolves a ../ link above the workspace root like web, but not above /", () => {
    expect(resolveFileLinkPath("/repo/apps/web", "../../packages/shared/src/x.ts")).toBe(
      "/repo/packages/shared/src/x.ts",
    );
    expect(resolveFileLinkPath("/repo/apps/web", "../../../../x.ts")).toBeNull();
  });
});

describe("resolveMarkdownFileLinkPath", () => {
  it("collapses ../ in a link relative to the markdown file's folder", () => {
    expect(resolveMarkdownFileLinkPath("/repo", "/repo/docs/internals", "../operations/a.md")).toBe(
      "/repo/docs/operations/a.md",
    );
  });

  it("keeps an absolute link's ../ for the filesystem to resolve", () => {
    expect(
      resolveMarkdownFileLinkPath("/repo", "/repo/docs", "/tmp/artifacts/link/../only.txt"),
    ).toBe("/tmp/artifacts/link/../only.txt");
  });
});

describe("resolveWorkspaceRelativeFilePath", () => {
  it("converts absolute paths inside the workspace", () => {
    expect(
      resolveWorkspaceRelativeFilePath("/Users/julius/repo", "/Users/julius/repo/src/main.ts"),
    ).toBe("src/main.ts");
    expect(resolveWorkspaceRelativeFilePath("C:\\repo", "c:\\repo\\src\\main.ts")).toBe(
      "src/main.ts",
    );
  });

  it("rejects paths outside the workspace", () => {
    expect(resolveWorkspaceRelativeFilePath("/repo", "/other/main.ts")).toBeNull();
    expect(resolveWorkspaceRelativeFilePath("/repo", "../other/main.ts")).toBeNull();
    expect(resolveWorkspaceRelativeFilePath("/repo", "/repo/../outside.txt")).toBeNull();
    expect(resolveWorkspaceRelativeFilePath(null, "/repo/main.ts")).toBeNull();
  });
});

describe("file preview types", () => {
  it("recognizes browser and image previews", () => {
    expect(isBrowserPreviewFile("reports/summary.html")).toBe(true);
    expect(isImagePreviewFile("assets/icon.png")).toBe(true);
    expect(isImagePreviewFile("assets/diagram.SVG")).toBe(true);
    // Paths are literal filenames: `?` does not start a query.
    expect(isImagePreviewFile("assets/diagram.SVG?raw=1")).toBe(false);
    expect(isImagePreviewFile("src/image.ts")).toBe(false);
  });

  it("recognizes video previews", () => {
    expect(isVideoPreviewFile("media/demo.mp4")).toBe(true);
    expect(isVideoPreviewFile("media/clip.MOV")).toBe(true);
    expect(isVideoPreviewFile("src/player.ts")).toBe(false);
  });
});

describe("rendersFromAssetUrl", () => {
  // Drives both the file screen's default view mode and the text preload skip.
  // A video answering false is preloaded as text and opens on the binary read
  // error, which is exactly the bug this branch fixes.
  it("covers every kind the screen previews from its asset URL", () => {
    expect(rendersFromAssetUrl("media/demo.mp4")).toBe(true);
    expect(rendersFromAssetUrl("assets/icon.png")).toBe(true);
    expect(rendersFromAssetUrl("reports/summary.html")).toBe(true);
    expect(rendersFromAssetUrl("media/voice.mp3")).toBe(true);
  });

  it("leaves text and markdown on the source path", () => {
    expect(rendersFromAssetUrl("src/main.ts")).toBe(false);
    expect(rendersFromAssetUrl("README.md")).toBe(false);
  });
});
