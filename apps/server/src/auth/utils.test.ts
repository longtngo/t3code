import { describe, expect, it } from "vite-plus/test";

import {
  deriveAuthClientMetadata,
  resolveClientIpAddress,
  resolveSessionCookieName,
} from "./utils.ts";

describe("deriveAuthClientMetadata", () => {
  it("records the forwarded client address of a request proxied by Tailscale Serve", () => {
    const metadata = deriveAuthClientMetadata({
      request: {
        headers: {
          "x-forwarded-for": "100.64.0.2",
          "x-forwarded-host": "host-a.tailnet-name.ts.net",
          "x-forwarded-proto": "https",
        },
        source: { remoteAddress: "127.0.0.1" },
      } as never,
    });

    expect(metadata.ipAddress).toBe("100.64.0.2");

    const direct = deriveAuthClientMetadata({
      request: {
        headers: { "x-forwarded-for": "100.64.0.2" },
        source: { remoteAddress: "192.168.1.20" },
      } as never,
    });
    expect(direct.ipAddress).toBe("192.168.1.20");
  });
});

describe("session cookie isolation", () => {
  it("isolates loopback web servers by port and server state", () => {
    const first = resolveSessionCookieName({
      mode: "web",
      port: 5775,
      host: "127.0.0.1",
      instanceKey: "/tmp/t3-agent-one",
      environmentId: "environment-one",
      development: true,
    });
    const second = resolveSessionCookieName({
      mode: "web",
      port: 5775,
      host: "127.0.0.1",
      instanceKey: "/tmp/t3-agent-two",
      environmentId: "environment-two",
      development: true,
    });

    expect(first).toMatch(/^t3_session_5775_[a-f0-9]{12}$/);
    expect(second).toMatch(/^t3_session_5775_[a-f0-9]{12}$/);
    expect(first).not.toBe(second);
  });

  // regression: #8085 isolate remote web session cookies
  it("isolates remote web servers by server state", () => {
    const first = resolveSessionCookieName({
      mode: "web",
      port: 3773,
      host: "192.168.1.50",
      instanceKey: "/srv/t3-one",
      environmentId: "environment-one",
      development: false,
    });
    const second = resolveSessionCookieName({
      mode: "web",
      port: 5775,
      host: "192.168.1.50",
      instanceKey: "/srv/t3-two",
      environmentId: "environment-two",
      development: false,
    });

    expect(first).toMatch(/^t3_session_[a-f0-9]{12}$/);
    expect(second).toMatch(/^t3_session_[a-f0-9]{12}$/);
    expect(first).not.toBe(second);
  });
});
describe("resolveClientIpAddress", () => {
  // The reported case: a co-located proxy makes every remote device look local.
  it("reports the forwarded client when the peer is the local proxy", () => {
    expect(
      resolveClientIpAddress({ socketAddress: "127.0.0.1", forwardedFor: "203.0.113.7" }),
    ).toBe("203.0.113.7");
  });

  // The local proxy appends the address it saw, so only the right-most entry is its
  // own; anything to its left came from the client and may be forged.
  it("takes the right-most entry of a proxy chain, not a client-planted left one", () => {
    expect(
      resolveClientIpAddress({
        socketAddress: "::1",
        forwardedFor: "10.0.0.1, 203.0.113.7",
      }),
    ).toBe("203.0.113.7");
  });

  // The direction that costs something. The recorded address is shown as the connecting
  // device, so a remote client that sets this header must not get to choose what the
  // audit screen says about it.
  it("ignores the header from a remote peer, which could be forging it", () => {
    expect(resolveClientIpAddress({ socketAddress: "203.0.113.7", forwardedFor: "10.0.0.1" })).toBe(
      "203.0.113.7",
    );
  });

  it("keeps the loopback peer when no proxy set the header", () => {
    expect(resolveClientIpAddress({ socketAddress: "127.0.0.1", forwardedFor: undefined })).toBe(
      "127.0.0.1",
    );
  });

  it("keeps the loopback peer when the header is present but empty", () => {
    expect(resolveClientIpAddress({ socketAddress: "127.0.0.1", forwardedFor: " , " })).toBe(
      "127.0.0.1",
    );
  });

  it("reports nothing when the socket had no address and no proxy spoke for it", () => {
    expect(
      resolveClientIpAddress({ socketAddress: undefined, forwardedFor: "203.0.113.7" }),
    ).toBeUndefined();
  });
});
