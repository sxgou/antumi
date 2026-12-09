import { common, Want } from '@kit.AbilityKit';
import { webSocket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { BrowserBridgeEndpoint } from '../host/HostClient';
import { externalUrlAllowed } from '../host/ExternalLink';

// The shell's half of the browser bridge: it holds the tabs, drives them, and answers the site gate,
// while core relays between the two and knows nothing of what a tab shows.
//
// A tab's page is given a controller and nothing else. No proxy is registered for it, so a page can
// never call back into native code, and the shell stays on the far side of every address it loads.

const DEFAULT_URL = 'about:blank';
// A check nobody answered is dropped rather than held forever: the tab simply stays where it is,
// which is what a refusal would have done anyway.
const GATE_TIMEOUT_MS = 25000;
// One userInput frame per typing burst, so a held key does not turn into a flood of frames.
const INPUT_QUIET_MS = 500;

// A name that is plainly a local server, the rule the protocol's own address normalisation uses.
// LOCAL_NAME reads a name as it was typed, brackets and all; LOCAL_HOST reads one already stripped of
// them, so the two write the IPv6 loopback differently on purpose.
const LOCAL_NAME = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/i;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|::1|0\.0\.0\.0)$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export interface BrowserViewport {
  width: number;
  height: number;
}

// Where the panel holding the tabs sits on screen, and the size of the page inside it. The renderer
// measures the panel and sends the numbers; the host keeps them, so the page layer draws from them.
export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// What the page layer sees of one tab, and what goes back over the wire in its place.
export interface BrowserTabView {
  id: string;
  conversationId: string | null;
  userOwned?: boolean;
  url: string;
  title: string;
  loading: boolean;
  active: boolean;
  viewport: BrowserViewport | null;
  createdAt: number;
}

// How the renderer's word about the panel reaches the host: the renderer measures the panel and reports
// what it did, and the page layer draws from what the host was told. An id that names no tab is the
// renderer putting the panel away, and an empty rect is the panel having no size.
//
// A class rather than an interface because ArkTS has no object literals to fill one in: the shell builds
// this around the host it already holds, and nothing here reads back.
export class BrowserOverlay {
  private readonly host: BrowserHost;

  constructor(host: BrowserHost) {
    this.host = host;
  }

  show(tabId: string | null): void {
    this.host.show(tabId === null ? '' : tabId);
  }

  bounds(rect: BrowserRect): void {
    this.host.bounds(rect);
  }

  occluded(occluded: boolean): void {
    this.host.occlusion(occluded);
  }
}

// A frame in names the method, its id and its params. The id and the method are what every frame must
// carry; the params are one interface holding every method's, so a key one of them does not read is
// simply absent rather than an error.
interface WireIn {
  id: number;
  method: string;
  params?: WireParams;
}

interface WireParams {
  conversationId?: string;
  url?: string;
  tabId?: string;
  to?: WireNavigateTo;
  viewport?: WireViewport;
  checkId?: string;
  allow?: boolean;
}

interface WireNavigateTo {
  url?: string;
  history?: string;
}

interface WireViewport {
  width?: number;
  height?: number;
}

// A frame out names the request it answers, then carries either a result or an error. Each method's
// result is its own shape, so the shapes are declared apart and a method only ever builds its own.
interface WireOut {
  id: number;
  result?: WireResult;
  error?: WireOutError;
}

interface WireOutError {
  reason: string;
  message: string;
}

type WireResult = WireOk | WireStatus | WireTabs | WireNavigation | BrowserTabView;

interface WireOk {
  ok: boolean;
}

interface WireStatus {
  state: string;
  running: boolean;
}

interface WireTabs {
  tabs: BrowserTabView[];
}

interface WireNavigation {
  tab: BrowserTabView;
  outcome: string;
  snapshot: string | null;
}

// An event out names itself, and carries only the fields its own event needs.
interface WireEvent {
  event: string;
  status?: WireStatus;
  tabs?: BrowserTabView[];
  checkId?: string;
  tabId?: string;
  conversationId?: string | null;
  host?: string;
  url?: string;
}

// A navigation the gate is holding while the user decides.
interface GateCheck {
  checkId: string;
  tabId: string;
  conversationId: string | null;
  url: string;
  timer: number;
}

// One tab as the shell holds it: what the page layer sees, and the handle that drives it. The address
// the tab was opened at never changes with the page's own navigation, so a rebuild always starts at it.
class TabEntry {
  readonly view: BrowserTabView;
  readonly controller: webview.WebviewController;
  readonly initialUrl: string;

  constructor(view: BrowserTabView, controller: webview.WebviewController) {
    this.view = view;
    this.controller = controller;
    this.initialUrl = view.url === '' ? DEFAULT_URL : view.url;
  }
}

function schemeOf(url: string): string {
  const trimmed = url.trim();
  const at = trimmed.indexOf(':');
  if (at <= 0) return '';
  return trimmed.substring(0, at).toLowerCase();
}

// An address the user typed without a scheme of its own goes where every address bar sends it: a name
// that is plainly a local server is http, and everything else is https.
function withScheme(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return DEFAULT_URL;
  if (SCHEME.test(trimmed)) return trimmed;
  return LOCAL_NAME.test(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
}

// The address a gate decides on, without credentials, path or port, and always lower-cased: the same
// hostname core's own normalisation would read out of the address, brackets and all around an IPv6 host.
// The userinfo is stripped only inside the authority, so an @ in a path cannot cut the host short.
function hostOf(url: string): string {
  const withoutScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const authority = withoutScheme.split(/[/?#]/)[0];
  const at = authority.lastIndexOf('@');
  const host = (at === -1 ? authority : authority.substring(at + 1)).toLowerCase();
  const colon = host.indexOf(':');
  if (host.startsWith('[')) {
    const close = host.indexOf(']');
    return close === -1 ? host : host.substring(0, close + 1);
  }
  return colon === -1 ? host : host.substring(0, colon);
}

// The same rule the desktop's site gate uses: an address from one of these is the shell's own, and
// never a site the user has to allow.
function isLocalHost(url: string): boolean {
  const name = hostOf(url).replace(/^\[|\]$/g, '');
  return LOCAL_HOST.test(name) || name.endsWith('.localhost') || name.endsWith('.test');
}

// What the page layer reports as the panel's size. Only a size a page can be drawn in at all is kept:
// a zero, a fraction or a number off the panel's ends is no report of a panel at all.
const MIN_VIEWPORT_WIDTH = 320;
const MAX_VIEWPORT_WIDTH = 3840;
const MIN_VIEWPORT_HEIGHT = 240;
const MAX_VIEWPORT_HEIGHT = 2160;

// No size sent is no size to keep, so an absent report and a rejected one answer the same: nothing.
function checkedViewport(raw: WireViewport | null | undefined): BrowserViewport | null {
  if (raw === null || raw === undefined) return null;
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < MIN_VIEWPORT_WIDTH || width > MAX_VIEWPORT_WIDTH) return null;
  if (height < MIN_VIEWPORT_HEIGHT || height > MAX_VIEWPORT_HEIGHT) return null;
  return { width, height };
}

// A frame in is an error or a payload, and the payload arrives as bytes; a page can ask for an address
// by hand, and the shell must not become a way into a site the user has not allowed.
function decodeText(bytes: ArrayBuffer): string {
  return new util.TextDecoder().decodeToString(new Uint8Array(bytes));
}

export class BrowserHost {
  private readonly context: common.UIAbilityContext;
  private socket: webSocket.WebSocket | null = null;
  private phase: string = 'app-closed';
  private entries: TabEntry[] = [];
  // Addresses a gate has already let through, so the load that follows is not gated a second time.
  private bypass: string[] = [];
  private checks: GateCheck[] = [];
  private lastInput = 0;
  // The panel the renderer draws around the tabs, and the one tab of them it shows.
  private shownId: string = '';
  private panel: BrowserRect = { x: 0, y: 0, width: 0, height: 0 };
  private panelOccluded: boolean = false;
  // The tabs and the panel are one thing to the page layer, so one callback says when either moved.
  private onPanel: () => void = () => {};

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  // --- what the page layer asks for ----------------------------------------------------------------------------

  setOnChanged(callback: () => void): void {
    this.onPanel = callback;
  }

  tabs(): BrowserTabView[] {
    return this.entries.map((entry: TabEntry): BrowserTabView => entry.view);
  }

  // Whether a connection to core's browser endpoint is held right now, so a poll can tell a live
  // bridge from one whose socket has gone away without asking the socket itself.
  connected(): boolean {
    return this.socket !== null;
  }

  shown(): string {
    return this.shownId;
  }

  rect(): BrowserRect {
    return this.panel;
  }

  occluded(): boolean {
    return this.panelOccluded;
  }

  // The renderer reports what the panel did, and the host remembers it. An id that names no tab is the
  // panel being put away, so the flag goes with it rather than stranding a hidden panel.
  show(id: string): void {
    this.shownId = id;
    if (id === '') this.panelOccluded = false;
    this.announce();
  }

  bounds(rect: BrowserRect): void {
    this.panel = rect;
    this.announce();
  }

  occlusion(on: boolean): void {
    this.panelOccluded = on;
    this.announce();
  }

  controllerFor(id: string): webview.WebviewController {
    const entry = this.find(id);
    return entry === null ? new webview.WebviewController() : entry.controller;
  }

  // The address the tab was opened at, never the one a link inside it navigated to: a rebuild starts
  // the tab where the user's address put it, and an in-page navigation does not move that address.
  srcFor(id: string): string {
    const entry = this.find(id);
    return entry === null ? DEFAULT_URL : entry.initialUrl;
  }

  // --- the page's own callbacks --------------------------------------------------------------------------------

  pageBegin(tabId: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.view.loading = true;
    this.announceTabs();
  }

  pageTitle(tabId: string, title: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.view.title = title;
    this.announceTabs();
  }

  pageEnd(tabId: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.view.loading = false;
    const current = entry.controller.getUrl();
    entry.view.url = current === '' ? entry.view.url : current;
    this.announceTabs();
  }

  // A tap or a keystroke in a tab's page is the user's, so the host hears of it once, and the next
  // frame does not go until the user has been quiet for a moment.
  userInput(tabId: string): void {
    const now = Date.now();
    if (now - this.lastInput < INPUT_QUIET_MS) return;
    this.lastInput = now;
    const frame: WireEvent = { event: 'userInput', tabId };
    this.emit(frame);
  }

  // --- the site gate -----------------------------------------------------------------------------------------

  // Whether a load the page asked for may go ahead. A frame the page cannot show itself belongs to the
  // system rather than to a tab, so it is handed outside and the tab stays where it is.
  intercept(tabId: string, url: string, isMainFrame: boolean): boolean {
    if (!isMainFrame) return false;
    const scheme = schemeOf(url);
    if (scheme !== 'http:' && scheme !== 'https:') {
      this.openOutside(url);
      return true;
    }
    const entry = this.find(tabId);
    if (entry === null) return true;
    // An address the gate has already let through is the load it holds, and it must not be gated
    // a second time.
    const through = this.bypass.indexOf(url);
    if (through >= 0) {
      this.bypass.splice(through, 1);
      return false;
    }
    this.startCheck(entry, url);
    return true;
  }

  // A frame the page raised that belongs to the user's browser rather than to a tab: an address the
  // shell has no reason to load itself.
  private openOutside(url: string): void {
    if (!externalUrlAllowed(url)) return;
    const want: Want = { action: 'ohos.want.action.viewData', uri: url };
    try {
      this.context.startAbility(want).catch(() => {
        console.error(`[antumi] no app took ${url}`);
      });
    } catch (error) {
      console.error(`[antumi] could not open ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private startCheck(entry: TabEntry, url: string): void {
    const checkId = util.generateRandomUUID(true);
    const check: GateCheck = {
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      url,
      timer: 0
    };
    this.checks.push(check);
    check.timer = setTimeout(() => {
      this.drop(checkId);
      this.announceTabs();
    }, GATE_TIMEOUT_MS);
    const frame: WireEvent = {
      event: 'hostCheck',
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      host: hostOf(url),
      url
    };
    this.emit(frame);
  }

  // The gate's answer, once core has relayed the user's decision.
  private answer(checkId: string, allow: boolean): WireResult {
    const check = this.take(checkId);
    if (check === null) return { ok: true };
    if (!allow) {
      const denied = this.find(check.tabId);
      if (denied !== null) denied.view.loading = false;
      this.announceTabs();
      return { ok: true };
    }
    const entry = this.find(check.tabId);
    if (entry === null) return { ok: true };
    // The load the gate held is the load it lets through, and it must not be gated a second time.
    this.bypass.push(check.url);
    this.load(entry, check.url);
    this.announceTabs();
    return { ok: true };
  }

  // An answered question leaves the list, and its timer with it: a timer left running would fire on a
  // check that is already gone, on a tab that has moved on.
  private take(checkId: string): GateCheck | null {
    let found: GateCheck | null = null;
    const kept: GateCheck[] = [];
    for (const check of this.checks) {
      if (check.checkId === checkId) found = check;
      else kept.push(check);
    }
    this.checks.length = 0;
    for (const check of kept) this.checks.push(check);
    if (found !== null) clearTimeout(found.timer);
    return found;
  }

  // A tab that goes away takes the gate's question about it with it: no page is left to answer, so a
  // timeout on a tab that is gone would only load an address into nothing.
  private releaseTab(tabId: string): void {
    const kept: GateCheck[] = [];
    for (const check of this.checks) {
      if (check.tabId === tabId) clearTimeout(check.timer);
      else kept.push(check);
    }
    this.checks.length = 0;
    for (const check of kept) this.checks.push(check);
  }

  private drop(checkId: string): void {
    const held = this.take(checkId);
    if (held !== null) {
      const entry = this.find(held.tabId);
      if (entry !== null) entry.view.loading = false;
    }
    this.announce();
  }

  // --- the wire ------------------------------------------------------------------------------------------------

  // One connection carries every request; the host closes it when it is done with the app.
  connect(endpoint: BrowserBridgeEndpoint): void {
    this.stop();
    const url = `ws://127.0.0.1:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`;
    const socket = webSocket.createWebSocket();
    socket.on('open', () => {
      this.phase = 'ready';
      const frame: WireEvent = { event: 'status', status: { state: 'ready', running: true } };
      this.emit(frame);
    });
    // A frame in is an error or a payload; the payload is the second argument, so a failed call reads
    // as an empty frame rather than as a message.
    socket.on('message', (_err: Error, data: string | ArrayBuffer) => {
      const text = typeof data === 'string' ? data : decodeText(data);
      if (text !== '') this.receive(text);
    });
    socket.on('close', () => {
      // A connection that died is over: the next request will say so, if it is a request at all.
      if (this.socket === socket) {
        this.socket = null;
        this.phase = 'app-closed';
        this.forget();
      }
    });
    socket.on('error', () => {
      if (this.socket === socket) {
        this.socket = null;
        this.phase = 'error';
        this.forget();
      }
    });
    this.socket = socket;
    socket.connect(url, (err: Error, value: boolean) => {
      if (this.socket !== socket) return;
      if (err !== null && err !== undefined) {
        this.socket = null;
        this.phase = 'error';
        this.forget();
      } else if (!value) {
        this.socket = null;
        this.phase = 'error';
        this.forget();
      } else {
        this.phase = 'ready';
      }
    });
  }

  stop(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket !== null) {
      this.phase = 'app-closed';
      socket.close();
    }
    this.forget();
  }

  private emit(frame: WireEvent): void {
    const socket = this.socket;
    if (socket === null) return;
    socket.send(JSON.stringify(frame)).catch(() => {
      // A closed socket is the host's to notice; nothing here can put it back.
    });
  }

  private receive(text: string): void {
    let parsed: WireIn;
    try {
      parsed = JSON.parse(text) as WireIn;
    } catch (error) {
      return;
    }
    const id = typeof parsed.id === 'number' ? parsed.id : 0;
    const params: WireParams = parsed.params === undefined ? {} : parsed.params;
    const method = parsed.method;
    if (method === 'status') {
      this.reply(id, this.statusBody());
      return;
    }
    if (method === 'tabs.list') {
      this.reply(id, { tabs: this.tabs() });
      return;
    }
    if (method === 'tabs.open') {
      this.reply(id, this.open(params));
      return;
    }
    if (method === 'tabs.close') {
      this.reply(id, { ok: true });
      this.close(params);
      return;
    }
    if (method === 'tabs.closeAll') {
      this.reply(id, { ok: true });
      this.closeAll(params);
      return;
    }
    if (method === 'tabs.share') {
      const shared = this.share(params);
      if (shared === null) {
        this.reject(id, 'browser-tab-not-found', '标签页已经关闭');
        return;
      }
      this.reply(id, shared);
      return;
    }
    if (method === 'navigate') {
      const moved = this.navigate(params);
      if (moved === null) {
        this.reject(id, 'browser-tab-not-found', '标签页已经关闭');
        return;
      }
      this.reply(id, moved);
      return;
    }
    if (method === 'viewport') {
      this.reply(id, { ok: true });
      this.viewport(params);
      return;
    }
    if (method === 'host.resolve') {
      this.reply(id, this.resolve(params));
      return;
    }
    if (method === 'shutdown') {
      this.reply(id, { ok: true });
      this.stop();
      return;
    }
    this.reject(id, 'browser-unsupported', '鸿蒙版的浏览器暂不支持这一操作');
  }

  private reply(id: number, result: WireResult): void {
    this.write({ id, result });
  }

  private reject(id: number, reason: string, message: string): void {
    this.write({ id, error: { reason, message } });
  }

  private write(frame: WireOut): void {
    const socket = this.socket;
    if (socket === null) return;
    socket.send(JSON.stringify(frame)).catch(() => {
      // A closed socket is the host's to notice; nothing here can put it back.
    });
  }

  // --- the methods the host asks for --------------------------------------------------------------------------------

  private statusBody(): WireResult {
    return { state: this.phase, running: this.socket !== null };
  }

  private open(params: WireParams): WireResult {
    // An address the caller left out stays an empty address: a tab opened on nothing, and nothing to
    // wait on. The address the gate then asks about is the one the tab was opened at, and the tab is
    // asked about it when the page raises it, never here: an open holds no question of its own.
    const given = typeof params.url === 'string' ? withScheme(params.url) : '';
    const conversationId = typeof params.conversationId === 'string' ? params.conversationId : null;
    const entry: TabEntry = this.make(conversationId, given);
    if (params.viewport !== undefined) {
      const asked = checkedViewport(params.viewport);
      if (asked !== null) entry.view.viewport = asked;
    }
    this.touch(entry);
    const outcome = given === '' ? 'done' : this.gated(given) ? 'awaiting-host' : 'done';
    this.announceTabs();
    return { tab: entry.view, outcome, snapshot: null };
  }

  // The last one of a group is its default: a tab the user touched, opened, navigated in or shared in
  // is the active one, and the tabs of its group step back behind it.
  private touch(entry: TabEntry): void {
    for (const each of this.entries) {
      if (each.view.conversationId === entry.view.conversationId) {
        each.view.active = each === entry;
      }
    }
  }

  private close(params: WireParams): void {
    const id = typeof params.tabId === 'string' ? params.tabId : '';
    if (id === '') return;
    const gone = this.find(id);
    const group = gone === null ? null : gone.view.conversationId;
    const kept = this.entries.filter((entry: TabEntry) => entry.view.id !== id);
    this.entries.length = 0;
    this.entries.push(...kept);
    // A tab's question goes with the tab: no page is left to answer it, and a timeout firing on a tab
    // that is gone would only load an address into a group that has already moved on.
    this.releaseTab(id);
    if (gone !== null) {
      // The tab went away; its group's active tab moves to the last tab it still has.
      this.retake(group);
    }
    if (!this.exists(this.shownId)) {
      this.shownId = '';
    }
    this.announceTabs();
  }

  private closeAll(params: WireParams): void {
    const conversationId = typeof params.conversationId === 'string' ? params.conversationId : null;
    const kept: TabEntry[] = [];
    const closed: string[] = [];
    for (const entry of this.entries) {
      if (entry.view.conversationId === conversationId && entry.view.userOwned === true) {
        // A tab the user opened themselves keeps its page while the conversation's tabs are closed:
        // it goes back to being the user's own, page and all, the way the desktop releases it.
        entry.view.conversationId = null;
        kept.push(entry);
        // The tab is the user's own again, so it is the default of the group it went back to, and the
        // group owes core an answer either way.
        if (conversationId !== null) this.touch(entry);
      } else if (entry.view.conversationId !== conversationId) {
        kept.push(entry);
      } else {
        // A tab of the conversation that is not the user's own is closed, as on the desktop.
        closed.push(entry.view.id);
      }
    }
    this.entries.length = 0;
    this.entries.push(...kept);
    for (const id of closed) this.releaseTab(id);
    if (conversationId === null) {
      // Every tab the user owns is the user's own again; one of them is the group's active tab.
      this.retake(null);
    }
    if (!this.exists(this.shownId)) {
      this.shownId = '';
    }
    this.announceTabs();
  }

  // A group that lost its active tab picks the next one, so the group never sits without one; with no
  // tabs left the group is simply gone, and nothing needs to move to it.
  private retake(group: string | null): void {
    let any = false;
    let last: TabEntry | null = null;
    for (const entry of this.entries) {
      if (entry.view.conversationId !== group) continue;
      if (entry.view.active) any = true;
      last = entry;
    }
    if (!any && last !== null) last.view.active = true;
  }

  private exists(id: string): boolean {
    for (const entry of this.entries) {
      if (entry.view.id === id) return true;
    }
    return false;
  }

  private share(params: WireParams): WireResult | null {
    const id = typeof params.tabId === 'string' ? params.tabId : '';
    const entry = this.find(id);
    if (entry === null) return null;
    const conversationId = typeof params.conversationId === 'string' ? params.conversationId : null;
    const previous = entry.view.conversationId;
    if (previous !== conversationId) {
      // A share hands the tab to a conversation; the tab keeps its page and stays the user's own, the
      // way the desktop's registry moves a tab between conversations.
      entry.view.conversationId = conversationId;
      // The group the tab leaves still owes an active tab, and the next one of it takes the place.
      this.retake(previous);
    }
    this.touch(entry);
    this.announceTabs();
    return entry.view;
  }

  private navigate(params: WireParams): WireResult | null {
    const id = typeof params.tabId === 'string' ? params.tabId : '';
    const entry = this.find(id);
    if (entry === null) return null;
    this.touch(entry);
    // A size the caller reports belongs to the tab, so it is applied first, before the call does anything
    // to the page: a step through the history moves the page, and the panel around it does not follow.
    if (params.viewport !== undefined) {
      const asked = checkedViewport(params.viewport);
      entry.view.viewport = asked;
    }
    const to = params.to;
    let url = '';
    if (to !== undefined && to !== null) {
      if (typeof to.url === 'string' && to.url !== '') url = withScheme(to.url);
      else if (typeof to.history === 'string' && to.history !== '') {
        const moved = this.step(entry, to.history);
        this.announceTabs();
        return moved;
      }
    }
    if (url === '') {
      this.announceTabs();
      return { tab: entry.view, outcome: 'done', snapshot: null };
    }
    const outcome = this.settle(entry, url);
    this.announceTabs();
    return { tab: entry.view, outcome, snapshot: null };
  }

  private step(entry: TabEntry, history: string): WireResult {
    const controller = entry.controller;
    // A failed step, however it failed, is the tab staying where it is: the caller asked for a move, the
    // move did not happen, and the exception must not tear down the connection that asked.
    try {
      if (history === 'back') {
        controller.backward();
      } else if (history === 'forward') {
        controller.forward();
      } else if (history === 'reload') {
        controller.refresh();
      }
    } catch (error) {
      console.error(`[antumi] ${history} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { tab: entry.view, outcome: 'done', snapshot: null };
  }

  private viewport(params: WireParams): void {
    const id = typeof params.tabId === 'string' ? params.tabId : '';
    const entry = this.find(id);
    if (entry === null) return;
    const viewport = params.viewport;
    if (viewport === undefined || viewport === null) {
      entry.view.viewport = null;
    } else {
      // Only a size a page can be drawn in at all is kept: a rejected report clears the tab's size rather
      // than being written as a zero, which the wire would read as a tab with no panel.
      const asked = checkedViewport(viewport);
      entry.view.viewport = asked;
    }
    this.announceTabs();
  }

  private resolve(params: WireParams): WireResult {
    const checkId = typeof params.checkId === 'string' ? params.checkId : '';
    return this.answer(checkId, params.allow === true);
  }

  // --- the tab ------------------------------------------------------------------------------------------------

  private make(conversationId: string | null, url: string): TabEntry {
    const id = util.generateRandomUUID(true);
    const view: BrowserTabView = {
      id,
      conversationId,
      userOwned: conversationId === null,
      url,
      title: '',
      loading: url !== '',
      active: true,
      viewport: null,
      createdAt: Date.now()
    };
    const entry = new TabEntry(view, new webview.WebviewController());
    this.entries.push(entry);
    return entry;
  }

  private find(id: string): TabEntry | null {
    for (const entry of this.entries) {
      if (entry.view.id === id) return entry;
    }
    return null;
  }

  // A load the page layer asked for, or the gate let through: the tab goes to the address, and the
  // address is the one it will be asked about next time.
  private load(entry: TabEntry, url: string): void {
    entry.view.url = url;
    try {
      entry.controller.loadUrl(url);
    } catch (error) {
      console.error(`[antumi] could not load ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Whether a navigation goes through the gate at all: only a top-level frame to a site the user has
  // not already allowed. A local address or a non-web scheme is the shell's own, and needs no asking.
  private settle(entry: TabEntry, url: string): string {
    if (!this.gated(url)) {
      this.load(entry, url);
      return 'done';
    }
    const checkId = util.generateRandomUUID(true);
    const check: GateCheck = {
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      url,
      timer: 0
    };
    this.checks.push(check);
    check.timer = setTimeout(() => {
      this.drop(checkId);
      this.announceTabs();
    }, GATE_TIMEOUT_MS);
    const frame: WireEvent = {
      event: 'hostCheck',
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      host: hostOf(url),
      url
    };
    this.emit(frame);
    return 'awaiting-host';
  }

  private gated(url: string): boolean {
    const scheme = schemeOf(url);
    if (scheme !== 'http:' && scheme !== 'https:') return false;
    return !isLocalHost(url);
  }

  // A tab the gate is holding when the connection goes away is not held forever, and a connection that
  // comes back finds the shell's tabs where the host left them: both empty. The panel's own geometry is
  // the renderer's to report, so it stays; the tab it was showing does not.
  private forget(): void {
    this.entries.length = 0;
    this.bypass.length = 0;
    // A question still open when the connection went away is dropped, so its timer does not fire on a
    // connection that is no longer there to hear the answer.
    for (const check of this.checks) clearTimeout(check.timer);
    this.checks.length = 0;
    this.shownId = '';
    this.announce();
  }

  private announce(): void {
    this.onPanel();
  }

  // Tab data changed, so the change goes to the wire too: core's tab cache is fed by nothing else, and a
  // tab it was never told about is a tab it cannot navigate, close or share again. The page layer is told
  // as well, so both halves read the same tabs.
  private announceTabs(): void {
    this.onPanel();
    const frame: WireEvent = { event: 'tabs', tabs: this.tabs() };
    this.emit(frame);
  }
}