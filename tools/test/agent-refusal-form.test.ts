/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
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
  if (text === PASSED) return "a text passed on by name, not through nextStep";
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
  const put = (value: Node) =>
    value.type === "Identifier" || value.type === "CallExpression"
      ? (words(value, consts) ?? "…")
      : "…";
  if (!node) return null;
  // A const of another module, read among that module's own consts (coreConsts).
  if (node.type === "Scoped") return words(node.node as Node, node.consts as Map<string, Node>);
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node.type === "TemplateLiteral") {
    // A value put in is read when it is a const's or a builder's words, else `…`.
    const quasis = node.quasis as { value: { cooked: string } }[];
    const values = node.expressions as Node[];
    return quasis
      .map((q, i) => q.value.cooked + (i < values.length ? put(values[i]!) : ""))
      .join("");
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    // A sum with a string in it: a value added to it is read as a template's is.
    const side = (n: Node) => words(n, consts) ?? (n.type === "CallExpression" ? "…" : null);
    const left = side(node.left as Node);
    const right = side(node.right as Node);
    return left === null || right === null ? null : left + right;
  }
  if (node.type === "Identifier" && consts.has(node.name as string)) {
    return words(consts.get(node.name as string), consts);
  }
  // nextStep(text, step) (agent-results.ts): the text keeps its own next step or gains `step`,
  // so it reads as a value, a colon and `step`.
  if (node.type === "CallExpression" && (node.callee as Node).name === "nextStep") {
    const step = words((node.arguments as Node[])[1], consts);
    return step === null ? null : `…: ${step}`;
  }
  // A builder of the module, `const noApi = (name) => \`…\``, called: its text.
  if (node.type === "CallExpression" && (node.callee as Node).type === "Identifier") {
    let made = consts.get((node.callee as Node).name as string);
    let scope = consts;
    if (made?.type === "Scoped") {
      scope = made.consts as Map<string, Node>;
      made = made.node as Node;
    }
    if (made?.type === "ArrowFunctionExpression" && (made.body as Node).type !== "BlockStatement") {
      return words(made.body as Node, scope);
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

/** Whether every text a value can be is read: each side of a choice. */
function read(node: Node | undefined, consts: Map<string, Node>): boolean {
  if (node?.type === "ConditionalExpression") {
    return read(node.consequent as Node, consts) && read(node.alternate as Node, consts);
  }
  return words(node, consts) !== null;
}

type Found = { where: string; text: string };

/**
 * The module where the service layer's texts (ApiHost, ApiRecorder, vimma-core's api/) become an
 * agent's failures: every text it passes on by name goes through nextStep, so that one made where
 * the user's `:api` commands share its words, or one a later change adds, still ends in a next
 * step, and the walk reads that step.
 */
const API_COMMANDS = `${VIMMA}ctl/agent-api-commands.mts`;

/** Marks a failure's text the walk cannot read: passed on by name, its form unknown here. */
const PASSED = "<passed on by name>";

/**
 * Each module's parse, kept: the commands' modules import the same vimma-core modules 160 times
 * (58 modules, 6 MB to parse where 1.7 MB is new), which under coverage on a loaded runner took
 * the walk past vitest's 5 s limit (#2701).
 */
const PARSES = new Map<string, { program: Node; consts: ReadonlyMap<string, Node> }>();

/**
 * A module's program and every const of it, in any function: a name declared twice is not read.
 * The consts are a copy, which a caller may add to.
 */
function parsed(file: string): { program: Node; consts: Map<string, Node> } {
  let kept = PARSES.get(file);
  if (!kept) {
    kept = parse(file);
    PARSES.set(file, kept);
  }
  return { program: kept.program, consts: new Map(kept.consts) };
}

function parse(file: string): { program: Node; consts: Map<string, Node> } {
  const code = transformSync(readFileSync(join(ROOT, file), "utf8"), { mode: "strip-only" }).code;
  const program = espree.parse(code, {
    ecmaVersion: "latest",
    sourceType: "module",
    loc: true,
  }) as unknown as Node;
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
  return { program, consts };
}

/** vimma-core's modules by name, as sync-core copies them flat into `core/`. */
const CORE = new Map(
  readdirSync(join(ROOT, "packages/vimma-core/src"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .map((f) => [basename(f, ".ts"), `packages/vimma-core/src/${f}`]),
);

/**
 * The consts `program` imports from vimma-core (`../core/<name>.mjs`, the copy of
 * packages/vimma-core/src/…/<name>.ts), each read among its own module's consts, so that a
 * builder of the service layer called here (`staleError(name, id)`) is read where it is made.
 */
function coreConsts(program: Node): Map<string, Node> {
  const all = new Map<string, Node>();
  for (const s of program.body as Node[]) {
    if (s.type !== "ImportDeclaration") continue;
    const name = /^\.\.\/core\/([\w-]+)\.mjs$/.exec((s.source as Node).value as string)?.[1];
    const from = name && CORE.get(name);
    if (!from) continue;
    const { consts } = parsed(from);
    for (const spec of s.specifiers as Node[]) {
      const imported = ((spec.imported as Node | undefined)?.name ?? "") as string;
      const node = consts.get(imported);
      if (node) all.set((spec.local as Node).name as string, { type: "Scoped", node, consts });
    }
  }
  return all;
}

/** The refusals of one module, with their words when the source holds them. */
function refusals(file: string): Found[] {
  const { program, consts } = parsed(file);
  for (const [name, init] of coreConsts(program)) if (!consts.has(name)) consts.set(name, init);
  const found: Found[] = [];
  const at = (node: Node) => `${file}:${(node.loc as { start: { line: number } }).start.line}`;
  const failure = (n: Node, message: Node | undefined) => {
    const texts = choices(message, consts);
    for (const text of texts) found.push({ where: at(n), text });
    if (file === API_COMMANDS && !read(message, consts)) found.push({ where: at(n), text: PASSED });
  };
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
      // A code chosen by a condition counts when one side is "failed".
      if (name === "AgentError" && code && choices(code, consts).includes("failed")) {
        failure(n, message);
      }
    }
    // A recorded call's refusal (agent-api-commands.mts, recordedRefusal): refuse(code, text, why).
    if (
      n.type === "CallExpression" &&
      (n.callee as Node).type === "Identifier" &&
      (n.callee as Node).name === "refuse"
    ) {
      const [code, message] = n.arguments as Node[];
      if (code && words(code, consts) === "failed") failure(n, message);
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

/**
 * The service layer behind the API tools: the functions of ApiHost, ApiRecorder and vimma-core's
 * api/ whose texts reach an agent as a failure, walked with every function of their own module
 * they call. `inner`: the functions whose texts a caller puts inside a text of its own, which ends
 * in the caller's next step; those the user's `:api` commands share, whose words stay theirs and
 * whose agent-side caller adds the step (nextStep); and the checks of an agent's arguments, which
 * are refused with the step to correct them (`invalid-args`).
 */
const SERVICE: {
  file: string;
  owner?: string;
  entries: string[];
  inner: string[];
  /** Entries that return a failure's text: each string they return is one. */
  returns?: string[];
}[] = [
  {
    file: `${VIMMA}services/ApiHost.sys.mts`,
    owner: "ApiHost",
    entries: [
      "ApiHost.call",
      "ApiHost.recordedCall",
      "ApiHost.fetchParams",
      "ApiHost.prepareProposal",
      "ApiHost.tryProposed",
      "ApiHost.prepareRecorded",
      "ApiHost.tryRecorded",
      "ApiHost.keepRecorded",
      "ApiHost.prepareWidening",
      "ApiHost.tryWidening",
    ],
    inner: [
      // A description's download and reading: put in brackets, or before "; nothing was asked".
      "proposalIndex",
      "keptIndex",
      "keptRecorded",
      "fetchIndex",
      "download",
      "readDescription",
      "runJob",
      "tooLarge",
      "convertIn",
      // Shared with `:api keep` and the picker.
      "writeKept",
      "writeRecorded",
      "writeWidening",
      "editKept",
    ],
  },
  {
    file: "packages/vimma-core/src/api/api-agent.ts",
    entries: [
      "findResult",
      "recordedFindResult",
      "callResult",
      "callSave",
      "signInAgain",
      "noSiteCookie",
      "problemOf",
    ],
    inner: [],
    // A reply that is not a success: its problem line, which vimma-ctl shows as the tool error.
    returns: ["problemOf"],
  },
  {
    file: "packages/vimma-core/src/api/api-propose.ts",
    entries: ["scopeProblem"],
    inner: [],
    returns: ["scopeProblem"],
  },
  {
    file: "packages/vimma-core/src/api/recorded-drift.ts",
    entries: ["staleError"],
    inner: [],
  },
  {
    file: "packages/vimma-core/src/api/api-reply.ts",
    entries: ["shapeReply", "savePage", "joinSave"],
    inner: ["parseFields", "replyCap", "saveAsProblem"],
  },
];

/** The error classes whose texts the service layer's callers pass on to an agent. */
const CARRIERS = new Set(["ApiAgentError", "ApiReplyError"]);

/** The failures the walked functions of one module of the service layer write. */
function serviceRefusals({
  file,
  owner,
  entries,
  inner,
  returns = [],
}: (typeof SERVICE)[number]): Found[] {
  const { program, consts } = parsed(file);
  for (const [name, init] of coreConsts(program)) if (!consts.has(name)) consts.set(name, init);
  // Its functions: declared, held by a const, or methods of `owner`.
  const fns = new Map<string, Node>();
  for (const s of program.body as Node[]) {
    const d = (s.type === "ExportNamedDeclaration" ? s.declaration : s) as Node | null;
    if (d?.type === "FunctionDeclaration") fns.set((d.id as Node).name as string, d);
    if (d?.type !== "VariableDeclaration") continue;
    for (const v of d.declarations as Node[]) {
      const id = (v.id as Node).name as string;
      const init = v.init as Node | null;
      if (id === owner && init?.type === "ObjectExpression") {
        for (const p of init.properties as Node[]) {
          const key = (p.key as Node | undefined)?.name as string | undefined;
          if (key) fns.set(`${owner}.${key}`, p.value as Node);
        }
      } else if (init && /Function/.test(init.type)) fns.set(id, init);
    }
  }
  const found: Found[] = [];
  const at = (node: Node) => `${file}:${(node.loc as { start: { line: number } }).start.line}`;
  const prop = (o: Node, key: string) =>
    (o.properties as Node[]).find((p) => (p.key as Node | undefined)?.name === key);
  const queue = [...entries];
  const seen = new Set(inner);
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const fn = fns.get(name);
    if (!fn) throw new Error(`${file}: no function ${name}`);
    // A builder of a refusal's text, `(name) => \`…\``: its text.
    if (entries.includes(name) && fn.type === "ArrowFunctionExpression") {
      const body = fn.body as Node;
      if (body.type !== "BlockStatement") {
        for (const text of choices(body, consts)) found.push({ where: at(fn), text });
      }
    }
    const visit = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(visit);
      const n = node as Node;
      if (n.type === "Identifier" && fns.has(n.name as string)) queue.push(n.name as string);
      if (n.type === "ReturnStatement" && returns.includes(name) && n.argument) {
        for (const text of choices(n.argument as Node, consts)) {
          if (text) found.push({ where: at(n), text });
        }
      }
      if (n.type === "MemberExpression") {
        const of = n.object as Node;
        const key = `${owner}.${(n.property as Node).name as string}`;
        if ((of.type === "ThisExpression" || of.name === owner) && fns.has(key)) queue.push(key);
      }
      if (n.type === "ObjectExpression") {
        // A denial, the rates' `busy` and an argument refusal keep their words (behaviour 2).
        const net = (prop(n, "net")?.value as Node | undefined)?.value;
        if (net === "changed" || net === "paused" || prop(n, "refusal") || prop(n, "args")) return;
        for (const key of ["error", "withheld", "problem"]) {
          const p = prop(n, key);
          // `error: true` marks a text of the user's commands as an error.
          if (!p || typeof (p.value as Node).value === "boolean") continue;
          for (const text of choices(p.value as Node, consts)) found.push({ where: at(p), text });
        }
      }
      if (n.type === "NewExpression" && CARRIERS.has((n.callee as Node).name as string)) {
        for (const text of choices((n.arguments as Node[])[0], consts)) {
          found.push({ where: at(n), text });
        }
      }
      for (const [key, value] of Object.entries(n)) {
        if (key !== "loc" && key !== "range") visit(value);
      }
    };
    visit(fn);
  }
  return found;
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

  it("walks the failures the service layer behind the API tools writes", () => {
    const all = SERVICE.flatMap(serviceRefusals);
    // 87 when this was written: a walk that suddenly finds far fewer has stopped reading them.
    expect(all.length).toBeGreaterThanOrEqual(80);
    const bad = all
      .map(({ where, text }) => ({ where, text, why: refusalForm(text) }))
      .filter((r) => r.why !== null)
      .map((r) => `${r.where}: ${r.why}: ${r.text}`);
    expect(bad).toEqual([]);
  });
});
