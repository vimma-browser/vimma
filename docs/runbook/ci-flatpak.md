### Flatpak (`flatpak.yml`, spec flatpak)

`tools/package/flatpak.ts` writes the Flatpak manifest `dev.vimma.browser.json` and the four
files it names (launcher, desktop file, metainfo, icon); the manifest repackages a release
tarball on `org.freedesktop.Platform` 25.08. `tools/package/flatpak-smoke.sh` builds it with
flatpak-builder in a privileged Fedora container, installs it, and checks the version line,
the `vimma-package=flatpak` marker, the desktop file and the metainfo. Nothing is published,
and a Flathub listing is not planned (issue #465, closed as not planned): the build keeps the
packaging tested.

- **Pull requests** that change `tools/package/`, the branding, `surfer.json` or the workflow
  run the `stub` job: a stub tarball, a few minutes, most of them downloading the runtime and
  SDK (about 870 MB).
- **A published release** runs the `release` job, which builds from the release's download URL
  pinned to the SHA-256 in its `SHA256SUMS` (signature checked with signing on), and also starts
  Vimma headless and takes a screenshot. It is not a release check: a failure leaves the
  release as it is, and only the run is red. Re-run with
  `gh workflow run flatpak.yml -f tag=vX.Y.Z`, which uses `main`'s workflow; the run a publish
  starts uses the tag's copy.
- **Locally:** `tools/package/flatpak-smoke.sh --stub`, or
  `tools/package/flatpak-smoke.sh --release vX.Y.Z <sha256> "<version line>"` with the
  tarball's line from the release's `SHA256SUMS`. Needs docker.
- **Pins:** the Fedora image digest and the runtime and SDK commits are at the top of
  `flatpak-smoke.sh`. Flathub prunes old commits in time; when `flatpak update --commit` cannot
  find one, take the current ones from
  `flatpak remote-info flathub runtime/org.freedesktop.Platform/x86_64/25.08` (and `…Sdk…`) and
  update the script in a pull request. A new runtime branch (26.08) changes `RUNTIME_VERSION` in
  `flatpak.ts` and `RUNTIME` in the script together; a test keeps them equal.

**Flathub** (issue #465, closed as not planned): Vimma is not submitted there. Should that
change, Flathub's [Generative AI policy](https://docs.flathub.org/docs/for-app-authors/requirements#generative-ai-policy)
bars a manifest with AI-generated or AI-assisted content and bars AI tools from opening or
writing the submission, so a person writes the submitted manifest by hand; the one
`tools/package/flatpak.ts` generates (`--out <dir> --version X.Y.Z --date YYYY-MM-DD --sha256 <hex>`)
can serve as research. The earlier submission steps are in this file's history.
