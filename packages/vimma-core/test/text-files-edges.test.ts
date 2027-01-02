// docs/specs/local-text-files.md, behaviours 10 and 11: the edges of the mime.types file Vimma
// writes and of the path `:viewsource` opens.
import { describe, expect, test } from "vitest";
import { mimeTypesText, viewSourcePath } from "../src/page/text-files.ts";

const env = { home: "/home/ada", base: "/home/ada/notes" };
const USAGE = { kind: "refuse", text: ":viewsource takes a local path, such as ~/notes.toml" };

describe("mimeTypesText", () => {
  test("txt is named once, first, and the others follow it with a space between each", () => {
    expect(mimeTypesText(["toml", "txt", "lock"], "")).toBe(
      "# Written by Vimma from [files] text_extensions in config.toml at each change; do not edit.\n" +
        "text/plain txt toml lock\n",
    );
  });

  test("the user's own lines follow Vimma's, each on its own line", () => {
    expect(mimeTypesText(["toml"], "text/x-c c")).toBe(
      "# Written by Vimma from [files] text_extensions in config.toml at each change; do not edit.\n" +
        "text/plain txt toml\n" +
        "# The lines of your own mime.types file follow.\n" +
        "text/x-c c\n",
    );
  });
});

describe("viewSourcePath", () => {
  test("space around a file address is left out before it is read", () => {
    expect(viewSourcePath("  file:///tmp/a.txt  ", env)).toEqual({
      kind: "path",
      path: "/tmp/a.txt",
    });
  });

  test("a path that holds file: after its start is a path, not an address", () => {
    expect(viewSourcePath("/tmp/file:a", env)).toEqual({ kind: "path", path: "/tmp/file:a" });
  });

  test("a path that holds a colon after its start is not read as a scheme", () => {
    expect(viewSourcePath("./a:b", env)).toEqual({ kind: "path", path: "/home/ada/notes/a:b" });
  });

  test("a file address must be local from its start to its end", () => {
    expect(viewSourcePath("file:x file:///tmp/a", env)).toEqual(USAGE);
    expect(viewSourcePath("file:///tmp/a?x=1", env)).toEqual(USAGE);
    expect(viewSourcePath("file:///tmp/a#top", env)).toEqual(USAGE);
    expect(viewSourcePath("file://server/share/a", env)).toEqual(USAGE);
  });

  test("$XDG_CONFIG_HOME expands to the folder given", () => {
    expect(
      viewSourcePath("$XDG_CONFIG_HOME/vimma/config.toml", { ...env, xdgConfigHome: "/cfg" }),
    ).toEqual({
      kind: "path",
      path: "/cfg/vimma/config.toml",
    });
    expect(viewSourcePath("$XDG_CONFIG_HOME/vimma/config.toml", env)).toEqual({
      kind: "path",
      path: "/home/ada/.config/vimma/config.toml",
    });
  });
});
