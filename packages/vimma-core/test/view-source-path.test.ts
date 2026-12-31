// `:viewsource <path>` (docs/specs/local-text-files.md, behaviour 11 and decision 9): the local
// path it opens under view-source:, and the completion of that path.
import { describe, expect, test } from "vitest";
import { completeCommandLine, parseCommandLine, viewSourceTyped } from "../src/keys/cmdline.ts";
import { viewSourcePath } from "../src/page/text-files.ts";

const env = { home: "/home/ada", base: "/home/ada" };

describe(":viewsource <path>", () => {
  test("parses as the file action with its text, and alone as the page's source", () => {
    expect(parseCommandLine("viewsource ~/x.toml")).toMatchObject({
      kind: "run",
      command: "viewsource",
      action: { id: "file.view_source" },
      text: "~/x.toml",
    });
    expect(parseCommandLine("viewsource")).toMatchObject({
      kind: "run",
      action: { id: "page.view_source" },
    });
  });

  test("~ and ~/ expand to the home folder", () => {
    expect(viewSourcePath("~/x.toml", env)).toEqual({ kind: "path", path: "/home/ada/x.toml" });
    expect(viewSourcePath("~", env)).toEqual({ kind: "path", path: "/home/ada" });
    expect(viewSourcePath("$HOME/.config/a.yaml", env)).toEqual({
      kind: "path",
      path: "/home/ada/.config/a.yaml",
    });
  });

  test("an absolute path is kept, with . and .. resolved", () => {
    expect(viewSourcePath("/etc/hosts", env)).toEqual({ kind: "path", path: "/etc/hosts" });
    expect(viewSourcePath("/etc/./x/../hosts", env)).toEqual({ kind: "path", path: "/etc/hosts" });
  });

  test("a relative path is taken from the base folder", () => {
    expect(viewSourcePath("notes/a.ts", env)).toEqual({
      kind: "path",
      path: "/home/ada/notes/a.ts",
    });
    expect(viewSourcePath("../b.ini", { home: "/home/ada", base: "/srv/www" })).toEqual({
      kind: "path",
      path: "/srv/b.ini",
    });
  });

  test("spaces stay in the path, and a backslash before a space is the shell's escape", () => {
    expect(viewSourcePath("~/My Notes/a b.toml", env)).toEqual({
      kind: "path",
      path: "/home/ada/My Notes/a b.toml",
    });
    expect(viewSourcePath("~/My\\ Notes/a.toml", env)).toEqual({
      kind: "path",
      path: "/home/ada/My Notes/a.toml",
    });
    // The command line takes off one pair of quotes around the whole argument.
    expect(parseCommandLine('viewsource "~/My Notes/a.toml"')).toMatchObject({
      text: "~/My Notes/a.toml",
    });
  });

  test("a file: address is read as its path", () => {
    expect(viewSourcePath("file:///home/ada/My%20Notes/a.toml", env)).toEqual({
      kind: "path",
      path: "/home/ada/My Notes/a.toml",
    });
  });

  test("another scheme, a file: address with a host and an empty path are refused", () => {
    expect(viewSourcePath("https://example.com/a.toml", env)).toEqual({
      kind: "refuse",
      text: ":viewsource takes a local path, such as ~/notes.toml",
    });
    expect(viewSourcePath("file://server/share/a.toml", env)).toMatchObject({ kind: "refuse" });
    expect(viewSourcePath("file:///a%2", env)).toMatchObject({ kind: "refuse" });
    expect(viewSourcePath("   ", env)).toMatchObject({ kind: "refuse" });
  });

  test("a missing file is still a path: the browser says it is missing", () => {
    // The file system is the host's to read; core only names the path.
    expect(viewSourcePath("~/missing.toml", env)).toEqual({
      kind: "path",
      path: "/home/ada/missing.toml",
    });
  });
});

describe(":viewsource path completion", () => {
  const args = { viewsource: ["~/.config/", "~/notes/", "~/notes.toml", "~/x.toml"] };

  test("the typed argument of a :viewsource step, or null", () => {
    expect(viewSourceTyped("viewsource ~/no")).toBe("~/no");
    expect(viewSourceTyped(":viewsource ~/")).toBe("~/");
    expect(viewSourceTyped("tabnew x | viewsource /etc/")).toBe("/etc/");
    expect(viewSourceTyped("viewsource")).toBeNull();
    expect(viewSourceTyped("open ~/x")).toBeNull();
  });

  test("names in the typed folder that start with what is typed, folders as they are", () => {
    const { candidates } = completeCommandLine("viewsource ~/no", { args });
    expect(candidates.map((c) => c.value)).toEqual([
      "viewsource ~/notes/",
      "viewsource ~/notes.toml",
    ]);
    expect(candidates.map((c) => [c.label, c.description])).toEqual([
      ["notes/", "folder"],
      ["notes.toml", "file"],
    ]);
  });

  test("hidden names only once a dot is typed", () => {
    const all = completeCommandLine("viewsource ~/", { args }).candidates.map((c) => c.label);
    expect(all).toEqual(["notes/", "notes.toml", "x.toml"]);
    const dot = completeCommandLine("viewsource ~/.", { args }).candidates.map((c) => c.label);
    expect(dot).toEqual([".config/"]);
  });

  test("nothing from another folder's list", () => {
    expect(completeCommandLine("viewsource /etc/ho", { args }).candidates).toEqual([]);
  });
});
