// Firefox members the browser tests use and Vimma's own code does not: they add to the
// interfaces of types/firefox.d.ts, in this folder only, so the browser code's check never sees
// them. The engine tree is the source (the IDL or WebIDL file named on each group).

// engine/modules/libpref/nsIPrefBranch.idl
interface nsIPrefBranch {
  readonly PREF_INVALID: 0;
  readonly PREF_STRING: 32;
  readonly PREF_INT: 64;
  readonly PREF_BOOL: 128;
  getPrefType(name: string): 0 | 32 | 64 | 128;
  getCharPref(name: string, defaultValue?: string): string;
  setCharPref(name: string, value: string): void;
  lockPref(name: string): void;
  unlockPref(name: string): void;
  prefHasDefaultValue(name: string): boolean;
  getChildList(startingAt: string): string[];
  deleteBranch(startingAt: string): void;
}
interface nsIPrefDefaultBranch extends nsIPrefBranch {}

// engine/netwerk/base/nsIPermissionManager.idl and nsIPermission.idl
interface nsIPermission {
  readonly principal: any;
  readonly type: string;
  readonly capability: number;
  readonly expireType: number;
}
interface nsIPermissionManager {
  readonly EXPIRE_NEVER: 0;
  readonly EXPIRE_SESSION: 1;
  readonly all: nsIPermission[];
  getAllForPrincipal(principal: unknown): nsIPermission[];
  getPermissionObject(principal: unknown, type: string, exactHost: boolean): nsIPermission | null;
  removeFromPrincipal(principal: unknown, type: string): void;
  removePermission(permission: nsIPermission): void;
  removeAll(): void;
}

// engine/xpcom/system/nsIXULRuntime.idl and nsIXULAppInfo.idl
interface nsIXULRuntime {
  readonly name: string;
  readonly vendor: string;
  readonly platformVersion: string;
  readonly updateURL: string;
}

// engine/dom/interfaces/base/nsIFocusManager.idl
interface nsIFocusManager {
  readonly focusedWindow: Window | null;
}

// engine/xpcom/base/nsIConsoleService.idl (a listener gets each nsIConsoleMessage)
interface nsIConsoleService {
  registerListener(listener: { observe(message: any): void }): void;
  unregisterListener(listener: { observe(message: any): void }): void;
}

// engine/toolkit/components/windowwatcher/nsIWindowWatcher.idl
interface nsIWindowWatcher {
  openWindow(
    parent: Window | null,
    url: string,
    name: string,
    features: string,
    args: unknown,
  ): Window;
}

// engine/toolkit/components/passwordmgr/nsILoginManager.idl
interface nsILoginManager {
  getAllLogins(): Promise<nsILoginInfo[]>;
  removeAllUserFacingLoginsAsync(): Promise<void>;
}

// engine/widget/nsIClipboard.idl
interface nsIClipboard {
  readonly kSelectionClipboard: number;
  isClipboardTypeSupported(whichClipboard: number): boolean;
}

// engine/netwerk/cookie/nsICookie.idl and nsICookieManager.idl (the members the tests use)
interface nsICookie {
  readonly name: string;
  readonly value: string;
  readonly host: string;
  readonly path: string;
  readonly isSession: boolean;
  readonly expiry: number;
  readonly originAttributes: { userContextId?: number; privateBrowsingId?: number };
}
interface nsICookieManager {
  add(
    host: string,
    path: string,
    name: string,
    value: string,
    isSecure: boolean,
    isHttpOnly: boolean,
    isSession: boolean,
    expiry: number,
    originAttributes: object,
    sameSite: number,
    schemeMap: number,
    isPartitioned?: boolean,
  ): unknown;
  remove(host: string, name: string, path: string, originAttributes: object): void;
  removeAll(): void;
  getCookiesFromHost(host: string, originAttributes: object, sorted?: boolean): nsICookie[];
  /** `pattern` is an origin-attributes pattern as JSON. */
  getCookiesWithOriginAttributes(pattern: string, host?: string, sorted?: boolean): nsICookie[];
  removeCookiesWithOriginAttributes(pattern: string, host?: string): void;
}

// engine/js/xpconnect/idl/mozIJSSubScriptLoader.idl
interface mozIJSSubScriptLoader {
  /** Runs the script at `url` with `target` as its global (`this` in a test file: its scope). */
  loadSubScript(url: string, target?: object): unknown;
}

interface FirefoxServices {
  cookies: nsICookieManager;
  // engine/intl/locale/mozILocaleService.idl
  locale: { appLocaleAsBCP47: string };
  scriptloader: mozIJSSubScriptLoader;
  // engine/intl/build/components.conf (js_name "strings")
  strings: nsIStringBundleService;
}

// engine/dom/chrome-webidl/IOUtils.webidl
interface IOUtilsNamespace {
  readJSON(path: string, options?: { decompress?: boolean }): Promise<any>;
  writeJSON(path: string, value: unknown, options?: { tmpPath?: string }): Promise<number>;
  setModificationTime(path: string, modification?: number): Promise<number>;
}

// engine/dom/interfaces/base/nsIDOMWindowUtils.idl
interface nsIDOMWindowUtils {
  advanceTimeAndRefresh(milliseconds: number): void;
  restoreNormalRefresh(): void;
  readonly refreshDriverHasPendingTick: boolean;
  /** Whether the document's first paint is still held back (PresShell::IsPaintingSuppressed). */
  readonly paintingSuppressed: boolean;
}

// XPCOM (types/firefox.d.ts types the interfaces and classes the product uses): the tests name
// many more, and those stay untyped.
interface XPCOMInterfaces {
  readonly [name: string]: any;
}
interface XPCOMClasses {
  readonly [contract: string]: any;
  // Firefox's own about:home module, which the start page stands in for.
  "@mozilla.org/network/protocol/about;1?what=home": nsIJSCID;
  "@mozilla.org/network/protocol;1?name=resource": nsIJSCID;
  "@mozilla.org/libjar/zip-reader;1": nsIJSCID;
}
// Where a resource: URL's file is, without loading it (browser_vimma_mozilla_services.js):
// engine/netwerk/protocol/res/nsIResProtocolHandler.idl (via nsISubstitutingProtocolHandler),
// engine/netwerk/base/nsIFileURL.idl, engine/modules/libjar/nsIJARURI.idl and nsIZipReader.idl.
interface XPCOMInterfaces {
  nsIResProtocolHandler: nsIJSIID<nsIResProtocolHandler>;
  nsIFileURL: nsIJSIID<nsIFileURL>;
  nsIJARURI: nsIJSIID<nsIJARURI>;
  nsIZipReader: nsIJSIID<nsIZipReader>;
}
interface nsIResProtocolHandler extends nsISupports {
  resolveURI(uri: nsIURI): string;
}
interface nsIFileURL extends nsIURI {
  readonly file: nsIFile;
}
interface nsIJARURI extends nsIURI {
  readonly JARFile: nsIURI;
  readonly JAREntry: string;
}
interface nsIZipReader extends nsISupports {
  open(file: nsIFile): void;
  hasEntry(entry: string): boolean;
  close(): void;
}
// The members of the product's XPCOM interfaces that only the tests use (the IDL files are named
// in types/firefox.d.ts). An update check's result has the updates it found; runAsync calls
// `observer` once the process exits.
interface nsIProcess {
  run(blocking: boolean, args: string[], count: number): void;
  runAsync(args: string[], count: number, observer?: nsIObserver | null): void;
}
interface nsISocketTransportService {
  createTransport(
    socketTypes: string[],
    host: string,
    port: number,
    proxyInfo: unknown,
    dnsRecord: unknown,
  ): nsISocketTransport;
}
interface nsIScriptableInputStream {
  available(): number;
  /** `count` bytes as a binary string, NUL bytes included; throws when fewer are there. */
  readBytes(count: number): string;
}
interface nsIBinaryInputStream {
  /** `count` bytes as a binary string; throws when fewer are there. */
  readBytes(count: number): string;
}
interface nsIPropertyBag2 {
  hasKey(name: string): boolean;
}
interface nsIURI {
  readonly query: string;
}
// engine/dom/console/nsIConsoleAPIStorage.idl: a listener gets each console.* call of a page
// the principal may see, as a ConsoleEvent (dom/webidl/Console.webidl).
interface nsIConsoleAPIStorage {
  addLogEventListener(listener: (event: any) => void, principal: unknown): void;
  removeLogEventListener(listener: (event: any) => void): void;
}
interface nsIUpdateCheckResult {
  readonly succeeded: boolean;
  readonly checksAllowed: boolean;
  readonly updates: readonly { readonly displayVersion: string }[];
}
interface nsIUpdateChecker {
  getUpdateURL(checkType: number): Promise<string | null>;
}
interface nsIApplicationUpdateService {
  stopDownload(): Promise<void>;
}
interface nsIUpdateManager {
  getReadyUpdate(): Promise<nsIUpdate | null>;
  cleanupActiveUpdates(): Promise<void>;
}
interface nsISelectionController {
  getCaretEnabled(): boolean;
}

// engine/dom/webidl/Event.webidl (chrome-only): the target inside a shadow tree or native anonymous
// content, which `target` retargets to the host.
interface Event {
  readonly composedTarget: EventTarget | null;
}

// engine/caps/nsIPrincipal.idl
interface nsIPrincipal {
  readonly origin: string;
  /** The origin without its origin attributes' suffix. */
  readonly originNoSuffix: string;
}

// engine/xpcom/ds/nsIObserver.idl and nsIObserverService.idl: the object form of an observer.
interface nsIObserver {
  observe(subject: nsISupports, topic: string, data: string | null): void;
}
interface nsIObserverService {
  addObserver(
    observer: nsIObserver | ((subject: nsISupports, topic: string, data: string | null) => void),
    topic: string,
    ownsWeak?: boolean,
  ): void;
  removeObserver(
    observer: nsIObserver | ((subject: nsISupports, topic: string, data: string | null) => void),
    topic: string,
  ): void;
}
// engine/toolkit/components/windowwatcher/nsIWindowWatcher.idl: an nsIObserver as well.
interface nsIWindowWatcher {
  registerNotification(observer: nsIObserver): void;
  unregisterNotification(observer: nsIObserver): void;
}

// engine/dom/webidl/Document.webidl
interface Document {
  readonly hasValidTransientUserGestureActivation: boolean;
  readonly hasBeenUserGestureActivated: boolean;
  notifyUserGestureActivation(): void;
  /** Chrome-only: the document's sandbox flags, or null when it has none. */
  readonly sandboxFlagsAsString: string | null;
}

// engine/dom/webidl/Window.webidl
interface Window {
  readonly scrollMaxY: number;
}

// engine/browser/components/tabbrowser/Tabbrowser.sys.mjs
interface Tabbrowser {
  readonly splitViews: MozTabSplitViewWrapper[];
  pinTab(tab: MozTabbrowserTab, options?: { metricsContext?: unknown }): void;
  /** Flushes the tab's state to SessionStore; Firefox's unload paths call it before a discard. */
  prepareDiscardBrowser(tab: MozTabbrowserTab): Promise<void>;
  discardBrowser(tab: MozTabbrowserTab, forceDiscard?: boolean): boolean;
  explicitUnloadTabs(tabs: MozTabbrowserTab[]): Promise<void>;
  addTabSplitView(
    tabs: MozTabbrowserTab[],
    options?: { id?: number | null; insertBefore?: MozTabbrowserTab | null; trigger?: string },
  ): MozTabSplitViewWrapper;
  duplicateTab(
    tab: MozTabbrowserTab,
    restoreTabImmediately?: boolean,
    options?: { inBackground?: boolean; tabIndex?: number },
  ): MozTabbrowserTab;
  /** The new tab, or null when the tab could not be adopted. */
  adoptTab(
    tab: MozTabbrowserTab,
    options?: { elementIndex?: number; tabIndex?: number; selectTab?: boolean },
  ): MozTabbrowserTab | null;
  /**
   * Opens a tab for each URI (or loads the first into `targetTab` or the selected tab with
   * `replace`); the tabs opened or reused, in the order of `uris`.
   */
  loadTabs(
    uris: string[],
    options?: {
      inBackground?: boolean;
      replace?: boolean;
      targetTab?: MozTabbrowserTab;
      // An nsIPrincipal, as Services.scriptSecurityManager gives one (unknown in types/firefox.d.ts).
      triggeringPrincipal?: unknown;
      userContextId?: number;
      fromExternal?: boolean;
    },
  ): MozTabbrowserTab[];
}

// engine/netwerk/base/nsIPermissionManager.idl: permissions scoped to one tab's browser.
interface nsIPermissionManager {
  getForBrowser(principal: unknown, type: string, browserId: number): nsIPermission | null;
  removeFromPrincipalForBrowser(principal: unknown, type: string, browserId: number): void;
}

// engine/toolkit/content/widgets/browser-custom-element.mjs, and its frame loader
// (engine/dom/chrome-webidl/FrameLoader.webidl, engine/dom/interfaces/base/nsIRemoteTab.idl)
interface MozBrowser {
  /** Its current window global's outer window id, undefined while it has none. */
  readonly outerWindowID: number | undefined;
  fullZoom: number;
  stop(): void;
}

// engine/toolkit/modules/PopupNotifications.sys.mjs (Notification): a browser's notification.
// `dismissed` is true once its panel closed without an answer; `timeShown` is the time
// (ChromeUtils.now()) its buttons' security delay counts from, null until the prompt shows,
// which an activation or a move of the panel sets anew; remove() takes it off its browser.
interface PopupNotification {
  readonly id: string;
  dismissed: boolean;
  timeShown: number | null;
  remove(): void;
}
// engine/toolkit/modules/PopupNotifications.sys.mjs: a notification, or null when there is none.
interface PopupNotificationsApi {
  getNotification(id: string, browser?: MozBrowser): PopupNotification | null;
}

// engine/dom/webidl/HTMLInputElement.webidl and HTMLTextAreaElement.webidl (chrome-only): set the
// value as the user's typing would, with input and change events. revealPassword is a password
// field's reveal state.
interface HTMLInputElement {
  setUserInput(value: string): void;
  revealPassword: boolean;
}
interface HTMLTextAreaElement {
  setUserInput(value: string): void;
}
// engine/dom/base/nsISelectionController.idl (what a test reads of a field's editor)
interface nsISelectionController {
  getDisplaySelection(): number;
}

// engine/toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs: a container.
interface ContextualIdentity {
  readonly userContextId: number;
  readonly public: boolean;
  readonly icon: string;
  readonly color: string;
  /** A container the user named; Firefox's own have an l10nId instead. */
  readonly name?: string;
  readonly l10nId?: string;
}

// engine/dom/interfaces/base/nsIBrowserDOMWindow.idl: how the system opens a link in a window.
interface nsIBrowserDOMWindow {
  /** The new tab's browsing context, or null. */
  openURI(
    uri: nsIURI | null,
    openWindowInfo: unknown,
    where: number,
    flags: number,
    triggeringPrincipal: unknown,
    policyContainer?: unknown,
  ): any;
}

// engine/browser/base/content/browser.js and browser-commands.js: members of a browser window
// only the tests use.
interface BrowserWindow {
  readonly browserDOMWindow: nsIBrowserDOMWindow;
}
interface BrowserCommandsApi {
  /** Closes the window as its close button does, unless WindowIsClosing says not to. */
  tryToCloseWindow(event?: Event): void;
}

// engine/browser/components/tabbrowser/Tabbrowser.sys.mjs (addTab's options)
interface TabbrowserAddOptions {
  pinned?: boolean;
  /** The browser the tab is opened from: tabbrowser sets the new tab's openerTab to its tab. */
  openerBrowser?: MozBrowser;
}

// engine/dom/chrome-webidl/XULPopupElement.webidl: a <menupopup> or <panel>.
interface XULPopupElement extends Element {
  activateItem(item: Element, options?: object): void;
  hidePopup(cancel?: boolean): void;
}
// engine/toolkit/content/widgets/autocomplete-popup.js: the form fields' suggestion popup
// (#PopupAutoComplete), which a <datalist> opens.
interface AutoCompletePopupElement extends XULPopupElement {
  selectedIndex: number;
  readonly popupOpen: boolean;
}

// engine/dom/chrome-webidl/WindowGlobalActors.webidl: its document's global, once it has one.
interface WindowGlobalParent {
  /** The id of the process the document is in. */
  readonly osPid: number;
  /**
   * A snapshot of `rect` of the global's document (the whole viewport for null), at `scale`,
   * over `backgroundColor`; the options are the webidl's DrawSnapshotOptions.
   */
  drawSnapshot(
    rect: DOMRect | null,
    scale: number,
    backgroundColor: string,
    options?: { resetScrollPosition?: boolean; drawView?: boolean },
  ): Promise<ImageBitmap>;
}

// engine/xpcom/io/nsIFile.idl (the members the tests use)
interface nsIFile {
  readonly leafName: string;
  append(node: string): void;
  normalize(): void;
  clone(): nsIFile;
  exists(): boolean;
}

// engine/browser/components/tabbrowser/Tabbrowser.sys.mjs: the selected browser's URI.
interface Tabbrowser {
  readonly currentURI: nsIURI;
}

// engine/js/xpconnect/idl/xpccomponents.idl (nsIXPCComponents_Utils): a sandbox, and code run
// in it. A sandbox is a global object whose members are whatever the code run in it defines, so
// it is untyped.
interface XPCComponentsUtils {
  Sandbox(principal: unknown, options?: object): any;
  evalInSandbox(
    source: string,
    sandbox: unknown,
    version?: string,
    filename?: string,
    lineNo?: number,
    enforceFilenameRestrictions?: boolean,
  ): unknown;
}

// engine/browser/components/urlbar/content/UrlbarInputBase.mjs (UrlbarInput extends it) and
// content/UrlbarView.mjs: the address bar's members the tests use past those types/firefox.d.ts
// gives the product (harness.d.ts adds them to the test window's gURLBar).
interface UrlbarInputTestMembers {
  /** The field's text; setting it sets the text the address bar shows. */
  value: string;
  /** The <input> the address bar edits. */
  readonly inputField: HTMLInputElement;
  /** The field's text before trimming: the full address of a page. */
  readonly untrimmedValue: string;
  /** The <input>'s selection, which the address bar forwards (READ_WRITE_PROPERTIES). */
  selectionStart: number | null;
  selectionEnd: number | null;
  handleRevert(): void;
  readonly view: {
    /** The selected row's result: a search suggestion's payload has its text. */
    readonly selectedResult: {
      /** A URL result's payload has its `url` (UrlbarUtils.sys.mjs, RESULT_PAYLOAD_SCHEMA). */
      readonly payload: { readonly suggestion?: string; readonly url?: string };
    } | null;
    readonly selectedElement: Element | null;
    /** The view's panel, which holds its rows (the address bar's `.urlbarView`). */
    readonly panel: HTMLElement;
    /** Closes the view (engine/browser/components/urlbar/content/UrlbarView.mjs). */
    close(options?: { elementPicked?: boolean; showFocusBorder?: boolean }): void;
  };
  /**
   * Sets the field's text, starts a query for it and opens the view; focuses the field unless
   * `focus` is false.
   */
  search(value: string, options?: { focus?: boolean; startQuery?: boolean }): void;
}

// engine/toolkit/components/windowwatcher/nsIPromptService.idl; Services.prompt is its service
// (engine/toolkit/components/prompts/src/components.conf, js_name "prompt").
interface nsIPromptService {
  /** Spins a nested event loop until the dialog closes: true for OK, false for Cancel. */
  confirm(parent: Window | null, title: string, text: string): boolean;
  /**
   * An alert for a browsing context; `modalType` is a MODAL_TYPE_* constant. Spins a nested
   * event loop until it closes.
   */
  alertBC(browsingContext: BrowsingContext, modalType: number, title: string, text: string): void;
}
interface FirefoxServices {
  prompt: nsIPromptService;
}

// engine/toolkit/content/widgets/dialog.js (MozDialog): a chrome dialog's XUL <dialog>, whose
// buttons are XUL buttons (engine/toolkit/content/widgets/button.js, MozButtonBase `disabled`).
interface MozDialogElement extends Element {
  getButton(type: "accept" | "cancel" | "extra1" | "extra2" | "help" | "disclosure"): Element & {
    disabled: boolean;
  };
  /**
   * Runs the accept button's command, as a click on it does: false when a "dialogaccept"
   * listener cancelled it, true otherwise, also when the button is disabled and nothing ran
   * (_doButtonCommand).
   */
  acceptDialog(): boolean;
}

// engine/toolkit/content/widgets/radio.js (MozRadiogroup): the selected <radio>, null for none.
interface MozRadiogroupElement extends Element {
  selectedItem: Element | null;
}

// engine/browser/base/content/browser.js (TabDialogBox): its content dialogs, untyped here: the
// tests wait for one to be ready and read its frame's document and arguments.
interface TabDialogBox {
  getContentDialogManager(): { readonly dialogs: any[] };
}

// engine/toolkit/modules/SubDialog.sys.mjs: a sub-dialog, as its "dialogopen" event's
// `detail.dialog` gives it; the tests read two of its own fields.
interface SubDialog {
  /** The URL it opened, null once it closes. */
  readonly _openedURL: string | null;
  /** Its frame: a <browser class="dialogFrame"> in the parent process. */
  readonly _frame: MozBrowser;
}

// engine/dom/webidl/Window.webidl (chrome-only): the window's WindowGlobalChild, which a content
// task reaches the frame's actors through; null for a window without a global of its own.
interface Window {
  readonly windowGlobalChild: WindowGlobalChild | null;
}
// engine/dom/chrome-webidl/WindowGlobalActors.webidl
interface WindowGlobalChild {
  getActor(name: string): JSWindowActorChild;
}

// engine/dom/webidl/Document.webidl (chrome-only): a XUL element, as chrome code makes one.
interface Document {
  createXULElement(localName: string, options?: ElementCreationOptions | string): Element;
}

// engine/dom/chrome-webidl/XULElement.webidl: a XUL element, such as a <command>, which runs its
// command on doCommand. Like an HTML element, it has its inline style (XULElement includes
// ElementCSSInlineStyle) and takes focus (it includes HTMLOrSVGOrMathMLElement, whose `focus`
// is in engine/dom/webidl/Element.webidl).
interface XULElement extends Element, ElementCSSInlineStyle {
  hidden: boolean;
  doCommand(): void;
  focus(options?: FocusOptions): void;
}
// engine/browser/components/tabbrowser/content/tabsplitview.mjs: the wrapper is a XUL element
// (MozXULElement).
interface MozTabSplitViewWrapper extends XULElement {}

// engine/xpfe/appshell/nsIAppShellService.idl: makes a browser with no window, here a document
// whose window a test can close (nsIWindowlessBrowser.idl; `document` from nsIWebNavigation.idl,
// which makes a blank one when there is none and is null only on an unexpected error).
interface nsIWindowlessBrowser {
  readonly document: Document | null;
  close(): void;
}
interface nsIAppShellService {
  createWindowlessBrowser(isChrome?: boolean, chromeMask?: number): nsIWindowlessBrowser;
}
interface FirefoxServices {
  appShell: nsIAppShellService;
}

// engine/toolkit/content/widgets/notificationbox.js: a button of a notification, as
// appendNotification's doc comment lists it and setButtons reads it.
interface NotificationButton {
  label?: string;
  accessKey?: string;
  "l10n-id"?: string;
  /** Run with the notification, this button's info, its <button> and the event; false closes. */
  callback?: (
    notification: Element,
    button: NotificationButton,
    element: Element,
    event: Event,
  ) => unknown;
  link?: string;
  supportPage?: string;
  /** The id of a popup to open, anchored to the button, instead of a callback. */
  popup?: string;
  telemetry?: string;
  is?: string;
  primary?: boolean;
}
// engine/toolkit/content/widgets/notificationbox.js (MozElements.NotificationBox): a browser's
// notification box.
interface MozNotificationBox {
  /** The priorities are on its prototype (PRIORITY_SYSTEM 0 to PRIORITY_CRITICAL_HIGH 9). */
  readonly PRIORITY_INFO_LOW: number;
  /** Its <vbox class="notificationbox-stack">, which its `stack` getter makes on first use. */
  readonly _stack: Element | undefined;
  /** The <notification-message> elements it shows, without one that is closing. */
  readonly allNotifications: Element[];
  /** Resolves with the <notification-message> it shows. */
  appendNotification(
    type: string,
    notification: { label: string; priority: number; eventCallback?: (event: string) => void },
    buttons?: NotificationButton[],
    disableClickJackingDelay?: boolean,
    dismissable?: boolean,
  ): Promise<Element>;
}

// engine/browser/components/tabbrowser/Tabbrowser.sys.mjs
interface Tabbrowser {
  /** Whether the tab's find bar is made (getCachedFindBar then returns it); never makes one. */
  isFindBarInitialized(tab?: MozTabbrowserTab): boolean;
  /** A browser's notification box (the selected browser's without one), made on first use. */
  getNotificationBox(browser?: MozBrowser): MozNotificationBox;
  /**
   * A browser's .browserContainer (the selected browser's without one): its grandparent. Never
   * null: it reads `parentNode.parentNode`, which throws for a browser with no parent. Its one
   * caller (split_contract) passes a split tab's browser, which is in its panel.
   */
  getBrowserContainer(browser?: MozBrowser): Element;
  /** The browsers of the active split view's tabs; empty without one. */
  readonly splitViewBrowsers: MozBrowser[];
}

// engine/browser/components/tabbrowser/content/tabsplitview.mjs
interface MozTabSplitViewWrapper {
  /** Its tabs' panels that are in the document (`#tabs`, which keeps a closed tab's panel id). */
  readonly panels: XULElement[];
  /** Whether every tab of it is visible. */
  readonly visible: boolean;
  addTabs(
    tabs: MozTabbrowserTab[],
    options?: { isSessionRestore?: boolean; indexOfReplacedTab?: number },
  ): void;
}

// engine/xpcom/threads/nsITimer.idl; nsITimerManager.getTimers(), in the same file, lists the
// pending timers for tests.
interface nsITimer {
  /** Its delay in ms; setting it on a pending timer reschedules it. */
  delay: number;
  /** A TYPE_* constant (TYPE_ONE_SHOT, the repeating ones). */
  type: number;
  /** The callback's name, for logs. */
  readonly name: string;
}
// engine/browser/components/tabbrowser/AsyncTabSwitcher.sys.mjs
interface AsyncTabSwitcher {
  /** The TAB_SWITCH_TIMEOUT timer of the tab it loads, null while it loads none. */
  readonly loadTimer: nsITimer | null;
}

// engine/toolkit/content/widgets/browser-custom-element.mjs: whether a remote browser's page
// paints (its remote tab's renderLayers) and has painted layers to show (hasLayers); a browser in
// the parent process reads docShellIsActive for both.
interface MozBrowser {
  renderLayers: boolean;
  readonly hasLayers: boolean;
}

// engine/xpcom/components/nsICategoryManager.idl: a category's entries, as an nsISimpleEnumerator
// (iterable in JS, engine/xpcom/ds/nsISimpleEnumerator.idl) of nsICategoryEntry.
interface nsICategoryEntry {
  readonly entry: string;
  readonly value: string;
}
interface nsICategoryManager {
  enumerateCategory(category: string): Iterable<nsICategoryEntry>;
  /** Throws NS_ERROR_NOT_AVAILABLE when there is no such entry. */
  getCategoryEntry(category: string, entry: string): string;
}

// engine/toolkit/components/commandlines/nsICommandLine.idl
interface nsICommandLine extends nsISupports {
  /** The arguments not handled yet. */
  readonly length: number;
  /** A handler set it: the browser's own handler opens nothing for the line. */
  preventDefault: boolean;
  /** The flag's index among the arguments, -1 when it is not there. */
  findFlag(flag: string, caseSensitive: boolean): number;
}
// engine/js/xpconnect/idl/xpccomponents.idl: a command line as another process hands one over;
// `state` is an nsICommandLine STATE_* constant.
interface XPCComponentsUtils {
  createCommandLine(args: string[], workingDir: nsIFile | null, state: number): nsISupports;
}

// engine/dom/webidl/Window.webidl (chrome-only): opens a window, passing `extraArguments` to it
// as its arguments.
interface Window {
  openDialog(
    url?: string,
    name?: string,
    options?: string,
    ...extraArguments: unknown[]
  ): Window | null;
}

// engine/browser/base/content/utilityOverlay.js (URILoadingHelper.openLinkIn): opens a URL as a
// link does, with the opener's principal and container.
interface BrowserWindow {
  openLinkIn(
    url: string,
    where: string,
    params: { inBackground?: boolean; triggeringPrincipal?: nsIPrincipal; userContextId?: number },
  ): void;
}

// engine/dom/chrome-webidl/XULElement.webidl: a XUL element has click(), and its `dataset`
// (XULElement includes HTMLOrSVGOrMathMLElement, engine/dom/webidl/Element.webidl).
interface XULElement {
  readonly dataset: DOMStringMap;
  click(): void;
}

// engine/browser/components/tabbrowser/content/browser-allTabsMenu.js: the List All Tabs panel
// of a browser window. `canOpen` is false while #alltabs-button is not visible;
// initElements() makes the panel's view from its template.
interface BrowserWindow {
  readonly gTabsPanel: {
    readonly canOpen: boolean;
    initElements(): void;
    hideAllTabsPanel(): void;
  };
}

// engine/browser/base/content/browser.js (XULBrowserWindow): `overLink` is the URL the window's
// link preview (the status panel) shows for the link under the pointer or focus, "" for none;
// setOverLink sets it as a hover does.
interface BrowserWindow {
  readonly XULBrowserWindow: {
    readonly overLink: string;
    setOverLink(url: string): void;
  };
}

// engine/browser/base/content/browser.js (a lazy getter, `new CustomizeMode(window)`) and
// engine/browser/components/customizableui/CustomizeMode.sys.mjs: the window's customize mode.
// Both return at once; "customizationready" and "aftercustomization" on gNavToolbox tell the end.
interface BrowserWindow {
  readonly gCustomizeMode: {
    enter(aEntryPoint?: string): void;
    exit(): void;
  };
}

// engine/browser/components/tabbrowser/content/tabs.mjs (MozTabbrowserTabs, the
// <tabs id="tabbrowser-tabs"> element that gBrowser.tabContainer is): `verticalMode` is true
// while its orient attribute is "vertical".
interface MozTabbrowserTabs extends Element {
  selectedIndex: number;
  readonly verticalMode: boolean;
}

// engine/dom/webidl/Window.webidl (the ChromeWindow part): the values of `windowState`.
interface ChromeWindow {
  readonly STATE_MAXIMIZED: number;
  readonly STATE_NORMAL: number;
  readonly STATE_FULLSCREEN: number;
}

// engine/dom/interfaces/base/nsIDOMWindowUtils.idl: an element's box as last laid out, without
// a layout flush.
interface nsIDOMWindowUtils {
  getBoundsWithoutFlushing(element: Element): DOMRect;
}

// engine/xpcom/io/nsIFile.idl: `type` is NORMAL_FILE_TYPE or DIRECTORY_TYPE; `directoryEntries`
// is an nsIDirectoryEnumerator (engine/xpcom/io/nsIDirectoryEnumerator.idl), which JS iterates
// as files (engine/xpcom/ds/nsISimpleEnumerator.idl, its JS iterator).
interface nsIFile {
  create(type: number, permissions: number, skipAncestors?: boolean): void;
  remove(recursive: boolean): void;
  readonly directoryEntries: Iterable<nsIFile>;
}

// engine/js/xpconnect/idl/xpccomponents.idl (nsIXPCComponents_Utils): a garbage collection and
// a cycle collection, now.
interface XPCComponentsUtils {
  forceGC(): void;
  forceCC(): void;
}

// engine/toolkit/components/urlformatter/nsIURLFormatter.idl: a URL pref's value with its
// %VERSION%, %OS%, %LOCALE% and other variables filled in ("about:blank" for a pref without a
// value); Services.urlFormatter is its service (the folder's components.conf, js_name).
interface nsIURLFormatter {
  formatURLPref(pref: string): string;
  /** The same for a URL given as a string. */
  formatURL(format: string): string;
}
interface FirefoxServices {
  urlFormatter: nsIURLFormatter;
}

// engine/dom/chrome-webidl/XULPopupElement.webidl: opens the popup at a screen position, as a
// context menu when `isContextMenu` is true.
interface XULPopupElement {
  openPopupAtScreen(
    x?: number,
    y?: number,
    isContextMenu?: boolean,
    triggerEvent?: Event | null,
  ): void;
}

// engine/xpcom/ds/nsIPersistentProperties2.idl: a string property, which throws for a key it
// does not have.
interface nsIPersistentProperties {
  getStringProperty(key: string): string;
}
// engine/accessible/interfaces/nsIAccessible.idl: an element as assistive technology sees it.
// `role` is an nsIAccessibleRole constant; getState fills `value` of its two out parameters with
// nsIAccessibleStates bits; `attributes` are its object attributes (`live`, `level`, `xml-roles`).
// `name` and `description` are null for an accessible without one (a void string,
// engine/accessible/generic/LocalAccessible.cpp).
interface nsIAccessible extends nsISupports {
  readonly name: string | null;
  readonly description: string | null;
  readonly role: number;
  readonly attributes: nsIPersistentProperties;
  getState(state: { value?: number }, extraState: { value?: number }): void;
}
// engine/accessible/interfaces/nsIAccessibilityService.idl: the accessible of a DOM node, null
// for a node that has none (one that is not rendered, or is hidden from the accessible tree).
interface nsIAccessibilityService {
  getAccessibleFor(node: Node): nsIAccessible | null;
}

// engine/toolkit/content/widgets/popupnotification.js (MozPopupNotification): a prompt in the
// notification panel; PopupNotifications sets `notification` when it shows one in it
// (PopupNotifications.sys.mjs, _refreshPanel).
interface MozPopupNotification {
  readonly notification: PopupNotification;
}
// engine/browser/base/content/browser-addons.js (MozAddonInstalledNotification): the app menu's
// "<name> was added" notice. `pinExtensionEl` is its "Pin extension to toolbar" <checkbox>
// (engine/browser/components/customizableui/content/panelUI.inc.xhtml; `checked` is
// engine/toolkit/content/widgets/checkbox.js).
interface MozAddonInstalledNotification extends MozPopupNotification {
  readonly pinExtensionEl: XULElement & { checked: boolean };
}

// engine/dom/webidl/Window.webidl (chrome-only): runs `callback` once no style or layout flush
// is pending, and resolves with what it returns.
interface Window {
  promiseDocumentFlushed<T>(callback: () => T): Promise<T>;
}

// engine/browser/components/customizableui/CustomizableUI.sys.mjs: a customizable toolbar that
// overflows has its OverflowableToolbar as `overflowable` (registerToolbarNode sets it, and
// unregistering the toolbar's window sets it back to null); isHandlingOverflow() is true while
// it moves items to or from the overflow menu.
interface OverflowableToolbarElement extends XULElement {
  readonly overflowable: { isHandlingOverflow(): boolean } | null;
}

// engine/browser/components/tabbrowser/content/tab.mjs: the tab that opened this one, which
// closing this one selects again; null without one, or once the owner is closing.
interface MozTabbrowserTab {
  owner: MozTabbrowserTab | null;
  /** Sets `lastAccessed`, now when no time is given (tab.mjs). */
  updateLastAccessed(aDate?: number): void;
}

// The pdf.js viewer's own objects, which a test reads past the Xray wrapper
// (`content.wrappedJSObject`, untyped by nature): only the members the tests read, set or call.
// Lines are those of engine/toolkit/components/pdfjs/content/web/viewer.mjs.

/** `class EventBus` (line 1293): `dispatch` (1324) calls the listeners of `eventName`. */
interface PdfJsEventBus {
  dispatch(eventName: string, data?: object): void;
}
/** `class PDFViewer` (line 13365). */
interface PdfJsViewer {
  /** 13476: the page views it holds. */
  readonly pagesCount: number;
  /** 13547: the current page's label, null for a document without page labels. */
  readonly currentPageLabel: string | null;
  /** 13568: 1 while the scale is unknown. */
  readonly currentScale: number;
  /** 13582 and 13585: a number as text or a named fit; null until a scale is set (14122). */
  get currentScaleValue(): string | null;
  set currentScaleValue(value: string);
  /** 13593 and 13596: 0, 90, 180 or 270. */
  pagesRotation: number;
  /** 14611 */
  readonly isInPresentationMode: boolean;
  /** 14754 and 14757: ScrollMode (VERTICAL 0, PAGE 3). */
  scrollMode: number;
  /** 14797 and 14800: SpreadMode (NONE 0, ODD 1, EVEN 2). */
  spreadMode: number;
  /** 13636: settles once every page is fetched; null while no document is open. */
  readonly pagesPromise: Promise<void> | null;
}
/**
 * `class PDFDocumentProxy` (engine/toolkit/components/pdfjs/content/build/pdf.mjs, line 15353):
 * `getOutline` (15421) resolves with the outline's top entries, null for a document without one;
 * `getData` (15441) with the document's bytes; `cachedPageNumber` (15456) gives a page reference's
 * number once pdf.js has fetched that page, null before; `getDestination` (15391) resolves a
 * named destination to its explicit one, null when the name is not in the document.
 */
interface PdfJsDocument {
  getOutline(): Promise<object[] | null>;
  getDestination(name: string): Promise<unknown[] | null>;
  getData(): Promise<Uint8Array>;
  cachedPageNumber(ref: object): number | null;
}
/** `class ViewsManager` (line 17218), pdf.js's sidebar: `isOpen` is its own field (17255). */
interface PdfJsViewsManager {
  readonly isOpen: boolean;
}
/**
 * `const PDFViewerApplication` (line 17587). Its parts are null (17594 to 17617) until the viewer
 * has initialised them (`eventBus` 17785, `pdfViewer` 17933, `viewsManager` 18086, which a viewer
 * without a sidebar never makes) or, for `pdfDocument`, while no document is open.
 */
interface PdfJsApplication {
  readonly pdfDocument: PdfJsDocument | null;
  readonly pdfViewer: PdfJsViewer | null;
  readonly viewsManager: PdfJsViewsManager | null;
  readonly eventBus: PdfJsEventBus | null;
  /** 18197: 0 while no document is open. */
  readonly pagesCount: number;
  /** 18200 and 18203: the current page's number, from 1. */
  page: number;
  /** 18331: opens another document in the same viewer, here from its bytes. */
  open(args: { data: Uint8Array }): Promise<void>;
}
/** The viewer's window (viewer.mjs sets `window.PDFViewerApplication`), with its own globals. */
type PdfJsWindow = typeof globalThis & { readonly PDFViewerApplication: PdfJsApplication };

// engine/js/xpconnect/idl/xpccomponents.idl: exportFunction returns a forwarder in the target's
// compartment that calls `fn` with the same arguments (cloned) and hands back its result, so a
// test that gives it to the page keeps the function's own signature. The forwarder leaves `this`
// unbound: `fn` must not use it, which `F` cannot say. `defineAs` also sets the forwarder on
// `target` under that name.
interface XPCComponentsUtils {
  exportFunction<F extends Function>(fn: F, target: object, options?: { defineAs?: string }): F;
}

// Firefox's import wizard, as Settings shows it in its <dialog id="migrationWizardDialog">
// (engine/browser/components/preferences/preferences.xhtml): the parts of
// engine/browser/components/migration/content/migration-wizard.mjs (MigrationWizard) that the
// wizard tests reach through its shadow root.

/**
 * A browser and profile in the wizard's list: a <panel-item> the wizard gives the migrator's
 * `profile` (migration-wizard.mjs line 686), null for a browser without profiles.
 */
interface MigrationWizardItem extends HTMLElement {
  readonly profile?: { readonly id: string; readonly name: string } | null;
}
/**
 * The wizard's <button id="browser-profile-selector">, which opens the list.
 * #onBrowserProfileSelectionChanged (line 513) sets `selectedPanelItem`, so it is undefined
 * until the wizard has chosen its first browser.
 */
interface MigrationWizardSelector extends HTMLButtonElement {
  readonly selectedPanelItem?: MigrationWizardItem;
}
/**
 * engine/toolkit/content/widgets/panel-list/panel-list.mjs (PanelList), the wizard's list of
 * browsers, inside a XUL <panel> in a chrome document (migration-wizard.mjs line 493): `open`
 * (line 80) is its `open` attribute.
 */
interface PanelListElement extends HTMLElement {
  open: boolean;
}
/**
 * Settings' window (engine/browser/components/preferences/main.js, `var gMainPane`, line 598):
 * showMigrationWizardDialog (line 1498) opens the wizard's dialog, making the wizard on first
 * use.
 */
type PreferencesWindow = Window &
  typeof globalThis & {
    readonly gMainPane: {
      showMigrationWizardDialog(options?: { closeTabWhenDone?: boolean }): Promise<void>;
    };
  };

// engine/browser/components/passwordmgr/content/login-doorhanger-username-field.mjs
// (LoginDoorhangerUsernameField): the save-password prompt's username field, a MozInputText
// (engine/toolkit/content/widgets/moz-input-text/moz-input-text.mjs), whose `value` is its
// text (MozBaseInputElement's property, engine/toolkit/content/widgets/lit-utils.mjs).
interface LoginDoorhangerUsernameField extends HTMLElement {
  value: string;
}

// Fluent, as chrome code formats strings with it: engine/dom/webidl/Localization.webidl,
// engine/dom/webidl/DOMLocalization.webidl, engine/dom/chrome-webidl/DocumentL10n.webidl,
// engine/dom/chrome-webidl/L10nRegistry.webidl and engine/dom/chrome-webidl/Fluent.webidl.

/** A resource's path, or the path and whether it may be missing (L10nRegistry.webidl). */
type L10nResourceId = string | { path: string; _optional?: boolean };
/** A message's id and arguments (Localization.webidl, L10nIdArgs); both are null by default. */
interface L10nIdArgs {
  id?: string | null;
  args?: L10nArgs | null;
}
/** Localization.webidl (L10nMessage): `value` and `attributes` are null for a message without. */
interface L10nMessage {
  readonly value: string | null;
  readonly attributes: { readonly name: string; readonly value: string }[] | null;
}
/**
 * Localization.webidl: formats messages from `resourceIds`; `sync` true allows the *Sync
 * methods. A message it cannot find is null in the lists it returns.
 */
interface Localization {
  formatValue(id: string, args?: L10nArgs): Promise<string | null>;
  formatMessages(keys: (string | L10nIdArgs)[]): Promise<(L10nMessage | null)[]>;
  formatMessagesSync(keys: (string | L10nIdArgs)[]): (L10nMessage | null)[];
}
declare var Localization: {
  prototype: Localization;
  new (
    resourceIds: L10nResourceId[],
    sync?: boolean,
    registry?: L10nRegistry,
    locales?: string[],
  ): Localization;
};
/** DOMLocalization.webidl: a Localization that translates elements by their data-l10n-id. */
interface DOMLocalization extends Localization {
  /** An element's data-l10n-id and data-l10n-args (L10nIdArgs). */
  getAttributes(element: Element): { id: string | null; args: L10nArgs | null };
  translateElements(elements: Element[]): Promise<void>;
}
/** DocumentL10n.webidl: a document's DOMLocalization (`document.l10n`). */
interface DocumentL10n extends DOMLocalization {}
/** Fluent.webidl: a message's pattern, which only FluentBundle.formatPattern reads. */
interface FluentPattern {}
/** Fluent.webidl (FluentMessage): `value` is null for a message with attributes only. */
interface FluentMessage {
  readonly value: FluentPattern | null;
  readonly attributes: Record<string, FluentPattern>;
}
/** Fluent.webidl: a parsed .ftl source. */
interface FluentResource {}
declare var FluentResource: { prototype: FluentResource; new (source: string): FluentResource };
/** Fluent.webidl: getMessage is null for an id the bundle does not have. */
interface FluentBundle {
  addResource(resource: FluentResource, options?: { allowOverrides?: boolean }): void;
  getMessage(id: string): FluentMessage | null;
  formatPattern(pattern: FluentPattern, args?: L10nArgs | null, errors?: object): string;
}
/** L10nRegistry.webidl (FluentBundleIterator): `value` is null once `done`. */
interface FluentBundleIterator {
  next(): { value: FluentBundle | null; done: boolean };
}
/** L10nRegistry.webidl */
interface L10nRegistry {
  generateBundlesSync(locales: string[], resourceIds: L10nResourceId[]): FluentBundleIterator;
}
declare var L10nRegistry: { getInstance(): L10nRegistry };

// engine/intl/strres/nsIStringBundle.idl: a .properties bundle. GetStringFromName throws for a
// name the bundle does not have; getSimpleEnumeration lists its strings as nsIPropertyElement
// (engine/xpcom/ds/nsIPersistentProperties2.idl), iterable in JS
// (engine/xpcom/ds/nsISimpleEnumerator.idl).
interface nsIPropertyElement {
  readonly key: string;
  readonly value: string;
}
interface nsIStringBundle {
  GetStringFromName(name: string): string;
  getSimpleEnumeration(): Iterable<nsIPropertyElement>;
}
interface nsIStringBundleService {
  createBundle(urlSpec: string): nsIStringBundle;
}

// engine/browser/components/tabbrowser/NewTabPagePreloading.sys.mjs, a browser window global
// (engine/browser/base/content/browser.js): removes the window's preloaded new-tab browser, if
// it has one.
declare var NewTabPagePreloading: { removePreloadedBrowser(window: Window): void };

// engine/browser/components/sidebar/sidebar-history.mjs (SidebarHistory): the History sidebar's
// <sidebar-history>. Its constructor makes `controller`, so it is undefined until the element is
// upgraded. engine/browser/components/firefoxview/HistoryController.sys.mjs: isHistoryPending is
// true until the history has loaded; profileAge, in days, decides the import promo.
interface SidebarHistoryElement extends HTMLElement {
  readonly controller?: { readonly isHistoryPending: boolean; profileAge: number };
}

// engine/toolkit/components/extensions/ExtensionXPCShellUtils.sys.mjs (ExtensionWrapper): what
// ExtensionTestUtils.loadExtension returns, a test extension. startup() and unload() reject when
// the extension is not in the state they start from; awaitMessage resolves with the first
// argument the extension sent with `msg` (browser.test.sendMessage), undefined without one.
interface ExtensionWrapper {
  startup(): Promise<unknown>;
  unload(): Promise<void>;
  awaitMessage(msg: string): Promise<unknown>;
}
// The WebExtension API a test extension's own scripts see as their global `browser`: the members
// they call. runtime.getBrowserInfo resolves with a BrowserInfo
// (engine/toolkit/components/extensions/schemas/runtime.json); test.sendMessage is
// engine/toolkit/components/extensions/schemas/test.json's, which awaitMessage receives.
interface WebExtensionApi {
  readonly runtime: {
    getBrowserInfo(): Promise<{ name: string; vendor: string; version: string; buildID: string }>;
  };
  // engine/browser/components/extensions/schemas/tabs.json's events; listeners' arguments unread.
  readonly tabs: {
    readonly onActivated: { addListener(listener: () => void): void };
    readonly onRemoved: { addListener(listener: () => void): void };
  };
  readonly test: { sendMessage(msg: string, ...args: unknown[]): void };
}

// engine/netwerk/test/httpserver/nsIHttpServer.idl, as httpd.sys.mjs implements it (HttpServer of
// resource://testing-common/httpd.sys.mjs): a test's HTTP server, a request it is handed and the
// response a handler writes. httpd takes a plain function as the handler (it wraps one as
// nsIHttpRequestHandler).
interface nsIHttpRequest {
  readonly method: string;
  /** The Host header's name, without its port. */
  readonly host: string;
  readonly path: string;
  readonly queryString: string;
  readonly httpVersion: string;
  /** Throws NS_ERROR_NOT_AVAILABLE for a header the request does not have. */
  getHeader(fieldName: string): string;
  hasHeader(fieldName: string): boolean;
  readonly bodyInputStream: nsIInputStream;
}
interface nsIHttpResponse {
  setStatusLine(httpVersion: string, statusCode: number, description: string): void;
  setHeader(name: string, value: string, merge?: boolean): void;
  write(data: string): void;
  /** The response is sent when the handler calls finish(), not when it returns. */
  processAsync(): void;
  finish(): void;
}
interface nsIHttpServerIdentity {
  // Each throws NS_ERROR_NOT_INITIALIZED until the server is started.
  readonly primaryScheme: string;
  readonly primaryHost: string;
  readonly primaryPort: number;
}
interface nsIHttpServer {
  /** -1 picks a free port. */
  start(port: number): void;
  stop(callback: () => void): void;
  registerPathHandler(
    path: string,
    handler: ((request: nsIHttpRequest, response: nsIHttpResponse) => void) | null,
  ): void;
  readonly identity: nsIHttpServerIdentity;
}

// engine/dom/chrome-webidl/InspectorUtils.webidl: a node's children, with its anonymous content
// (a password field's reveal button) when `showingAnonymousContent` is true, and the style rules
// that match an element (getMatchingCSSRules, its optional pseudo and flags left out). The
// pseudo-class locks are in types/firefox.d.ts, which the product uses.
interface InspectorUtilsNamespace {
  /** The rules that match `element`, and the declarations of its style attribute. */
  getMatchingCSSRules(element: Element): (CSSRule | object)[];
  getChildrenForNode(
    node: Node,
    showingAnonymousContent: boolean,
    includeAssignedNodes: boolean,
  ): Node[];
}

// engine/toolkit/content/globalOverlay.js, loaded in the browser window: runs `command` on the
// focused element's controller, if it has one that is enabled.
declare function goDoCommand(command: string): void;

// engine/dom/webidl/ServiceWorkerGlobalScope.webidl, Clients.webidl, ExtendableEvent.webidl and
// FetchEvent.webidl: what a test's service worker uses of its global and of the events it gets
// (TypeScript's DOM library has none of them). respondWith takes a Response or a promise of one:
// WebIDL resolves a plain value.
interface ServiceWorkerGlobalScope {
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
}
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

// engine/toolkit/content/widgets/moz-checkbox/moz-checkbox.mjs (MozCheckbox, a Lit element, as
// Settings' checkboxes are): `updateComplete` is Lit's ReactiveElement promise, resolved once
// the pending render is done.
interface MozCheckboxElement extends HTMLElement {
  checked: boolean;
  readonly updateComplete: Promise<boolean>;
}

// engine/netwerk/base/nsIURI.idl: the path with its query and fragment.
interface nsIURI {
  readonly pathQueryRef: string;
}

// engine/dom/interfaces/base/nsIDOMProcessParent.idl: a content process, as a window global's
// `domProcess` gives it (types/firefox.d.ts declares only its remote type there).
interface DOMProcessParent {
  readonly remoteType: string | null;
  readonly childID: number;
}

// engine/dom/chrome-webidl/MessageManager.webidl (MessageBroadcaster): Services.ppmm, the parent
// process's message manager. releaseCachedProcesses ends the content processes kept alive after
// their last tab (dom.ipc.keepProcessesAlive.*).
interface FirefoxServices {
  readonly ppmm: { releaseCachedProcesses(): void };
}

// engine/toolkit/content/widgets/browser-custom-element.mjs: the remote type of the process the
// browser's page runs in (its context's currentRemoteType, "" for a page in the parent; undefined
// without a context), and its back button's command.
interface MozBrowser {
  readonly remoteType: string | undefined;
  goBack(requireUserInteraction?: boolean): void;
}

// engine/netwerk/base/nsIRequest.idl: a load in progress; `status` is a failure code once it
// failed (NS_OK until then).
interface nsIRequest {
  readonly status: number;
  suspend(): void;
  resume(): void;
  cancel(status: number): void;
}

// engine/toolkit/components/downloads/Downloads.sys.mjs, DownloadList.sys.mjs and
// DownloadCore.sys.mjs: the downloads module as the tests use it, which their import of it gives
// (types/mochitest/firefox-test-modules.d.ts).
// The list kinds are strings ("{Downloads.PUBLIC}").
interface DownloadsApi {
  readonly PUBLIC: string;
  readonly PRIVATE: string;
  readonly ALL: string;
  getList(kind: string): Promise<FirefoxDownloadList>;
  /** `properties` as Download's serializable form: `source` and `target` are a URL or path
   * string, or an object with one. */
  createDownload(properties: object): Promise<FirefoxDownload>;
}
interface FirefoxDownloadList {
  getAll(): Promise<FirefoxDownload[]>;
  add(download: FirefoxDownload): Promise<void>;
  remove(download: FirefoxDownload): Promise<void>;
  /** Calls onDownloadAdded at once for every download already in the list. */
  addView(view: DownloadListView): void;
  removeView(view: DownloadListView): void;
}
interface DownloadListView {
  onDownloadAdded?(download: FirefoxDownload): void;
  onDownloadChanged?(download: FirefoxDownload): void;
  onDownloadRemoved?(download: FirefoxDownload): void;
}
// The members the tests read beyond the product's (types/firefox.d.ts). `error` is a
// DownloadError once the download failed.
interface FirefoxDownload {
  readonly succeeded: boolean;
  readonly canceled: boolean;
  readonly hasProgress: boolean;
  readonly error: DownloadError | null;
  /** A `.part` file holds bytes kept after a pause (tryToKeepPartialData). */
  readonly hasPartialData: boolean;
  /** Blocked by a verdict, with its bytes kept for the user to unblock. */
  readonly hasBlockedData: boolean;
  /** Its file was deleted through Firefox's "Delete" (DownloadsCommon). */
  readonly deleted: boolean;
  /** Resolves once it succeeded; rejects with its DownloadError when it fails. */
  start(): Promise<void>;
  cancel(): Promise<void>;
  /** Lets a download blocked with its data kept finish; resolves once it succeeded. */
  unblock(): Promise<void>;
  refresh(): Promise<void>;
}
// The product declares DownloadError (types/firefox.d.ts); the tests also read becauseBlocked.
interface DownloadError {
  readonly becauseBlocked?: boolean;
}

// engine/uriloader/exthandler/nsIHandlerService.idl (nsIHandlerInfo) and nsIMIMEInfo.idl: how
// Firefox handles a type; `preferredAction` is one of nsIHandlerInfo's action constants.
interface nsIHandlerInfo {
  preferredAction: number;
  alwaysAskBeforeHandling: boolean;
}
interface nsIMIMEInfo extends nsIHandlerInfo {}

// engine/toolkit/modules/FileUtils.sys.mjs, a global of the browser window (browser.js's lazy
// getters): `File` makes an nsIFile for an absolute path.
declare var FileUtils: { File: new (path: string) => nsIFile };

// engine/toolkit/content/contentAreaUtils.js, loaded in the browser window: Save Page As for the
// page in `browser`.
declare function saveBrowser(browser: MozBrowser, skipPrompt?: boolean): void;

// engine/widget/nsIDragSession.idl: what a test sets on a drag session it started.
interface nsIDragSession {
  sourceWindowContext: WindowGlobalParent | null;
  triggeringPrincipal: nsIPrincipal | null;
  endDragSession(doneDrag: boolean, keyModifiers?: number): void;
}

// engine/dom/webidl/DataTransfer.webidl (chrome-only part).
interface DataTransfer {
  mozSetDataAt(format: string, data: unknown, index: number): void;
}

// engine/netwerk/base/nsILoadInfo.idl, engine/netwerk/cookie/nsICookieJarSettings.idl and
// engine/netwerk/protocol/http/nsIHttpChannel.idl: the cookie jar settings and the referrer the
// recorded-apis probes give a channel the parent makes.
interface nsILoadInfo {
  cookieJarSettings: nsICookieJarSettings;
}
interface nsICookieJarSettings extends nsISupports {
  initWithURI(uri: nsIURI, isPrivate: boolean): void;
}
interface nsIHttpChannel {
  referrerInfo: nsIReferrerInfo | null;
}
