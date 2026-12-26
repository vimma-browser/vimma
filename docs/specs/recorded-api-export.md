# Spec: recorded-api-export

Status: implemented · Area: `packages/vimma-core/src/api/` (new `recorded-export.mjs`: a
recorded description in, an OpenAPI document and the operations left out of it, out;
`api-services.mjs` for `:api export <name>`); `src/browser/base/content/vimma/`
(`host/api-ops.mjs` for the verb and its notice; the file writer that
`agent/AgentExport.sys.mjs` used, moved to `services/SavedFile.sys.mjs` and shared);
`docs/guide.md`; `docs/security/23-recorded-apis.md` and
`11-out-of-scope-and-trust-boundaries.md` · Upstream patches: none · ADR: none new
([026](../adr/026-module-layering.md) applies)

Issue: [#1940](https://github.com/vimma-browser/vimma/issues/1940)

Builds on [recorded-apis](recorded-apis.md) (a recording, a seen operation, a shape, a recorded
service and its description, derived values), [agent-apis](agent-apis.md) (a published service,
its `spec` and `base`, the operation index) and [agent-export](agent-export.md) (the user's own
export to the download folder). Rule numbers such as RA5 are those of `docs/security/`. Engine
paths are relative to `engine/` and were read in Firefox 161.0.1 (`config/milestone.txt`).
Vimma paths are under `src/browser/base/content/vimma/` unless they start with `packages/`,
`tools/`, `tests/` or `docs/`; they were read at commit `1eb71b84`. Section numbers of OpenAPI
are those of the OpenAPI Specification 3.1.0 of 15 February 2021, read at
`https://spec.openapis.org/oas/v3.1.0.html`.

## Summary

`:api export <name>` writes what Vimma recorded of a site's own requests as an OpenAPI 3.1
document in the download folder. The user can then read the site's API in any OpenAPI tool,
use it from another program, keep it beside their own code, or add it back to Vimma as a
published service. The document holds shapes only, as the recording does: no value of any
request or reply is in it. Only the user starts an export, and Vimma sends the file nowhere.

## Problem

A recorded description is useful only inside Vimma. It is kept as
`apis/<name>.recorded.json` in a format of Vimma's own (recorded-apis decision 10), which no
other tool reads:

- **A developer whose own service has no description** can record it by using it, and then
  holds a file that no editor, client generator or documentation tool opens.
- **A user who wants the same requests from a script or another client** has to read Vimma's
  format and rewrite it by hand.
- **A site whose API also takes a token, or needs no sign-in,** could be a published service
  of agent-apis, with no session cookie involved, but there is no way from the recording to
  the description such a service needs.

recorded-apis names the export and gives it no behaviour (its decision 10 and Delivery 4):
no command, no place for the file, and no rule for the operations that OpenAPI cannot hold.

## Behaviour

Terms are those of recorded-apis. A recorded description holds **REST operations** and
**GraphQL operations** (`kind` in `packages/vimma-core/src/api/recorded-description.mjs`).
Everything here is behind `vimma.feature.api_record` for as long as that pref exists. (Since
changed: recorded-apis' last pull request removed the pref, so the export is in every build.)

### The command

1. `:api export <name>` writes one OpenAPI document of the recorded service `<name>`: of a kept
   service, read from `apis/<name>.recorded.json`, and of a seen list that `:api` shows as
   `recorded, not kept` (decision 11), or the one a try of it holds. `:api ` completes `export` and, after it, the names
   of the recorded services.
2. The command is refused, with the reason and with nothing written, when `<name>` is no
   service; when it is a published service; when a recording of that name still runs; when
   the description cannot be read, with the reason its reader gives; and when no operation of
   it can be exported:

   ```text
   github is not a recorded service: its description is the one its spec names
   shop is still recording: stop it first with :api record stop
   nothing to export from shop: all 4 operations are GraphQL
   ```

3. The file is written to Firefox's download folder, without a file dialog, as
   `<name>.openapi.json`, with mode 0600 (decisions 1 and 10). Vimma **must not** replace a file:
   a name in use gets ` (1)`, ` (2)` and so on, as agent-export behaviour 3 gives them. The
   file is listed in the downloads picker as a finished download of the user's, without the
   agent mark.
4. A notice gives the count, the file and what was left out, by reason:

   ```text
   exported shop: 14 operations to "shop.openapi.json" in ~/Downloads · 2 left out (GraphQL)
   ```

5. Only the user starts an export (decision 15). It asks nothing, because the user typed
   it. No agent tool, agent command or page starts one or learns that one was made: it is no
   row of `:mcp log`, and no model is told.
6. Vimma sends the document nowhere. No command of Vimma reads an OpenAPI document as a
   recorded service (decision 16). The document comes back into Vimma only as a published
   service of agent-apis, in a service file the user writes:

   ```toml
   # ~/.config/vimma/apis/shop-api.toml
   spec = "~/Downloads/shop.openapi.json"
   base = "https://shop.example"
   ```

   Its requests then carry no cookie (agent-apis decision 5), so this serves a site whose API
   takes a token or needs no sign-in. With the user's session on the site, the recorded
   service itself is the way.

### The document

7. The document is OpenAPI 3.1.0 as JSON. Its text is deterministic: the same description
   gives the same text, with paths, methods and names in a fixed order and no time of the
   export in it.
8. Its head:
   - `info.title` is the site and the word recorded (`shop.example (recorded)`);
   - `info.version` is the day of the recording (`2026-12-03`);
   - `info.description` says in fixed words that Vimma recorded the document from requests
     the site's own pages made, that the site does not publish it and may change these
     requests without notice, that the site may not allow automated use, and that the
     requests were made with the site's session cookie, which the document does not describe
     (Since changed: `when it set one`, since a site recorded without a cookie is called
     without one; recorded-apis decision 57);
   - `servers` holds one address, `https://` and the host that most exported operations are
     on, the first by name among equals.
9. Every REST operation of the description is exported, in `only` or not (decision 2). It
   becomes the method of its path template under `paths`, with:
   - `operationId`: its recorded id, unchanged;
   - a path parameter for each `{p1}`, `{p2}`: required, a string;
   - a query parameter for each recorded query name: not required, a string;
   - a header parameter for each header name the page's script set: not required, a string
     (behaviours 11 and 12 give the exceptions);
   - `requestBody` for a recorded body: `application/json` with the schema of its fields, or,
     for a body that was not JSON, its media type with no schema. (Since changed: a JSON list
     body, recorded-apis decision 53, is an array whose items have that schema, because the
     site's page sends a list.) A form body is
     `application/x-www-form-urlencoded` with the schema of its names, each a string, since
     the description holds them as it holds a JSON body's fields. A media type is written
     without its parameters, as the recorder keeps it, because a parameter such as a
     multipart `boundary` is a value of one request; one that is not a bare media type is
     `application/octet-stream`;
   - one entry of `responses`, under the status last seen, with the fixed description
     `The reply the site gave when last seen.` (OpenAPI requires one, §4.8.17.1) and, for a
     JSON reply, the schema of its fields. The names every seen reply held (`replyAlways`)
     are the schema's `required`.
10. A shape becomes a schema by a fixed mapping, to the three levels a shape has:

    | Recorded shape                              | Schema                                        |
    | ------------------------------------------- | --------------------------------------------- |
    | `"string"`, `"number"`, `"boolean"`         | `{ "type": "string" }` and so on              |
    | `"null"`                                    | `{ "type": "null" }`                          |
    | several types, `"string\|null"`             | `{ "type": ["string", "null"] }`              |
    | a map of names                              | `{ "type": "object", "properties": { … } }`   |
    | a list of one shape                         | `{ "type": "array", "items": <its schema> }`  |
    | `"object"` or `"array"` with nothing inside | `{ "type": "object" }`, `{ "type": "array" }` |

    A schema holds no `enum`, `example`, `default`, `format`, `minimum` or other keyword that
    states a value, and `number` is never narrowed to `integer`. Apart from a reply's
    top-level `required`, nothing is marked required.

11. A header the description names as a derived value (recorded-apis behaviour 27) is a
    required header parameter whose description names the source in fixed words, and which
    carries the source as `x-vimma-derived` (decision 13):

    ```json
    {
      "name": "X-CSRF-Token",
      "in": "header",
      "required": true,
      "schema": { "type": "string" },
      "description": "The value of the field csrfToken in the reply of get-session.",
      "x-vimma-derived": { "operation": "get-session", "field": "csrfToken" }
    }
    ```

    A value that comes from a cookie reads `The value of the cookie XSRF-TOKEN.` and carries
    `{ "cookie": "XSRF-TOKEN" }`. (Since changed: a cookie without a name reads
    `The value of the cookie without a name.` and carries `{ "cookie": "" }`; recorded-apis
    decision 76.) The source operation may be one the document leaves out (a
    GraphQL read, behaviour 14); its id still names it. A description names one source for a
    header: its reader refuses a header derived twice, in any case, since the source a call
    and an export take would otherwise follow the order of the list. A derived
    `Authorization` requires the security scheme of behaviour 12, also when the page's
    script-set names do not list it.

12. A header named `Accept`, `Content-Type` or `Authorization` is never written as a
    parameter. An operation for which the page's script set `Authorization` requires the
    security scheme `authorization` (`type: apiKey`, `in: header`, `name: Authorization`),
    which the document declares once. The document declares no other security scheme and
    none for the session cookie.
13. An operation on another host than `servers` names carries its own `servers` with its host
    (decision 14).
14. These operations are left out, counted in the notice by reason, and listed with their ids
    in the document's top-level `x-vimma-left-out`, so that a reader of the file sees that it
    is not the whole recording:
    - a GraphQL operation (`graphql`; decision 12);
    - an operation whose method is not one of OpenAPI's eight (`method`);
    - an operation whose method and path template another exported operation has on another
      host: the first by id is exported (`same path on another host`); on the same host, which
      only a description edited by hand holds, the reason is `same path`.

    The list is written also when it is empty, so that a reader sees that nothing was left
    out.

    ```json
    "x-vimma-left-out": [{ "id": "query-SearchProducts", "reason": "graphql" }]
    ```

15. Nothing else of the service is in the document: not its name, `purpose`, `only`, `write`,
    `read_ops`, `write_allowance` or `shared_sign_in`, not the number of times an operation
    was seen, not the numbers of requests that were not recorded or of operations dropped,
    and not the host of the page an operation was recorded from. A value that a recording
    kept (recorded-apis behaviours 57 to 59) is not in it either: the values are in the
    service's file, in `[headers]` and `[defaults]`, which the converter does not read, and a
    parameter that takes one is an ordinary parameter of the document. Of what the
    description gains with them, an operation's kept `Accept` and the kept `Content-Type`
    of its JSON body, the count of telemetry writes, and the counts and host names of what a
    recording did not cover (recorded-apis behaviours 56, 66 and 69) are not written.

## Research

### Vimma today

- **The description.** `packages/vimma-core/src/api/recorded-description.mjs` defines it
  (`RecordedDescription`, `RecordedOperation`): at most 500 operations and 2 MB of text; for
  each operation its id, kind, method, host, path template, query names, script-set header
  names, body shape or media type, reply status, top-level kind and shape, `replyAlways`, and
  its derived values as a header name with a source (a cookie's name, or an operation's id
  and a field path of at most three names). A type is one JSON type or several joined by `|`;
  shapes go three levels deep. `readDescription` never throws and refuses a file that does
  not hold to the format. The seen list of a recording is the same object.
- **What a shape can still hold.** The recorder keeps a name only when it does not read as
  data (`looksLikeData` in `recorded-shape.mjs`), and `docs/security/23-recorded-apis.md`
  states what passes that rule: a short letter-only path segment seen with one value (a user
  name in a path), a short letter-only name that is data (a map keyed by user names), and a
  bare enum value in a kept GraphQL document.
- **The methods.** The recorder observes `GET`, `HEAD`, `POST`, `PUT`, `PATCH` and `DELETE`
  only (`METHODS` in `recorded-shape.mjs`); a description edited by hand may name any method
  of upper-case letters but `CONNECT`, `TRACE` and `TRACK`.
- **The headers.** The names kept are those a page's script set, without the ones the browser
  sets (`BROWSER_HEADERS` in `recorded-shape.mjs`, `Content-Type` and `Accept` among them).
  `Authorization` is not among those, so a description can name it.
- **Vimma's own converter reads such a document.** `buildIndex` in
  `packages/vimma-core/src/api/openapi-index.mjs` accepts `openapi` 3.0 and 3.1, reads a
  `type` that is a list (`typeOf`), and keeps an operation id of 1 to 100 characters of
  letters, digits and `_ . / : -`, which is the rule of a recorded id (`RECORDED_ID`). It
  gives the agent no header parameter; a required one without a fixed value makes the
  operation a tool error (`requiredHeaders`, agent-apis behaviour 52), and an operation whose
  own `servers` name no address under `base` is left out and counted (`outsideText` in
  `api-services.mjs`, agent-apis behaviour 54).
- **A published service's requests carry no cookie** (agent-apis decision 5), and `spec` may
  be a file path (agent-apis behaviour 3). `:api add` takes an `https` address only
  (`parseApiCommand` in `api-services.mjs`), which has no `export` verb today.
- **The user's export.** `agent/AgentExport.sys.mjs` writes a conversation to the download
  folder: `writeNew` reserves a free name with `nsIFile.create` and mode 0600, so no file is
  replaced, and the file is added to the downloads list as a finished download.

### OpenAPI 3.1.0

- A path item has the fields `get`, `put`, `post`, `delete`, `options`, `head`, `patch` and
  `trace` (§4.8.9.1), and an operation may carry its own `servers`, which replace the
  document's (§4.8.10.1).
- Paths with the same hierarchy and different parameter names are the same path (§4.8.8.1),
  so `paths` holds one operation for a method and a path template, whatever its host.
- `operationId` must be unique among the operations (§4.8.10.1). `info.title` and
  `info.version` are required (§4.8.2.1).
- A header parameter named `Accept`, `Content-Type` or `Authorization` is ignored
  (§4.8.12.2). A security scheme of type `apiKey` names a header, a query parameter or a
  cookie, and its `name` is required (§4.8.27.1).
- A schema is a superset of JSON Schema Draft 2020-12 (§4.8.24), in which `type` is one type
  or a list of them (JSON Schema Validation, §6.1.1; that document was not read again for
  this spec, and Vimma's converter reads both forms). In OpenAPI 3.0.3 (20 February 2020,
  read at `https://spec.openapis.org/oas/v3.0.3.html`) `type` must be one string, and
  `nullable` adds `null` to it (§4.7.24).
- A link's `parameters` can name a value of another operation's reply
  (`$response.body#/uuid`, §4.8.20). A field that starts with `x-` is an extension, whose
  value may be anything JSON holds (§4.9); that the document's root and a parameter may
  carry one was not read from their own sections.
- Which OpenAPI tools honour an operation's own `servers`, and which read links, was not
  checked.

### Firefox 161.0.1

- `Downloads.getPreferredDownloadsDirectory()` gives the folder Firefox saves to
  (`toolkit/components/downloads/Downloads.sys.mjs:271`).

## Design

The converter is one pure function in vimma-core,
`exportOpenApi(description) => { document, leftOut }`, and a function that writes the
document's text. The host reads the description (the kept file through `readDescription`, or
the seen list in memory), calls the converter and writes the file with the writer the user's
conversation export uses.

1. **The export is a command of the user, written to the download folder.** The command
   writes `<name>.openapi.json` beside the user's other downloads, with a notice and a row
   in the downloads picker, because that is where `:agent export` puts the user's own
   file and where a keyboard-only user finds one (agent-export decisions 1 and 2). The file
   is never replaced and has mode 0600, because the description it is made from is 0600 and
   names the requests of a site the user is signed in to. Rejected: a file dialog, because it
   is a native window in front of a keyboard-only one. The writer of the conversation export
   moves from `agent/AgentExport.sys.mjs` to `services/SavedFile.sys.mjs`, which both use,
   because `host/` may not import `agent/` ([ADR-026](../adr/026-module-layering.md)) and one
   writer keeps both from ever replacing a file in the same way.
2. **Every REST operation of the description is exported, not only those of `only`.**
   This is because `only` says which operations an agent may call in Vimma, which says
   nothing of another tool, and with every operation in it the document is made from the
   recording alone: nothing an agent proposed selects or shapes it. The user narrows the
   file in an editor. Rejected: an argument that lists ids, because an OpenAPI editor does
   that better than a command line.
3. **OpenAPI 3.1 as JSON.** A recorded type such as `string|null` is a `type` list in 3.1,
   while 3.0 has one `type` and `nullable` and cannot write other pairs (Research), and
   Vimma's converter reads 3.1. The text is written as the description's is (`descriptionText`
   in `recorded-description.mjs`: sorted names, a fixed order of keys), so that the same
   recording exports to the same bytes and two exports can be compared. Rejected: YAML,
   because Vimma has no YAML writer and every OpenAPI tool reads JSON.
4. **Shapes become schemas by a fixed mapping, and nothing is inferred.** The mapping of
   behaviour 10 writes what the description holds and no more, because the description holds
   no value from which a format, an enum or an example could be read, and a guess (`integer`
   for a field named `quantity`) would be the exporter's claim and not the site's. Only a
   reply's top-level names that every seen reply held are `required`, since that is the one
   fact about presence the description keeps.
5. **The document says what it is.** `info.description` states that the document was
   recorded and is not the site's, that it may be out of date and that the site may not
   allow automated use, because the file travels without Vimma's notice of recorded-apis
   behaviour 2 and its reader may not be the person who recorded it. `info.version` is the
   day of the recording, since the age of a description of an internal API is the first
   thing its reader needs.
6. **The session is not described.** The document declares no security scheme for the
   site's session cookie, because Vimma keeps neither the cookie nor its name (RA5), so a
   scheme would have to invent one. A script-set `Authorization` header is the one
   credential the description names, and OpenAPI ignores it as a parameter, so it is written
   as a security scheme without a value.
7. **Operations that do not fit are left out and named, in the notice and in the file.**
   Each is listed in `x-vimma-left-out` with its reason, so that neither the user nor a
   later reader of the file takes a partial document for the whole recording. Rejected:
   leaving them out silently; refusing the export when any operation does not fit, because
   most recordings of a GraphQL site also hold REST operations worth having.
8. **What is the user's setting stays out.** The service's name, `purpose`, `only`,
   `read_ops`, the switches and the counts of behaviour 15 say how one user uses the site
   and Vimma, not what the site's API is, so the converter does not take them as input: its
   only argument is the description. The values a recording kept stay out for a second
   reason: they are the one part of a recorded service that is a value of the traffic, kept
   under a filter that can miss, so a file meant to be passed on must not hold them
   (recorded-apis decision 40). A kept media type stays out because behaviour 12 writes no
   `Accept` or `Content-Type` parameter and a request body is exported as `application/json`,
   and the counts and host names because they describe one recording, not the site's API.
9. **No new pref and no new store.** The export is behind `vimma.feature.api_record` while
   that pref exists, because it reads only what that feature writes, and it keeps nothing of
   its own: the file is the user's once written. (Since changed: the pref is gone with
   recorded-apis' last pull request, and the export got no pref of its own.)
10. **The file is `<name>.openapi.json` in Firefox's download folder.** It is written there
    with mode 0600 and never replaces a file (behaviour 3, decision 1), because the main uses
    of the document are outside Vimma, and the download folder is where the user's own exports
    already go and are listed. Rejected: `apis/`, beside the description, where a service file
    could name it as `spec = "shop.openapi.json"`, because that puts a file the user means to
    use elsewhere into the config folder, which holds the user's settings and may be kept in a
    dotfiles repository. Not built: a path typed after the name, because it can be added
    later without changing where a plain export goes.
11. **A seen list that was not kept exports too.** A seen list that `:api` shows as
    `recorded, not kept` exports once its recording has stopped (behaviours 1 and 2), because
    the list holds the same shapes as a kept file, so withholding it stops no threat.
    Rejected: only a kept service exports, because a developer who only wants the document
    would then have to mark operations in the picker and type a purpose first.
12. **GraphQL operations are left out and listed.** A GraphQL operation is not in the
    document; the notice counts it and `x-vimma-left-out` names it (behaviour 14), because
    OpenAPI names an operation by its method and path, and every GraphQL operation of a site
    shares one. Rejected: one operation for the endpoint, whose body is `operationName`,
    `variables`, `query` and `extensions`, with the recorded names, variables, hashes and kept
    documents in an `x-vimma-graphql` list, because that is the bent document recorded-apis
    decision 10 rejects: another tool would show one operation and could not call it without
    reading Vimma's extension. Not built: a second file in a format of Vimma's own, because
    it can be added later without changing the document: a persisted-query hash and a kept
    document are the site's program text and not the user's data.
13. **An operation that needs a derived value is exported, and its header is a required
    parameter that names its source.** The header of an anti-forgery token from another
    reply, or of a cookie echoed as a header, is written as behaviour 11 gives it, with the
    source in its description and in `x-vimma-derived`, so that the document says truthfully
    what the request needs. Rejected: leaving these operations out, because on a site with an
    anti-forgery token they are most of the writes, and the export would hold little more
    than reads. Rejected: an OpenAPI link on the source operation's reply as well, because it
    states the same fact a second time in a part of OpenAPI whose support in tools was not
    checked (Research). As a published service in Vimma such an operation is a tool error
    that names the header (agent-apis behaviour 52), which is right: only the recorded
    service fetches the value.
14. **One document for every host, with an operation's own `servers` for the others.**
    `servers` names the host with most exported operations, and an operation on another host
    carries its own `servers` (behaviours 8 and 13), because one command then gives one file
    that holds nearly everything, and an operation's own `servers` is plain OpenAPI
    (§4.8.10.1). An operation whose method and path template are taken on another host is
    left out and listed (behaviour 14), since `paths` holds one operation for a method and a
    path template (§4.8.8.1). Rejected: one document for each host, and one document of one
    host named as a second argument, because either turns one recording into several
    commands or files. Vimma's own converter leaves out the operations that are not on `base`
    and says how many, so the round trip of behaviour 6 takes one service file for each host.
15. **Only the user starts an export, and nothing is asked.** The command is the only way to
    make one (behaviour 5); it asks nothing, because a question on the user's own command
    would stop nothing: the user typed it. Rejected: an agent tool that asks every time, as
    `vimma_save` does, because an agent already gets the shapes it may use from
    `vimma_api_find`, the file is for use outside the agent workspace, and a tool would be
    one more request for the user to answer for no task that needs it.
16. **An exported document never comes back as a recorded service.** A document becomes a
    published service only, whose requests carry no cookie (behaviour 6), so that a recorded
    service's description stays what Vimma itself recorded or the user wrote into its file by
    hand (recorded-apis decision 4). Rejected: a command that makes a recorded service from
    an OpenAPI document, so that recordings can be passed between users, because it gives the
    user's session on a site to a description that Vimma did not write, which a question
    cannot show to be honest (agent-apis decision 32, recorded-apis decision 4), and it would
    make Vimma a way to pass around descriptions of sites' internal APIs for use with a
    sign-in (recorded-apis decision 15). The export itself stays within that decision, which
    says that Vimma ships no recorded description and distributes none, and that an export
    is a local file of the user's.

## Security and privacy

**What is new.** The shapes of a site's own requests are written to the download folder, in
a format other tools read, and the file may then be passed on.

- **No value goes in, because none is held.** The converter's only input is the description,
  which holds names, JSON types, methods, hosts and path templates (RA5). Cookies, tokens,
  query values, bodies and replies were never written, and the raw traffic was discarded when
  the recording stopped (RA6). A derived value appears as the name of its header and of its
  source, never as a value (RA12).
- **Order and payment requests are not in it,** because they left no shape (RA7).
- **What a shape can still hold travels with the file.** The limits of RA5 (a user name kept
  as a literal path segment, a map keyed by short letter-only data) are accepted for a file
  that stays in the user's own folder; an export may be shared. The export adds no check of
  its own, because no rule tells such a name from one the site's program chose.
  `docs/guide.md` says to read the file before passing it on, and the paths and field names
  are plain text in it.
- **Only the user exports.** The command line is the user's; agent keys do not reach it, and
  the control protocol and the MCP tools get no command or argument for an export. Full
  control (`:control on`) can type the command as it can any key.
- **The export gives an agent nothing it lacked.** An agent that may call the service
  already gets the shapes through `vimma_api_find`, and a program that runs as the user can
  already read `apis/`.
- **A document is not a way to hand a session to someone else's description.** The round
  trip makes a published service, whose requests carry no cookie; Vimma has no command that
  turns an OpenAPI document into a recorded service (decision 16), so a recorded
  service's description is still only what Vimma itself recorded, or what the user wrote
  into its file by hand (recorded-apis decision 4).
- **Vimma distributes nothing.** It uploads no export and ships no description. Passing the
  file on is the user's act, and the document says what it is (decision 5).

`docs/security/23-recorded-apis.md` gains a rule for the export (only the user starts one;
the document holds nothing but the description's shapes) and the limit above.

## Tests

Written first and seen to fail.

### Vitest (`packages/vimma-core`)

- `recorded-export.test.ts`:
  - `a REST operation becomes a method of its path with its id`;
  - `path, query and script-set header names become parameters`;
  - `shapes become schemas: one type, several types, a map, a list, a plain object and array`;
  - `the names every reply held are required, and nothing else is`;
  - `a body that is not JSON keeps its media type and has no schema`;
  - `a derived value is a required header parameter that names its source`;
  - `Authorization is a security scheme, and Accept and Content-Type are no parameter`;
  - `an operation on another host carries its own server`;
  - `the same method and path on two hosts: the first by id is exported, the other listed`;
  - `a GraphQL operation and an unknown method are left out and listed with a reason`;
  - `the same description gives the same text, whatever the order of its operations`;
  - `every string of the document is a fixed word or a string of the description` (a
    property test over generated descriptions);
  - `no schema holds a keyword that states a value`;
  - `the document indexes: buildIndex gives the same ids, methods and paths`;
  - `the document is OpenAPI 3.1, and each schema in it is JSON Schema 2020-12` (a property
    test against the OpenAPI Initiative's schema of 3.1 documents, kept as a fixture);
  - `any description readDescription accepts exports without throwing` (a fuzz test).
- `api-services.test.ts`: `:api export <name>` parses; `:api export` without a name, and with
  more than a name, is refused.
- `control-api.test.ts`: `no command of any role or version names an export`.

### Rust (`tools/vimma-ctl`)

- `tool_list.rs`: `no_tool_takes_an_argument_that_asks_for_an_export`.

### Mochitests (`tests/browser/`)

- `browser_vimma_api_record_export.js`: the file in the download folder with mode 0600 and
  the notice's text; a second export does not replace the first; the file is in the downloads
  list without the agent mark; a `recorded, not kept` list exports; each refusal of behaviour
  2 writes nothing; the export is no row of `:mcp log`; the exported file, named as `spec` in
  a service file, is listed by `:api` as a published service with the exported operations.

### End to end

- None of its own: the command has no surface beyond a notice, which the mochitest reads.

## Docs and changelog

- `docs/guide.md`: in "Recording a site's API", a paragraph on `:api export <name>`: what the
  file is for, where it goes, what is left out, that it holds shapes and no values, to read
  it before passing it on (the limit above), and the service file that adds it back as a
  published service; a row in the table of `:api` commands.
- [recorded-apis](recorded-apis.md): decision 15 says that Vimma ships no recorded description
  and distributes none, and that an export is a local file of the user's. Its decision 10
  names the export as one of a recorded description, kept or not.
- `docs/security/23-recorded-apis.md`: the rule and the limit that Security and privacy names.
- `docs/security/11-out-of-scope-and-trust-boundaries.md`: its sentence that Vimma "has no way
  to share" a recorded description is true until the command exists, and the pull request of
  Delivery 2 rewords it as recorded-apis decision 15 reads.
- `CHANGELOG.md`: written by release-please from the commits; nothing user-visible before
  `vimma.feature.api_record` is removed.

## Delivery

Two pull requests behind `vimma.feature.api_record`, each mergeable and tested on its own.
The second touches what `docs/security/` covers and gets a separate review.

1. **The converter.** `api/recorded-export.mjs` with its tests and fuzz test. Pure; nothing
   calls it yet.
2. **The command.** `:api export <name>` in `api-services.mjs` and `host/api-ops.mjs`, the
   shared file writer, the notice, the mochitest, the control and tool-list tests, the guide,
   `docs/security/23-recorded-apis.md` and the sentence of
   `docs/security/11-out-of-scope-and-trust-boundaries.md`.

## Open questions

None.
