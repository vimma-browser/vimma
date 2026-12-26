// Declarative e2e scenarios (spec m0-e2e-harness, "Scenario format"): one JSON file per
// scenario in tests/e2e/scenarios/, steps open / keys / wait-for-state / assert-state /
// screenshot / restart / wait-for-profile-file, and optional `prefs` overriding the harness profile's. For the agent
// question line (docs/specs/vimma-mcp.md, sub-PR 2b): `hold` keeps one full connection for the
// rest of the scenario (opened while MCP is off, so later keys never ask), `agent` sends an
// agent request without waiting and `agent-result` checks its answer, `ctl` runs vimma-ctl
// without waiting (a new full connection, which asks while MCP is on) and `ctl-result` checks
// how it ended, `wait-for-profile-file` waits for a file the browser writes into its profile
// (an internal service's own signal that it is ready, which state does not show), and `sleep` waits for a time-based rule (the 1.5 s quiet, the 1 s arming). For
// `vimma-ctl mcp` (sub-PR 3): `mcp` sends one JSON-RPC message to it over stdio (a request when
// it names its answer with `as`, else a notification) and `mcp-result` checks the response,
// with `maxChars` the most characters its text items may hold together and `contains` words
// that one of them must hold (docs/specs/lean-page-reading.md, "Tests": a read's budget).
// For the built-in agent's CLI mode (docs/specs/builtin-agent-cli.md, "e2e"): `programs` names
// files in the checkout the browser finds on its PATH under a given name, a pref value
// `checkout:<path>` is that path in the checkout, and `type` types a text into the focused input.
// For app routes (docs/specs/app-routes.md, "Tests"): `external` runs the packaged vimma-open
// with the given arguments, as another program does, against the browser under test.
// For the updater (docs/specs/m6a-updater.md, "Tests", e2e): a scenario with `update` runs on
// an install of a VIMMA_UPDATES=1 build with a local update host (update-host.ts); `serve-update`
// sets the manifest that host serves and `wait-for-install` waits on the install itself (its
// build ID, the MAR's marker file, the updater's error code) and the MAR requests the host saw.
// For agent APIs (docs/specs/agent-apis.md, Delivery 14): `apis` serves a fixture service at a
// public https name for the profile alone (api-host.ts), `config` copies a folder of the checkout
// in as the profile's config folder (its `apis/`), and `model` scripts the built-in agent's model
// by task (model.ts); `wait-for-api` waits for the calls the services saw and `wait-for-model`
// for a tool result the model was sent.
// Names carry the milestone (m<N>-…) or, for regression tests, the issue (issue-<N>-…).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { VIMMA_CTL_PREF } from "../start.ts";
import type { ModelTasks } from "./model.ts";

export type Step = {
  open?: string;
  keys?: string;
  "wait-for-state"?: Record<string, unknown>;
  "assert-state"?: Record<string, unknown>;
  screenshot?: string;
  restart?: "quit" | "kill";
  timeoutSeconds?: number;
  hold?: true;
  sleep?: number;
  agent?: AgentSend;
  "agent-result"?: { of: string; expect: unknown };
  ctl?: { run: string[]; as: string };
  "ctl-result"?: { of: string; expect: unknown };
  mcp?: McpSend;
  "mcp-result"?: { of: string; expect: unknown; maxChars?: number; contains?: string[] };
  "wait-for-profile-file"?: string;
  type?: string;
  external?: string[];
  "serve-update"?: UpdateServe;
  "wait-for-install"?: Partial<InstallState>;
  "wait-for-api"?: Record<string, unknown>[];
  "wait-for-model"?: ModelWait;
};
/**
 * A tool result the model was sent: the first (results are kept once each, oldest first) with
 * every `contains` word, which must hold none of `lacks`; later results with the same words are
 * not checked, so `contains` names words of one result.
 */
export type ModelWait = { contains: string[]; lacks?: string[] };
export type UpdateServe = {
  offer: "n1" | "n" | "older-firefox" | "none";
  key?: "test" | "unknown";
};
/**
 * `buildId`: which build the install holds and the profile
 * last ran, null when they differ or are neither
 */
export type InstallState = {
  buildId: "n" | "n1" | null;
  marker: boolean;
  updateError: number | null;
  marRequests: number;
};
export type UpdateControl = {
  serve: (spec: UpdateServe) => Promise<void>;
  install: () => Promise<InstallState>;
};
export type McpSend = { method: string; params?: Record<string, unknown>; as?: string };
export type AgentSend = {
  send: string;
  args?: Record<string, unknown>;
  as: string;
  client?: string;
};
export type Control = {
  hold: () => Promise<void>;
  held: {
    state: () => Promise<any>;
    sendKeys: (keys: string) => Promise<void>;
    open: (url: string) => Promise<string>;
  };
  agentSend: (spec: AgentSend) => void;
  agentResult: (name: string) => Promise<unknown>;
  ctlSpawn: (args: string[], as: string) => void;
  ctlResult: (name: string) => Promise<{ exitCode: number | null; stderr: string }>;
  mcpSend: (spec: McpSend) => void;
  mcpResult: (name: string) => Promise<unknown>;
  external?: (args: string[]) => Promise<void>;
};
export type Scenario = {
  name: string;
  description: string;
  issue?: number;
  pending?: string;
  timeoutSeconds?: number;
  prefs?: Record<string, boolean | number | string | null>;
  /** The one link on the first start's command line, `fixture:<name>`; about:blank without. */
  start?: string;
  programs?: Record<string, string>;
  update?: { updater: "test" | "shipped" };
  apis?: Record<string, string>;
  config?: string;
  model?: ModelTasks;
  steps: Step[];
};
export type StepContext = {
  ctl: {
    state: () => Promise<any>;
    sendKeys: (keys: string) => Promise<void>;
    open: (url: string) => Promise<string>;
  };
  screenshot: (name: string) => Promise<string | void>;
  restart?: (how: "quit" | "kill") => Promise<void>;
  control?: Control;
  profile?: string;
  pollMs?: number;
  signal?: AbortSignal;
  text?: (text: string) => string;
  update?: UpdateControl;
  /** the calls the scenario's services saw, oldest first (api-host.ts) */
  apis?: { requests: () => unknown[] };
  /** the tool results the scripted model was sent, oldest first (model.ts) */
  model?: { results: () => string[] };
};

export const STEP_KINDS = Object.freeze([
  "open",
  "keys",
  "wait-for-state",
  "assert-state",
  "screenshot",
  "restart",
  "hold",
  "sleep",
  "agent",
  "agent-result",
  "ctl",
  "ctl-result",
  "mcp",
  "mcp-result",
  "wait-for-profile-file",
  "type",
  "external",
  "serve-update",
  "wait-for-install",
  "wait-for-api",
  "wait-for-model",
]);
/** Steps that wait for something and so take `timeoutSeconds`. */
const WAITS = [
  "wait-for-state",
  "wait-for-profile-file",
  "wait-for-install",
  "wait-for-api",
  "wait-for-model",
];
/** What `serve-update` offers: N+1, N again, a MAR of an older Firefox, or nothing. */
const OFFERS = ["n1", "n", "older-firefox", "none"];
/** The manifest's signer: the run's pinned test key, or a key the browser does not pin. */
const SIGNERS = ["test", "unknown"];
/** The updater an update scenario's install carries: Mozilla's test build, or the shipped one. */
const UPDATERS = ["test", "shipped"];
const INSTALL_FIELDS = ["buildId", "marker", "updateError", "marRequests"];
/** A name in a path in the profile: no `.` or `..`. */
const PROFILE_PART = /^(?!\.\.?$)[\w.-]+$/;
/** A file in the profile directory or a folder of it: `search.json.mozlz4`, `vimma/apis/a.toml`. */
const profileFile = (v: unknown) =>
  typeof v === "string" && v.split("/").every((part) => PROFILE_PART.test(part));
/** A service's host: a name under `.example` (RFC 2606), which no resolver answers. */
const API_HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+example$/;
/** Where `apis` names its fixtures. */
const API_FIXTURES = "tests/e2e/fixtures";
const MODEL_STEP_FIELDS = ["call", "args", "reply"];
const MODEL_WAIT_FIELDS = ["contains", "lacks"];
/** The agent commands an `agent` step may send (control protocol 2). */
const AGENT_SENDS = ["agent-tabs", "agent-read", "agent-open", "agent-close", "agent-ping"];
const AGENT_FIELDS = new Set(["send", "args", "as", "client"]);
const MCP_FIELDS = new Set(["method", "params", "as"]);
const RESULT_NAME = /^[a-z0-9]+$/;
/** The longest `sleep`, seconds: a wait for a rule's time, not a flake's. */
const MAX_SLEEP_SECONDS = 30;
const FIELDS = new Set([
  "name",
  "description",
  "issue",
  "pending",
  "timeoutSeconds",
  "prefs",
  "start",
  "programs",
  "update",
  "apis",
  "config",
  "model",
  "steps",
]);
const PREF_NAME = /^[\w.-]+$/;
/** A program's name on PATH: one file name, not `.` or `..`. */
const PROGRAM_NAME = /^(?!\.\.?$)[\w.-]+$/;
/** A pref value naming a path in the checkout. */
const CHECKOUT = "checkout:";
/** control.ts's MAX_CHORDS: the most chords one send-keys takes. */
const MAX_CHORDS = 256;
/** Control characters cannot be typed as one chord each. */
const hasControlChar = (text: string) =>
  [...text].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
/**
 * How `restart` restarts: `quit` is ctrl+q, then a launch on the same profile; `kill` waits for
 * SessionStore's recovery file to settle, SIGKILLs the browser process (a crash: no quit
 * observers, no final session write), then launches on the same profile.
 */
const RESTARTS = ["quit", "kill"];
const MILESTONE_NAME = /^m\d+[a-z]?-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISSUE_NAME = /^issue-(\d+)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHOT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Default wait for the steps that wait (WAITS), seconds. */
export const DEFAULT_WAIT_SECONDS = 10;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
/** A relative path inside the checkout: no absolute path, no `..` part. */
const checkoutPath = (v: unknown) =>
  typeof v === "string" &&
  v !== "" &&
  !v.startsWith("/") &&
  !v.split("/").some((part) => part === ".." || part === "");
const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * @param fileName checked against `name` when given
 * @returns problems, empty when valid
 */
export function validateScenario(s: unknown, fileName: string | undefined): string[] {
  const errors: string[] = [];
  if (!isObject(s)) return ["a scenario must be a JSON object"];
  for (const key of Object.keys(s)) {
    if (!FIELDS.has(key)) errors.push(`unknown field "${key}"`);
  }
  const name = s.name;
  if (typeof name !== "string" || !(MILESTONE_NAME.test(name) || ISSUE_NAME.test(name))) {
    errors.push(
      "name must be m<N>-<slug> or issue-<N>-<slug> (milestone happy path, regression test)",
    );
  } else {
    const issue = ISSUE_NAME.exec(name)?.[1];
    if (issue !== undefined && s.issue !== Number(issue)) {
      errors.push(`a regression test named ${name} must have "issue": ${issue}`);
    }
    if (fileName !== undefined && basename(fileName, ".json") !== name) {
      errors.push(`file name ${basename(fileName)} must be ${name}.json`);
    }
  }
  if (typeof s.description !== "string" || s.description.trim() === "") {
    errors.push("description must be a non-empty string");
  }
  if ("pending" in s && (typeof s.pending !== "string" || s.pending.trim() === "")) {
    errors.push("pending must be a non-empty string saying why the scenario cannot run yet");
  }
  if ("start" in s && !(typeof s.start === "string" && /^fixture:[\w.-]+$/.test(s.start))) {
    errors.push('start must be "fixture:<name>", a fixture page the first start opens');
  }
  if ("timeoutSeconds" in s && !positive(s.timeoutSeconds)) {
    errors.push("timeoutSeconds must be a positive number");
  }
  if ("prefs" in s) {
    if (!isObject(s.prefs)) {
      errors.push("prefs must be an object of pref name to value (null: the build's default)");
    } else {
      for (const [name, value] of Object.entries(s.prefs)) {
        const ok = value === null || ["boolean", "number", "string"].includes(typeof value);
        if (!PREF_NAME.test(name) || !ok) {
          errors.push(
            `prefs: "${name}" must be a pref name with a boolean, number, string or null`,
          );
        } else if (
          typeof value === "string" &&
          value.startsWith(CHECKOUT) &&
          !checkoutPath(value.slice(CHECKOUT.length))
        ) {
          errors.push(`prefs: "${name}": checkout: needs a relative path in the checkout`);
        }
      }
    }
  }
  if ("programs" in s) {
    if (!isObject(s.programs)) {
      errors.push("programs must be an object of program name to a file in the checkout");
    } else {
      for (const [name, path] of Object.entries(s.programs)) {
        if (!PROGRAM_NAME.test(name) || !checkoutPath(path)) {
          errors.push(
            `programs: "${name}" must be a file name with a relative path in the checkout`,
          );
        }
      }
    }
  }
  if ("update" in s) {
    if (!isObject(s.update)) errors.push('update must be { "updater": "test" | "shipped" }');
    else {
      const extra = Object.keys(s.update).filter((k) => k !== "updater");
      if (extra.length) errors.push(`update: unknown field ${extra.join(", ")}`);
      if (!UPDATERS.includes(s.update.updater as string)) {
        errors.push("update: updater is test or shipped");
      }
    }
  }
  errors.push(...validateServices(s));
  if (!Array.isArray(s.steps) || s.steps.length === 0) {
    errors.push("steps must be an array with at least one step");
    return errors;
  }
  const agentNames: Set<string> = new Set();
  const ctlNames: Set<string> = new Set();
  const mcpNames: Set<string> = new Set();
  /** Agent and mcp answers share one namespace for `$name.path`. */
  const answerTaken = (n: string) => agentNames.has(n) || mcpNames.has(n);
  s.steps.forEach((step, i) => {
    const at = `step ${i + 1}`;
    if (!isObject(step)) return void errors.push(`${at}: must be an object`);
    const kinds = Object.keys(step).filter((k) => k !== "timeoutSeconds");
    const kind = kinds[0];
    if (kinds.length !== 1 || kind === undefined || !STEP_KINDS.includes(kind)) {
      return void errors.push(`${at}: exactly one of ${STEP_KINDS.join(", ")}`);
    }
    const value = step[kind];
    if (kind === "open" && (typeof value !== "string" || value === "")) {
      errors.push(`${at}: open needs a URL string`);
    }
    if (kind === "keys" && (typeof value !== "string" || value.trim() === "")) {
      errors.push(`${at}: keys needs Herdr chords, e.g. "ctrl+b ?"`);
    }
    if (kind === "type" && (typeof value !== "string" || value === "" || hasControlChar(value))) {
      errors.push(`${at}: type needs a non-empty text without control characters`);
    }
    if (
      kind === "external" &&
      !(
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((a) => typeof a === "string" && !hasControlChar(a))
      )
    ) {
      errors.push(`${at}: external is vimma-open's arguments, a non-empty array of strings`);
    }
    if ((kind === "wait-for-state" || kind === "assert-state") && !isObject(value)) {
      errors.push(`${at}: ${kind} needs an object to match against state`);
    }
    if (kind === "wait-for-profile-file" && !profileFile(value)) {
      errors.push(
        `${at}: wait-for-profile-file needs a file in the profile, a path without . or .. parts`,
      );
    }
    if (kind === "wait-for-api") {
      if (!Array.isArray(value) || !value.every(isObject)) {
        errors.push(`${at}: wait-for-api needs the list of calls the services saw, each an object`);
      }
      if (s.apis === undefined) errors.push(`${at}: wait-for-api needs the scenario's "apis"`);
    }
    if (kind === "wait-for-model") {
      if (!isObject(value)) {
        errors.push(`${at}: wait-for-model needs { contains, lacks? }`);
      } else {
        errors.push(...unknownFields(value, MODEL_WAIT_FIELDS, `${at}: wait-for-model: `));
        if (!(isWords(value.contains) && (value.contains as string[]).length > 0)) {
          errors.push(`${at}: wait-for-model: contains is a non-empty list of strings`);
        }
        if ("lacks" in value && !isWords(value.lacks)) {
          errors.push(`${at}: wait-for-model: lacks is a list of strings`);
        }
      }
      if (s.model === undefined) errors.push(`${at}: wait-for-model needs the scenario's "model"`);
    }
    if (kind === "screenshot" && (typeof value !== "string" || !SHOT_NAME.test(value))) {
      errors.push(`${at}: screenshot needs a baseline name of [a-z0-9-]`);
    }
    if (kind === "restart" && !RESTARTS.includes(value as string)) {
      errors.push(`${at}: restart is one of ${RESTARTS.join(", ")}`);
    }
    if (kind === "hold" && value !== true) errors.push(`${at}: hold is true`);
    if (kind === "sleep" && (!positive(value) || (value as number) > MAX_SLEEP_SECONDS)) {
      errors.push(
        `${at}: sleep is a number of seconds, more than 0 and at most ${MAX_SLEEP_SECONDS}`,
      );
    }
    if (kind === "agent") {
      if (!isObject(value)) {
        errors.push(`${at}: agent needs { send, args?, as }`);
      } else {
        const extra = Object.keys(value).filter((k) => !AGENT_FIELDS.has(k));
        if (extra.length) errors.push(`${at}: agent: unknown field(s) ${extra.join(", ")}`);
        if (!AGENT_SENDS.includes(value.send as string)) {
          errors.push(`${at}: agent: send is an agent command (${AGENT_SENDS.join(", ")})`);
        }
        if ("args" in value && !isObject(value.args))
          errors.push(`${at}: agent: args is an object`);
        if (typeof value.as !== "string" || !RESULT_NAME.test(value.as)) {
          errors.push(`${at}: agent: as names the answer ([a-z0-9]+)`);
        } else if (answerTaken(value.as)) {
          errors.push(`${at}: agent: "${value.as}" is taken`);
        } else {
          agentNames.add(value.as);
        }
      }
    }
    if (kind === "mcp") {
      if (!isObject(value)) {
        errors.push(`${at}: mcp needs { method, params?, as? }`);
      } else {
        const extra = Object.keys(value).filter((k) => !MCP_FIELDS.has(k));
        if (extra.length) errors.push(`${at}: mcp: unknown field(s) ${extra.join(", ")}`);
        if (typeof value.method !== "string" || value.method === "") {
          errors.push(`${at}: mcp: method is a string`);
        }
        if ("params" in value && !isObject(value.params)) {
          errors.push(`${at}: mcp: params is an object`);
        }
        if ("as" in value) {
          if (typeof value.as !== "string" || !RESULT_NAME.test(value.as)) {
            errors.push(`${at}: mcp: as names the answer ([a-z0-9]+)`);
          } else if (answerTaken(value.as)) {
            errors.push(`${at}: mcp: "${value.as}" is taken`);
          } else {
            mcpNames.add(value.as);
          }
        }
      }
    }
    if (kind === "ctl") {
      const ok =
        isObject(value) &&
        Array.isArray(value.run) &&
        value.run.length > 0 &&
        value.run.every((a) => typeof a === "string");
      if (!ok) errors.push(`${at}: ctl: run is vimma-ctl's arguments, as a non-empty array`);
      else if (typeof value.as !== "string" || !RESULT_NAME.test(value.as)) {
        errors.push(`${at}: ctl: as names the run ([a-z0-9]+)`);
      } else if (ctlNames.has(value.as)) {
        errors.push(`${at}: ctl: "${value.as}" is taken`);
      } else {
        ctlNames.add(value.as);
      }
    }
    for (const [k, names, what] of [
      ["agent-result", agentNames, "agent"],
      ["ctl-result", ctlNames, "ctl"],
      ["mcp-result", mcpNames, "mcp"],
    ] as const) {
      if (kind !== k) continue;
      if (!isObject(value) || typeof value.of !== "string" || !("expect" in value)) {
        errors.push(`${at}: ${k} needs { of, expect }`);
      } else if (!names.has(value.of)) {
        errors.push(`${at}: ${k}: no ${what} step before it is named "${value.of}"`);
      }
    }
    if (kind === "mcp-result" && isObject(value)) {
      const extra = Object.keys(value).filter((k) => !MCP_RESULT_FIELDS.includes(k));
      if (extra.length) errors.push(`${at}: mcp-result: unknown field(s) ${extra.join(", ")}`);
      const { maxChars, contains } = value;
      if (maxChars !== undefined && !(Number.isInteger(maxChars) && (maxChars as number) > 0)) {
        errors.push(`${at}: mcp-result: maxChars is a positive integer`);
      }
      if (
        contains !== undefined &&
        !(Array.isArray(contains) && contains.every((w) => typeof w === "string"))
      ) {
        errors.push(`${at}: mcp-result: contains is a list of strings`);
      }
    }
    if ((kind === "serve-update" || kind === "wait-for-install") && !("update" in s)) {
      errors.push(`${at}: ${kind} needs the scenario's "update" field`);
    }
    if (kind === "serve-update") {
      if (!isObject(value) || !OFFERS.includes(value.offer as string)) {
        errors.push(`${at}: serve-update: offer is one of ${OFFERS.join(", ")}`);
      } else {
        const extra = Object.keys(value).filter((k) => k !== "offer" && k !== "key");
        if (extra.length) errors.push(`${at}: serve-update: unknown field(s) ${extra.join(", ")}`);
        if ("key" in value && !SIGNERS.includes(value.key as string)) {
          errors.push(`${at}: serve-update: key is test or unknown`);
        }
      }
    }
    if (kind === "wait-for-install") {
      const keys = isObject(value) ? Object.keys(value) : [];
      if (!isObject(value) || keys.length === 0 || keys.some((k) => !INSTALL_FIELDS.includes(k))) {
        errors.push(`${at}: wait-for-install needs one or more of ${INSTALL_FIELDS.join(", ")}`);
      } else {
        if ("buildId" in value && value.buildId !== "n" && value.buildId !== "n1") {
          errors.push(`${at}: wait-for-install: buildId is n or n1`);
        }
        if ("marker" in value && typeof value.marker !== "boolean") {
          errors.push(`${at}: wait-for-install: marker is true or false`);
        }
        if (
          "updateError" in value &&
          value.updateError !== null &&
          !(Number.isInteger(value.updateError) && (value.updateError as number) > 0)
        ) {
          errors.push(`${at}: wait-for-install: updateError is an error code or null`);
        }
        if (
          "marRequests" in value &&
          !(Number.isInteger(value.marRequests) && (value.marRequests as number) >= 0)
        ) {
          errors.push(`${at}: wait-for-install: marRequests is a count`);
        }
      }
    }
    if ("timeoutSeconds" in step && (!WAITS.includes(kind) || !positive(step.timeoutSeconds))) {
      errors.push(`${at}: timeoutSeconds is a positive number, on ${WAITS.join(" and ")} only`);
    }
  });
  return errors;
}

const isWords = (v: unknown) => Array.isArray(v) && v.every((w) => typeof w === "string");
const unknownFields = (v: Record<string, unknown>, known: string[], at: string) =>
  Object.keys(v)
    .filter((k) => !known.includes(k))
    .map((k) => `${at}unknown field "${k}"`);

/** The problems of a scenario's `apis`, `config` and `model`. */
function validateServices(s: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (s.apis !== undefined) {
    if (!isObject(s.apis)) {
      errors.push("apis must be an object of host to a service fixture");
    } else {
      for (const [host, file] of Object.entries(s.apis)) {
        if (!API_HOST.test(host)) {
          errors.push(`apis: "${host}" must be a host name such as api.shop.example, in .example`);
        }
        if (!checkoutPath(file) || !(file as string).endsWith(".json")) {
          errors.push(`apis: "${host}" names a .json file in ${API_FIXTURES}, without ..`);
        }
      }
    }
  }
  if (s.apis !== undefined && isObject(s.prefs)) {
    for (const name of Object.keys(s.prefs).filter((n) => n.startsWith("network.proxy."))) {
      errors.push(`prefs: "${name}" would route around the services' proxy (apis)`);
    }
  }
  if (s.config !== undefined && !checkoutPath(s.config)) {
    errors.push("config: a folder in the checkout, a relative path without ..");
  }
  if (s.model !== undefined) {
    if (!isObject(s.model)) errors.push("model must be an object of task to its steps");
    else {
      for (const [task, steps] of Object.entries(s.model)) {
        if (task.trim() === "") errors.push("model: a task is a non-empty text");
        if (!Array.isArray(steps) || steps.length === 0) {
          errors.push(`model: "${task}" needs at least one step`);
          continue;
        }
        steps.forEach((step, i) => {
          const at = `model: "${task}" step ${i + 1}: `;
          if (!isObject(step)) return void errors.push(`${at}{ call, args? } or { reply }`);
          errors.push(...unknownFields(step, MODEL_STEP_FIELDS, at));
          if ("call" in step === "reply" in step) errors.push(`${at}one of call and reply`);
          if ("call" in step && (typeof step.call !== "string" || step.call === "")) {
            errors.push(`${at}call names a tool`);
          }
          if ("args" in step && !isObject(step.args)) errors.push(`${at}args is an object`);
          if ("reply" in step && typeof step.reply !== "string") {
            errors.push(`${at}reply is a text`);
          }
        });
      }
    }
  }
  return errors;
}

/**
 * Load every scenario in `dir` (sorted by name), optionally those whose name contains `filter`.
 * Any invalid file throws: a broken scenario must not silently drop out of the suite.
 */
export function loadScenarios(dir: string, { filter }: { filter?: string } = {}): Scenario[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const all: Scenario[] = [];
  for (const file of files) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch (e) {
      throw new Error(`${file}: ${(e as Error).message}`, { cause: e });
    }
    const errors = validateScenario(parsed, file);
    if (errors.length) throw new Error(`${file}: ${errors.join("; ")}`);
    all.push(parsed);
  }
  const selected = filter ? all.filter((s) => s.name.includes(filter)) : all;
  if (filter && selected.length === 0) throw new Error(`no scenario matches "${filter}"`);
  return selected;
}

/**
 * Subset match of `expected` against `actual`: objects match when every expected key matches
 * (extra actual keys are ignored, as protocol v1 lets the server add fields); arrays need the
 * same length and element-wise matches; anything else must be equal.
 * @returns mismatches, empty when it matches
 */
export function matchState(expected: unknown, actual: unknown, path: string = "state"): string[] {
  const show = (v: unknown) => (v === undefined ? "undefined" : JSON.stringify(v));
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [`${path}: expected an array, got ${show(actual)}`];
    if (actual.length !== expected.length) {
      return [`${path}: expected ${expected.length} item(s), got ${actual.length}`];
    }
    return expected.flatMap((e, i) => matchState(e, actual[i], `${path}[${i}]`));
  }
  if (isObject(expected)) {
    if (!isObject(actual)) return [`${path}: expected ${show(expected)}, got ${show(actual)}`];
    return Object.entries(expected).flatMap(([k, v]) => matchState(v, actual[k], `${path}.${k}`));
  }
  return Object.is(expected, actual)
    ? []
    : [`${path}: expected ${show(expected)}, got ${show(actual)}`];
}

/**
 * What the harness launches a scenario with: its programs and `checkout:` prefs as absolute
 * paths in the checkout `root`, and the vimma-ctl the agent CLI runs (the scenario's own pref
 * wins). The build has no vimma-ctl beside its binary in a checkout, so without the pref the
 * agent CLI could not start one.
 */
export function scenarioLaunch(
  scenario: Scenario,
  { root, vimmaCtl }: { root: string; vimmaCtl: string | null },
): { programs: Record<string, string>; prefs: Record<string, boolean | number | string | null> } {
  const prefs: Record<string, boolean | number | string | null> = vimmaCtl
    ? { [VIMMA_CTL_PREF]: vimmaCtl }
    : {};
  for (const [name, value] of Object.entries(scenario.prefs ?? {})) {
    prefs[name] =
      typeof value === "string" && value.startsWith(CHECKOUT)
        ? resolve(root, value.slice(CHECKOUT.length))
        : value;
  }
  const programs = Object.fromEntries(
    Object.entries(scenario.programs ?? {}).map(([name, path]) => [name, resolve(root, path)]),
  );
  return { programs, prefs };
}

/**
 * A scenario's services and config folder as absolute paths: each `apis` fixture in
 * tests/e2e/fixtures of the checkout `root`, and `config` in the checkout.
 */
export function scenarioServices(
  scenario: Scenario,
  { root }: { root: string },
): { apis: Record<string, string>; config: string | null } {
  const apis = Object.fromEntries(
    Object.entries(scenario.apis ?? {}).map(([host, file]) => [
      host,
      resolve(root, API_FIXTURES, file),
    ]),
  );
  return { apis, config: scenario.config ? resolve(root, scenario.config) : null };
}

/**
 * A text as send-keys chords, one per character: a space is `space`, any other character is
 * its own chord (an upper-case letter is shift and the letter).
 */
function textChords(text: string): string[] {
  return [...text].map((c) => (c === " " ? "space" : c));
}

function checkAborted(signal: AbortSignal | undefined) {
  if (signal?.aborted) throw new Error("aborted (scenario timeout)");
}

/**
 * Run a scenario's steps against a session. Throws on the first failing step, naming it. A
 * screenshot that differs from its baseline, or has none (`screenshot` returns why), lets the
 * steps go on, so that one run writes every image that differs, and the scenario fails at its end
 * (issue #953: a CI run then supplies every baseline of a re-record at once).
 */
export async function runSteps(
  scenario: Scenario,
  {
    ctl: own,
    screenshot,
    restart,
    control,
    profile,
    pollMs = 100,
    signal,
    text = (t) => t,
    update,
    apis,
    model,
  }: StepContext,
) {
  /** Agent answers so far, for `$name.path` in later args. */
  const answers: Record<string, unknown> = {};
  let ctl = own;
  const needControl = (what: string) => {
    if (!control) throw new Error(`this session cannot run ${what} steps`);
    return control;
  };
  const needUpdate = () => {
    if (!update) throw new Error("this session has no update host");
    return update;
  };
  /** The screenshots that failed so far, each with its step. */
  const shots: string[] = [];
  for (const [i, step] of scenario.steps.entries()) {
    const kind = Object.keys(step).find((k) => k !== "timeoutSeconds") as string;
    const at = `step ${i + 1} (${kind})`;
    checkAborted(signal);
    try {
      if (step["wait-for-api"] !== undefined) {
        if (!apis) throw new Error("this session serves no APIs");
        const seconds = step.timeoutSeconds ?? DEFAULT_WAIT_SECONDS;
        const deadline = Date.now() + seconds * 1000;
        for (;;) {
          const mismatches = matchState(step["wait-for-api"], apis.requests(), "api");
          if (mismatches.length === 0) break;
          if (Date.now() >= deadline) {
            throw new Error(`not reached in ${seconds} s: ${mismatches.join("; ")}`);
          }
          await sleep(pollMs);
          checkAborted(signal);
        }
      } else if (step["wait-for-model"] !== undefined) {
        if (!model) throw new Error("this session has no scripted model");
        const { contains, lacks = [] } = step["wait-for-model"];
        const seconds = step.timeoutSeconds ?? DEFAULT_WAIT_SECONDS;
        const deadline = Date.now() + seconds * 1000;
        for (;;) {
          const results = model.results();
          const found = results.find((r) => contains.every((w) => r.includes(w)));
          if (found !== undefined) {
            const extra = lacks.filter((w) => found.includes(w));
            if (extra.length) {
              throw new Error(
                `the tool result with ${JSON.stringify(contains[0])} has ` +
                  `${extra.map((w) => JSON.stringify(w)).join(", ")}: ${found}`,
              );
            }
            break;
          }
          if (Date.now() >= deadline) {
            throw new Error(
              `no tool result in ${seconds} s has every one of ${JSON.stringify(contains)}; ` +
                `the last: ${results.at(-1) ?? "none"}`,
            );
          }
          await sleep(pollMs);
          checkAborted(signal);
        }
      } else if (step["serve-update"] !== undefined) {
        await needUpdate().serve(step["serve-update"]);
      } else if (step["wait-for-install"] !== undefined) {
        const { install } = needUpdate();
        const seconds = step.timeoutSeconds ?? DEFAULT_WAIT_SECONDS;
        const deadline = Date.now() + seconds * 1000;
        for (;;) {
          const mismatches = matchState(step["wait-for-install"], await install(), "install");
          if (mismatches.length === 0) break;
          if (Date.now() >= deadline) {
            throw new Error(`not reached in ${seconds} s: ${mismatches.join("; ")}`);
          }
          await sleep(pollMs);
          checkAborted(signal);
        }
      } else if (step.hold !== undefined) {
        const c = needControl("hold");
        await c.hold();
        ctl = c.held;
      } else if (step.sleep !== undefined) {
        await sleep(step.sleep * 1000, undefined, signal ? { signal } : undefined);
      } else if (step.agent !== undefined) {
        const args = substitute(step.agent.args ?? {}, answers);
        needControl("agent").agentSend({ ...step.agent, args });
      } else if (step["agent-result"] !== undefined) {
        const { of, expect } = step["agent-result"];
        const answer = await needControl("agent-result").agentResult(of);
        answers[of] = answer;
        const mismatches = matchState(expect, answer, of);
        if (mismatches.length) throw new Error(mismatches.join("; "));
      } else if (step.mcp !== undefined) {
        const params = step.mcp.params && substitute(step.mcp.params, answers);
        needControl("mcp").mcpSend({ ...step.mcp, ...(params ? { params } : {}) });
      } else if (step["mcp-result"] !== undefined) {
        const { of, expect, maxChars, contains } = step["mcp-result"];
        const answer = await needControl("mcp-result").mcpResult(of);
        answers[of] = answer;
        const mismatches = [
          ...matchState(expect, answer, of),
          ...textBudget(of, answer, maxChars, contains),
        ];
        if (mismatches.length) throw new Error(mismatches.join("; "));
      } else if (step.ctl !== undefined) {
        needControl("ctl").ctlSpawn(step.ctl.run, step.ctl.as);
      } else if (step["ctl-result"] !== undefined) {
        const { of, expect } = step["ctl-result"];
        const ended = await needControl("ctl-result").ctlResult(of);
        const mismatches = matchState(expect, ended, of);
        if (mismatches.length) throw new Error(mismatches.join("; "));
      } else if (step.external !== undefined) {
        const run = needControl("external").external;
        if (!run) throw new Error("this session cannot run vimma-open");
        await run(step.external);
      } else if (step.open !== undefined) await ctl.open(step.open);
      else if (step.keys !== undefined) await ctl.sendKeys(step.keys);
      else if (step.type !== undefined) {
        const chords = textChords(text(step.type));
        for (let at = 0; at < chords.length; at += MAX_CHORDS) {
          await ctl.sendKeys(chords.slice(at, at + MAX_CHORDS).join(" "));
        }
      } else if (step.screenshot !== undefined) {
        const failed = await screenshot(step.screenshot);
        if (failed) shots.push(`${at}: ${failed}`);
      } else if (step.restart !== undefined) {
        if (!restart) throw new Error("this session cannot restart");
        await restart(step.restart);
      } else if (step["assert-state"] !== undefined) {
        const mismatches = matchState(step["assert-state"], await ctl.state());
        if (mismatches.length) throw new Error(mismatches.join("; "));
      } else if (step["wait-for-profile-file"] !== undefined) {
        if (profile === undefined) throw new Error("this session has no profile");
        const name = step["wait-for-profile-file"];
        const seconds = step.timeoutSeconds ?? DEFAULT_WAIT_SECONDS;
        const deadline = Date.now() + seconds * 1000;
        while (!existsSync(join(profile, name))) {
          if (Date.now() >= deadline) {
            throw new Error(`${name} not in the profile after ${seconds} s`);
          }
          await sleep(pollMs);
          checkAborted(signal);
        }
      } else if (step["wait-for-state"] !== undefined) {
        const seconds = step.timeoutSeconds ?? DEFAULT_WAIT_SECONDS;
        const deadline = Date.now() + seconds * 1000;
        for (;;) {
          const mismatches = matchState(step["wait-for-state"], await ctl.state());
          if (mismatches.length === 0) break;
          if (Date.now() >= deadline) {
            throw new Error(`not reached in ${seconds} s: ${mismatches.join("; ")}`);
          }
          await sleep(pollMs);
          checkAborted(signal);
        }
      }
    } catch (e) {
      const message = [`${at}: ${(e as Error).message}`, ...shots].join("\n");
      throw new Error(message, { cause: e });
    }
  }
  if (shots.length) throw new Error(shots.join("\n"));
}

/** The fields of an `mcp-result` step. */
const MCP_RESULT_FIELDS = ["of", "expect", "maxChars", "contains"];

/**
 * An MCP answer's text items held to a budget (lean-page-reading, "Tests"): at most `maxChars`
 * characters together, and each of `contains` in one of them.
 * @returns mismatches, empty when it holds
 */
function textBudget(
  of: string,
  answer: unknown,
  maxChars: number | undefined,
  contains: string[] | undefined,
): string[] {
  const content = (answer as { result?: { content?: unknown } } | undefined)?.result?.content;
  const texts = Array.isArray(content)
    ? content.flatMap((c) => (typeof c?.text === "string" ? [c.text as string] : []))
    : [];
  const out: string[] = [];
  const chars = texts.reduce((n, t) => n + t.length, 0);
  if (maxChars !== undefined && chars > maxChars) {
    out.push(`${of}: ${chars} characters of text, over its budget of ${maxChars}`);
  }
  for (const word of contains ?? []) {
    if (!texts.some((t) => t.includes(word))) {
      out.push(`${of}: no text item contains ${JSON.stringify(word)}`);
    }
  }
  return out;
}

/**
 * `args` with each string `$name.a.b`, at any depth, replaced by that path in the answer `name`
 * (an `agent-result` or `mcp-result` before it): `{ tab: "$open1.result.tab" }`. With
 * `~regex` after the path, the value is the regex's first group in the string there: an MCP
 * result is text only (#1336), so a tab id is read out of its words. `content.0.text` is the
 * open sentence only for a `vimma_open` without `elements`; with it, item 0 is the page's
 * untrusted header and the sentence is item 1.
 */
function substitute(
  args: Record<string, unknown>,
  answers: Record<string, unknown>,
): Record<string, unknown> {
  const one = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(one);
    if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, one(x)]));
    if (typeof v !== "string" || !v.startsWith("$")) return v;
    const tilde = v.indexOf("~");
    const ref = tilde < 0 ? v : v.slice(0, tilde);
    const [name, ...path] = ref.slice(1).split(".");
    let value: any = answers[name as string];
    if (value === undefined)
      throw new Error(`${v}: no agent-result or mcp-result named ${name} yet`);
    for (const p of path) value = value?.[p];
    if (value === undefined) throw new Error(`${v}: not in the answer`);
    if (tilde < 0) return value;
    let regex: RegExp;
    try {
      regex = new RegExp(v.slice(tilde + 1));
    } catch (e) {
      throw new Error(`${v}: not a regex: ${(e as Error).message}`, { cause: e });
    }
    // A regex with no group would match and still give nothing: said as such, not as no match.
    if (new RegExp(`${regex.source}|`).exec("")!.length < 2) {
      throw new Error(`${v}: the regex has no capture group`);
    }
    if (typeof value !== "string")
      throw new Error(`${v}: ${JSON.stringify(value)} is not a string`);
    const found = regex.exec(value);
    if (found?.[1] === undefined) throw new Error(`${v}: ${JSON.stringify(value)} does not match`);
    return found[1];
  };
  return one(args) as Record<string, unknown>;
}
