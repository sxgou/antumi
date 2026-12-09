import { common, Want } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { BrowserHost, BrowserRect, BrowserTabView } from './BrowserHost';
import { externalUrlAllowed } from '../host/ExternalLink';

// The shell's page layer: one Web per tab, stacked, and only the shown one on screen. The renderer
// around it decides which tab to show, where the panel sits and whether it is covered; this file is the
// native half, putting each page where the renderer asked and passing the page's own events on to the
// host.
//
// A tab's page is given a controller and nothing else. No proxy is registered for it, so a page can
// never call back into native code, and the shell stays on the far side of every address it loads.
//
// The numbers arriving here are the renderer's own, in the units it reports, and are used as vp
// straight away. On a HarmonyOS PC the window lays out at the scale of the page it carries, so one CSS
// pixel is one vp here and no device-pixel correction is applied.

const EMPTY: BrowserRect = { x: 0, y: 0, width: 0, height: 0 };

@Component
export struct BrowserStage {
  host: BrowserHost | null = null;
  // The host is the one thing that changes, and a plain member is written once, so the stage keeps its own
  // copy and re-reads it whenever the host says it moved.
  @State tabs: BrowserTabView[] = [];
  @State shown: string = '';
  @State panel: BrowserRect = EMPTY;
  @State occluded: boolean = false;

  aboutToAppear(): void {
    const host = this.host;
    if (host !== null) host.setOnChanged(() => {
      this.read();
    });
    this.read();
  }

  aboutToDisappear(): void {
    const host = this.host;
    if (host !== null) host.setOnChanged(() => {});
  }

  // A copy, not the host's own object, so every move the host makes is a move the stage sees.
  private read(): void {
    const host = this.host;
    if (host === null) {
      this.tabs = [];
      this.shown = '';
      this.panel = EMPTY;
      this.occluded = false;
      return;
    }
    const given = host.rect();
    this.tabs = host.tabs();
    this.shown = host.shown();
    this.panel = { x: given.x, y: given.y, width: given.width, height: given.height };
    this.occluded = host.occluded();
  }

  // Where one tab's page sits inside the panel, and how big it is. A tab the renderer holds at a fixed
  // size stands in the middle of the panel at that aspect, as large as fits, rather than stretching
  // across the whole panel.
  private frame(tab: BrowserTabView): BrowserRect {
    const panel = this.panel;
    const held = tab.viewport;
    if (held === null || held.width <= 0 || held.height <= 0) return panel;
    const scale = Math.min(1, panel.width / held.width, panel.height / held.height);
    const width = Math.round(held.width * scale);
    const height = Math.round(held.height * scale);
    return {
      x: Math.round((panel.width - width) / 2),
      y: Math.round((panel.height - height) / 2),
      width,
      height
    };
  }

  private src(tab: BrowserTabView): string {
    const host = this.host;
    return host === null ? '' : host.srcFor(tab.id);
  }

  private controller(tab: BrowserTabView): webview.WebviewController {
    const host = this.host;
    return host === null ? new webview.WebviewController() : host.controllerFor(tab.id);
  }

  // A frame the page raised that belongs to the user's browser rather than to a tab — a download, an
  // external protocol — is handed outside, and the tab stays where it is.
  private openOutside(url: string): void {
    if (!externalUrlAllowed(url)) return;
    const want: Want = { action: 'ohos.want.action.viewData', uri: url };
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      context.startAbility(want).catch(() => {
        console.error(`[antumi] no app took ${url}`);
      });
    } catch (error) {
      console.error(`[antumi] could not open ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      ForEach(this.tabs, (tab: BrowserTabView) => {
        Web({ src: this.src(tab), controller: this.controller(tab) })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(false)
          .zoomAccess(false)
          .geolocationAccess(false)
          .multiWindowAccess(true)
          .onPageBegin(() => {
            const host = this.host;
            if (host !== null) host.pageBegin(tab.id);
          })
          .onPageEnd(() => {
            const host = this.host;
            if (host !== null) host.pageEnd(tab.id);
          })
          .onTitleReceive((event) => {
            const host = this.host;
            if (host === null) return;
            host.pageTitle(tab.id, event.title);
          })
          // A load the page asked for goes through the same gate as one the user typed: an address the
          // shell has not been allowed to reach is held here, and the tab stays where it is.
          .onLoadIntercept((event) => {
            const host = this.host;
            return host === null ? true : host.intercept(tab.id, event.data.getRequestUrl(), event.data.isMainFrame());
          })
          // A window the page raised is the user's browser's to open, and the tab it came from must not
          // follow it.
          .onWindowNew((event) => {
            event.handler.setWebController(null);
            this.openOutside(event.targetUrl);
          })
          .onErrorReceive((event) => {
            console.error(`[antumi] ${event.request.getRequestUrl()} did not load: ${event.error.getErrorInfo()}`);
            const host = this.host;
            if (host !== null) host.pageEnd(tab.id);
          })
          // A tap in the page is the user's, and the host hears of it once.
          .onTouch((event) => {
            if (event.type === TouchType.Down) {
              const host = this.host;
              if (host !== null) host.userInput(tab.id);
            }
          })
          // A key the user holds down is the user's too, and the host has no other way to hear it: without
          // this, typing for a few seconds would look like the user having left, and the gate would let the
          // agent go on. The key is not taken, so the page reads it as usual.
          .onInterceptKeyEvent((event) => {
            if (event.type === KeyType.Down) {
              const host = this.host;
              if (host !== null) host.userInput(tab.id);
            }
            return false;
          })
          .position({ x: this.frame(tab).x, y: this.frame(tab).y })
          .width(this.frame(tab).width)
          .height(this.frame(tab).height)
          .visibility(tab.id === this.shown ? Visibility.Visible : Visibility.Hidden)
      }, (tab: BrowserTabView) => tab.id)
    }
    .position({ x: this.panel.x, y: this.panel.y })
    .width(this.panel.width)
    .height(this.panel.height)
    .visibility(this.occluded || this.shown === '' ? Visibility.None : Visibility.Visible)
  }
}