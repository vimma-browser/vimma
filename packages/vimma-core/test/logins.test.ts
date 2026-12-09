import { runInNewContext } from "node:vm";
import { describe, test, expect } from "vitest";
import {
  LOGIN_MANAGERS,
  NO_LOGIN_FIELD,
  SAVED_LOGINS_OFF,
  LOGIN_LIST_GAP,
  LOGIN_LIST_MAX_FRAMES,
  LOGIN_LIST_MAX_WIDTH,
  LOGIN_LIST_MIN_WIDTH,
  SEVERAL_MANAGERS,
  isLoginList,
  noSavedLoginText,
  parseLoginFieldReply,
  parseLoginListReply,
  resolveLoginManager,
} from "../src/page/logins.ts";

// docs/specs/keyboard-logins.md: behaviours 2, 3, 6, 7 and 18; decisions 2, 7, 15, 20 and 24.

const BITWARDEN = "{446900e4-71c2-419f-a6a7-df9c091e268b}";
const KEEPASSXC = "keepassxc-browser@keepassxc.org";
const ONEPASSWORD = "{d634138d-c276-4fc8-924b-40a0ea21d284}";
const UBLOCK = "uBlock0@raymondhill.net";

const auto = { manager: "auto", fillCommand: "" };

describe("the table of password managers", () => {
  test("lists the eight managers of behaviour 6, in its order, by add-on id", () => {
    expect(LOGIN_MANAGERS.map((m) => [m.name, m.id, m.label, m.fill])).toEqual([
      ["bitwarden", BITWARDEN, "Bitwarden", "autofill_login"],
      ["keepassxc", KEEPASSXC, "KeePassXC-Browser", "fill_username_password"],
      ["1password", ONEPASSWORD, "1Password", null],
      ["proton-pass", "78272b6fa58f4a1abaac99321d503a20@proton.me", "Proton Pass", null],
      ["lastpass", "support@lastpass.com", "LastPass", null],
      ["nordpass", "nordpassStandalone@nordsecurity.com", "NordPass", null],
      ["dashlane", "jetpack-extension@dashlane.com", "Dashlane", null],
      ["keeper", "KeeperFFStoreExtension@KeeperSecurityInc", "Keeper", null],
    ]);
  });

  test("every entry of the table names the version it was read at", () => {
    for (const m of LOGIN_MANAGERS) {
      expect(m.readAt, m.name).toMatch(/^\d+(\.\d+)+$/);
    }
    expect(Object.fromEntries(LOGIN_MANAGERS.map((m) => [m.name, m.readAt]))).toEqual({
      bitwarden: "2026.11.0",
      keepassxc: "1.10.4.1",
      "1password": "8.12.46.29",
      "proton-pass": "1.45.0",
      lastpass: "4.157.0",
      nordpass: "7.13.7",
      dashlane: "6.2649.0",
      keeper: "18.3.1",
    });
  });

  test("holds ids and command names only (decision 7)", () => {
    for (const m of LOGIN_MANAGERS) {
      expect(Object.keys(m).sort(), m.name).toEqual(["fill", "id", "label", "name", "readAt"]);
    }
  });

  test("names and ids are unique, and no name is a keyword of [passwords] manager", () => {
    const names = LOGIN_MANAGERS.map((m) => m.name);
    const ids = LOGIN_MANAGERS.map((m) => m.id);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(names).not.toContain("auto");
    expect(names).not.toContain("browser");
  });

  test("cannot be changed at run time", () => {
    expect(Object.isFrozen(LOGIN_MANAGERS)).toBe(true);
    for (const m of LOGIN_MANAGERS) expect(Object.isFrozen(m), m.name).toBe(true);
  });
});

describe("resolveLoginManager", () => {
  test("browser is Firefox's saved logins, whatever is installed", () => {
    expect(resolveLoginManager({ manager: "browser", fillCommand: "" }, [BITWARDEN])).toEqual({
      kind: "browser",
    });
  });

  test("auto picks the one known manager that is installed and enabled", () => {
    expect(resolveLoginManager(auto, [UBLOCK, BITWARDEN])).toEqual({
      kind: "addon",
      target: { id: BITWARDEN, command: "autofill_login" },
      label: "Bitwarden",
    });
    expect(resolveLoginManager(auto, [ONEPASSWORD])).toEqual({
      kind: "addon",
      target: { id: ONEPASSWORD, command: null },
      label: "1Password",
    });
  });

  test("auto picks the browser when no known manager is installed", () => {
    expect(resolveLoginManager(auto, [])).toEqual({ kind: "browser" });
    expect(resolveLoginManager(auto, [UBLOCK])).toEqual({ kind: "browser" });
  });

  test("auto with two known managers picks none and says so", () => {
    expect(resolveLoginManager(auto, [BITWARDEN, UBLOCK, KEEPASSXC])).toEqual({
      kind: "refuse",
      text: SEVERAL_MANAGERS,
    });
    expect(SEVERAL_MANAGERS).toBe(
      "several password managers: set [passwords] manager in config.toml",
    );
  });

  test("auto counts an id listed twice once", () => {
    expect(resolveLoginManager(auto, [KEEPASSXC, KEEPASSXC])).toEqual({
      kind: "addon",
      target: { id: KEEPASSXC, command: "fill_username_password" },
      label: "KeePassXC-Browser",
    });
  });

  test("auto matches ids exactly", () => {
    expect(resolveLoginManager(auto, [BITWARDEN.toUpperCase(), ` ${KEEPASSXC}`])).toEqual({
      kind: "browser",
    });
  });

  test("a known name resolves to its add-on id and fill command", () => {
    expect(resolveLoginManager({ manager: "keepassxc", fillCommand: "" }, [KEEPASSXC])).toEqual({
      kind: "addon",
      target: { id: KEEPASSXC, command: "fill_username_password" },
      label: "KeePassXC-Browser",
    });
    expect(resolveLoginManager({ manager: "keeper", fillCommand: "" }, [])).toEqual({
      kind: "addon",
      target: { id: "KeeperFFStoreExtension@KeeperSecurityInc", command: null },
      label: "Keeper",
    });
  });

  test("a known name resolves to its add-on when another known manager is enabled too", () => {
    expect(
      resolveLoginManager({ manager: "bitwarden", fillCommand: "" }, [BITWARDEN, KEEPASSXC]),
    ).toEqual({
      kind: "addon",
      target: { id: BITWARDEN, command: "autofill_login" },
      label: "Bitwarden",
    });
  });

  test("a known name whose add-on is not installed still names it, never the browser", () => {
    // The user named a manager: the layer then says "<label> is not installed".
    expect(resolveLoginManager({ manager: "bitwarden", fillCommand: "" }, [])).toEqual({
      kind: "addon",
      target: { id: BITWARDEN, command: "autofill_login" },
      label: "Bitwarden",
    });
  });

  test("an unknown value is an add-on id", () => {
    expect(resolveLoginManager({ manager: UBLOCK, fillCommand: "" }, [])).toEqual({
      kind: "addon",
      target: { id: UBLOCK, command: null },
    });
    // A table name in another case is not the table's name.
    expect(resolveLoginManager({ manager: "Bitwarden", fillCommand: "" }, [BITWARDEN])).toEqual({
      kind: "addon",
      target: { id: "Bitwarden", command: null },
    });
  });

  test("a table add-on given by its id is an add-on given by id: its popup", () => {
    // Behaviour 7: an empty fill_command means the popup for an add-on given by id.
    expect(resolveLoginManager({ manager: BITWARDEN, fillCommand: "" }, [])).toEqual({
      kind: "addon",
      target: { id: BITWARDEN, command: null },
    });
  });

  test("fill_command overrides the table", () => {
    const fillCommand = "fill_password";
    expect(resolveLoginManager({ manager: "keepassxc", fillCommand }, [])).toEqual({
      kind: "addon",
      target: { id: KEEPASSXC, command: "fill_password" },
      label: "KeePassXC-Browser",
    });
    expect(resolveLoginManager({ manager: "auto", fillCommand }, [KEEPASSXC])).toEqual({
      kind: "addon",
      target: { id: KEEPASSXC, command: "fill_password" },
      label: "KeePassXC-Browser",
    });
    expect(resolveLoginManager({ manager: "1password", fillCommand: "lock" }, [])).toEqual({
      kind: "addon",
      target: { id: ONEPASSWORD, command: "lock" },
      label: "1Password",
    });
    expect(resolveLoginManager({ manager: UBLOCK, fillCommand: "x" }, [])).toEqual({
      kind: "addon",
      target: { id: UBLOCK, command: "x" },
    });
  });

  test("fill_command does not change browser or a refusal", () => {
    expect(resolveLoginManager({ manager: "browser", fillCommand: "x" }, [])).toEqual({
      kind: "browser",
    });
    expect(resolveLoginManager({ manager: "auto", fillCommand: "x" }, [])).toEqual({
      kind: "browser",
    });
    expect(
      resolveLoginManager({ manager: "auto", fillCommand: "x" }, [BITWARDEN, ONEPASSWORD]),
    ).toEqual({ kind: "refuse", text: SEVERAL_MANAGERS });
  });

  test("hands out a fresh target, so a caller cannot change the table", () => {
    const r = resolveLoginManager({ manager: "bitwarden", fillCommand: "" }, []);
    if (r.kind !== "addon") throw new Error(`expected an add-on, got ${r.kind}`);
    r.target.command = "lock_vault";
    expect(LOGIN_MANAGERS[0]?.fill).toBe("autofill_login");
    const again = resolveLoginManager({ manager: "bitwarden", fillCommand: "" }, []);
    if (again.kind !== "addon") throw new Error(`expected an add-on, got ${again.kind}`);
    expect(again.target.command).toBe("autofill_login");
    expect(again.target).not.toBe(r.target);
  });
});

describe("texts", () => {
  test("say what the saved-login path found (behaviour 3)", () => {
    expect(NO_LOGIN_FIELD).toBe("no login field on this page");
    expect(SAVED_LOGINS_OFF).toBe("saved logins are off ([passwords] save)");
    expect(noSavedLoginText("example.com")).toBe("no saved login for example.com");
  });
});

describe("parseLoginFieldReply", () => {
  test("keeps a reply of exactly a kind and a focused flag", () => {
    expect(parseLoginFieldReply({ kind: "username", focused: true })).toEqual({
      kind: "username",
      focused: true,
    });
    expect(parseLoginFieldReply({ kind: "password", focused: false })).toEqual({
      kind: "password",
      focused: false,
    });
  });

  test("returns a new object, not the reply", () => {
    const raw = { kind: "username", focused: true };
    expect(parseLoginFieldReply(raw)).not.toBe(raw);
  });

  test("null for no login field, and for anything that is not an object", () => {
    for (const raw of [null, undefined, "username", 1, true, [], ["username", true], () => 0]) {
      expect(parseLoginFieldReply(raw), String(raw)).toBeNull();
    }
  });

  test("null for a key more or a key less", () => {
    expect(parseLoginFieldReply({ kind: "username", focused: true, value: "me" })).toBeNull();
    expect(parseLoginFieldReply({ kind: "username" })).toBeNull();
    expect(parseLoginFieldReply({ focused: true })).toBeNull();
    expect(parseLoginFieldReply({})).toBeNull();
  });

  test("null for a wrong kind or a focused flag that is not a boolean", () => {
    for (const kind of ["email", "Username", "", 1, null, undefined, {}]) {
      expect(parseLoginFieldReply({ kind, focused: true }), String(kind)).toBeNull();
    }
    for (const focused of [1, 0, "true", null, undefined, {}]) {
      expect(parseLoginFieldReply({ kind: "password", focused }), String(focused)).toBeNull();
    }
  });

  test("null for an object that is not a plain record", () => {
    class Reply {
      kind = "username";
      focused = true;
    }
    expect(parseLoginFieldReply(new Reply())).toBeNull();
    const inherited = Object.create({ kind: "username", focused: true });
    expect(parseLoginFieldReply(inherited)).toBeNull();
    let getterRan = false;
    const accessor = {};
    Object.defineProperty(accessor, "kind", {
      get: () => {
        getterRan = true;
        return "username";
      },
      enumerable: true,
    });
    Object.defineProperty(accessor, "focused", { value: true, enumerable: true });
    expect(parseLoginFieldReply(accessor)).toBeNull();
    expect(getterRan).toBe(false);
    expect(parseLoginFieldReply(new Map([["kind", "username"]]))).toBeNull();
  });

  test("null for a function, even one with no prototype and exactly the two keys", () => {
    const fn = Object.assign(() => {}, { kind: "username", focused: true });
    Reflect.deleteProperty(fn, "length");
    Reflect.deleteProperty(fn, "name");
    Object.setPrototypeOf(fn, null);
    expect(Reflect.ownKeys(fn)).toEqual(["kind", "focused"]);
    expect(parseLoginFieldReply(fn)).toBeNull();
  });

  test("keeps a plain reply from another global, or with no prototype", () => {
    // A JSWindowActor reply is made in the actor's global, which need not be the caller's.
    expect(parseLoginFieldReply(runInNewContext("({ kind: 'username', focused: true })"))).toEqual({
      kind: "username",
      focused: true,
    });
    expect(parseLoginFieldReply(runInNewContext("['username', true]"))).toBeNull();
    expect(
      parseLoginFieldReply(runInNewContext("({ kind: 'username', focused: true, more: 1 })")),
    ).toBeNull();
    const nullProto = Object.assign(Object.create(null), { kind: "password", focused: false });
    expect(parseLoginFieldReply(nullProto)).toEqual({ kind: "password", focused: false });
  });

  test("never throws", () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error("trap");
        },
        ownKeys() {
          throw new Error("trap");
        },
        getPrototypeOf() {
          throw new Error("trap");
        },
        getOwnPropertyDescriptor() {
          throw new Error("trap");
        },
      },
    );
    expect(() => parseLoginFieldReply(throwing)).not.toThrow();
    expect(parseLoginFieldReply(throwing)).toBeNull();
  });
});

describe("isLoginList (decision 24)", () => {
  // A username field 300 by 40 CSS pixels at (100, 200), as on a login page.
  const field = { x: 100, y: 200, width: 300, height: 40 };

  test("a frame drawn under the field is its list", () => {
    expect(isLoginList(field, { x: 100, y: 244, width: 250, height: 120 })).toBe(true);
  });

  test("a frame drawn above the field is its list too", () => {
    expect(isLoginList(field, { x: 120, y: 60, width: 300, height: 136 })).toBe(true);
  });

  test("a list may overlap the field's edge by a few pixels", () => {
    expect(isLoginList(field, { x: 100, y: 237, width: 300, height: 80 })).toBe(true);
    expect(isLoginList(field, { x: 100, y: 120, width: 300, height: 83 })).toBe(true);
  });

  test("a frame inside the field, the manager's icon, is not a list", () => {
    expect(isLoginList(field, { x: 366, y: 208, width: 24, height: 24 })).toBe(false);
    // Wide, but over the field: a frame that covers the field is not drawn for picking.
    expect(isLoginList(field, { x: 100, y: 210, width: 300, height: 120 })).toBe(false);
  });

  test("a frame narrower than a list, such as the icon of the next field, is not one", () => {
    expect(isLoginList(field, { x: 366, y: 268, width: 24, height: 24 })).toBe(false);
    expect(
      isLoginList(field, { x: 100, y: 244, width: LOGIN_LIST_MIN_WIDTH - 1, height: 120 }),
    ).toBe(false);
    expect(isLoginList(field, { x: 100, y: 244, width: LOGIN_LIST_MIN_WIDTH, height: 120 })).toBe(
      true,
    );
  });

  test("a frame farther from the field than the gap is not its list", () => {
    const bottom = field.y + field.height;
    expect(
      isLoginList(field, { x: 100, y: bottom + LOGIN_LIST_GAP, width: 250, height: 100 }),
    ).toBe(true);
    expect(
      isLoginList(field, { x: 100, y: bottom + LOGIN_LIST_GAP + 1, width: 250, height: 100 }),
    ).toBe(false);
    expect(
      isLoginList(field, { x: 100, y: field.y - LOGIN_LIST_GAP - 101, width: 250, height: 100 }),
    ).toBe(false);
  });

  test("a bar across the page just above the field is not its list", () => {
    // A manager's save prompt or notification bar at the top of the page.
    expect(isLoginList(field, { x: 0, y: 150, width: 1200, height: 48 })).toBe(false);
    expect(isLoginList(field, { x: 100, y: 244, width: LOGIN_LIST_MAX_WIDTH, height: 100 })).toBe(
      true,
    );
    expect(
      isLoginList(field, { x: 100, y: 244, width: LOGIN_LIST_MAX_WIDTH + 1, height: 100 }),
    ).toBe(false);
  });

  test("a list as wide as a wide field is its list", () => {
    // Bitwarden sizes its menu to the field.
    const wide = { x: 100, y: 200, width: 700, height: 40 };
    expect(isLoginList(wide, { x: 100, y: 244, width: 700, height: 100 })).toBe(true);
    expect(
      isLoginList(wide, { x: 100, y: 244, width: 700 + 2 * LOGIN_LIST_GAP + 1, height: 100 }),
    ).toBe(false);
  });

  test("a list starts at most the gap left of the field", () => {
    expect(isLoginList(field, { x: 100 - LOGIN_LIST_GAP, y: 244, width: 250, height: 100 })).toBe(
      true,
    );
    expect(
      isLoginList(field, { x: 100 - LOGIN_LIST_GAP - 1, y: 244, width: 250, height: 100 }),
    ).toBe(false);
  });

  test("each edge of the overlap and the gap is inclusive", () => {
    const bottom = field.y + field.height;
    // Under: starting 4 pixels up into the field still counts, 5 does not.
    expect(isLoginList(field, { x: 100, y: bottom - 4, width: 250, height: 100 })).toBe(true);
    expect(isLoginList(field, { x: 100, y: bottom - 5, width: 250, height: 100 })).toBe(false);
    // Over: ending 4 pixels down into the field still counts, 5 does not.
    expect(isLoginList(field, { x: 100, y: field.y + 4 - 80, width: 250, height: 80 })).toBe(true);
    expect(isLoginList(field, { x: 100, y: field.y + 5 - 80, width: 250, height: 80 })).toBe(false);
    // Over: ending exactly the gap above the field still counts, a pixel more does not.
    const top = field.y - LOGIN_LIST_GAP;
    expect(isLoginList(field, { x: 100, y: top - 100, width: 250, height: 100 })).toBe(true);
    expect(isLoginList(field, { x: 100, y: top - 101, width: 250, height: 100 })).toBe(false);
  });

  test("a wide field's list may be as wide as the field and the gap on each side", () => {
    const wide = { x: 100, y: 200, width: 700, height: 40 };
    const most = 700 + 2 * LOGIN_LIST_GAP;
    expect(isLoginList(wide, { x: 100, y: 244, width: most, height: 100 })).toBe(true);
  });

  test("a frame beside the field, not under or over it, is not its list", () => {
    expect(isLoginList(field, { x: 400, y: 244, width: 250, height: 100 })).toBe(false);
    expect(isLoginList(field, { x: -200, y: 244, width: 250, height: 100 })).toBe(false);
    expect(isLoginList(field, { x: 399, y: 244, width: 250, height: 100 })).toBe(true);
  });
});

describe("parseLoginListReply", () => {
  const rect = { x: 1, y: 2, width: 3, height: 4 };

  test("keeps the field's rect and each frame's id and rect, as a fresh copy", () => {
    const raw = { field: { ...rect }, frames: [{ id: 7, rect: { ...rect } }] };
    const reply = parseLoginListReply(raw);
    expect(reply).toEqual({ field: rect, frames: [{ id: 7, rect }] });
    expect(reply?.field).not.toBe(raw.field);
  });

  test("a document with no focused field may still name its frames", () => {
    expect(parseLoginListReply({ field: null, frames: [{ id: 1, rect }] })).toEqual({
      field: null,
      frames: [{ id: 1, rect }],
    });
    expect(parseLoginListReply({ field: null, frames: [] })).toEqual({ field: null, frames: [] });
  });

  test("a key more anywhere, a text in it, refuses the whole reply", () => {
    expect(parseLoginListReply({ field: rect, frames: [], value: "alice" })).toBeNull();
    expect(parseLoginListReply({ field: { ...rect, text: "a" }, frames: [] })).toBeNull();
    expect(parseLoginListReply({ field: rect, frames: [{ id: 1, rect, src: "x" }] })).toBeNull();
    expect(parseLoginListReply({ field: rect })).toBeNull();
  });

  test("ids are unique indices and rects finite with a size", () => {
    expect(parseLoginListReply({ field: rect, frames: [{ id: -1, rect }] })).toBeNull();
    expect(parseLoginListReply({ field: rect, frames: [{ id: "1", rect }] })).toBeNull();
    expect(
      parseLoginListReply({
        field: rect,
        frames: [
          { id: 1, rect },
          { id: 1, rect },
        ],
      }),
    ).toBeNull();
    expect(parseLoginListReply({ field: { ...rect, x: Infinity }, frames: [] })).toBeNull();
    expect(parseLoginListReply({ field: { ...rect, width: 0 }, frames: [] })).toBeNull();
    expect(parseLoginListReply({ field: "rect", frames: [] })).toBeNull();
    expect(
      parseLoginListReply({ field: rect, frames: [{ id: 1, rect: { ...rect, height: 0 } }] }),
    ).toBeNull();
    expect(parseLoginListReply({ field: rect, frames: [{ id: 1, rect: "rect" }] })).toBeNull();
  });

  test("at most LOGIN_LIST_MAX_FRAMES frames", () => {
    const frames = (n: number) => Array.from({ length: n }, (_, id) => ({ id, rect }));
    expect(
      parseLoginListReply({ field: rect, frames: frames(LOGIN_LIST_MAX_FRAMES) })?.frames,
    ).toHaveLength(LOGIN_LIST_MAX_FRAMES);
    expect(
      parseLoginListReply({ field: rect, frames: frames(LOGIN_LIST_MAX_FRAMES + 1) }),
    ).toBeNull();
  });

  test("a getter is never run, and a reply from another global is read", () => {
    let ran = false;
    const field = Object.defineProperty({}, "x", {
      enumerable: true,
      get() {
        ran = true;
        return 1;
      },
    });
    Object.assign(field, { y: 1, width: 1, height: 1 });
    expect(parseLoginListReply({ field, frames: [] })).toBeNull();
    expect(ran).toBe(false);
    expect(
      parseLoginListReply(
        runInNewContext("({ field: { x: 1, y: 2, width: 3, height: 4 }, frames: [] })"),
      ),
    ).toEqual({ field: rect, frames: [] });
  });

  test("never throws", () => {
    const throwing = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("trap");
        },
      },
    );
    expect(parseLoginListReply(throwing)).toBeNull();
    expect(parseLoginListReply(null)).toBeNull();
    expect(parseLoginListReply(undefined)).toBeNull();
  });
});
