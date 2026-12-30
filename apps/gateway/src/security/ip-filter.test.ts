import { describe, expect, it } from "vitest";
import { isClientIpAllowed, isIpNetwork } from "./ip-filter.js";

describe("IP filtering", () => {
  it("validates IPv4, IPv6, and CIDR network entries", () => {
    expect(isIpNetwork("192.0.2.1")).toBe(true);
    expect(isIpNetwork("192.0.2.0/24")).toBe(true);
    expect(isIpNetwork("2001:db8::/32")).toBe(true);
    expect(isIpNetwork("192.0.2.0/99")).toBe(false);
  });

  it("applies allow rules with deny rules taking precedence", () => {
    expect(isClientIpAllowed("192.0.2.18", ["192.0.2.0/24"], [])).toBe(true);
    expect(isClientIpAllowed("198.51.100.4", ["192.0.2.0/24"], [])).toBe(false);
    expect(isClientIpAllowed("192.0.2.18", ["192.0.2.0/24"], ["192.0.2.18"])).toBe(false);
    expect(isClientIpAllowed("2001:db8::2", ["2001:db8::/32"], [])).toBe(true);
    expect(isClientIpAllowed("198.51.100.4", [], [])).toBe(true);
  });
});
