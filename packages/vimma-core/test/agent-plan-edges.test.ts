/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The edges of a plan's sites and of the user's own hosts and addresses
// (docs/specs/agent-browser-parity.md P23; docs/specs/agent-one-question.md behaviour 12;
// security.md M109, M117): a name with a trailing dot, a local suffix on its own, an address
// of numbers that is not quite one, and the IPv4 ranges at their limits, written as IPv4 or
// inside an IPv6 address.
import { describe, expect, test } from "vitest";
import { isLocalName, isPrivateAddress, planSiteHost } from "../src/agent/agent-plan.ts";

describe("isLocalName", () => {
  test("a trailing dot is the same name", () => {
    expect(isLocalName("localhost.")).toBe(true);
    expect(isLocalName("printer.local.")).toBe(true);
    expect(isLocalName("shop.example.")).toBe(false);
  });

  test("a local suffix with a dot in it is local on its own too", () => {
    expect(isLocalName("home.arpa")).toBe(true);
    expect(isLocalName("HOME.ARPA")).toBe(true);
    expect(isLocalName("myhome.arpa")).toBe(false);
  });

  test("an IPv6 address written with an IPv4 tail is an address", () => {
    expect(isLocalName("::ffff:8.8.8.8")).toBe(true);
    expect(isLocalName("[64:ff9b::1.2.3.4]")).toBe(true);
  });
});

describe("planSiteHost", () => {
  test("a local suffix with a dot in it is refused on its own", () => {
    expect(planSiteHost("home.arpa")).toEqual({
      problem:
        '"home.arpa" in sites is a local name: a plan names public sites; open it with vimma_open, which asks the user',
    });
    expect(planSiteHost("myhome.arpa")).toEqual({ host: "myhome.arpa" });
  });
});

describe("isPrivateAddress: IPv4", () => {
  test("the limits of each range", () => {
    const mine = [
      "100.64.0.0",
      "100.127.255.255",
      "169.254.0.1",
      "172.16.0.0",
      "172.31.0.1",
      "192.168.0.1",
      "0.1.2.3",
      "10.255.255.255",
    ];
    const theirs = [
      "100.63.255.255",
      "100.128.0.0",
      "169.253.0.1",
      "169.255.0.1",
      "170.254.0.1",
      "172.15.255.255",
      "172.32.0.0",
      "171.16.0.1",
      "192.167.0.1",
      "192.169.0.1",
      "193.168.0.1",
      "1.0.0.1",
      "11.0.0.1",
      "126.0.0.1",
      "128.0.0.1",
    ];
    for (const addr of mine) expect(isPrivateAddress(addr), addr).toBe(true);
    for (const addr of theirs) expect(isPrivateAddress(addr), addr).toBe(false);
  });

  test("the second number of a range means nothing under another first number", () => {
    for (const addr of [
      "8.64.0.1",
      "8.100.0.1",
      "8.254.0.1",
      "8.16.0.1",
      "8.20.0.1",
      "8.168.0.1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });

  test("white space around an address is not part of it", () => {
    expect(isPrivateAddress(" 10.0.0.1 ")).toBe(true);
    expect(isPrivateAddress("\t192.168.1.1\n")).toBe(true);
  });

  test("a number past 255, or text before or after the four numbers, is no address", () => {
    for (const addr of [
      "10.0.0.256",
      "192.168.1.300",
      "127.0.0.999",
      "a10.0.0.1",
      "10.0.0.1a",
      "x127.0.0.1",
      "127.0.0.1x",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });
});

describe("isPrivateAddress: IPv6", () => {
  test("brackets around an address and a zone after it are not part of it", () => {
    expect(isPrivateAddress("[::1]")).toBe(true);
    expect(isPrivateAddress("[fe80::1]")).toBe(true);
    expect(isPrivateAddress("fe80::1%eth0")).toBe(true);
    expect(isPrivateAddress("[fe80::1%wlan0]")).toBe(true);
    expect(isPrivateAddress("fe80::1%25en0")).toBe(true);
  });

  test("a bracket inside the address is not one around it", () => {
    expect(isPrivateAddress("::[1")).toBe(false);
    expect(isPrivateAddress("::]1")).toBe(false);
  });

  test("a word of hexadecimal digits with no colon is no address", () => {
    for (const addr of ["fc00", "fe80", "fd12", "abc"]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });

  test("a character that is not a digit, a colon or a dot anywhere makes it no address", () => {
    for (const addr of ["fc00g::1", "fe80::zz", "fe80::1 x", "fc00::1/7", "x::1"]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });

  test("an IPv4 address mapped into IPv6 is read only at the start", () => {
    expect(isPrivateAddress("1::ffff:10.0.0.1")).toBe(false);
    expect(isPrivateAddress("2001:db8::ffff:192.168.1.1")).toBe(false);
  });

  test("a mapped address in hexadecimal is read by its first group's two bytes", () => {
    // 192.168.1.1, 169.254.1.1, 172.16.0.1, 100.64.0.1
    for (const addr of [
      "::ffff:c0a8:101",
      "::ffff:a9fe:101",
      "::ffff:ac10:1",
      "::ffff:6440:ff",
      "::ffff:c0a8:ffff",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(true);
    }
    // 8.8.8.8, 169.1.1.1 (a first group whose low byte is not 254), 172.32.0.1
    for (const addr of ["::ffff:808:808", "::ffff:a901:101", "::ffff:ac20:1"]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });

  test("a mapped address of another shape is no address of the user's", () => {
    for (const addr of [
      "::ffff:1:7f00:1",
      "::ffff:7f00:1:1",
      "::ffff:7f00:12345",
      "::ffff:7f000:1",
      "::ffff:1:2:3",
      "::ffff:7f00",
      "::ffff:10.0.0",
      "::ffff:10.0.0.256",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });
});

// RFC 6052 and 8215: a NAT64 gateway reaches an IPv4 address through an IPv6 one that carries
// it, so the IPv4 address inside says whose network the response came from. The forms are those
// inet_ntop prints (compressed, with a hexadecimal or a dotted tail) and the written-out ones.
describe("isPrivateAddress: IPv4 inside a NAT64 or an IPv4-compatible address", () => {
  test("a well-known NAT64 address (64:ff9b::/96) is judged by the IPv4 address it carries", () => {
    for (const addr of [
      "64:ff9b::a00:1",
      "64:ff9b::7f00:1",
      "64:ff9b::c0a8:101",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b::ac10:1",
      "64:ff9b::6440:1",
      "64:ff9b::10.0.0.1",
      "64:ff9b::192.168.1.1",
      "64:FF9B::A00:1",
      "[64:ff9b::a00:1]",
      "64:ff9b:0:0:0:0:a00:1",
      "64:ff9b:0:0:0:0:10.0.0.1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(true);
    }
    for (const addr of [
      "64:ff9b::808:808",
      "64:ff9b::8.8.8.8",
      "64:ff9b::5db8:d822",
      "64:ff9b::ac20:1",
      "64:ff9b:0:1::a00:1",
      "64:ff9b:0:0:1::a00:1",
      "64:ff9a::a00:1",
      "65:ff9b::a00:1",
      "164:ff9b::a00:1",
      "64:9b::a00:1",
      "64:ff9b:101::a00:1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });

  test("a local-use NAT64 address (64:ff9b:1::/48) is judged by each place RFC 6052 allows", () => {
    for (const addr of [
      "64:ff9b:1::a00:1", // a /96 prefix
      "64:ff9b:1:abcd:0:0:c0a8:101", // a /96 prefix with a subnet
      "64:ff9b:1::192.168.1.1",
      "64:ff9b:1:a00:0:100::", // a /48 prefix: 10.0.0.1
      "64:ff9b:1:a:0:1::", // a /56 prefix: 10.0.0.1
      "64:ff9b:1:5:a:0:100:0", // a /64 prefix: 10.0.0.1
      // A translator need not check byte 8 or the bytes after the IPv4 address.
      "64:ff9b:1:a00:100:100::",
      "64:ff9b:1:a00:0:100:0:1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(true);
    }
    for (const addr of [
      "64:ff9b:1::808:808",
      "64:ff9b:1::8.0.0.0",
      "64:ff9b:1:808:8:800::", // a /48 prefix: 8.8.8.8
      "64:ff9b:1:5:8:808:800:0", // a /64 prefix: 8.8.8.8
      "64:ff9b:2::a00:1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });

  test("an IPv4-compatible or translated address (::a.b.c.d) is judged by the IPv4 address it carries", () => {
    for (const addr of [
      "::127.0.0.1",
      "::10.0.0.1",
      "::192.168.1.1",
      "::7f00:1",
      "::a00:1",
      "::c0a8:101",
      "0:0:0:0:0:0:0:1",
      "0:0:0:0:0:0:0:0",
      "0:0:0:0:0:0:a00:1",
      "0:0:0:0:0:ffff:a00:1",
      "0:0:0:0:0:ffff:10.0.0.1",
      "0:0:0:0:0::a00:1",
      "::ffff:0:a00:1",
      "::ffff:0:10.0.0.1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(true);
    }
    for (const addr of [
      "::8.8.8.8",
      "::808:808",
      "0:0:0:0:0:0:808:808",
      "0:0:0:0:0:ffff:808:808",
      "::ffff:0:808:808",
      "::0:0:0:808:808",
      // Only all of ::/96, ::ffff:0:0/96 and ::ffff:0:0:0/96 carry one.
      "::1:a00:1",
      "::ff00:a00:1",
      "::ff:a00:1",
      "::1:0:a00:1",
      "::ffff:1:a00:1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });

  test("an address of the wrong shape is no address of the user's", () => {
    for (const addr of [
      "64:ff9b::a00::1",
      "64:ff9b:::a00:1",
      "64:ff9b:0:0:0:0:0:a00:1",
      "64:ff9b:0:0:0:a00:1",
      "64:ff9b::10.0.0.1:0",
      "64:ff9b:10.0.0.1::",
      "64:ff9b::10.0.0.256",
      "64:ff9b::1a00:12345",
      ":64:ff9b::a00:1",
      "64:ff9b::a00:1:",
      "::0.0.0.0.1",
      "0:0:0:0:0:0.0.10.0::",
      "::0.0.10.0:0",
      "0:0:0:0:0:0:a00::1",
      "0:0:0:0:0:0:0::a00:1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });
});

describe("isPrivateAddress: link-local is fe80::/10 only", () => {
  test("a neighbour of fe80::/10 is not the user's", () => {
    for (const addr of ["febf::1", "fe80::1"]) expect(isPrivateAddress(addr), addr).toBe(true);
    for (const addr of ["2080::1", "fe00::1", "fec0::1", "ff80::1"]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });
});
