import {
  GoogleGenAI,
  Session,
  Modality,
  MediaResolution,
  Type,
  type LiveServerMessage,
} from "@google/genai";
import { getPref } from "../utils/prefs";
import { getString } from "../utils/locale";
import { installWebSocketPolyfill } from "../adapters/webSocketAdapter";
import { AudioProcessor } from "./audioProcessor";
import { extractPdfText } from "./pdfExtractor";
import {
  DEFAULT_MODEL,
  DEFAULT_VOICE,
  PDF_TEXT_MAX_CHARS,
  AUDIO_INPUT_SAMPLE_RATE,
} from "../constants";
import type { GeminiPart, GeminiFunctionCall } from "../types/gemini";

const DEFAULT_SYSTEM_PROMPT =
  "You are a helpful academic research assistant. You are talking to the user via voice about the research paper they are currently reading in Zotero. The full text of the paper has been provided as the initial context. Use the provided tools to get their selected text or find the current page number when they ask about what they are currently looking at.";

/**
 * Manages the Paper Talk sidebar panel and a single Gemini Live session.
 *
 * All state is held as static properties because Zotero's ItemPaneManager
 * creates a single shared instance of each registered section; using a class
 * singleton avoids mismatched references across re-renders.
 */
export class PaperTalkManager {
  private static sectionRegistered = false;
  private static session: Session | null = null;
  private static audioProcessor: AudioProcessor | null = null;
  private static isConnected = false;
  private static currentPdfText = "";
  private static activeReader: _ZoteroTypes.ReaderInstance | null = null;
  private static activeBody: HTMLElement | null = null;
  private static resumptionHandle: string | null = null;
  private static isReconnecting = false;

  /**
   * Registers the Paper Talk sidebar section with Zotero's ItemPaneManager
   * and installs the WebSocket polyfill required by the Gemini SDK.
   * Safe to call multiple times (subsequent calls are no-ops).
   */
  static init() {
    const win = Zotero.getMainWindow();
    installWebSocketPolyfill(win);

    if (this.sectionRegistered) return;

    Zotero.ItemPaneManager.registerSection({
      paneID: "papertalk-sidebar",
      pluginID: addon.data.config.addonID,
      header: {
        l10nID: "papertalk-section-head-text",
        l10nArgs: JSON.stringify({ status: "Offline" }),
        icon: `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`,
      },
      sidenav: {
        l10nID: "papertalk-section-sidenav-tooltip",
        icon: `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`,
      },
      bodyXHTML: `
        <html:div class="papertalk-container">
          <html:link rel="stylesheet" href="chrome://${addon.data.config.addonRef}/content/zoteroPane.css"/>
          <html:div class="pt-controls">
            <html:button id="pt-btn-toggle" class="pt-btn pt-btn-disconnected">
              <html:span id="pt-btn-icon">🎙️</html:span>
              <html:span id="pt-btn-label">Start Chat</html:span>
            </html:button>
          </html:div>
        </html:div>
      `,
      onItemChange: ({ item, setEnabled, tabType }) => {
        setEnabled(tabType === "reader");
        return true;
      },
      onRender: ({ body, item, setL10nArgs }) => {
        this.setupUIBindings(body, item, setL10nArgs);
      },
      onDestroy: () => {
        this.disconnect();
      },
    });

    this.sectionRegistered = true;
  }

  /** Disconnects any active session and unregisters the sidebar section */
  static shutdown() {
    this.disconnect();
    try {
      Zotero.ItemPaneManager.unregisterSection("papertalk-sidebar");
    } catch {
      // Ignore if not registered
    }
    this.sectionRegistered = false;
  }

  private static setupUIBindings(
    body: HTMLElement,
    item: Zotero.Item,
    setL10nArgs: (args: string) => void,
  ) {
    this.activeBody = body;
    setL10nArgs(
      JSON.stringify({ status: this.isConnected ? "Live" : "Offline" }),
    );

    const btn = body.querySelector("#pt-btn-toggle") as HTMLButtonElement;
    if (btn && !btn.dataset.listenerBound) {
      btn.dataset.listenerBound = "true";
      btn.addEventListener("click", () => {
        if (this.isConnected) {
          this.disconnect();
        } else {
          this.connect(body, item, setL10nArgs);
        }
      });
    }
  }

  private static updateUIState(
    state:
      | "disconnected"
      | "connecting"
      | "connected"
      | "listening"
      | "speaking",
  ) {
    const body = this.activeBody;
    if (!body) return;

    const btn = body.querySelector("#pt-btn-toggle") as HTMLButtonElement;
    const btnIcon = body.querySelector("#pt-btn-icon");
    const btnLabel = body.querySelector("#pt-btn-label");

    if (btn) {
      btn.className = `pt-btn pt-btn-${state}`;

      if (state === "disconnected") {
        if (btnIcon) btnIcon.textContent = "🎙️";
        if (btnLabel) btnLabel.textContent = getString("btn-start");
      } else if (state === "connecting") {
        if (btnIcon) btnIcon.textContent = "⏳";
        if (btnLabel) btnLabel.textContent = getString("btn-connecting");
      } else {
        if (btnIcon) btnIcon.textContent = "🛑";
        if (btnLabel) btnLabel.textContent = getString("btn-stop");
      }
    }
  }

  private static async connect(
    body: HTMLElement,
    item: Zotero.Item,
    setL10nArgs: (args: string) => void,
  ) {
    this.activeBody = body;
    const doc = body.ownerDocument;
    const win = (doc && doc.defaultView) || Zotero.getMainWindow();

    let apiKey = getPref("apiKey");
    const model = getPref("model") || DEFAULT_MODEL;
    const voice = getPref("voice") || DEFAULT_VOICE;
    const systemPrompt = getPref("systemPrompt") || DEFAULT_SYSTEM_PROMPT;

    if (!apiKey) {
      (win as any).alert(
        "Error: Gemini API Key is missing. Please go to Zotero Preferences → Paper Talk Settings to set it.",
      );
      return;
    }

    apiKey = (apiKey as string).trim();
    this.updateUIState("connecting");

    // Initialize AudioContext and request microphone within a user gesture context
    const audioProcessor = new AudioProcessor();
    this.audioProcessor = audioProcessor;
    try {
      await audioProcessor.initialize(win);
    } catch (e: any) {
      (win as any).alert(`Microphone Access Failed: ${e.message || e}`);
      this.updateUIState("disconnected");
      audioProcessor.dispose();
      this.audioProcessor = null;
      return;
    }

    // Extract PDF text for session context
    try {
      const reader = await addon.data.ztoolkit.Reader.getReader();
      if (!reader) throw new Error("Could not find an active PDF reader");
      this.activeReader = reader;
      this.currentPdfText = await extractPdfText(reader);
      Zotero.debug(
        `[Paper Talk] Extracted ${this.currentPdfText.length} characters from PDF.`,
      );
    } catch (e: any) {
      (win as any).alert(`PDF Extraction Failed: ${e.message || e}`);
      this.updateUIState("disconnected");
      audioProcessor.dispose();
      this.audioProcessor = null;
      return;
    }

    // Connect to Gemini Live API
    try {
      const ai = new GoogleGenAI({ apiKey });
      this.isConnected = true;

      const language = getPref("language") || "en-US";
      let promptWithLanguage = systemPrompt;
      const langNames: Record<string, string> = {
        "ja-JP": "JAPANESE",
        "en-US": "ENGLISH",
        "es-ES": "SPANISH",
        "fr-FR": "FRENCH",
        "de-DE": "GERMAN",
        "it-IT": "ITALIAN",
        "pt-BR": "PORTUGUESE",
        "zh-CN": "CHINESE",
        "ko-KR": "KOREAN",
        "ar-XA": "ARABIC",
        "hi-IN": "HINDI",
      };
      const langName = langNames[language] || "ENGLISH";
      promptWithLanguage += `\n\nRESPOND IN ${langName}. YOU MUST RESPOND UNMISTAKABLY IN ${langName}.`;

      const sessionPromise = ai.live.connect({
        model: `models/${model}`,
        config: {
          responseModalities: [Modality.AUDIO],
          mediaResolution: MediaResolution.MEDIA_RESOLUTION_MEDIUM,
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice },
            },
            languageCode: language,
          },
          systemInstruction: {
            parts: [{ text: promptWithLanguage }],
          },
          contextWindowCompression: {
            slidingWindow: {},
          },
          sessionResumption: this.resumptionHandle
            ? { handle: this.resumptionHandle }
            : undefined,
          tools: [
            {
              functionDeclarations: [
                {
                  name: "getCurrentPage",
                  description:
                    "Get the current page number the user is currently viewing in Zotero.\n**Invocation Condition:** Invoke this tool only when the user explicitly asks about their current page number, which page they are looking at, or refers to the page currently displayed.",
                  parameters: { type: Type.OBJECT, properties: {} },
                },
                {
                  name: "getSelectedText",
                  description:
                    "Retrieve any text the user has currently highlighted or selected in the PDF reader.\n**Invocation Condition:** Invoke this tool only when the user refers to 'this text', 'the selected text', or asks you to explain or translate the text they have highlighted/selected.",
                  parameters: { type: Type.OBJECT, properties: {} },
                },
              ],
            },
          ],
        },
        callbacks: {
          onopen: () => {
            this.updateUIState("connected");
            setL10nArgs(JSON.stringify({ status: "Live" }));
            Zotero.debug("[Paper Talk] Connected to Gemini Live API.");
          },
          onmessage: (message: LiveServerMessage) => {
            this.handleServerMessage(message);
          },
          onclose: (e: any) => {
            const code = e?.code ?? "unknown";
            const reason = e?.reason ?? "none";
            Zotero.debug(
              `[Paper Talk] Session closed (code: ${code}, reason: ${reason})`,
            );
            setL10nArgs(JSON.stringify({ status: "Offline" }));

            // If the connection closed unexpectedly and we have a resumption handle, attempt to reconnect
            if (
              this.isConnected &&
              this.resumptionHandle &&
              !this.isReconnecting
            ) {
              this.isReconnecting = true;
              Zotero.debug(
                "[Paper Talk] Attempting transparent session resumption in 3 seconds...",
              );
              setTimeout(() => {
                this.isReconnecting = false;
                if (this.activeBody && item && setL10nArgs) {
                  this.connect(this.activeBody, item, setL10nArgs).catch(
                    (err) => {
                      Zotero.debug(`[Paper Talk] Reconnection failed: ${err}`);
                      this.disconnect();
                    },
                  );
                }
              }, 3000);
            } else {
              this.disconnect();
            }
          },
          onerror: (e: any) => {
            const msg = e?.message ?? e?.error ?? String(e);
            Zotero.debug(`[Paper Talk] Session error: ${msg}`);
            this.disconnect();
            (win as any).alert(`Live API session error: ${msg}`);
          },
        },
      });

      const session = await sessionPromise;
      this.session = session;

      // Only send the PDF text as initial context if we are starting a NEW session
      if (!this.resumptionHandle) {
        const pdfTextToSend =
          this.currentPdfText.length > PDF_TEXT_MAX_CHARS
            ? this.currentPdfText.substring(0, PDF_TEXT_MAX_CHARS) +
              "\n\n[Content truncated due to size limit...]"
            : this.currentPdfText;

        session.sendClientContent({
          turns: [
            {
              role: "user",
              parts: [
                {
                  text: `Here is the text of the paper we are discussing (truncated if too long):\n\n${pdfTextToSend}\n\nPlease analyze this paper. Keep this text in mind for all our subsequent voice and text interactions.`,
                },
              ],
            },
          ],
          turnComplete: true,
        });
      } else {
        Zotero.debug(
          "[Paper Talk] Resuming existing session, skipping initial PDF context sending.",
        );
      }

      // Start streaming microphone audio to the session
      audioProcessor.startCapture((base64Audio) => {
        const currentSession = this.session;
        if (!this.isConnected || !currentSession) return;
        currentSession.sendRealtimeInput({
          audio: {
            data: base64Audio,
            mimeType: `audio/pcm;rate=${AUDIO_INPUT_SAMPLE_RATE}`,
          },
        });
      });

      this.updateUIState("listening");
    } catch (e: any) {
      (win as any).alert(`Connection failed: ${e.message || e}`);
      this.updateUIState("disconnected");
      this.isConnected = false;
      audioProcessor.dispose();
      this.audioProcessor = null;
    }
  }

  private static disconnect() {
    this.isConnected = false;
    this.updateUIState("disconnected");
    this.resumptionHandle = null; // Clear handle on explicit user disconnect
    this.isReconnecting = false;

    const session = this.session;
    if (session) {
      try {
        session.close();
      } catch {
        // ignore
      }
      this.session = null;
    }

    this.audioProcessor?.dispose();
    this.audioProcessor = null;
    this.currentPdfText = "";
    this.activeReader = null;
  }

  private static handleServerMessage(msg: LiveServerMessage) {
    try {
      // Handle Session Resumption updates
      const resumptionUpdate =
        (msg as any).sessionResumptionUpdate ??
        (msg as any).SessionResumptionUpdate;
      if (resumptionUpdate) {
        const isResumable =
          resumptionUpdate.resumable ?? resumptionUpdate.Resumable;
        const newHandle =
          resumptionUpdate.newHandle ?? resumptionUpdate.NewHandle;
        if (isResumable && newHandle) {
          Zotero.debug(
            `[Paper Talk] Received new session resumption handle: ${newHandle}`,
          );
          this.resumptionHandle = newHandle;
        }
      }

      // Handle GoAway signal
      const goAway = (msg as any).goAway ?? (msg as any).GoAway;
      if (goAway) {
        const timeLeft = goAway.timeLeft ?? goAway.TimeLeft ?? "unknown";
        Zotero.debug(
          `[Paper Talk] Server sent GoAway. Connection ending in ${timeLeft}. Attempting reconnect...`,
        );
        // The current session will be closed by the server soon.
        // We will trigger a reconnection which uses the stored resumptionHandle.
        this.session?.close();
      }

      const serverContent = msg.serverContent;
      if (!serverContent) return;

      // Handle user interruption: stop model playback immediately
      const isInterrupted =
        serverContent.interrupted ?? (serverContent as any).Interrupted;
      if (isInterrupted) {
        this.audioProcessor?.stopPlayback();
        this.updateUIState("listening");
      }

      const modelTurn = serverContent.modelTurn;
      if (modelTurn) {
        const parts = modelTurn.parts ?? [];
        for (const part of parts) {
          this.handleModelPart(part as GeminiPart);
        }
      }

      if (serverContent.turnComplete) {
        this.updateUIState("listening");
      }

      const toolCall = msg.toolCall;
      const functionCalls = toolCall?.functionCalls;
      if (functionCalls) {
        this.handleToolCalls(functionCalls as GeminiFunctionCall[]);
      }
    } catch (e: any) {
      Zotero.debug(
        `[Paper Talk] Error in handleServerMessage: ${e.message || e}`,
      );
    }
  }

  private static handleModelPart(part: GeminiPart) {
    const inlineData = part.inlineData ?? part.InlineData;
    if (inlineData?.data) {
      const mime = (
        inlineData.mimeType ??
        inlineData.MimeType ??
        ""
      ).toLowerCase();
      if (mime.includes("audio") || mime === "") {
        this.updateUIState("speaking");
        this.audioProcessor?.playAudioChunk(inlineData.data);
      }
    }
  }

  private static async handleToolCalls(functionCalls: GeminiFunctionCall[]) {
    const responses: {
      name: string;
      id: string;
      response: { output: unknown };
    }[] = [];

    for (const { name, id } of functionCalls) {
      Zotero.debug(`[Paper Talk] Executing tool: ${name} (id: ${id})`);
      let result: Record<string, unknown> = {};
      try {
        if (name === "getCurrentPage") {
          const page =
            this.activeReader?.state?.pageIndex !== undefined
              ? this.activeReader.state.pageIndex + 1
              : 1;
          result = { pageNumber: page };
        } else if (name === "getSelectedText") {
          const text = this.activeReader
            ? addon.data.ztoolkit.Reader.getSelectedText(this.activeReader)
            : "";
          result = { selectedText: text };
        }
      } catch (e: any) {
        result = { error: e.message || String(e) };
      }
      responses.push({ name, id, response: { output: result } });
    }

    this.session?.sendToolResponse({ functionResponses: responses });
  }
}
