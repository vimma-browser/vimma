/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:vimma-whatsnew's page script (spec: docs/specs/whats-new.md, behaviours 4, 5 and 9). It
// runs with the system principal (AboutWhatsNew.sys.mjs), so the notes are untrusted text to it,
// although they come from the build: every line goes in through textContent, split by core's
// lineParts, and the page builds each link itself from a version or an issue number, to the
// project on GitHub only (decision 7). No element is made from a note's text.

import type { BundledRelease, LinePart } from "../core/whats-new.mjs";

const { WhatsNew } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/WhatsNew.sys.mjs",
);
const { CHANGELOG_URL, issueUrl, lineParts, releaseUrl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/whats-new.mjs",
);
const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
);

ThemeHost.attachDocument(document);

function el(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/** A note's line: its parts as text nodes, bold, code and issue links (core's lineParts). */
function line(text: string): HTMLElement {
  const li = el("li");
  for (const part of lineParts(text) as LinePart[]) {
    if (part.kind === "bold") li.append(el("strong", {}, part.text));
    else if (part.kind === "code") li.append(el("code", {}, part.text));
    else if (part.kind === "issue") li.append(el("a", { href: issueUrl(part.number) }, part.text));
    else li.append(part.text);
  }
  return li;
}

const list = (lines: readonly string[]) => el("ul", {}, ...lines.map(line));

/** The hand-written lines first, then release-please's lists (decision 12). */
function release(r: BundledRelease): HTMLElement {
  const url = releaseUrl(r.version);
  const meta = [r.date, r.firefox ? `Firefox ${r.firefox}` : ""].filter(Boolean).join(" · ");
  const heading = el(
    "h3",
    {},
    url ? el("a", { href: url }, r.version) : r.version,
    el("span", { class: "release-meta" }, meta ? ` · ${meta}` : ""),
  );
  if (r.security) heading.append(el("span", { class: "security" }, " · security fixes"));
  const body: Node[] = [heading];
  if (r.highlights.length) body.push(list(r.highlights));
  for (const [name, lines] of [
    ["Added", r.added],
    ["Changed", r.changed],
    ["Fixed", r.fixed],
  ] as const) {
    if (lines.length) body.push(el("p", { class: "muted" }, name), list(lines));
  }
  if (body.length === 1) body.push(el("p", { class: "muted" }, "No changes listed."));
  return el("section", { class: "release" }, ...body);
}

const group = (title: string, ...body: Node[]) =>
  el("section", { class: "group" }, el("h2", {}, title), ...body);

/** Behaviour 9: how many releases after the seen version the build does not carry. */
function notShownText(n: number | null): string {
  if (n === null) return "Earlier releases since the version you last ran are not shown here.";
  return n === 1
    ? "1 earlier release since the version you last ran is not shown here."
    : `${n} earlier releases since the version you last ran are not shown here.`;
}

async function render(): Promise<void> {
  const win = (window.browsingContext as CanonicalBrowsingContext).topChromeWindow;
  const data = await WhatsNew.page({
    privateWindow: !!win && PrivateBrowsingUtils.isWindowPrivate(win),
  });
  const running = document.getElementById("running");
  if (running) running.textContent = `Vimma ${data.running}`;
  const main = document.querySelector("main") as HTMLElement;
  const notes = data.notes;
  if (!notes) {
    main.append(el("p", { class: "error" }, "This build carries no release notes."));
    return;
  }
  // A source build lists what is not released yet (behaviour 8).
  if (notes.unreleased.length) main.append(group("Not released yet", list(notes.unreleased)));
  if (notes.unseen.length) {
    const more: Node[] = [];
    if (notes.notShown !== 0) {
      more.push(
        el(
          "p",
          { class: "muted" },
          `${notShownText(notes.notShown)} `,
          el("a", { href: CHANGELOG_URL }, "The full changelog"),
          " has them.",
        ),
      );
    }
    const title = notes.since ? `Since ${notes.since}` : "This version";
    main.append(group(title, ...notes.unseen.map(release), ...more));
  }
  if (notes.earlier.length) {
    const title = notes.unseen.length ? "Earlier releases" : "Releases";
    main.append(group(title, ...notes.earlier.map(release)));
  }
}

render()
  .catch((e) => console.error("vimma: about:vimma-whatsnew failed", e))
  .finally(() => {
    document.documentElement.dataset.ready = "true";
  });
