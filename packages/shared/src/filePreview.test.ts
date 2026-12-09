import { describe, expect, it } from "vite-plus/test";

import {
  filePreviewKind,
  decodeFilePreviewText,
  epubPreviewRequest,
  epubPreviewUrl,
  hostPreviewMimeTypeFromExtension,
  isWorkspaceFontPreviewPath,
  isWorkspaceImagePreviewPath,
  isWorkspacePreviewEntryPath,
  isWorkspaceVideoPreviewPath,
  mediaKindFromPath,
  VIDEO_CONTENT_TYPE_BY_EXTENSION,
  WORKSPACE_TEXT_VIEWER_EXTENSIONS,
  WORKSPACE_VIDEO_PREVIEW_EXTENSIONS,
  officePreviewKind,
} from "./filePreview.ts";

describe("workspace file previews", () => {
  it("passes only a same-origin signed file to the EPUB reader", () => {
    const source = "https://code.example/api/assets/signed/Example.epub?version=1";
    const viewer = new URL(epubPreviewUrl(source, "Example #1.epub")!);
    expect(viewer.pathname).toBe("/epub-preview.html");
    expect(viewer.search).toBe("");
    expect(epubPreviewRequest(viewer)).toEqual({ src: source, name: "Example #1.epub" });
    expect(epubPreviewUrl("file:///user/Example.epub", "Example.epub")).toBeNull();
    viewer.hash = new URLSearchParams({ file: "/api/assets/../../admin" }).toString();
    expect(epubPreviewRequest(viewer)).toBeNull();
  });

  it.each([
    ["zip", "archive", "application/zip"],
    ["sqlite", "sqlite", "application/vnd.sqlite3"],
  ])("recognizes binary preview %s", (extension, kind, mimeType) => {
    const name = `files#draft/sample.${extension.toUpperCase()}`;
    for (const genericMime of [
      "",
      "application/octet-stream",
      "binary/octet-stream",
      "application/unknown",
      " APPLICATION/UNKNOWN ; charset=utf-8",
      "text/plain",
    ]) {
      expect(filePreviewKind({ name, mimeType: genericMime })).toBe(kind);
    }
    expect(filePreviewKind({ name: "download", mimeType })).toBe(kind);
    expect(isWorkspacePreviewEntryPath(name)).toBe(true);
    expect(isWorkspacePreviewEntryPath(`${name}?download=1`)).toBe(false);
    expect(hostPreviewMimeTypeFromExtension(`.${extension}`)).toBe(mimeType);
  });
  it("previews a TypeScript file the OS labels as MPEG transport stream as text", () => {
    expect(filePreviewKind({ name: "clamp.ts", mimeType: "video/mp2t" })).toBe("text");
  });
  it.each(["ttf"])("previews %s fonts through signed host assets", (extension) => {
    expect(
      filePreviewKind({ name: `sample.${extension}`, mimeType: "application/octet-stream" }),
    ).toBe("font");
    expect(filePreviewKind({ name: "download", mimeType: `font/${extension}` })).toBe("font");
    expect(isWorkspaceFontPreviewPath(`/tmp/sample.${extension.toUpperCase()}`)).toBe(true);
    expect(isWorkspacePreviewEntryPath(`sample.${extension}`)).toBe(true);
    expect(hostPreviewMimeTypeFromExtension(`.${extension}`)).toBe(`font/${extension}`);
    expect(isWorkspaceFontPreviewPath(`sample.${extension}?download=1`)).toBe(false);
    expect(filePreviewKind({ name: `sample.${extension}`, mimeType: "application/zip" })).toBe(
      "archive",
    );
  });
  it.each([
    [
      "quarterly-report.DOCX",
      "docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [
      "finance#q4/operating-plan.xlsx",
      "xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
  ])("recognizes Office assets at literal path %s", (name, kind, mimeType) => {
    expect(officePreviewKind({ name })).toBe(kind);
    for (const genericMime of [
      "",
      "application/octet-stream",
      "binary/octet-stream",
      "application/unknown",
      " APPLICATION/UNKNOWN ; charset=utf-8",
      "text/plain",
    ]) {
      expect(filePreviewKind({ name, mimeType: genericMime })).toBe(kind);
    }
    expect(isWorkspacePreviewEntryPath(name)).toBe(true);
    expect(hostPreviewMimeTypeFromExtension(`.${kind}`)).toBe(mimeType);
    expect(filePreviewKind({ name: "download", mimeType })).toBe(kind);
    expect(filePreviewKind({ name, mimeType: "application/zip" })).toBe("archive");
  });

  it.each(["photo.heic", "photo.jfif"])("recognizes image preview path %s", (path) => {
    expect(isWorkspaceImagePreviewPath(path)).toBe(true);
    expect(isWorkspacePreviewEntryPath(path)).toBe(true);
  });

  it("serves a .jfif photo as JPEG", () => {
    expect(hostPreviewMimeTypeFromExtension(".JFIF")).toBe("image/jpeg");
  });

  it("serves audio in place from the host like video and browser documents", () => {
    expect(hostPreviewMimeTypeFromExtension(".m4a")).toBe("audio/mp4");
    expect(hostPreviewMimeTypeFromExtension(".weba")).toBe("audio/webm");
    expect(hostPreviewMimeTypeFromExtension(".mp4")).toBe("video/mp4");
    expect(hostPreviewMimeTypeFromExtension(".txt")).toBeNull();
    expect(hostPreviewMimeTypeFromExtension(".constructor")).toBeNull();
    expect(hostPreviewMimeTypeFromExtension(".toString")).toBeNull();
    expect(hostPreviewMimeTypeFromExtension(".__proto__")).toBeNull();
    expect(hostPreviewMimeTypeFromExtension(".webm-audio")).toBe("audio/webm");
  });
});

describe("workspace text viewer extensions", () => {
  // The client matches on a bare extension and the server on a dotted one, so
  // this list is only shareable while every entry is dotted and lowercase.
  it("is uniformly dotted, lowercase and free of duplicates", () => {
    const malformed = WORKSPACE_TEXT_VIEWER_EXTENSIONS.filter(
      (extension) => !/^\.[a-z0-9]+$/.test(extension),
    );

    expect(malformed).toEqual([]);
    expect(new Set(WORKSPACE_TEXT_VIEWER_EXTENSIONS).size).toBe(
      WORKSPACE_TEXT_VIEWER_EXTENSIONS.length,
    );
  });

  // These are not oversights, so an addition should have to argue with a test
  // rather than silently widen the one gate that keeps prose like `example.com`
  // from turning into a clickable chip.
  it.each([".md", ".markdown", ".html", ".htm", ".env", ".png", ".pdf", ".m", ".mm"])(
    "deliberately excludes %s",
    (extension) => {
      expect(WORKSPACE_TEXT_VIEWER_EXTENSIONS).not.toContain(extension);
    },
  );

  it("still covers the common cases both surfaces rely on", () => {
    // The pair to the exclusions above: an empty or gutted list would satisfy
    // every "not.toContain" in this block.
    expect(WORKSPACE_TEXT_VIEWER_EXTENSIONS).toContain(".ts");
    expect(WORKSPACE_TEXT_VIEWER_EXTENSIONS).toContain(".json");
    expect(WORKSPACE_TEXT_VIEWER_EXTENSIONS).toContain(".py");
    expect(WORKSPACE_TEXT_VIEWER_EXTENSIONS.length).toBeGreaterThan(60);
  });
});

describe("workspace video preview paths", () => {
  it("recognises the five video extensions, case-insensitively, on the literal filename", () => {
    expect(isWorkspaceVideoPreviewPath("/Users/me/demo.mp4")).toBe(true);
    expect(isWorkspaceVideoPreviewPath("/Users/me/demo.WEBM")).toBe(true);
    expect(isWorkspaceVideoPreviewPath("/Users/me/clip.mov")).toBe(true);
    expect(isWorkspaceVideoPreviewPath("/Users/me/clip.m4v")).toBe(true);
    expect(isWorkspaceVideoPreviewPath("/Users/me/clip.ogv")).toBe(true);
    // Callers pass filesystem paths, so `?` and `#` are filename characters.
    expect(isWorkspaceVideoPreviewPath("/Users/me/demo#v2.mp4")).toBe(true);
    expect(isWorkspaceVideoPreviewPath("/Users/me/demo.mp4?raw=1")).toBe(false);
  });

  it("rejects non-video paths, including lookalikes", () => {
    expect(isWorkspaceVideoPreviewPath("/Users/me/photo.png")).toBe(false);
    expect(isWorkspaceVideoPreviewPath("/Users/me/notes.md")).toBe(false);
    expect(isWorkspaceVideoPreviewPath("/Users/me/mp4")).toBe(false);
    expect(isWorkspaceVideoPreviewPath("/Users/me/archive.mp4.zip")).toBe(false);
  });

  it("maps every listed extension to a content type", () => {
    for (const extension of WORKSPACE_VIDEO_PREVIEW_EXTENSIONS) {
      expect(VIDEO_CONTENT_TYPE_BY_EXTENSION[extension]).toMatch(/^video\//);
    }
  });

  // `/api/assets` admits video by naming this predicate's sibling explicitly.
  // Widening the entry predicate instead would also turn on "open in a browser
  // preview" for video, which is a different feature nobody asked for.
  it("leaves the browser-preview entry predicate untouched", () => {
    expect(isWorkspacePreviewEntryPath("/Users/me/demo.mp4")).toBe(false);
  });
});

describe("media path parsing", () => {
  // regression: #9023 media kind comes from the decoded pathname, ignoring query and hash
  it.each([
    ["https://cdn.example/clip.webm?download=1#t=2", "video"],
    ["https://example.com/download?name=recording.mp4", null],
    ["/tmp/tone.MP3", "audio"],
    ["tone.webm", "video"],
  ])("classifies the decoded pathname of %s", (source, kind) => {
    expect(mediaKindFromPath(source)).toBe(kind);
  });
});

describe("attachment preview classification", () => {
  it.each([
    ["example.json", "application/octet-stream", "text"],
    ["report.pdf", "application/pdf", "pdf"],
    ["page.HTML", "", "html"],
    ["diagram.mmd", "", "mermaid"],
    ["deploy.sh", "application/x-shellscript", "text"],
    ["setup.ps1", "application/x-powershell", "text"],
    ["build.bat", "application/x-bat", "text"],
    ["install.cmd", "", "text"],
    ["App.tsx", "application/x-tiled-tsx", "text"],
    ["report.CSV", "application/vnd.ms-excel", "text"],
    ["report.xls", "application/vnd.ms-excel", "unsupported"],
    ["image.bmp", "application/octet-stream", "image"],
    ["recording.mp3", "", "audio"],
    ["archive.zip", "application/zip", "archive"],
    ["misleading.json", "application/pdf", "pdf"],
  ])("classifies %s (%s) as %s", (name, mimeType, expected) => {
    expect(filePreviewKind({ name, mimeType })).toBe(expected);
  });
  it("rejects binary and invalid UTF-8 data", () => {
    expect(() => decodeFilePreviewText(new Uint8Array([65, 0, 66]))).toThrow("binary");
    expect(() => decodeFilePreviewText(new Uint8Array([255]))).toThrow("UTF-8");
  });
  it("decodes a GBK source file instead of rejecting it", () => {
    const gbk = new Uint8Array([
      0x2f, 0x2f, 0x20, 0xd6, 0xd0, 0xce, 0xc4, 0xd7, 0xa2, 0xca, 0xcd, 0x0a, 0x69, 0x6e, 0x74,
      0x20, 0x61, 0x20, 0x3d, 0x20, 0x31, 0x3b, 0x0a,
    ]);
    expect(decodeFilePreviewText(gbk)).toEqual({
      text: "// 中文注释\nint a = 1;\n",
      truncated: false,
    });
    // Every byte pair here is also a Hangul syllable in CP949.
    const hello = [0xc4, 0xe3, 0xba, 0xc3];
    expect(decodeFilePreviewText(new Uint8Array(hello)).text).toBe("你好");
    expect(
      decodeFilePreviewText(new Uint8Array([...hello, ...hello, ...hello, ...hello])).text,
    ).toBe("你好你好你好你好");
  });
  it("does not show a CP949/EUC-KR file as GB18030 Chinese mojibake", () => {
    // "배정번호,건조 1존 OP\n102410,75.6648\n" encoded as CP949
    const cp949 = new Uint8Array([
      0xb9, 0xe8, 0xc1, 0xa4, 0xb9, 0xf8, 0xc8, 0xa3, 0x2c, 0xb0, 0xc7, 0xc1, 0xb6, 0x20, 0x31,
      0xc1, 0xb8, 0x20, 0x4f, 0x50, 0x0a, 0x31, 0x30, 0x32, 0x34, 0x31, 0x30, 0x2c, 0x37, 0x35,
      0x2e, 0x36, 0x36, 0x34, 0x38, 0x0a,
    ]);
    expect(decodeFilePreviewText(cp949).text).toBe("배정번호,건조 1존 OP\n102410,75.6648\n");
    expect(decodeFilePreviewText(cp949.subarray(4, 21)).text).toBe("번호,건조 1존 OP\n");
    expect(decodeFilePreviewText(cp949.subarray(0, 8)).text).toBe("배정번호");
  });
  it("still prefers UTF-8 when the bytes are valid UTF-8", () => {
    expect(decodeFilePreviewText(new TextEncoder().encode("// 中文注释\n")).text).toBe(
      "// 中文注释\n",
    );
  });
});
