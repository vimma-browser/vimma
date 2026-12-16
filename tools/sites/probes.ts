// Probes the site suite evaluates in the browser over RDP (docs/specs/site-compat.md, decision
// 2). Each is a self-contained function: `probe(fn, arg)` sends its source, so it may use
// nothing from this module's scope. `content*` ones run in the tab's page (as the DevTools
// console does: the page cannot see the evaluation), `chrome*` ones in the parent process's
// browser window. They read, except: the keydown recorder on the page's window, focusing the
// search field and the click on it, the consent click, leaving fullscreen, and the clipboard
// sentinel. Each returns
// JSON text, so only a string crosses the protocol.

/** The source to evaluate: `fn(arg)`, its result as JSON. */
export function probe(fn: Function, arg: unknown = null) {
  return `(() => JSON.stringify((${fn.toString()})(${jsonLiteral(arg)})))()`;
}

const LITERAL_ESCAPES: Record<string, string> = {
  "<": "\\u003C",
  ">": "\\u003E",
  "/": "\\u002F",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

/**
 * `arg` as a JSON literal that is also safe to embed in code: the characters that could close
 * a surrounding script or comment, or end a line, become \u escapes, which decode to the same
 * value. In JSON text they occur only inside strings, so the escapes stay valid.
 */
export function jsonLiteral(arg: unknown) {
  return JSON.stringify(arg).replace(/[<>/\u2028\u2029]/g, (ch) => LITERAL_ESCAPES[ch] ?? ch);
}

// ---------------------------------------------------------------------------------------------
// In the page

/**
 * What classify.ts needs, plus load state and timing.
 */
export function contentPageInfo({ consentSelectors }: { consentSelectors: string[] }) {
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const nav = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    text: (document.body?.innerText ?? "").slice(0, 30000),
    frames: [...document.querySelectorAll("iframe")]
      .map((f) => f.src)
      .filter(Boolean)
      .slice(0, 40),
    consent: consentSelectors.filter((sel) => {
      const el = document.querySelector(sel);
      return !!el && visible(el);
    }),
    loadMs: nav && nav.loadEventEnd > 0 ? Math.round(nav.loadEventEnd - nav.startTime) : null,
  };
}

/** The document's scroller and every inner element that can scroll vertically. */
export function contentScrollSnapshot() {
  const root = document.scrollingElement ?? document.documentElement;
  const desc = (el: Element) =>
    el.tagName.toLowerCase() +
    (el.id ? `#${el.id}` : "") +
    (typeof el.className === "string" && el.className.trim()
      ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}`
      : "");
  const inner: Array<{ key: string; top: number; max: number; area: number }> = [];
  const seen = new Map();
  const walker = document.createTreeWalker(document.body ?? root, NodeFilter.SHOW_ELEMENT);
  let n = 0;
  for (let el = walker.currentNode as Element | null; el && n < 6000; n++) {
    const max = (el as any).scrollTopMax ?? el.scrollHeight - el.clientHeight;
    if (max > 0 && el !== root && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === "auto" || oy === "scroll" || oy === "overlay") {
        const base = desc(el);
        const i = (seen.get(base) ?? 0) + 1;
        seen.set(base, i);
        const r = el.getBoundingClientRect();
        inner.push({
          key: i > 1 ? `${base}[${i}]` : base,
          top: Math.round(el.scrollTop),
          max: Math.round(max),
          area: Math.round(Math.max(0, r.width) * Math.max(0, r.height)),
        });
      }
    }
    el = walker.nextNode() as Element | null;
  }
  inner.sort((a, b) => b.area - a.area);
  return {
    main: {
      top: Math.round(root.scrollTop),
      max: Math.round((root as any).scrollTopMax ?? root.scrollHeight - root.clientHeight),
    },
    inner: inner.slice(0, 40),
  };
}

/**
 * Focus the site's search field: `selector`, else the first visible search-like input that takes
 * the focus, else the first visible textarea or contenteditable text box that does (a code
 * editor). A visible field can refuse the focus: a component library's hidden form input (a
 * select's value on regex101) is one, so the next candidate is tried. `at` is the focused
 * field's centre in the page's CSS pixels, for a click on it (chromeClickAt).
 */
export function contentFocusField({ selector }: { selector: string | null }) {
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const lists = selector
    ? [selector]
    : [
        "input[type=search], [role=searchbox], input[name=q], textarea[name=q], " +
          "input[placeholder*='earch' i], input[aria-label*='earch' i], " +
          "input[type=text], input:not([type])",
        "textarea, [contenteditable=true][role=textbox], [contenteditable=''][role=textbox]",
      ];
  const describe = (el: Element) =>
    `${el.tagName.toLowerCase()}${el.getAttribute("name") ? `[name=${el.getAttribute("name")}]` : ""}${el.id ? `#${el.id}` : ""}`;
  let first: HTMLElement | null = null;
  for (const list of lists) {
    for (const node of document.querySelectorAll(list)) {
      const el = node as HTMLElement;
      if (!visible(el)) continue;
      first ??= el;
      el.focus();
      if (document.activeElement === el) {
        const r = el.getBoundingClientRect();
        const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        return { found: true, desc: describe(el), focused: true, at };
      }
    }
  }
  if (!first) return { found: false, desc: null, focused: false, at: null };
  return { found: true, desc: describe(first), focused: false, at: null };
}

/** The focused element: is it a text field? */
export function contentActive() {
  const el = document.activeElement as HTMLElement | null;
  const tag = el?.tagName.toLowerCase() ?? null;
  const type = el instanceof HTMLInputElement ? el.type : null;
  const textInput =
    tag === "textarea" ||
    (tag === "input" &&
      ![
        "button",
        "checkbox",
        "radio",
        "submit",
        "reset",
        "image",
        "file",
        "range",
        "color",
        "hidden",
      ].includes(type ?? "text"));
  return {
    tag,
    editable: !!el && (textInput || el.isContentEditable),
    desc: el ? `${tag}${el.id ? `#${el.id}` : ""}` : null,
  };
}

/**
 * A keydown recorder on the page's window, capture phase (did the page get the key at all?) and
 * bubble phase, added last (did the page's own handlers prevent its default?). Returns and
 * clears what it saw.
 */
export function contentRecorder() {
  const key = Symbol.for("vimma-site-compat");
  const w = window as any;
  if (!w[key]) {
    const rec = { seen: [] as string[], prevented: [] as string[] };
    const name = (e: KeyboardEvent) =>
      `${e.ctrlKey ? "ctrl+" : ""}${e.altKey ? "alt+" : ""}${e.metaKey ? "meta+" : ""}${e.key}`;
    window.addEventListener("keydown", (e) => rec.seen.push(name(e)), true);
    window.addEventListener("keydown", (e) => {
      if (e.defaultPrevented) rec.prevented.push(name(e));
    });
    w[key] = rec;
  }
  const rec = w[key];
  const out = { seen: [...rec.seen], prevented: [...rec.prevented] };
  rec.seen.length = 0;
  rec.prevented.length = 0;
  return out;
}

/** What a site shortcut may change. */
export function contentReaction() {
  const el = document.activeElement;
  return {
    url: location.href,
    active: el
      ? `${el.tagName}#${el.id}.${typeof el.className === "string" ? el.className : ""}`
      : "",
    scrollY: Math.round(window.scrollY),
    dialogs: document.querySelectorAll(
      "dialog[open], [role=dialog]:not([hidden]), [aria-modal=true]",
    ).length,
    fullscreen: !!document.fullscreenElement,
  };
}

/**
 * Press `key` for the page alone: keydown, keypress and keyup dispatched at the focused element
 * (synthetic, so Vimma never sees them and Firefox runs no default action such as quick find).
 * Returns whether the page's handlers called preventDefault() on the keydown.
 */
export function contentPressKey({ key }: { key: string }) {
  const shifted = /^[A-Z?:]$/.test(key);
  const code = /^[a-z]$/i.test(key)
    ? `Key${key.toUpperCase()}`
    : ({ "/": "Slash", "?": "Slash", ":": "Semicolon" }[key] ?? "");
  const target = document.activeElement ?? document.body;
  if (!target) return false;
  const fire = (type: string) =>
    target.dispatchEvent(
      new KeyboardEvent(type, {
        key,
        code,
        shiftKey: shifted,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
      }),
    );
  const notPrevented = fire("keydown");
  fire("keypress");
  fire("keyup");
  return !notPrevented;
}

/**
 * Undo what a probed site shortcut did: leave fullscreen (YouTube's `f`), let the site close a
 * dialog with a synthetic Escape, and take focus out of a field it focused.
 */
export function contentExitFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  const el = document.activeElement as HTMLElement | null;
  if (el && el !== document.body) {
    el.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    el.blur?.();
  }
  return true;
}

/**
 * The link under each hint label's top-left corner (+2 px).
 */
export function contentLinksAt({
  points,
}: {
  points: Array<{ label: string; x: number; y: number }>;
}) {
  const here = location.href.split("#")[0];
  return points.map(({ label, x, y }) => {
    const el = document.elementFromPoint(x + 2, y + 2);
    const a = (el?.closest("a[href]") ?? null) as HTMLAnchorElement | null;
    if (!a) return { label, href: null };
    const href = a.href;
    return {
      label,
      href,
      target: a.target || "",
      attrs: Object.fromEntries(
        ["role", "aria-haspopup", "aria-expanded", "aria-pressed"].map((n) => [
          n,
          a.getAttribute(n),
        ]),
      ),
      sameDoc: href.split("#")[0] === here,
      sameOrigin: (() => {
        try {
          return new URL(href).origin === location.origin;
        } catch {
          return false;
        }
      })(),
    };
  });
}

/** Visible links and buttons in the viewport, to set the hint count against. */
export function contentClickables() {
  const vw = innerWidth;
  const vh = innerHeight;
  let n = 0;
  for (const el of document.querySelectorAll(
    "a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link]",
  )) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw)
      continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || s.opacity === "0") continue;
    n++;
  }
  return n;
}

/**
 * A word on the page for `/`: the most frequent word of 6 to 12 letters in the visible text.
 */
export function contentPickWord() {
  const counts = new Map();
  for (const w of (document.body?.innerText ?? "").toLowerCase().match(/\b[a-z]{6,12}\b/g) ?? [])
    counts.set(w, (counts.get(w) ?? 0) + 1);
  let best = null;
  let most = 0;
  for (const [w, c] of counts) if (c > most) [best, most] = [w, c];
  return best;
}

/**
 * Click a consent wall's reject-only button. `patterns` are classify.ts's REJECT sources.
 */
export function contentClickReject({ patterns }: { patterns: string[] }) {
  const res = patterns.map((p) => new RegExp(p));
  for (const el of document.querySelectorAll(
    "button, [role=button], input[type=submit], input[type=button]",
  )) {
    const text = (
      el instanceof HTMLInputElement
        ? el.value
        : (el.textContent ?? "") || el.getAttribute("aria-label") || ""
    )
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && res.some((re) => re.test(text))) {
      (el as HTMLElement).click();
      return text;
    }
  }
  return null;
}

/**
 * The page as a snapshot: the rendered DOM, with scripts, handlers, embedded content and network
 * references removed, the stylesheets it uses inlined, media replaced by placeholders of the
 * same size and inner scrollers kept at their rendered height. Reads the page and changes only
 * a clone of it. Self-contained, like every probe.
 */
export function contentSnapshot({ csp, follow }: { csp: string; follow: string }) {
  const doc = document;
  const LOADS_CSS = [
    /url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi,
    /(?:-webkit-)?image-set\((?:[^()]|\([^()]*\))*\)/gi,
    /\bsrc\((?:[^()]|\([^()]*\))*\)/gi,
  ];
  // Until nothing changes: a replacement must not join the text around it into a new match.
  const cleanCss = (text: string) => {
    for (let before = ""; before !== text;) {
      before = text;
      text = LOADS_CSS.reduce((t, re) => t.replace(re, "none"), text).replace(
        /@import[^;]*;?/gi,
        "/* import */",
      );
    }
    return text;
  };
  // A style rule is kept when its selector, without pseudo-classes and pseudo-elements, matches
  // something; a selector the engine cannot read that way is kept.
  const used = (selector: string) => {
    const bare = selector.replace(/::?[\w-]+(\((?:[^()]|\([^()]*\))*\))?/g, "").trim();
    if (!bare || /^[\s,>+~*]*$/.test(bare)) return true;
    try {
      return !!doc.querySelector(bare);
    } catch {
      return true;
    }
  };
  let skippedSheets = 0;
  const ruleText = (rule: CSSRule): string => {
    const r = rule as any;
    if (typeof r.selectorText === "string") return used(r.selectorText) ? r.cssText : "";
    if (r.constructor?.name === "CSSFontFaceRule") return "";
    if (r.constructor?.name === "CSSImportRule") {
      const inner = r.styleSheet ? sheetText(r.styleSheet) : "";
      const media = r.media?.mediaText;
      return inner && media ? `@media ${media} {${inner}}` : inner;
    }
    if (r.cssRules && r.cssText.includes("{")) {
      const inner = [...r.cssRules].map(ruleText).join("");
      return inner ? `${r.cssText.slice(0, r.cssText.indexOf("{"))}{${inner}}` : "";
    }
    return r.cssText;
  };
  const sheetText = (sheet: CSSStyleSheet) => {
    try {
      if (sheet.disabled) return "";
      const text = [...sheet.cssRules].map(ruleText).join("\n");
      const media = sheet.media?.mediaText;
      return media && text ? `@media ${media} {${text}}` : text;
    } catch {
      skippedSheets++; // cross-origin and not readable
      return "";
    }
  };
  const css = cleanCss(
    [...doc.styleSheets, ...(doc.adoptedStyleSheets ?? [])].map(sheetText).join("\n"),
  );

  const clone = doc.documentElement.cloneNode(true) as HTMLElement;
  const originals = [...doc.documentElement.querySelectorAll("*")];
  const copies = [...clone.querySelectorAll("*")];
  const REMOVE = new Set(
    "script noscript link base meta style source track animate set xmp plaintext noembed noframes".split(
      " ",
    ),
  );
  const MEDIA = new Set(
    "img picture video audio canvas iframe frame frameset object embed applet portal fencedframe image feimage".split(
      " ",
    ),
  );
  const URL_ATTRS = new Set(
    "src srcset action formaction poster background ping lowsrc dynsrc manifest codebase xlink:href integrity nonce download".split(
      " ",
    ),
  );
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const edits: Array<() => void> = [];
  copies.forEach((copy, i) => {
    const original = originals[i];
    if (!original) return;
    const tag = copy.localName.toLowerCase();
    if (REMOVE.has(tag)) {
      edits.push(() => copy.remove());
      return;
    }
    if (MEDIA.has(tag)) {
      if (copy.namespaceURI !== HTML_NS || tag === "image" || tag === "feimage") {
        edits.push(() => copy.remove());
        return;
      }
      const rect = original.getBoundingClientRect();
      const style = getComputedStyle(original);
      const box = doc.createElement("span");
      if (original.id) box.id = original.id;
      const cls = original.getAttribute("class");
      if (cls) box.setAttribute("class", cls);
      const display =
        style.display === "inline"
          ? "inline-block"
          : style.display === "contents"
            ? "none"
            : style.display;
      box.setAttribute(
        "style",
        `display: ${display}; box-sizing: border-box; width: ${Math.round(rect.width)}px; ` +
          `height: ${Math.round(rect.height)}px; vertical-align: ${style.verticalAlign}; ` +
          "background: rgba(128, 128, 128, 0.25)",
      );
      edits.push(() => copy.replaceWith(box));
      return;
    }
    for (const name of copy.getAttributeNames()) {
      const lower = name.toLowerCase();
      const value = copy.getAttribute(name) ?? "";
      if (lower.startsWith("on") || URL_ATTRS.has(lower)) copy.removeAttribute(name);
      else if (lower === "href") {
        if (value.startsWith("#")) continue;
        const isLink = tag === "a" || tag === "area";
        if (!isLink) copy.removeAttribute(name);
        else copy.setAttribute(name, /^\s*javascript:/i.test(value) ? "#" : follow);
      } else if (lower === "style") copy.setAttribute(name, cleanCss(value));
    }
    // An inner scroller keeps its overflow and the height it had, which scripts often set.
    if (
      copy.namespaceURI === HTML_NS &&
      original !== doc.documentElement &&
      original !== doc.body
    ) {
      const style = getComputedStyle(original);
      if (
        /^(auto|scroll|overlay)$/.test(style.overflowY) &&
        original.scrollHeight > original.clientHeight + 1
      ) {
        const prev = copy.getAttribute("style");
        copy.setAttribute(
          "style",
          `${prev ? `${prev}; ` : ""}overflow-y: ${style.overflowY}; height: ${style.height}`,
        );
      }
    }
  });
  for (const edit of edits) edit();
  // Comments: conditional markup and build notes, never needed to replay the page.
  const walker = doc.createTreeWalker(clone, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.parentNode?.removeChild(c);

  let head = clone.querySelector("head");
  if (!head) {
    head = doc.createElement("head");
    clone.prepend(head);
  }
  const meta = doc.createElement("meta");
  meta.setAttribute("http-equiv", "Content-Security-Policy");
  meta.setAttribute("content", csp);
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const style = doc.createElement("style");
  // A CSS string holding "</style" would end the element early in the file.
  style.textContent = css.replace(/<\/(style)/gi, "<\\/$1");
  head.prepend(meta, charset);
  head.append(style);
  return { html: clone.outerHTML, skippedSheets, cssBytes: css.length };
}

// ---------------------------------------------------------------------------------------------
// In the parent process (the browser window)

/**
 * Collect errors from Vimma's code: script errors (chrome and, forwarded, the content actor)
 * whose source or stack is ours, and Vimma's own console.error calls. Kept on the window.
 */
export function chromeWatchErrors() {
  const w = window as any;
  if (w.__vimmaSiteCompat) return "already";
  const ours = /chrome:\/\/browser\/(content|skin)\/vimma\//;
  const errors: string[] = [];
  const listener = {
    observe(m: any) {
      try {
        if (!(m instanceof Ci.nsIScriptError)) return;
        if (m.flags & Ci.nsIScriptError.warningFlag || m.flags & Ci.nsIScriptError.infoFlag) return;
        const stack = String(m.stack ?? "");
        if (!ours.test(m.sourceName ?? "") && !ours.test(stack)) return;
        // An upstream Firefox bug, not ours (#1245): on a click with detail 0, as a hint's
        // click() is, PictureInPictureChild passes a null shadow root to getToggleElement
        // (toolkit/actors/PictureInPictureChild.sys.mjs:603-605). The user sees nothing. Drop
        // this once Firefox fixes it; other PiP errors still count.
        if (
          m.sourceName === "moz-src:///toolkit/actors/PictureInPictureChild.sys.mjs" &&
          String(m.errorMessage ?? "").includes("shadowRoot is null")
        )
          return;
        // Thrown elsewhere but called from our code: name our frame too.
        const via = ours.test(m.sourceName ?? "")
          ? ""
          : `, via ${/chrome:\/\/browser\/(content|skin)\/vimma\/[^\s)]+/.exec(stack)?.[0] ?? "ours"}`;
        errors.push(`${m.errorMessage} (${m.sourceName}:${m.lineNumber}${via})`);
      } catch {
        // a message we cannot read is not ours
      }
    },
  };
  const consoleObserver = {
    observe(subject: any) {
      const msg = subject?.wrappedJSObject ?? subject;
      if (msg?.level !== "error" || !ours.test(String(msg.filename ?? ""))) return;
      const args = (msg.arguments ?? []).map((a: unknown) => String(a)).join(" ");
      errors.push(`console.error: ${args} (${msg.filename}:${msg.lineNumber})`);
    },
  };
  Services.console.registerListener(listener);
  Services.obs.addObserver(consoleObserver, "console-api-log-event");
  w.__vimmaSiteCompat = { errors, listener, consoleObserver };
  return "watching";
}

/** The errors collected since the last call. */
export function chromeTakeErrors() {
  const w = window as any;
  const errors = w.__vimmaSiteCompat?.errors ?? [];
  return errors.splice(0);
}

/** Whether the selected tab is still loading (its throbber), e.g. after a challenge's redirect. */
export function chromeTabBusy() {
  return gBrowser.selectedTab.hasAttribute("busy");
}

/** The status bar's mode segment, e.g. "NORMAL". */
export function chromeStatusbarMode() {
  return document.querySelector("#vimma-statusbar [data-segment=mode]")?.textContent ?? null;
}

/**
 * A click at `x`, `y` in the selected tab's content CSS pixels, as the user's: a trusted
 * mousedown and mouseup sent into the browser window, which Firefox passes on to the page's
 * process as input. A focus a page's script makes after Esc does not enter insert mode
 * (docs/specs/insert-focus.md, behaviour 6); a click on the field does (decision 9).
 */
export function chromeClickAt({ x, y }: { x: number; y: number }) {
  const browser = gBrowser.selectedBrowser;
  const zoom = Number(browser.fullZoom) || 1;
  const r = browser.getBoundingClientRect();
  const left = r.left + x * zoom;
  const top = r.top + y * zoom;
  for (const type of ["mousedown", "mouseup"]) window.synthesizeMouseEvent(type, left, top);
  return true;
}

/** The hint labels drawn now, with their top-left in content CSS pixels. */
export function chromeHints() {
  const zoom = Number(gBrowser.selectedBrowser.fullZoom) || 1;
  return [...document.querySelectorAll("#vimma-hints .vimma-hint")]
    .filter((el) => !(el as HTMLElement).hidden)
    .map((el) => {
      const s = (el as HTMLElement).style;
      return {
        label: (el as HTMLElement).dataset.label ?? "",
        x: parseFloat(s.left) / zoom,
        y: parseFloat(s.top) / zoom,
      };
    });
}

/** Vimma's find status for the selected tab (host/VimmaHost.sys.mts, status().find). */
export function chromeFindStatus() {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  return VimmaHost.status(window).find ?? null;
}

/** Close Firefox's own find bar if a pass-through `/` opened it. */
export function chromeCloseFindbar() {
  const bar = gBrowser.isFindBarInitialized?.() ? gBrowser.getCachedFindBar() : null;
  if (bar && !bar.hidden) {
    bar.close(true);
    return true;
  }
  return false;
}

export function chromeSetClipboard({ text }: { text: string }) {
  Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
  return true;
}

export function chromeReadClipboard() {
  const t = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  t.init(null);
  t.addDataFlavor("text/plain");
  Services.clipboard.getData(
    t,
    Ci.nsIClipboard.kGlobalClipboard,
    window.browsingContext.currentWindowContext,
  );
  const out = {};
  try {
    t.getTransferData("text/plain", out);
  } catch {
    return null;
  }
  return (out as any).value?.QueryInterface(Ci.nsISupportsString).data ?? null;
}

/**
 * Closes Firefox's permission prompts (the doorhanger panel, PopupNotifications) open in this
 * window, unanswered, as Firefox's own dismissal does (PopupNotifications._dismiss): no allow and
 * no block is stored. A prompt the page raised takes Vimma's `y` and `n` while it is open
 * (docs/specs/toolbar-toggle.md decision 11a), so a key check would test the prompt instead of
 * the page. Returns each visible prompt's id and message.
 */
export function chromeClosePrompts() {
  const panel = document.getElementById("notification-popup") as unknown as {
    state: string;
    children: ArrayLike<PromptElement>;
    hidePopup(): void;
  } | null;
  if (!panel || (panel.state !== "open" && panel.state !== "showing")) return [];
  const all = Array.from(panel.children).filter((n) => n.localName === "popupnotification");
  const shown = all
    .filter((n) => !n.hidden)
    .map((n) => ({
      id: n.getAttribute("popupid") ?? "",
      text: (n.querySelector(".popup-notification-description")?.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160),
    }));
  // A persistent prompt would show again at the next tab switch or reflow.
  for (const n of all) if (n.notification) n.notification.options.persistent = false;
  panel.hidePopup();
  return shown;
}

/** The parts of a <popupnotification> chromeClosePrompts reads. */
interface PromptElement {
  localName: string;
  hidden: boolean;
  notification?: { options: { persistent?: boolean } };
  getAttribute(name: string): string | null;
  querySelector(selector: string): { textContent: string | null } | null;
}
