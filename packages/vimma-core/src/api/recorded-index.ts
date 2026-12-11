/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A recorded description compiled to the operation index of agent APIs
 * (docs/specs/recorded-apis.md, behaviours 12, 20 and 22), so that vimma_api_find, the
 * signatures and vimma_api_call treat a recorded service as a published one.
 *
 * The mapping is fixed, so that the rest of agent APIs needs no branch for it:
 * - each operation's only tag is its id, so the file's `only` (a list of ids) selects through the
 *   unchanged `selectOperations`;
 * - each operation names its own host as its server, since one site's operations live on
 *   several of its hosts (`api.<site>`), and the host must never run a recorded index through
 *   `atBase`, which would drop them;
 * - whether an operation is a read is decided here, once, from its method or GraphQL type and
 *   the user's `read_ops`, and kept in `recorded.read`, which `isRead` returns as it is. The
 *   description's own `read` can make a read a write, never the reverse: the file sits in the
 *   user's folder, where something else may have written it.
 *
 * The index is built in memory from a description `readDescription` accepted and is never cached
 * on disk, so it keeps `INDEX_VERSION`.
 */

import { INDEX_VERSION, SCHEMA_LEVELS, SIGNATURE_CHARS } from "./openapi-index.ts";
import { FORM_TYPE, PLAIN_JSON } from "./api-request.ts";
import { callShape } from "./recorded-diff.ts";
import { hashByGet } from "./recorded-description.ts";
import { searchName } from "./api-words.ts";
import { derivedParamText } from "./recorded-derive.ts";

import type { ApiIndex, Body, Operation, Param } from "./openapi-index.ts";
import type { DerivedParam, DerivedValue } from "./recorded-description.ts";
import type { FieldShape, GraphqlShape } from "./recorded-description.ts";
import type { RecordedDescription, RecordedOperation } from "./recorded-description.ts";

/** What the tools need of a recorded operation besides the index. */
export type RecordedCall = {
  host: string;
  from: string;
  /** behaviour 12 with the user's relabel applied */
  read: boolean;
  callable: boolean;
  status: number;
  replyTop: "object" | "array" | "other";
  replyAlways: string[];
  /** how many requests the recording saw (recorded-drift.ts FIELDS_SEEN) */
  seen: number;
  /** the top-level names a JSON body may hold (GraphQL: variables) */
  bodyFields: string[];
  graphql?: GraphqlShape;
  /** the `Accept` a call sends in place of Vimma's own (behaviour 56) */
  accept?: string;
  /** the `Content-Type` a call sends its body under in place of Vimma's own (behaviour 56) */
  contentType?: string;
  /**
   * the names of the headers the page's script set, with which a kept `[headers]` value of the
   * same name is sent (behaviour 61)
   */
  headers: string[];
  derived: readonly DerivedValue[];
  /** behaviour 63; absent when none */
  derivedParams?: readonly DerivedParam[];
  /**
   * the operation as the diff of behaviour 30 compares it (callShape), with the same of each read
   * its derived values come from: a standing allowance keeps it, and covers a later write only
   * while the operation in force has the same (decision 23)
   */
  shape: string;
};

/**
 * Methods and GraphQL types that `read_ops` never makes a read (gap G10). An operation of
 * `unknown` type is only ever sent as a persisted-query hash, with no document to read, so nobody
 * can see whether it reads or writes.
 */
const NEVER_READ = ["DELETE", "PUT", "PATCH"];
const NEVER_READ_GRAPHQL = ["mutation", "subscription", "unknown"];
/**
 * A recorded template that holds a basket under `checkout` (behaviour 65): a segment holding
 * `checkout` right before one holding cart, basket, sidebar or minicart, matched inside the
 * segment. recorded-shape.ts reads the same rule by words and records a basket only when both
 * segments stay literal and unmerged in its template, so this one finds every basket it records
 * and only ever finds more; it cannot be shared, since recorded-shape.ts imports
 * agent-checkpoint.ts, whose own imports reach this module.
 */
const CHECKOUT_BASKET = /(?:^|\/)[^/{}]*checkout[^/{}]*\/[^/{}]*(?:cart|basket|sidebar)/i;

/**
 * Whether a recorded operation's path holds a basket under `checkout`: such an operation is a
 * write whatever its method, is never labelled a read, and its path arguments are checked as a
 * write's (recorded-request.ts).
 */
export function isCheckoutBasket(path: string) {
  return CHECKOUT_BASKET.test(path);
}

/** The longest content type shown for a body Vimma does not send. */
const MAX_CONTENT_TYPE = 100;

/** The one operation a GraphQL document defines, with its type and its name or null. */
type DocumentOperation = { type: "query" | "mutation" | "subscription"; name: string | null };

/**
 * The one operation a GraphQL document defines, as `{ type, name }` (`name` null when it has
 * none), or null when the document defines none or several, holds a string, or does not balance.
 * A kept document is sent as it is, so its type is read from the document itself rather than
 * taken from the description's `type`: a document whose first operation is a query and whose
 * named one is a mutation would otherwise be sent as a read. Fragments are allowed beside it.
 */
export function documentOperation(document: unknown): DocumentOperation | null {
  // A kept document holds no string literal (recorded-description.ts), and without strings a
  // brace or a `#` is always syntax.
  if (typeof document !== "string" || /["\\]/.test(document)) return null;
  // Stryker disable next-line StringLiteral: a comment runs to a line break or the end, either of which already parts the words around it
  const text = document.replace(/#[^\n\r]*/g, " ");
  const heads: string[] = [];
  let head = "";
  let braces = 0;
  let parens = 0;
  for (const c of text) {
    if (c === "(" && braces === 0) parens++;
    else if (c === ")" && braces === 0 && --parens < 0) return null;
    if (c === "{" && parens === 0) {
      if (braces === 0) {
        heads.push(head.trim());
        head = "";
      }
      braces++;
    } else if (c === "}" && parens === 0) {
      if (--braces < 0) return null;
    } else if (braces === 0) head += c;
  }
  if (
    braces !== 0 ||
    // Stryker disable next-line ConditionalExpression: a `(` left open stays in the head, which the check below refuses
    parens !== 0 ||
    head.trim() !== ""
  )
    return null;
  const operations: DocumentOperation[] = [];
  for (const h of heads) {
    if (/^fragment\s+[A-Za-z_]\w*\s+on\s+[A-Za-z_]\w*\s*(?:@[\s\S]*)?$/.test(h)) continue;
    if (h === "") {
      operations.push({ type: "query", name: null });
      continue;
    }
    // After the name, only variable definitions and directives: the head names one operation.
    const m = /^(query|mutation|subscription)(?!\w)\s*([A-Za-z_]\w*)?\s*(?:[(@][\s\S]*)?$/.exec(h);
    if (!m) return null;
    const type = m[1] as "query" | "mutation" | "subscription";
    operations.push({ type, name: m[2] ?? null });
  }
  return operations.length === 1 ? (operations[0] ?? null) : null;
}

/**
 * Whether a GraphQL shape can be sent as what it says: a name, a known type, a hash or a kept
 * document, and a kept document that defines exactly that one operation, of that type.
 */
export function graphqlSendable(g: GraphqlShape | undefined) {
  if (!g || (g.hash === null && g.document === null)) return false;
  if (g.document === null) return true;
  const defined = documentOperation(g.document);
  return defined !== null && defined.type === g.type && defined.name === g.name;
}

/**
 * Behaviour 12, then behaviour 20's relabel: a REST GET or HEAD, or a GraphQL query whatever its
 * method, is a read, and so is a GraphQL operation of unknown type that the recording only ever
 * saw sent by GET as a hash (behaviour 67), which the description's `read` says, since only the
 * recording saw every request of it; anything else (a mutation sent by GET, any other operation
 * of unknown type, a GraphQL shape that cannot be sent as what it says) is a write unless
 * `read_ops` names it, which it never does for a DELETE, PUT or PATCH, a mutation, a
 * subscription or an operation of unknown type.
 */
function readOf(op: RecordedOperation, readOps: readonly string[]) {
  if (op.kind === "graphql" && !graphqlSendable(op.graphql)) return false;
  // Behaviour 65: the nearest path to an order that a recording keeps is never a read.
  if (op.kind === "rest" && isCheckoutBasket(op.path)) return false;
  // Stryker disable next-line OptionalChaining: a GraphQL operation without a shape returned above, as graphqlSendable refuses it
  const type = op.kind === "graphql" ? op.graphql?.type : undefined;
  const read =
    op.kind === "graphql"
      ? type === "query" || (op.graphql !== undefined && hashByGet(op.method, op.graphql))
      : op.method === "GET" || op.method === "HEAD";
  if (read) return op.read === true;
  if (!readOps.includes(op.id) || NEVER_READ.includes(op.method)) return false;
  return (
    op.kind !== "graphql" ||
    // Stryker disable next-line ConditionalExpression,EqualityOperator: a GraphQL operation reaches here only as a sendable mutation, subscription or operation of unknown type (readDescription accepts no other type), each in NEVER_READ_GRAPHQL
    (type !== undefined && !NEVER_READ_GRAPHQL.includes(type))
  );
}

/**
 * Why `r` in the picker of a seen list cannot label `op` a read (behaviour 20, decision 20), or
 * null when it can: exactly when `read_ops` naming it would make it a read (readOf), so that the
 * picker never offers a label the index would drop.
 */
export function relabelRefusal(op: RecordedOperation): string | null {
  // Stryker disable next-line ArrayDeclaration: no recorded id holds a space (RECORDED_ID), so a list of one such text names none
  if (readOf(op, [])) return "it is a read already";
  if (readOf(op, [op.id])) return null;
  if (op.kind === "rest" && isCheckoutBasket(op.path)) {
    return "a basket under checkout stays a write: it is the nearest path to an order";
  }
  /** As recorded, a read by its method or type, but not a read in the description. */
  const asWrite = "it was recorded as a write, and a label does not change that";
  if (op.kind === "graphql") {
    const type = op.graphql?.type;
    if (!graphqlSendable(op.graphql))
      return "Vimma cannot send it as recorded, so it stays a write";
    if (type === "query") return asWrite;
    if (type === "mutation" || type === "subscription") {
      return `a GraphQL ${type} stays a write: its type says it changes something`;
    }
    return (
      "Vimma cannot tell whether it reads or writes (a hash, with no query to read), so it " +
      "stays a write"
    );
  }
  if (op.method === "GET" || op.method === "HEAD") return asWrite;
  return `a ${op.method} stays a write: its method says it changes something`;
}

/**
 * Whether `op` is a read without any label (behaviour 12 as the index reads it): what the
 * picker of a seen list shows for an operation nobody labelled.
 */
// Stryker disable next-line ArrayDeclaration: no recorded id holds a space (RECORDED_ID), so a list of one such text names none
export const recordedRead = (op: RecordedOperation) => readOf(op, []);

/** The path's template names, `{p1}` and the like, in order. */
// Stryker disable next-line StringLiteral: the pattern's one group always takes part in a match
const pathNames = (path: string) => [...path.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1] ?? "");

/**
 * A value of the site shown as one line of printable ASCII.
 */
const shown = (s: string, max: number) =>
  String(s)
    .replace(/[^\x20-\x7e]/g, "?")
    .slice(0, max);

/**
 * A field's shape as a type in a few words: its TypeText, `object`, `array`, or `array of <t>`
 * for a list of plain values.
 */
function typeText(shape: FieldShape): string {
  if (typeof shape === "string") return shape;
  if (Array.isArray(shape)) {
    const [item] = shape;
    if (item === undefined) return "array";
    if (typeof item === "string") return `array of ${item}`;
    return Array.isArray(item) ? "array of array" : "array";
  }
  return "object";
}

/**
 * Appends a shape's fields as indented lines, SCHEMA_LEVELS deep, as the converter's signature
 * shows a schema's properties: an object's under it, a list of objects' under the list.
 * @param note  what ends the line of each of these fields, not of the fields below them
 */
function renderFields(
  fields: Record<string, FieldShape>,
  level: number,
  lines: string[],
  note: (name: string) => string = () => "",
) {
  if (level > SCHEMA_LEVELS) return;
  for (const [name, shape] of Object.entries(fields)) {
    lines.push(`${"  ".repeat(level)}${name} ${typeText(shape)}${note(name)}`);
    const inner = Array.isArray(shape) ? shape[0] : shape;
    if (inner !== undefined && typeof inner === "object" && !Array.isArray(inner)) {
      renderFields(inner, level + 1, lines);
    }
  }
}

/**
 * What the signature says of a parameter, a JSON body's top-level field or a variable that a
 * kept default fills in when the agent leaves it out (behaviour 61): that Vimma sends a value,
 * never which one.
 */
const DEFAULT_NOTE = " (Vimma sends the recorded value when left out)";

/**
 * What the signature says of a paging name every recorded request sent (decision 74): why it is
 * required, never the value the page sent.
 */
const PAGING_NOTE = " (the site's pages sent it with every request)";

/**
 * What the signature says of a derived parameter (behaviour 63): that Vimma fetches it when the
 * agent leaves it out, and from where, never its value.
 */
const derivedNote = (d: DerivedParam) =>
  ` (Vimma fetches it from ${derivedParamText(d).slice(d.name.length + 2)} when left out)`;

/**
 * The signature's detail (behaviour 10 of agent-apis): parameters, the body or a GraphQL
 * operation's variables, and the reply with its status and fields, at most SIGNATURE_CHARS.
 * @param defaults  the names of the service's `[defaults]`
 */
function signatureOf(op: RecordedOperation, params: Param[], defaults: ReadonlySet<string>) {
  // Stryker disable next-line ArrayDeclaration: a string item has no `in` and matches no parameter
  const derived = op.kind === "rest" ? (op.derivedParams ?? []) : [];
  const fetched = (place: DerivedParam["in"], name: string) => {
    const d = derived.find((x) => x.in === place && x.name === name);
    return d ? derivedNote(d) : null;
  };
  // A derived parameter takes no default (behaviour 63), so its own note wins.
  const note = (name: string) => fetched("body", name) ?? (defaults.has(name) ? DEFAULT_NOTE : "");
  const lines: string[] = [];
  for (const [place, title] of [
    ["path", "Path parameters:"],
    ["query", "Query parameters:"],
  ] satisfies [DerivedParam["in"], string][]) {
    const list = params.filter((p) => p.in === place);
    if (list.length === 0) continue;
    lines.push(title);
    // A path parameter takes no default (behaviour 58 keeps no path segment's value).
    for (const p of list) {
      const filled =
        fetched(place, p.name) ??
        (place === "query" && defaults.has(p.name)
          ? DEFAULT_NOTE
          : place === "query" && p.required
            ? PAGING_NOTE
            : "");
      const required = p.required && fetched(place, p.name) === null;
      lines.push(`  ${p.name}${required ? "*" : ""} ${p.type}${filled}`);
    }
  }
  if (op.kind === "graphql" && op.graphql) {
    lines.push(`GraphQL ${op.graphql.type} ${op.graphql.name}`);
    const variables = Object.entries(op.graphql.variables);
    if (variables.length > 0) {
      lines.push("Variables (the body):");
      for (const [name, type] of variables) lines.push(`  ${name} ${type}${note(name)}`);
    }
  } else if (op.body?.type === "json") {
    const type = op.body.contentType ? "JSON sent as text/plain" : "application/json";
    // Decision 53: the fields below are each element's, which the agent sends as a list.
    lines.push(`Body (${type}${op.body.list ? ", an array of objects with these fields" : ""}):`);
    // A list body takes no default (decision 53), so its elements' fields are never marked.
    renderFields(op.body.fields, 1, lines, op.body.list ? undefined : note);
  } else if (op.body?.type === "form") {
    lines.push("Body (a form, each value a string, a number or a boolean):");
    // A form's field takes no default (behaviour 61), and may be derived (behaviour 63).
    renderFields(op.body.fields, 1, lines, (name) => fetched("body", name) ?? "");
  } else if (op.body) {
    lines.push(`Body: ${shown(op.body.contentType, MAX_CONTENT_TYPE)}, not supported`);
  }
  lines.push(`Reply (${op.status}, ${op.replyTop}):`);
  renderFields(op.reply, 1, lines);
  let text = lines.join("\n");
  // A reply with no field shown ends at its head line.
  // Stryker disable next-line LogicalOperator,StringLiteral,OptionalChaining: no type text the reader accepts ends with a colon, so only the Reply line, always pushed, ends the text with one
  if (text.endsWith(":") && lines.at(-1)?.startsWith("Reply")) text = text.slice(0, -1);
  return text.length <= SIGNATURE_CHARS ? text : `${text.slice(0, SIGNATURE_CHARS - 1)}…`;
}

/**
 * The index's body: a JSON body's top-level names, or a GraphQL operation's variables, as
 * optional fields; a body of another type as one Vimma does not send.
 */
function bodyOf(op: RecordedOperation): { body: Body | null; bodyFields: string[] } {
  const json = (
    names: string[],
    media: "json" | "form" = "json",
    contentType: string = "application/json",
    list: boolean = false,
  ): { body: Body; bodyFields: string[] } => ({
    body: {
      media,
      contentType,
      required: false,
      fields: names.map((name) => ({ name, required: false })),
      moreFields: 0,
      ...(list ? { list: true } : {}),
    },
    bodyFields: names,
  });
  if (op.kind === "graphql" && op.graphql) return json(Object.keys(op.graphql.variables));
  // Sent as the page's script sent it (behaviour 23): text/plain as fetch sends a string, and a
  // list of objects as a list, whose elements' names are `bodyFields` (decision 53).
  if (op.body?.type === "json") {
    const type = op.body.contentType ? PLAIN_JSON : "application/json";
    return json(Object.keys(op.body.fields), "json", type, op.body.list === true);
  }
  if (op.body?.type === "form") return json(Object.keys(op.body.fields), "form", FORM_TYPE);
  if (op.body) {
    return {
      body: {
        media: "other",
        contentType: shown(op.body.contentType, MAX_CONTENT_TYPE),
        required: true,
        fields: [],
        moreFields: 0,
      },
      bodyFields: [],
    };
  }
  return { body: null, bodyFields: [] };
}

/**
 * RecordedCall.shape: JSON of the operation's callShape, then those of the reads its derived
 * values come from, sorted, so that the same description gives the same text. A source the
 * description does not hold is named by its id, so that its later arrival changes the text.
 */
function shapeOf(op: RecordedOperation, byId: ReadonlyMap<string, RecordedOperation>) {
  const sources: Set<string> = new Set();
  for (const d of [
    // Stryker disable next-line ArrayDeclaration: a string item has no `from` and adds no source
    ...(Array.isArray(op.derived) ? op.derived : []),
    // Stryker disable next-line ArrayDeclaration: a string item has no `from` and adds no source
    ...(Array.isArray(op.derivedParams) ? op.derivedParams : []),
  ]) {
    const from: Record<string, unknown> = d?.from ?? {};
    if (typeof from.operation === "string") sources.add(from.operation);
  }
  const reads = [...sources].map((id) => {
    const source = byId.get(id);
    return source ? callShape(source) : `missing ${JSON.stringify(id)}`;
  });
  return JSON.stringify([callShape(op), ...reads.sort()]);
}

/**
 * One recorded operation as an index entry, with nothing shared with the description.
 * @param byId  the description's operations
 * @param defaults  the names of the service's `[defaults]`
 */
function entryOf(
  op: RecordedOperation,
  readOps: readonly string[],
  byId: ReadonlyMap<string, RecordedOperation>,
  defaults: ReadonlySet<string>,
): Operation {
  // A path parameter stays required in the entry, as buildRequest holds every path parameter:
  // a derived one left out is filled with its fetched value before the request is built
  // (recorded-request.ts), and its signature line says it may be left out (behaviour 63).
  const params: Param[] = [
    ...pathNames(op.path).map<Param>((name) => ({
      name,
      in: "path",
      required: true,
      type: "string",
    })),
    // A GraphQL operation's query, by GET, is Vimma's to build (recorded-request.ts). A paging
    // name every request sent is required (decision 74), so that the agent's first call sends it.
    ...(op.kind === "graphql" ? [] : op.query).map<Param>((name) => ({
      name,
      in: "query",
      // A default the user wrote for one fills it in, so it is optional then (behaviour 61).
      required: op.paging?.includes(name) === true && !defaults.has(name),
      type: "string",
    })),
  ];
  const { body, bodyFields } = bodyOf(op);
  const recorded: RecordedCall = {
    host: op.host,
    from: op.from,
    read: readOf(op, readOps),
    // A GraphQL operation is sent only as the operation its shape names (graphqlSendable).
    callable: op.callable === true && (op.kind !== "graphql" || graphqlSendable(op.graphql)),
    status: op.status,
    replyTop: op.replyTop,
    replyAlways: [...op.replyAlways],
    seen: op.seen,
    bodyFields,
    ...(op.kind === "graphql" && op.graphql
      ? { graphql: { ...op.graphql, variables: { ...op.graphql.variables } } }
      : {}),
    ...(typeof op.accept === "string" ? { accept: op.accept } : {}),
    ...(typeof op.contentType === "string" ? { contentType: op.contentType } : {}),
    headers: [...op.headers],
    derived: structuredClone(op.derived),
    ...(op.kind === "rest" && op.derivedParams?.length
      ? { derivedParams: structuredClone(op.derivedParams) }
      : {}),
    shape: shapeOf(op, byId),
  };
  return {
    id: op.id,
    declared: true,
    method: op.method,
    path: op.path,
    summary: "",
    tags: [op.id],
    params,
    body,
    signature: signatureOf(op, params, defaults),
    servers: [{ url: `https://${op.host}`, variables: {} }],
    recorded,
  };
}

/** The file's `read_ops` and the names of the service's `[defaults]`, for recordedIndex. */
type RecordedIndexOptions = { readOps?: readonly string[]; defaults?: readonly string[] };

/**
 * The operation index of agent-apis for a recorded description (behaviour 22).
 * @param options  `readOps`: the file's `read_ops`, the writes the user relabelled as reads (behaviour 20). It never
 *   relabels DELETE, PUT, PATCH, or a GraphQL mutation, subscription or operation of unknown
 *   type (gap G10). `defaults`: the names of the service's `[defaults]`, which the signatures
 *   mark without their values (behaviour 61), except those of a search's words (decision 51)
 */
export function recordedIndex(
  description: RecordedDescription,
  // Stryker disable next-line ArrayDeclaration: no recorded id or name holds a space (RECORDED_ID and the description's name patterns), so a list of one such text names none
  { readOps = [], defaults = [] }: RecordedIndexOptions = {},
): ApiIndex {
  // Decision 51: a call never fills in a search's words, so no signature says it does.
  const kept = new Set(defaults.filter((name) => !searchName(name)));
  const byId: Map<string, RecordedOperation> = new Map();
  for (const op of description.operations) if (!byId.has(op.id)) byId.set(op.id, op);
  return {
    version: INDEX_VERSION,
    openapi: "recorded",
    title: description.site,
    servers: [`https://${description.site}`],
    templates: [],
    schemes: [],
    operations: description.operations.map((op) => entryOf(op, readOps, byId, kept)),
    dropped: description.dropped,
    truncated: false,
  };
}

/**
 * Whether an operation of `description` takes the kept value `name` (recorded-apis behaviour
 * 59), so that `:api` can mark one that none does: a header by its name in any case, a default
 * by a query parameter, a top-level JSON body field or a GraphQL variable of that exact name.
 */
export function takesValue(description: RecordedDescription, name: string, header: boolean) {
  return description.operations.some((op) =>
    header
      ? op.headers.some((h) => h.toLowerCase() === name.toLowerCase())
      : op.query.includes(name) ||
        // A list body has no top-level field to hold a default (decision 53).
        (op.body?.type === "json" && !op.body.list && Object.hasOwn(op.body.fields, name)) ||
        (!!op.graphql && Object.hasOwn(op.graphql.variables, name)),
  );
}
