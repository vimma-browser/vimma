// Regenerates packages/vimma-core/defaults.toml, docs/bindings.md and docs/bindings.json (which
// vimma.dev mirrors: docs/specs/site-keys-mirror.md) from vimma-core, and the config.toml
// reference, docs/config.md, from the same annotated lines as defaults.toml.
import { writeFileSync } from "node:fs";
import { configReferencePage } from "./config-reference/config-reference.ts";
import {
  FIREFOX_SHORTCUTS,
  INSERT_ENTER,
  MAC_KEYS,
  bindingTable,
  bindingsJson,
  compileKeymap,
  formatDefaultsToml,
  insertEditCommand,
  keyLegend,
} from "../packages/vimma-core/src/index.ts";

const root = new URL("../", import.meta.url);
writeFileSync(new URL("packages/vimma-core/defaults.toml", root), formatDefaultsToml());
writeFileSync(new URL("docs/config.md", root), configReferencePage());

const keymap = compileKeymap();
const rows = bindingTable(keymap);
const cell = (s: string) => s.replaceAll("|", "\\|");
const lines = [
  "# Default bindings",
  "",
  "Generated from `packages/vimma-core/src/keys/actions.ts` and `config/defaults.ts` by `npm run gen-docs`; do not edit.",
  "",
  `Keys as you press them, with the default keys filled in (\`${keyLegend(keymap)}\`).`,
  "A `[mode]` after a key means it works only in that mode. In `config.toml` the same bindings",
  "are written in notation: `ctrl+b b` is `prefix+b`; a leader binding you add, `<leader>n`,",
  "shows as `space n` ([guide](guide.md#configtoml)).",
];
let group = "";
for (const r of rows) {
  if (r.group !== group) {
    lines.push(
      "",
      `## ${r.group}`,
      "",
      "| Action | Config name | Bindings |",
      "| --- | --- | --- |",
    );
    group = r.group;
  }
  const keys = r.bindings.length ? r.bindings.map((b) => `\`${cell(b)}\``).join(", ") : "—";
  lines.push(`| ${cell(r.description)} | \`${r.name}\` | ${keys} |`);
}
// docs/specs/macos-build.md decision 29: the defaults macOS has instead of Linux's alt keys.
const macKeymap = compileKeymap({}, { mac: true });
lines.push(
  "",
  "## On macOS",
  "",
  "Option types characters on a Mac, so the defaults that are `alt` chords on Linux are Firefox's",
  "macOS keys there, shown as Vimma shows them on a Mac (`cmd` for Command, `opt` for Option;",
  "config.toml takes `cmd+` or `meta+`, `opt+` or `alt+`). Every other binding is the same on both.",
  "",
  "| Action | Config name | Bindings on macOS |",
  "| --- | --- | --- |",
);
for (const r of bindingTable(macKeymap)) {
  if (!(r.name in MAC_KEYS)) continue;
  const keys = r.bindings.map((b) => `\`${cell(b)}\``).join(", ");
  lines.push(`| ${cell(r.description)} | \`${r.name}\` | ${keys} |`);
}
// docs/specs/firefox-keys.md: every key Firefox handles in a window, and what it is in Vimma.
lines.push(
  "",
  "## Firefox's shortcuts",
  "",
  "Every key Firefox handles in a Linux browser window, and what it does in Vimma. Most are",
  "Vimma bindings with Firefox's meaning (above, rebindable by name); **page first** means a",
  "page that uses the key itself (`ctrl+s` in an editor) gets it first, as in Firefox. Keys",
  "Vimma does not bind stay Firefox's, unless `[firefox] disable` in config.toml lists them",
  "([guide](guide.md#firefoxs-own-shortcuts)); the field's and the platform's own keys are",
  "unchanged.",
  "",
  "| Key | Firefox | In Vimma |",
  "| --- | --- | --- |",
);
/** " and on the `:` line" when the command line binds `chord` to `action` too (issue #2518). */
const onLine = (chord: string, action: string | undefined) =>
  action && keymap.trie("command").children.get(chord)?.action?.name === action
    ? " and on the `:` line"
    : "";
const fate = (r: (typeof FIREFOX_SHORTCUTS)[number]) => {
  // The row's action is on other keys (ctrl+n: new_window, page-suggestions decision 7); Firefox's
  // key stays off while a mode binds the chord, ctrl+n's suggestion_next in insert mode.
  if (r.action && r.unbound) {
    const keys = keymap.keysFor(r.action).map((k) => `\`${cell(k)}\``);
    const insert =
      !keymap.trie("normal").children.has(r.chord) &&
      keymap.trie("insert").children.get(r.chord)?.action?.name;
    return [
      `\`${r.action}\` ${keys.length ? `is ${keys.join(", ")}` : "has no default key"}`,
      ...(insert ? [`\`${insert}\` in insert mode${onLine(r.chord, insert)}`] : []),
    ].join("; ");
  }
  // A suggestion key in insert mode on a chord with another meaning (ctrl+p, ctrl+j, ctrl+k):
  // it moves an open list, and the chord keeps that meaning outside one (issue #1261).
  const insert = keymap.trie("insert").children.get(r.chord)?.action?.name;
  const list = insert?.startsWith("suggestion_")
    ? `; \`${insert}\` in an open list${onLine(r.chord, insert)}`
    : "";
  if (r.action) {
    const where = r.modes === "normal" ? " (normal mode)" : "";
    // In a text field ctrl+j and ctrl+m are Enter (docs/specs/key-handling-batch.md § 2).
    const field = r.modes === "all" && insertEditCommand(r.chord) === INSERT_ENTER;
    return `\`${r.action}\`${where}${r.first === "P" ? ", page first" : ""}${field ? "; Enter in a field" : ""}${list}`;
  }
  if (r.fate === "a") return `Vimma's own key${list}`;
  if (r.fate === "d") return "unchanged";
  return r.conditional ? "unbound (only in some builds)" : "unbound";
};
for (const r of FIREFOX_SHORTCUTS) {
  const does = r.when === "fullscreen" ? `${r.does} (in full screen)` : r.does;
  lines.push(`| \`${cell(r.chord)}\` | ${cell(does)} | ${fate(r)} |`);
}
writeFileSync(new URL("docs/bindings.md", root), lines.join("\n") + "\n");
writeFileSync(
  new URL("docs/bindings.json", root),
  JSON.stringify(bindingsJson(keymap), null, 2) + "\n",
);
console.log(
  "wrote packages/vimma-core/defaults.toml, docs/config.md, docs/bindings.md, docs/bindings.json",
);
