// Vimma's own writes under config.toml's `import` line (docs/specs/config-imports.md
// behaviours 23 to 25): each writer judges the merged config, still writes config.toml only, and
// refuses to add to or remove from a list an imported file holds.
import { describe, expect, test } from "vitest";
import {
  addAgentProviderText,
  appendRouteText,
  configReader,
  parseConfig,
  setConfigKeysText,
} from "../src/config/config.ts";
import { editSiteUnbindText } from "../src/config/site-edit.ts";

import type { FileRead } from "../src/config/imports.ts";

const ENV = { home: "/home/u", xdgConfigHome: "/home/u/.config" };
const DIR = "/home/u/.config/vimma";
const ROOT = `${DIR}/config.toml`;

/** The reader over the imported files as the host last read them (relative paths are in DIR). */
function reader(files: Record<string, string>) {
  const reads = new Map<string, FileRead>(
    Object.entries(files).map(([p, text]) => [p.startsWith("/") ? p : `${DIR}/${p}`, { text }]),
  );
  return configReader(ROOT, ENV, reads);
}

/** A key bound in config.toml to a command another file defines: config.toml alone fails. */
const CROSS = 'import = ["cmds.toml"]\n\n[modal.normal]\n"<C-p>" = ":go"\n';
const CMDS = { "cmds.toml": '[commands]\ngo = "tabline"\n' };

const PROVIDER = {
  name: "local",
  kind: "openai",
  endpoint: "http://localhost:11434/v1",
  model: "llama3",
};
const AGENT = {
  "agent.toml": [
    "[[agent.providers]]",
    'name = "work"',
    'kind = "openai"',
    'endpoint = "https://llm.example/v1"',
    'model = "m1"',
    "",
  ].join("\n"),
};

describe("configReader", () => {
  test("parses config.toml's text with the files it imports as last read", () => {
    expect(parseConfig(CROSS).errors[0]?.path).toBe('modal.normal."<C-p>"');
    const files = reader(CMDS);
    const r = files.parse(CROSS);
    expect(r.errors).toEqual([]);
    expect(r.config?.commands).toEqual({ go: "tabline" });
  });

  test("an import line that names a file the last read did not is refused, never read here", () => {
    const r = reader(CMDS).parse('import = ["cmds.toml", "new.toml"]\n');
    expect(r.config).toBeNull();
    expect(r.errors[0]?.message).toMatch(/changed since the last read; try again/);
  });

  test("heldIn names the imported file whose value is in force, null for config.toml or none", () => {
    const files = reader({
      ...AGENT,
      "keys.toml": '[sites."example.com"]\nunbind = ["j"]\n',
    });
    const text = 'import = ["agent.toml", "keys.toml"]\n';
    expect(files.heldIn(text, ["agent", "providers"])).toMatchObject({
      name: "agent.toml",
      path: `${DIR}/agent.toml`,
      shown: "~/.config/vimma/agent.toml",
    });
    expect(files.heldIn(text, ["sites", "example.com", "unbind"])).toMatchObject({
      name: "keys.toml",
      value: ["j"],
    });
    expect(files.heldIn(text, ["sites", "other.org", "unbind"])).toBeNull();
    const own = `${text}\n[[agent.providers]]\nname = "x"\nkind = "openai"\nendpoint = "https://a.example/v1"\nmodel = "m"\n`;
    expect(files.heldIn(own, ["agent", "providers"])).toBeNull();
  });
});

describe("config imports: the setup's keys (behaviours 23, 24)", () => {
  test("judged on the merged config: a file that loads only with its imports is written", () => {
    const edits = [{ table: "scroll", key: "step", value: 7 }];
    expect(setConfigKeysText(CROSS, edits)).toHaveProperty("error");
    const r = setConfigKeysText(CROSS, edits, { files: reader(CMDS) });
    expect(r).toEqual({ text: `${CROSS}\n[scroll]\nstep = 7\n` });
  });

  test("an error in an imported file refuses the edit and names that file", () => {
    const files = reader({ "keys.toml": '[keys]\nnew_tabb = ["ctrl+alt+c"]\n' });
    const text = 'import = ["keys.toml"]\n';
    const r = setConfigKeysText(text, [{ table: "scroll", key: "step", value: 7 }], { files });
    expect(r).toEqual({
      error:
        'keys.toml does not load now; fix it first: keys.toml:2: keys.new_tabb: unknown action "new_tabb" (did you mean "new_tab"?)',
    });
  });

  test("an edit the merge refuses is not written, and a scalar written is in force", () => {
    const files = reader({ "a.toml": '[search]\ndefault = "DuckDuckGo"\n' });
    const text = 'import = ["a.toml"]\n';
    const r = setConfigKeysText(text, [{ table: "search", key: "default", value: "Google" }], {
      files,
    });
    expect("text" in r && r.text).toBeTruthy();
    const after = files.parse((r as { text: string }).text);
    expect(after.config?.search?.default).toMatchObject({ name: "Google" });
    // A table in config.toml over a scalar in the imported file: the merge refuses it.
    const clash = reader({ "a.toml": "scroll = 3\n" });
    const refused = setConfigKeysText(
      text.replace("a.toml", "a.toml"),
      [{ table: "scroll", key: "step", value: 7 }],
      { files: clash },
    );
    expect(refused).toHaveProperty("error");
  });
});

describe("config imports: :route add (behaviour 23, 24)", () => {
  test("config.toml takes the rule when the merged config loads with it", () => {
    const rule = { domain: "example.com", workspace: "work" };
    expect(appendRouteText(CROSS, rule)).toHaveProperty("error");
    const r = appendRouteText(CROSS, rule, { files: reader(CMDS) });
    expect(r).toHaveProperty("append");
  });

  test("an imported file with an error refuses the rule and names the file", () => {
    const files = reader({ "keys.toml": '[scroll]\nstep = "x"\n' });
    const r = appendRouteText(
      'import = ["keys.toml"]\n',
      { domain: "a.example", workspace: "w" },
      {
        files,
      },
    );
    expect(r).toHaveProperty("error");
    expect((r as { error: string }).error).toMatch(
      /^keys\.toml does not load now; fix it first: keys\.toml:2:/,
    );
  });
});

describe("config imports: the agent's setup (behaviour 25)", () => {
  const text = 'import = ["agent.toml"]\n';

  test("a provider list an imported file holds is refused, with the file and the lines", () => {
    const r = addAgentProviderText(text, PROVIDER, { makeDefault: true, files: reader(AGENT) });
    expect(r).toEqual({
      error:
        "[[agent.providers]] is in ~/.config/vimma/agent.toml; nothing written; add there by hand: " +
        '[agent] default = "local" / [[agent.providers]] / name = "local" / kind = "openai" / ' +
        'endpoint = "http://localhost:11434/v1" / model = "llama3" / vision = false',
    });
  });

  test("a URL's user and password are not shown in the lines", () => {
    const secret = { ...PROVIDER, endpoint: "https://me:pw@llm.example/v1" };
    const r = addAgentProviderText(text, secret, { makeDefault: false, files: reader(AGENT) });
    expect((r as { error: string }).error).toContain('endpoint = "https://…@llm.example/v1"');
    expect((r as { error: string }).error).not.toContain("pw");
  });

  test("a provider the imported list has already becomes the default by config.toml's line", () => {
    const known = { ...PROVIDER, name: "w", endpoint: "https://llm.example/v1", model: "m1" };
    const r = addAgentProviderText(text, known, { makeDefault: true, files: reader(AGENT) });
    expect(r).toMatchObject({ name: "work", text: `${text}\n[agent]\ndefault = "work"\n` });
  });

  test("a list config.toml holds, or no file holds, is written in config.toml", () => {
    const own =
      'import = ["agent.toml"]\n\n[[agent.providers]]\nname = "mine"\nkind = "openai"\nendpoint = "https://a.example/v1"\nmodel = "m"\n';
    const r = addAgentProviderText(own, PROVIDER, { makeDefault: false, files: reader(AGENT) });
    expect(r).toMatchObject({ name: "local" });
    const none = reader({ "agent.toml": "[scroll]\nstep = 3\n" });
    expect(addAgentProviderText(text, PROVIDER, { makeDefault: false, files: none })).toMatchObject(
      { name: "local" },
    );
  });
});

describe("config imports: :siteunbind --save and :sitebind --delete (behaviour 25)", () => {
  const files = reader({ "keys.toml": '[sites."example.com"]\nunbind = ["j", "k"]\n' });
  const text = 'import = ["keys.toml"]\n';

  test("adding to a list an imported file holds is refused, with the file and the line", () => {
    expect(editSiteUnbindText(text, "example.com", { add: ["f"] }, { files })).toEqual({
      error:
        '[sites."example.com"] unbind is in ~/.config/vimma/keys.toml; nothing written; ' +
        'change it there by hand: [sites."example.com"] unbind = ["j", "k", "f"]',
    });
  });

  test("removing from it is refused the same way", () => {
    expect(editSiteUnbindText(text, "example.com", { remove: ["j"] }, { files })).toEqual({
      error:
        '[sites."example.com"] unbind is in ~/.config/vimma/keys.toml; nothing written; ' +
        'change it there by hand: [sites."example.com"] unbind = ["k"]',
    });
  });

  test("a change that changes nothing is said as before, without a refusal", () => {
    expect(editSiteUnbindText(text, "example.com", { add: ["j"] }, { files })).toEqual({
      text,
      added: [],
      already: ["j"],
      removed: [],
    });
    expect(editSiteUnbindText(text, "example.com", { remove: ["x"] }, { files })).toEqual({
      text,
      added: [],
      already: [],
      removed: [],
    });
  });

  test("a site no file lists yet is written in config.toml", () => {
    const r = editSiteUnbindText(text, "other.org", { add: ["f"] }, { files });
    expect(r).toMatchObject({ added: ["f"] });
    expect((r as { text: string }).text).toBe(`${text}\n[sites."other.org"]\nunbind = ["f"]\n`);
  });

  test("an imported table without unbind leaves the list to config.toml", () => {
    const insert = reader({ "keys.toml": '[sites."example.com"]\ninsert = "never"\n' });
    const r = editSiteUnbindText(text, "example.com", { add: ["f"] }, { files: insert });
    expect(r).toMatchObject({ added: ["f"] });
    const after = insert.parse((r as { text: string }).text);
    expect(after.errors).toEqual([]);
  });

  test("a file that loads only with its imports takes the edit", () => {
    expect(editSiteUnbindText(CROSS, "a.example", { add: ["f"] })).toHaveProperty("error");
    expect(
      editSiteUnbindText(CROSS, "a.example", { add: ["f"] }, { files: reader(CMDS) }),
    ).toMatchObject({ added: ["f"] });
  });
});
