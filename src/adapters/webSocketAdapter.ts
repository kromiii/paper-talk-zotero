/**
 * WebSocket polyfill for Zotero's XPCOM sandbox environment.
 *
 * Zotero runs plugin code inside a Gecko XrayWrapper sandbox where:
 * - WebSocket Blob message events fail instanceof checks against the sandbox Blob
 * - The Gemini SDK expects string JSON rather than Blob data
 *
 * This module provides `installWebSocketPolyfill` which replaces the global
 * WebSocket with a subclass that normalizes all Blob messages to strings,
 * and also installs fetch/Headers/Request/Response shims from the main window.
 */

/**
 * Logs an HTML error response from the server for debugging purposes.
 */
function logHtmlErrorIfPresent(text: string): void {
  if (!text.trim().startsWith("<")) return;
  const title = text.match(/<title>(.*?)<\/title>/i)?.[1] ?? "No title";
  const h1 = text.match(/<h1>(.*?)<\/h1>/i)?.[1] ?? "No h1";
  Zotero.debug(`[Paper Talk] [HTML Error] Title: "${title}", Header: "${h1}"`);
}

/**
 * Wraps a WebSocket message listener to normalize Blob events to strings.
 * Handles cross-context Blob instances that fail instanceof checks in Gecko.
 */
function wrapMessageListener(
  listener: (event: MessageEvent) => void,
  win: Window,
): (event: MessageEvent) => void {
  return async (event: MessageEvent) => {
    try {
      const { data } = event;
      const isBlob =
        data &&
        (data instanceof (win as any).Blob ||
          data instanceof Blob ||
          Object.prototype.toString.call(data) === "[object Blob]" ||
          (typeof data === "object" && typeof data.text === "function"));

      if (isBlob) {
        let text: string;
        try {
          text = await data.text();
        } catch (e) {
          Zotero.debug(`[Paper Talk] Failed to read blob text: ${e}`);
          listener(event);
          return;
        }
        logHtmlErrorIfPresent(text);
        // Construct a plain object event to avoid XrayWrapper restrictions
        // on MessageEvent constructor across sandbox contexts
        listener({
          type: event.type || "message",
          data: text,
          origin: event.origin || "",
          lastEventId: event.lastEventId || "",
          source: event.source || null,
          ports: event.ports || [],
          target: event.target || null,
          currentTarget: event.currentTarget || null,
          bubbles: event.bubbles || false,
          cancelable: event.cancelable || false,
          defaultPrevented: event.defaultPrevented || false,
          eventPhase: event.eventPhase || 0,
          isTrusted: event.isTrusted || false,
          timeStamp: event.timeStamp || Date.now(),
          preventDefault: () => {},
          stopPropagation: () => {},
          stopImmediatePropagation: () => {},
        } as unknown as MessageEvent);
      } else {
        if (typeof data === "string") {
          logHtmlErrorIfPresent(data);
        }
        listener(event);
      }
    } catch (err: any) {
      Zotero.debug(
        `[Paper Talk] Error in wrapped listener: ${err.message || err}`,
      );
      listener(event);
    }
  };
}

/**
 * Installs a WebSocket polyfill and web API shims into the XPCOM sandbox global.
 * Must be called once before initializing the Gemini SDK.
 */
export function installWebSocketPolyfill(win: Window): void {
  const global = globalThis as any;
  const OriginalWebSocket = (win as any).WebSocket as typeof WebSocket;

  class ZoteroWebSocketAdapter extends OriginalWebSocket {
    private _onmessageHandler: ((event: MessageEvent) => void) | null = null;
    private _onmessageWrapped: ((event: MessageEvent) => void) | null = null;
    private readonly wrappedListeners = new Map<
      (event: MessageEvent) => void,
      (event: MessageEvent) => void
    >();

    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      Zotero.debug(`[Paper Talk] Connecting to WebSocket: ${url}`);

      this.addEventListener = (type: string, listener: any, options?: any) => {
        if (type === "message") {
          const wrapped = wrapMessageListener(listener, win);
          this.wrappedListeners.set(listener, wrapped);
          return OriginalWebSocket.prototype.addEventListener.call(
            this,
            type,
            wrapped,
            options,
          );
        }
        return OriginalWebSocket.prototype.addEventListener.call(
          this,
          type,
          listener,
          options,
        );
      };

      this.removeEventListener = (
        type: string,
        listener: any,
        options?: any,
      ) => {
        if (type === "message") {
          const wrapped = this.wrappedListeners.get(listener);
          if (wrapped) {
            this.wrappedListeners.delete(listener);
            return OriginalWebSocket.prototype.removeEventListener.call(
              this,
              type,
              wrapped,
              options,
            );
          }
        }
        return OriginalWebSocket.prototype.removeEventListener.call(
          this,
          type,
          listener,
          options,
        );
      };
    }

    get onmessage(): any {
      return this._onmessageHandler;
    }

    set onmessage(listener: any) {
      if (this._onmessageWrapped) {
        OriginalWebSocket.prototype.removeEventListener.call(
          this,
          "message",
          this._onmessageWrapped,
        );
      }
      this._onmessageHandler = listener;
      if (listener) {
        this._onmessageWrapped = wrapMessageListener(listener, win);
        OriginalWebSocket.prototype.addEventListener.call(
          this,
          "message",
          this._onmessageWrapped,
        );
      } else {
        this._onmessageWrapped = null;
      }
    }
  }

  global.WebSocket = ZoteroWebSocketAdapter;
  if (!global.fetch) global.fetch = (win as any).fetch.bind(win);
  if (!global.Headers) global.Headers = (win as any).Headers;
  if (!global.Request) global.Request = (win as any).Request;
  if (!global.Response) global.Response = (win as any).Response;
}
