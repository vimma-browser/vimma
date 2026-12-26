/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "amaro";
import * as espree from "espree";
import { describe, expect, it } from "vitest";
import { NEXT_STEPS } from "../../packages/vimma-core/src/agent/agent-results.ts";

// docs/specs/agent-browser-parity.md behaviour 2: every refusal of an agent tool is what was
// refused, a colon and the next step, as in `that element is gone: call vimma_elements again`.
// vimma-ctl puts "Vimma could not do it: " before a refusal of Vimma's and words its own the same
// way (`every_refusal_has_cause_colon_next_step` in tools/vimma-ctl/src/mcp/render.rs); this walks
// the refusals the browser writes in the agent commands' modules: every `AgentError` of the code
// `failed`, and every `refused` text, whose words are in the source. A refusal of the arguments
// (`invalid-args`) gets its next step from vimma-ctl and the built-in agent, which name the tool to
// call again. A text made elsewhere and passed by name is checked where it is made, or by its own
// module's test.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const VIMMA = "src/browser/base/content/vimma/";
/** The agent commands and the page actors they ask, where the page and tab tools refuse. */
const FOLDERS = ["ctl", "actors"];

/**
 * A next step that is a value: a fill's stop puts its fixed step, or the refusal's own, after
 * what it filled (AgentAct.sys.mts, `stop`, whose fixed steps this walk reads as its defaults).
 */
const FILL_STOP = /nothing more was done: …$/;

/** Why `text` is not a cause, a colon and a next step, or null when it is. */
export function refusalForm(text: string): string | null {
  const at = text.lastIndexOf(": ");
  if (at <= 0) return "no colon before a next step";
  if (FILL_STOP.test(text)) return null;
  const step = text.slice(at + 2);
  const verb = step.split(/[ ,]/)[0] ?? "";
  if (step.endsWith("…")) return "ends in a value, not a next step";
  if (!NEXT_STEPS.includes(verb)) return `"${verb}" starts no next step`;
  return null;
}

type Node = { type: string; [key: string]: unknown };

/** The words of a string, a template or a sum of them, with `…` for each value put in. */
function words(node: Node | undefined, consts: Map<string, Node>): string | null {
  if (!node) return null;
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node.type === "TemplateLiteral") {
    const quasis = node.quasis as { value: { cooked: string } }[];
    return quasis.map((q) => q.value.cooked).join("…");
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = words(node.left as Node, consts);
    const right = words(node.right as Node, consts);
    return left === null || right === null ? null : left + right;
  }
  if (node.type === "Identifier" && consts.has(node.name as string)) {
    return words(consts.get(node.name as string), consts);
  }
  // A builder of the module, `const noApi = (name) => \`…\``, called: its text.
  if (node.type === "CallExpression" && (node.callee as Node).type === "Identifier") {
    const made = consts.get((node.callee as Node).name as string);
    if (made?.type === "ArrowFunctionExpression" && (made.body as Node).type !== "BlockStatement") {
      return words(made.body as Node, consts);
    }
  }
  return null;
}

/** Each text a value can be: both sides of a choice, or the words of one. */
function choices(node: Node | undefined, consts: Map<string, Node>): string[] {
  if (node?.type === "ConditionalExpression") {
    return [
      ...choices(node.consequent as Node, consts),
      ...choices(node.alternate as Node, consts),
    ];
  }
  const text = words(node, consts);
  return text === null ? [] : [text];
}

type Found = { where: string; text: string };

/** The refusals of one module, with their words when the source holds them. */
function refusals(file: string): Found[] {
  const code = transformSync(readFileSync(join(ROOT, file), "utf8"), { mode: "strip-only" }).code;
  const program = espree.parse(code, {
    ecmaVersion: "latest",
    sourceType: "module",
    loc: true,
  }) as unknown as Node;
  // Every const of the module, in any function: a name declared more than once is not read.
  const consts = new Map<string, Node>();
  const twice = new Set<string>();
  const declared = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(declared);
    const n = node as Node;
    if (n.type === "VariableDeclaration" && n.kind === "const") {
      for (const v of n.declarations as Node[]) {
        const id = v.id as Node;
        if (id.type !== "Identifier" || !v.init) continue;
        const name = id.name as string;
        if (consts.has(name)) twice.add(name);
        consts.set(name, v.init as Node);
      }
    }
    for (const [key, value] of Object.entries(n)) {
      if (key !== "loc" && key !== "range") declared(value);
    }
  };
  declared(program);
  for (const name of twice) consts.delete(name);
  const found: Found[] = [];
  const at = (node: Node) => `${file}:${(node.loc as { start: { line: number } }).start.line}`;
  // A table of refusals (`SHOT_REFUSALS`), whole or inside `Object.freeze`.
  for (const [name, init] of consts) {
    if (!/REFUSALS$/.test(name)) continue;
    const table =
      init.type === "CallExpression" ? ((init.arguments as Node[])[0] as Node | undefined) : init;
    if (table?.type !== "ObjectExpression") continue;
    for (const p of table.properties as Node[]) {
      for (const text of choices(p.value as Node, consts)) found.push({ where: at(p), text });
    }
  }
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const n = node as Node;
    if (n.type === "NewExpression" && (n.callee as Node).type === "Identifier") {
      const name = (n.callee as Node).name;
      const [code, message] = n.arguments as Node[];
      const kind = code && words(code, consts);
      if (name === "AgentError" && kind === "failed") {
        for (const text of choices(message, consts)) found.push({ where: at(n), text });
      }
    }
    if (
      n.type === "Property" &&
      (n.key as Node).type === "Identifier" &&
      (n.key as Node).name === "refused"
    ) {
      for (const text of choices(n.value as Node, consts)) found.push({ where: at(n), text });
    }
    for (const [key, value] of Object.entries(n)) {
      if (key !== "loc" && key !== "range") visit(value);
    }
  };
  visit(program);
  return found;
}

function modules(): string[] {
  return FOLDERS.flatMap((folder) =>
    readdirSync(join(ROOT, VIMMA, folder), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".mts"))
      .map((f) => `${VIMMA}${folder}/${f}`),
  );
}

describe("every refusal of the agent tools is a cause, a colon and the next step (behaviour 2)", () => {
  it("knows the form", () => {
    expect(refusalForm("that element is gone: call vimma_elements again")).toBeNull();
    expect(refusalForm("no such tab")).not.toBeNull();
    expect(refusalForm("a: b")).not.toBeNull();
  });

  it("walks the refusals of the agent commands' modules", () => {
    const all = modules().flatMap(refusals);
    // 119 when this was written: a walk that suddenly finds far fewer has stopped reading them.
    expect(all.length).toBeGreaterThanOrEqual(110);
    const bad = all
      .map(({ where, text }) => ({ where, text, why: refusalForm(text) }))
      .filter((r) => r.why !== null)
      .map((r) => `${r.where}: ${r.why}: ${r.text}`);
    expect(bad).toEqual([]);
  });
});
