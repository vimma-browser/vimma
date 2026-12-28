import { describe, test, expect } from "vitest";
import {
  ADDON_COMMAND_MAX,
  ADDON_ID_MAX,
  BUTTON_COMMANDS,
  UNSUPPORTED_COMMANDS,
  addonTargetText,
  parseAddonTarget,
  planAddonRun,
} from "../src/ui/addon-run.ts";

import type { AddonRunState, AddonTarget } from "../src/ui/addon-run.ts";

const ID = "keepassxc-browser@keepassxc.org";

/** The target a text parses to, failing the test when it is refused. */
const target = (text: string): AddonTarget => {
  const parsed = parseAddonTarget(text);
  if (!("target" in parsed)) throw new Error(`refused: ${parsed.error}`);
  return parsed.target;
};

/** The reason a text is refused with, failing the test when it parses. */
const refusal = (text: string): string => {
  const parsed = parseAddonTarget(text);
  if (!("error" in parsed)) throw new Error(`parsed: ${JSON.stringify(parsed.target)}`);
  return parsed.error;
};

const state = (over: Partial<AddonRunState> = {}): AddonRunState => ({
  name: "KeePassXC-Browser",
  enabled: true,
  privateAllowed: false,
  commands: ["fill_username_password", "show_password_generator", "_execute_action"],
  ...over,
});

const normal = { picker: "ctrl+b e", privateWindow: false };

describe("parseAddonTarget", () => {
  test("a key without a command means the button", () => {
    expect(parseAddonTarget("uBlock0@raymondhill.net")).toStrictEqual({
      target: { id: "uBlock0@raymondhill.net", command: null },
    });
  });

  test("a key splits at its first slash into id and command", () => {
    expect(parseAddonTarget(`${ID}/show_password_generator`)).toStrictEqual({
      target: { id: ID, command: "show_password_generator" },
    });
    // An add-on id has no slash, so a later one belongs to the command's name.
    expect(parseAddonTarget("a@x/b/c")).toStrictEqual({ target: { id: "a@x", command: "b/c" } });
  });

  test("a GUID id is kept whole", () => {
    const guid = "{446900e4-71c2-419f-a6a7-df9c091e268b}";
    expect(target(`${guid}/autofill_login`)).toStrictEqual({
      id: guid,
      command: "autofill_login",
    });
  });

  test("each of Firefox's names for the button is the button", () => {
    expect(BUTTON_COMMANDS).toStrictEqual(["_execute_action", "_execute_browser_action"]);
    for (const name of BUTTON_COMMANDS) {
      expect(parseAddonTarget(`${ID}/${name}`)).toStrictEqual({
        target: { id: ID, command: null },
      });
    }
  });

  test("an empty text or id is refused", () => {
    expect(refusal("")).toBe("the add-on id is empty");
    expect(refusal("/fill")).toBe("the add-on id is empty");
  });

  test("an empty command after the slash is refused", () => {
    expect(refusal(`${ID}/`)).toBe(
      'the command after "/" is empty (write the id alone for the add-on\'s button)',
    );
  });

  test("an id over its limit is refused, one at the limit is kept", () => {
    expect(ADDON_ID_MAX).toBe(128);
    expect(target("i".repeat(128)).id).toBe("i".repeat(128));
    expect(refusal("i".repeat(129))).toBe("the add-on id is longer than 128 characters");
  });

  test("a command over its limit is refused, one at the limit is kept", () => {
    expect(ADDON_COMMAND_MAX).toBe(128);
    expect(target(`${ID}/${"c".repeat(128)}`).command).toBe("c".repeat(128));
    expect(refusal(`${ID}/${"c".repeat(129)}`)).toBe("the command is longer than 128 characters");
  });

  test("the limits count characters, not UTF-16 units", () => {
    expect(target("😀".repeat(128)).id).toBe("😀".repeat(128));
    expect(refusal("😀".repeat(129))).toBe("the add-on id is longer than 128 characters");
  });

  test("a control or invisible character anywhere is refused", () => {
    const reason = "an add-on target must not hold a control or invisible character";
    for (const bad of ["\u0000", "\t", "\n", "\u001b", "\u007f", "\u0085", "\u202e", "\u2066"]) {
      expect(refusal(`a${bad}@x`)).toBe(reason);
      expect(refusal(`a@x/fill${bad}`)).toBe(reason);
    }
  });

  test("a lone surrogate is refused", () => {
    expect(refusal("a\uD800@x")).toBe(
      "an add-on target must not hold a control or invisible character",
    );
  });

  test("whitespace in the id is refused, since no add-on id has any", () => {
    for (const text of [" a@x", "a@x ", "a @x/fill", "a\u00a0@x"]) {
      expect(refusal(text)).toBe("the add-on id must not hold a space");
    }
    // A command's name is the add-on's own key in its manifest, which may hold one.
    expect(target("a@x/fill login").command).toBe("fill login");
  });

  test("a page action or a sidebar is refused", () => {
    expect(UNSUPPORTED_COMMANDS).toStrictEqual(["_execute_page_action", "_execute_sidebar_action"]);
    for (const name of UNSUPPORTED_COMMANDS) {
      expect(refusal(`${ID}/${name}`)).toBe(
        `${name}: page actions and sidebars are not run from Vimma`,
      );
    }
  });

  test("the constants cannot be changed", () => {
    expect(Object.isFrozen(BUTTON_COMMANDS)).toBe(true);
    expect(Object.isFrozen(UNSUPPORTED_COMMANDS)).toBe(true);
  });

  test("the target it gives cannot be changed", () => {
    expect(Object.isFrozen(target(`${ID}/fill`))).toBe(true);
  });
});

describe("addonTargetText", () => {
  test("is the id alone for the button, and id/command for a command", () => {
    expect(addonTargetText({ id: ID, command: null })).toBe(ID);
    expect(addonTargetText({ id: ID, command: "fill_username_password" })).toBe(
      `${ID}/fill_username_password`,
    );
  });

  test("parse and text are each other's inverse", () => {
    for (const text of [ID, `${ID}/fill_username_password`, "a@x/b/c", "{guid}/autofill_login"]) {
      expect(addonTargetText(target(text))).toBe(text);
    }
    for (const t of [
      { id: ID, command: null },
      { id: ID, command: "show_password_generator" },
      { id: "a@x", command: "b/c" },
    ]) {
      expect(target(addonTargetText(t))).toStrictEqual(t);
    }
  });
});

describe("planAddonRun", () => {
  test("an add-on that is not installed says so", () => {
    expect(planAddonRun({ id: ID, command: null }, null, normal)).toStrictEqual({
      refuse: `${ID} is not installed`,
    });
    expect(
      planAddonRun({ id: ID, command: "fill" }, null, { ...normal, label: "KeePassXC-Browser" }),
    ).toStrictEqual({ refuse: "KeePassXC-Browser is not installed" });
  });

  test("a disabled add-on is refused", () => {
    expect(
      planAddonRun({ id: ID, command: null }, state({ enabled: false }), normal),
    ).toStrictEqual({ refuse: "KeePassXC-Browser is disabled (x in ctrl+b e enables it)" });
  });

  test("a private window refuses an add-on not allowed there", () => {
    const t = { id: ID, command: "fill_username_password" };
    expect(planAddonRun(t, state(), { picker: "ctrl+b e", privateWindow: true })).toStrictEqual({
      refuse: "KeePassXC-Browser is not allowed in private windows (P in ctrl+b e)",
    });
    expect(
      planAddonRun({ id: ID, command: null }, state(), { picker: "ctrl+b e", privateWindow: true }),
    ).toStrictEqual({
      refuse: "KeePassXC-Browser is not allowed in private windows (P in ctrl+b e)",
    });
  });

  test("a private window runs an add-on allowed there", () => {
    const t = { id: ID, command: "fill_username_password" };
    expect(
      planAddonRun(t, state({ privateAllowed: true }), { picker: "ctrl+b e", privateWindow: true }),
    ).toStrictEqual({ run: "command", command: "fill_username_password" });
  });

  test("the button runs the button", () => {
    expect(planAddonRun({ id: ID, command: null }, state(), normal)).toStrictEqual({
      run: "button",
    });
    // An add-on that declares no command at all still has its button.
    expect(planAddonRun({ id: ID, command: null }, state({ commands: [] }), normal)).toStrictEqual({
      run: "button",
    });
  });

  test("a declared command runs that command", () => {
    expect(
      planAddonRun({ id: ID, command: "show_password_generator" }, state(), normal),
    ).toStrictEqual({ run: "command", command: "show_password_generator" });
  });

  test("a command the add-on does not declare is refused", () => {
    expect(planAddonRun({ id: ID, command: "autofill_login" }, state(), normal)).toStrictEqual({
      refuse: "KeePassXC-Browser has no command autofill_login",
    });
    expect(
      planAddonRun({ id: ID, command: "autofill_login" }, state(), {
        ...normal,
        missing: "refuse",
      }),
    ).toStrictEqual({ refuse: "KeePassXC-Browser has no command autofill_login" });
  });

  test("for the login key a command the add-on does not declare opens the popup with a notice", () => {
    expect(
      planAddonRun({ id: ID, command: "autofill_login" }, state(), { ...normal, missing: "popup" }),
    ).toStrictEqual({
      run: "button",
      notice: "KeePassXC-Browser has no command autofill_login: opened its popup",
    });
  });

  test("a target built with one of Firefox's button names is the button", () => {
    for (const command of BUTTON_COMMANDS) {
      expect(planAddonRun({ id: ID, command }, state({ commands: [] }), normal)).toStrictEqual({
        run: "button",
      });
    }
  });

  test("a target built with a page action or a sidebar is refused", () => {
    for (const command of UNSUPPORTED_COMMANDS) {
      expect(
        planAddonRun({ id: ID, command }, state({ commands: [command] }), {
          ...normal,
          missing: "popup",
        }),
      ).toStrictEqual({ refuse: `${command}: page actions and sidebars are not run from Vimma` });
    }
  });

  test("the checks come in the order of the table", () => {
    const t = { id: ID, command: "autofill_login" };
    const all = { picker: "ctrl+b e", privateWindow: true, missing: "refuse" } as const;
    // Not installed comes before everything, whatever else would be refused.
    expect(planAddonRun(t, null, all)).toStrictEqual({ refuse: `${ID} is not installed` });
    // Disabled comes before the private window and the missing command.
    expect(planAddonRun(t, state({ enabled: false }), all)).toStrictEqual({
      refuse: "KeePassXC-Browser is disabled (x in ctrl+b e enables it)",
    });
    // The private window comes before the missing command, also when that would open the popup.
    expect(planAddonRun(t, state(), all)).toStrictEqual({
      refuse: "KeePassXC-Browser is not allowed in private windows (P in ctrl+b e)",
    });
    expect(planAddonRun(t, state(), { ...all, missing: "popup" })).toStrictEqual({
      refuse: "KeePassXC-Browser is not allowed in private windows (P in ctrl+b e)",
    });
    // Only then the command.
    expect(planAddonRun(t, state({ privateAllowed: true }), all)).toStrictEqual({
      refuse: "KeePassXC-Browser has no command autofill_login",
    });
  });

  test("names, labels, ids and commands in a text are cut at 64 characters", () => {
    const long = "N".repeat(100);
    const cut = `${"N".repeat(63)}…`;
    const cmd = "c".repeat(100);
    const cutCmd = `${"c".repeat(63)}…`;
    expect(
      planAddonRun({ id: ID, command: null }, state({ name: long, enabled: false }), normal),
    ).toStrictEqual({ refuse: `${cut} is disabled (x in ctrl+b e enables it)` });
    expect(planAddonRun({ id: ID, command: cmd }, state({ name: long }), normal)).toStrictEqual({
      refuse: `${cut} has no command ${cutCmd}`,
    });
    expect(
      planAddonRun({ id: ID, command: cmd }, state({ name: long }), {
        ...normal,
        missing: "popup",
      }),
    ).toStrictEqual({ run: "button", notice: `${cut} has no command ${cutCmd}: opened its popup` });
    expect(planAddonRun({ id: long, command: null }, null, normal)).toStrictEqual({
      refuse: `${cut} is not installed`,
    });
    expect(planAddonRun({ id: ID, command: null }, null, { ...normal, label: long })).toStrictEqual(
      { refuse: `${cut} is not installed` },
    );
    // 64 characters are kept whole.
    const exact = "N".repeat(64);
    expect(planAddonRun({ id: exact, command: null }, null, normal)).toStrictEqual({
      refuse: `${exact} is not installed`,
    });
  });

  test("an add-on's name cannot put control or bidirectional characters into a notice", () => {
    expect(
      planAddonRun(
        { id: ID, command: null },
        state({ name: "Evil\u202eNAME\n", enabled: false }),
        normal,
      ),
    ).toStrictEqual({ refuse: "EvilNAME is disabled (x in ctrl+b e enables it)" });
  });

  test("the label names only an add-on that is not installed", () => {
    const options = { picker: "ctrl+b e", privateWindow: true, label: "Other" };
    expect(
      planAddonRun({ id: ID, command: null }, state({ enabled: false }), options),
    ).toStrictEqual({ refuse: "KeePassXC-Browser is disabled (x in ctrl+b e enables it)" });
    expect(planAddonRun({ id: ID, command: null }, state(), options)).toStrictEqual({
      refuse: "KeePassXC-Browser is not allowed in private windows (P in ctrl+b e)",
    });
    expect(
      planAddonRun({ id: ID, command: "nope" }, state(), {
        ...options,
        picker: "ctrl+b e",
        privateWindow: false,
      }),
    ).toStrictEqual({ refuse: "KeePassXC-Browser has no command nope" });
    expect(
      planAddonRun({ id: ID, command: "nope" }, state(), {
        ...options,
        picker: "ctrl+b e",
        privateWindow: false,
        missing: "popup",
      }),
    ).toStrictEqual({
      run: "button",
      notice: "KeePassXC-Browser has no command nope: opened its popup",
    });
  });

  test("every bidi control and mark is taken out of a name, and a joiner stays", () => {
    const name = "A\u2067B\u200fC\u061cD\u2069E\u200eF\u202aG\u2066H\u2068I";
    expect(
      planAddonRun({ id: ID, command: null }, state({ name, enabled: false }), normal),
    ).toStrictEqual({ refuse: "ABCDEFGHI is disabled (x in ctrl+b e enables it)" });
    const family = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}";
    expect(
      planAddonRun({ id: ID, command: null }, state({ name: family, enabled: false }), normal),
    ).toStrictEqual({ refuse: `${family} is disabled (x in ctrl+b e enables it)` });
  });

  test("a target built by hand cannot put bidi controls into a notice", () => {
    expect(planAddonRun({ id: "a\u202e@x", command: null }, null, normal)).toStrictEqual({
      refuse: "a@x is not installed",
    });
    expect(planAddonRun({ id: ID, command: "fi\u2066ll" }, state(), normal)).toStrictEqual({
      refuse: "KeePassXC-Browser has no command fill",
    });
  });

  test("an add-on whose name is empty is named by its id", () => {
    for (const name of ["", "\u202e\u2066"]) {
      expect(
        planAddonRun({ id: ID, command: null }, state({ name, enabled: false }), normal),
      ).toStrictEqual({ refuse: `${ID} is disabled (x in ctrl+b e enables it)` });
    }
  });

  test("an empty command built by hand is refused as parse refuses it", () => {
    for (const missing of ["refuse", "popup"] as const) {
      expect(planAddonRun({ id: ID, command: "" }, state(), { ...normal, missing })).toStrictEqual({
        refuse: 'the command after "/" is empty (write the id alone for the add-on\'s button)',
      });
    }
  });

  test("a declared command is matched exactly", () => {
    expect(
      planAddonRun({ id: ID, command: "Fill_Username_Password" }, state(), normal),
    ).toStrictEqual({ refuse: "KeePassXC-Browser has no command Fill_Username_Password" });
  });

  test("the plan it gives cannot be changed", () => {
    expect(Object.isFrozen(planAddonRun({ id: ID, command: null }, state(), normal))).toBe(true);
  });
});
