// `[mcp] sites` (docs/specs/agent-browser-parity.md P24; security.md M105, 08-config-toml F17):
// the hosts the user lists start every agent task's sites, so writing there raises no site
// question. Each entry is a host name as written, matched by its site only; anything else (a
// wildcard, an address, a port, a user name) is reported and left out, never widened.
import { describe, expect, test } from "vitest";
import { parseConfig } from "../src/config/config.ts";
import { DEFAULT_CONFIG, formatDefaultsToml } from "../src/config/defaults.ts";
import { configSiteHost, quotedEntry } from "../src/agent/task-sites.ts";

const cfg = (...lines: string[]) => ["# config.toml", ...lines].join("\n") + "\n";

describe("[mcp] sites (agent-browser-parity P24)", () => {
  test("none by default, and the reference file shows the key", () => {
    expect(parseConfig("").config?.mcp.sites).toEqual([]);
    expect(DEFAULT_CONFIG.mcp?.sites).toEqual([]);
    expect(formatDefaultsToml()).toMatch(/^sites = \[\]/m);
  });

  test("host names are kept lower case, each once, in the order written", () => {
    const r = parseConfig(
      cfg("[mcp]", 'sites = ["Shop.Example", "127.0.0.1", "localhost", "shop.example"]'),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.config?.mcp.sites).toEqual(["shop.example", "127.0.0.1", "localhost"]);
  });

  test("an international name is kept in its ASCII form, so a look-alike is another site", () => {
    expect(configSiteHost("bücher.example")).toEqual({ host: "xn--bcher-kva.example" });
    // A Cyrillic "а" in place of the Latin one.
    expect(configSiteHost("exаmple.com")).toEqual({ host: "xn--exmple-4nf.com" });
  });

  test("a value that is not a list of strings is an error, and the file is not applied", () => {
    for (const [value, got] of [
      ['"example.com"', "a string"],
      ["[1]", "an integer"],
    ]) {
      const r = parseConfig(cfg("[mcp]", `sites = ${value}`));
      expect(r.config).toBeNull();
      expect(r.errors.map((e) => [e.line, e.path, e.message])).toEqual([
        [3, "mcp.sites", `expected a list of host names, got ${got}`],
      ]);
    }
  });

  test("an entry that is not a host name is reported and left out; the rest apply", () => {
    const bad: [string, string][] = [
      ["*.example.com", "a host covers its whole site, so no wildcard is needed"],
      ["https://example.com", "write the host alone, without https:// or a path"],
      ["example.com/shop", "write the host alone, without https:// or a path"],
      ["example.com:8080", "write the host alone, without a port"],
      ["user@example.com", "write the host alone, without a user name"],
      [".example.com", "write the host alone, without a leading or trailing dot"],
      ["example.com.", "write the host alone, without a leading or trailing dot"],
      ["exa mple.com", "it is not a host name"],
      ["", "it is not a host name"],
      ["1.2", "it is not a host name as written; write it as the browser shows it"],
      ["0x7f.0.0.1", "it is not a host name as written; write it as the browser shows it"],
      ["[::1]", "it is not a host name"],
      ["a..b.com", "it is not a host name"],
      ["-a.com", "it is not a host name"],
      ["a-.com", "it is not a host name"],
      ["é%2Eexample.com", "it is not a host name"],
      ["ex%41mple.com", "it is not a host name"],
      // A character the parser folds into ASCII or drops: the site would be other than written.
      ["example\uFF0Ecom", "it is not a host name as written; write it as the browser shows it"],
      ["example\u3002com", "it is not a host name as written; write it as the browser shows it"],
      ["ｅｘａｍｐｌｅ.com", "it is not a host name as written; write it as the browser shows it"],
      ["exam\u034Fple.com", "it is not a host name as written; write it as the browser shows it"],
      ["exam\uFE0Fple.com", "it is not a host name as written; write it as the browser shows it"],
      ["Ⅷ.com", "it is not a host name as written; write it as the browser shows it"],
    ];
    for (const [entry, why] of bad) expect(configSiteHost(entry), entry).toEqual({ problem: why });
    const r = parseConfig(cfg("[mcp]", 'sites = ["*.example.com", "example.org"]'));
    expect(r.errors).toEqual([]);
    expect(r.config?.mcp.sites).toEqual(["example.org"]);
    expect(r.warnings.map((w) => [w.line, w.path, w.message])).toEqual([
      [
        3,
        "mcp.sites",
        '"*.example.com" is not a site: a host covers its whole site, so no wildcard is ' +
          "needed; it is left out",
      ],
    ]);
  });

  test("a warning shows an entry's control characters escaped", () => {
    const r = parseConfig(cfg("[mcp]", 'sites = ["a\\u202eb.com"]'));
    expect(r.warnings[0]?.message).toContain('"a\\u202eb.com"');
  });

  test("a warning escapes what could fake its quotes or hide in them", () => {
    expect(quotedEntry('a.com" is fine; "b')).toBe('"a.com\\u0022 is fine; \\u0022b"');
    expect(quotedEntry("a\u0301\u3000\u00a0\ue000\ud800 b")).toBe(
      '"a\\u0301\\u3000\\u00a0\\ue000\\ud800 b"',
    );
  });
});
