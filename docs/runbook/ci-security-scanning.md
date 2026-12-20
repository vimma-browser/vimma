### Security scanning (`semgrep.yml`, `codeql.yml`)

**Semgrep CE** runs on every PR, on pushes to `main` whose tree no pull request run scanned ("Once per tree" above) and on Mondays. It scans the repo with the public
registry rulesets `p/javascript`, `p/typescript`, `p/rust`, `p/secrets` and `p/github-actions`,
from the `semgrep/semgrep` image pinned by digest (bump the digest and the version comment
together). It does not log in to semgrep.dev and uploads nothing: `--metrics=off`, no token.
Skipped paths are in `.semgrepignore`: the engine checkout, build output, vendored code, the
generated copy of vimma-core and the erased copies of the browser modules written as `.mts`. A
walk of the tree skips `.mts` files, so a second step names every tracked `.mts` file outside
the vendored folders on the command line with `--scan-unknown-extensions` and the JavaScript and TypeScript
rulesets, fails unless the report lists every one of them as scanned (a later image may treat
named files differently), and merges its results into the same SARIF and JSON; the secrets rules already read
every file in the first pass (`tools/test/semgrep-workflow.test.ts`). The job fails only on ERROR findings; WARNING and INFO findings are
listed in the step summary. Fix a finding, or suppress it on its line with
`// nosemgrep: <rule-id> -- <reason>`. A suppression without a reason is not allowed.

Reading the results: the run's **Summary** lists every finding as `SEVERITY path:line rule`. For
the details, download the `semgrep-sarif` artifact (kept for 30 days) with
`gh run download <run-id> -n semgrep-sarif`. Then open `semgrep.sarif` in VS Code's SARIF Viewer,
or list it with
`jq -r '.runs[].results[] | "\(.level) \(.locations[0].physicalLocation.artifactLocation.uri):\(.locations[0].physicalLocation.region.startLine) \(.ruleId)"' semgrep.sarif`.
Locally:
`docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/src" -w /src <image> semgrep scan --metrics=off --config=p/javascript ... --json-output=semgrep.json`,
using the image and flags from `semgrep.yml`.

Licences: the engine is LGPL-2.1. It runs as a separate tool and is not linked into or shipped
with Vimma. The registry rules are under the Semgrep Rules License v1.0, which allows use for
internal purposes but not redistributing the rules or offering them as a service. We only run
them in our own CI.

**CodeQL** (`javascript-typescript` and `rust`, `build-mode: none`, `security-extended`, config in
`.github/codeql/codeql-config.yml`) is gated with `if: github.event.repository.private == false`,
so on a private repository (a private fork) the run shows it as skipped. This is for two
reasons. Code scanning on a private repo needs a paid GitHub Code Security licence. The CodeQL
CLI licence also allows CI analysis only of an open source codebase, and it names a private repo
as not one. This repository is public, so the job runs; its alerts appear under Security → Code
scanning. The config skips the engine and the vendored folders, these by path; the extractor reads
`.mts` files with the TypeScript ones, so the browser modules written as `.mts` need no second
pass as Semgrep's do (`tools/test/codeql-config.test.ts`).
