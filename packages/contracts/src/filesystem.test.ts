import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { FilesystemBrowseInput, FilesystemGetMetadataInput } from "./filesystem.ts";

// FORK: upstream deleted this file. These fork tests guard the wire path contract
// (4096-character bound, paths carried untrimmed).
describe("FilesystemGetMetadataInput", () => {
  const decode = Schema.decodeUnknownSync(FilesystemGetMetadataInput);
  it("bounds request size and path lengths", () => {
    expect(() => decode({ paths: [] })).toThrow();
    expect(() => decode({ paths: Array.from({ length: 65 }, () => "/file") })).toThrow();
    // The fork's wire path bound is 4096 (Linux PATH_MAX), not upstream's 512.
    expect(() => decode({ paths: ["/" + "x".repeat(4096)] })).toThrow();
    expect(decode({ paths: ["/" + "x".repeat(4095)] }).paths).toHaveLength(1);
    expect(decode({ paths: Array.from({ length: 64 }, () => "/file") }).paths).toHaveLength(64);
  });
});

describe("FilesystemBrowseInput", () => {
  const decode = Schema.decodeUnknownSync(FilesystemBrowseInput);

  it("carries a path with significant trailing whitespace verbatim", () => {
    // `FilesystemBrowseEntry.name` is untrimmed because a folder may be named
    // `reports ` — so the request that lists it has to survive the round trip.
    // A trimming schema does not reject this, it browses a DIFFERENT directory.
    expect(decode({ partialPath: "/tmp/reports /" }).partialPath).toBe("/tmp/reports /");
    expect(decode({ partialPath: "/tmp/x", cwd: "/w/ s " }).cwd).toBe("/w/ s ");
  });

  it("accepts a path longer than any single platform's PATH_MAX floor", () => {
    // A nested node_modules path clears 512 characters without trying.
    const deep = `/${Array.from({ length: 120 }, (_, index) => `segment-${String(index)}`).join("/")}`;
    expect(deep.length).toBeGreaterThan(512);
    expect(decode({ partialPath: deep }).partialPath).toBe(deep);
  });

  it("still refuses an empty path", () => {
    expect(() => decode({ partialPath: "" })).toThrow();
  });
});
