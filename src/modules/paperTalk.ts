import { GoogleGenAI, Session, Modality, MediaResolution, Type } from "@google/genai";
import { getPref } from "../utils/prefs";

export class PaperTalkManager {
  private static sectionRegistered = false;
  private static session: Session | null = null;
  private static audioCtx: AudioContext | null = null;
  private static micStream: MediaStream | null = null;
  private static scriptNode: ScriptProcessorNode | null = null;
  private static analyserNode: AnalyserNode | null = null;
  private static nextPlayTime = 0;
  private static isConnected = false;
  private static visualizer: Visualizer | null = null;
  private static currentPdfText = "";
  private static activeReader: _ZoteroTypes.ReaderInstance | null = null;
  private static activeBody: HTMLElement | null = null;

  static init() {
    if (this.sectionRegistered) return;

    // Polyfill web APIs from main window into the XPCOM sandbox global scope
    const win = Zotero.getMainWindow();
    const global = globalThis as any;
    if (!global.WebSocket) global.WebSocket = win.WebSocket;
    if (!global.fetch) global.fetch = win.fetch.bind(win);
    if (!global.Headers) global.Headers = win.Headers;
    if (!global.Request) global.Request = win.Request;
    if (!global.Response) global.Response = win.Response;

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
        <html:div class="papertalk-container" style="width: 100%; min-height: 420px; display: flex; flex-direction: column; box-sizing: border-box;">
          <html:div class="pt-status-bar">
            <html:span id="pt-status-dot" class="pt-status-dot disconnected"></html:span>
            <html:span id="pt-status-text" class="pt-status-text">Disconnected</html:span>
          </html:div>
          <html:div class="pt-visualizer-container">
            <html:canvas id="pt-canvas" class="pt-canvas" width="280" height="80"></html:canvas>
          </html:div>
          <html:div class="pt-controls">
            <html:button id="pt-btn-toggle" class="pt-btn pt-btn-connect">
              <html:span id="pt-btn-icon">🎙️</html:span>
              <html:span id="pt-btn-label">Start Chat</html:span>
            </html:button>
          </html:div>
          <html:div class="pt-transcript-container" style="flex-grow: 1; display: flex; flex-direction: column;">
            <html:div class="pt-transcript-header">Live Transcript</html:div>
            <html:div id="pt-transcript-log" class="pt-transcript-log">
              <html:div class="pt-message pt-msg-system">Welcome to Paper Talk. Click "Start Chat" to speak with the paper.</html:div>
            </html:div>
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
      }
    });

    this.sectionRegistered = true;
  }

  static shutdown() {
    this.disconnect();
    try {
      Zotero.ItemPaneManager.unregisterSection("papertalk-sidebar");
    } catch (e) {
      // Ignore if not registered
    }
    this.sectionRegistered = false;
  }

  private static setupUIBindings(body: HTMLElement, item: Zotero.Item, setL10nArgs: (args: string) => void) {
    this.activeBody = body;
    const canvas = body.querySelector("#pt-canvas") as HTMLCanvasElement;
    if (canvas && (!this.visualizer || this.visualizer.getCanvas() !== canvas)) {
      if (this.visualizer) {
        this.visualizer.stop();
      }
      this.visualizer = new Visualizer(canvas);
      this.visualizer.start();
    }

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

  private static updateUIState(state: "disconnected" | "connecting" | "connected" | "listening" | "speaking", text: string) {
    if (this.visualizer) {
      this.visualizer.state = state;
    }

    const body = this.activeBody;
    if (!body) return;

    const dot = body.querySelector("#pt-status-dot");
    const textEl = body.querySelector("#pt-status-text");
    const btn = body.querySelector("#pt-btn-toggle") as HTMLButtonElement;
    const btnIcon = body.querySelector("#pt-btn-icon");
    const btnLabel = body.querySelector("#pt-btn-label");

    if (dot) {
      dot.className = `pt-status-dot ${state}`;
    }
    if (textEl) {
      textEl.textContent = text;
    }

    if (btn) {
      if (state === "disconnected") {
        btn.className = "pt-btn pt-btn-connect";
        if (btnIcon) btnIcon.textContent = "🎙️";
        if (btnLabel) btnLabel.textContent = "Start Chat";
      } else {
        btn.className = "pt-btn pt-btn-disconnect";
        if (btnIcon) btnIcon.textContent = "🛑";
        if (btnLabel) btnLabel.textContent = "Stop Chat";
      }
    }
  }

  private static logMessage(type: "system" | "user" | "model", text: string) {
    const body = this.activeBody;
    if (!body) return;

    const logEl = body.querySelector("#pt-transcript-log");
    if (!logEl) return;

    const doc = body.ownerDocument;
    if (!doc) return;

    const msg = doc.createElement("div");
    msg.className = `pt-message pt-msg-${type}`;
    msg.textContent = text;
    logEl.appendChild(msg);
    logEl.scrollTop = logEl.scrollHeight;
  }

  private static async extractPdfText(reader: _ZoteroTypes.ReaderInstance): Promise<string> {
    if (reader.type !== "pdf") {
      throw new Error("Only PDF documents are supported for text extraction");
    }

    const pdfView = reader._primaryView as _ZoteroTypes.Reader.PDFView;
    const iframeWindow = pdfView._iframeWindow;
    let PDFViewerApplication = iframeWindow?.PDFViewerApplication as any;
    if (!PDFViewerApplication) {
      throw new Error("PDF reader is not fully loaded yet");
    }

    // Unwrap PDFViewerApplication from Gecko XrayWrapper
    PDFViewerApplication = PDFViewerApplication.wrappedJSObject || PDFViewerApplication;

    let pdfDocument = PDFViewerApplication.pdfDocument;
    if (!pdfDocument) {
      throw new Error("PDF document is not loaded");
    }

    // Unwrap pdfDocument
    pdfDocument = pdfDocument.wrappedJSObject || pdfDocument;

    const numPages = pdfDocument.numPages;
    let fullText = "";

    for (let i = 1; i <= numPages; i++) {
      let page = await pdfDocument.getPage(i);
      // Unwrap page
      page = page.wrappedJSObject || page;

      let textContent = await page.getTextContent();
      // Unwrap textContent
      textContent = textContent.wrappedJSObject || textContent;

      const pageText = textContent.items.map((item: any) => {
        // Unwrap text item
        const rawItem = item.wrappedJSObject || item;
        return rawItem.str;
      }).join(" ");

      fullText += `[Page ${i}]\n${pageText}\n\n`;
    }

    return fullText;
  }

  private static async connect(body: HTMLElement, item: Zotero.Item, setL10nArgs: (args: string) => void) {
    this.activeBody = body;
    const apiKey = getPref("apiKey");
    const model = getPref("model") || "gemini-3.1-flash-live-preview";
    const voice = getPref("voice") || "Zephyr";

    if (!apiKey) {
      this.logMessage("system", "Error: Gemini API Key is missing. Please go to Zotero Preferences -> Paper Talk Settings to set it.");
      return;
    }

    this.updateUIState("connecting", "Connecting...");
    this.logMessage("system", "Extracting PDF full text...");

    try {
      const reader = await addon.data.ztoolkit.Reader.getReader();
      if (!reader) {
        throw new Error("Could not find an active PDF reader");
      }
      this.activeReader = reader;
      this.currentPdfText = await this.extractPdfText(reader);
      this.logMessage("system", `Extracted ${this.currentPdfText.length} characters of paper content.`);
    } catch (e: any) {
      this.logMessage("system", `Extraction Failed: ${e.message || e}`);
      this.updateUIState("disconnected", "Disconnected");
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey: apiKey,
      });

      this.isConnected = true;

      const session = await ai.live.connect({
        model: `models/${model}`,
        config: {
          responseModalities: [Modality.AUDIO],
          mediaResolution: MediaResolution.MEDIA_RESOLUTION_MEDIUM,
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voice
              }
            }
          },
          systemInstruction: {
            parts: [
              {
                text: "You are a helpful academic research assistant. You are talking to the user via voice about the research paper they are currently reading in Zotero. The full text of the paper has been provided as the initial context. Use the provided tools to get their selected text or find the current page number when they ask about what they are currently looking at."
              }
            ]
          },
          tools: [
            {
              functionDeclarations: [
                {
                  name: "getCurrentPage",
                  description: "Get the current page number the user is currently viewing in Zotero.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "getSelectedText",
                  description: "Retrieve any text the user has currently highlighted or selected in the PDF reader.",
                  parameters: { type: Type.OBJECT, properties: {} }
                }
              ]
            }
          ]
        },
        callbacks: {
          onopen: () => {
            this.updateUIState("connected", "Connected");
            setL10nArgs(JSON.stringify({ status: "Live" }));
            this.logMessage("system", "Connected to Gemini Live API. Starting session...");

            // Send full text context
            session.sendClientContent({
              turns: [
                {
                  role: "user",
                  parts: [
                    {
                      text: `Here is the full text of the paper we are discussing:\n\n${this.currentPdfText}\n\nPlease analyze this paper. Keep this text in mind for all our subsequent voice and text interactions.`
                    }
                  ]
                }
              ],
              turnComplete: true
            });

            // Start Audio Context & Capture
            this.startAudioCapture();
          },
          onmessage: (message: any) => {
            this.handleServerMessage(message);
          },
          onclose: () => {
            this.logMessage("system", "Session closed.");
            setL10nArgs(JSON.stringify({ status: "Offline" }));
            this.disconnect();
          },
          onerror: (e: any) => {
            Zotero.debug(`[Paper Talk] SDK Error: ${e.message || e}`);
            this.logMessage("system", "Live API session error occurred.");
            this.disconnect();
          }
        }
      });

      this.session = session;

    } catch (e: any) {
      this.logMessage("system", `Connection failed: ${e.message || e}`);
      this.updateUIState("disconnected", "Disconnected");
      this.isConnected = false;
      return;
    }
  }

  private static disconnect() {
    this.isConnected = false;
    this.updateUIState("disconnected", "Disconnected");

    const session = this.session;
    if (session) {
      try {
        session.close();
      } catch (e) {
        // Ignore
      }
      this.session = null;
    }

    this.stopAudioCapture();
    this.currentPdfText = "";
    this.activeReader = null;
  }

  private static async startAudioCapture() {
    const body = this.activeBody;
    if (!body) return;
    const doc = body.ownerDocument;
    const win = (doc && doc.defaultView) || Zotero.getMainWindow();
    try {
      const audioCtx = new (win.AudioContext || (win as any).webkitAudioContext)();
      this.audioCtx = audioCtx;
      
      const analyserNode = audioCtx.createAnalyser();
      this.analyserNode = analyserNode;
      analyserNode.fftSize = 256;
      analyserNode.connect(audioCtx.destination);

      const micStream = await win.navigator.mediaDevices.getUserMedia({ audio: true });
      this.micStream = micStream;
      const source = audioCtx.createMediaStreamSource(micStream);

      // Create ScriptProcessorNode (2048 buffer size, 1 input channel, 1 output channel)
      const scriptNode = audioCtx.createScriptProcessor(2048, 1, 1);
      this.scriptNode = scriptNode;
      
      const inputSampleRate = audioCtx.sampleRate;

      scriptNode.onaudioprocess = (e: any) => {
        const session = this.session;
        if (!this.isConnected || !session) return;

        const inputData = e.inputBuffer.getChannelData(0);
        
        // Calculate microphone RMS volume for visualizer
        let total = 0;
        for (let i = 0; i < inputData.length; i++) {
          total += inputData[i] * inputData[i];
        }
        const rms = Math.sqrt(total / inputData.length);
        
        // If we are playing back AI speech, don't update visualizer with mic noise
        if (this.visualizer && this.visualizer.state === "listening") {
          this.visualizer.volume = rms;
        }

        // Downsample to 16kHz and convert to PCM Int16
        const pcmData = this.resampleAndConvertToPCM(inputData, inputSampleRate, 16000);
        const base64Audio = this.arrayBufferToBase64(pcmData.buffer as ArrayBuffer);

        session.sendRealtimeInput({
          media: {
            data: base64Audio,
            mimeType: "audio/pcm;rate=16000"
          }
        });
      };

      source.connect(scriptNode);
      scriptNode.connect(audioCtx.destination);

      this.nextPlayTime = audioCtx.currentTime;
      this.updateUIState("listening", "Listening");
    } catch (e: any) {
      this.logMessage("system", `Microphone Access Failed: ${e.message || e}`);
      this.disconnect();
    }
  }

  private static stopAudioCapture() {
    const scriptNode = this.scriptNode;
    if (scriptNode) {
      try {
        scriptNode.disconnect();
      } catch (e) {}
      this.scriptNode = null;
    }
    const analyserNode = this.analyserNode;
    if (analyserNode) {
      try {
        analyserNode.disconnect();
      } catch (e) {}
      this.analyserNode = null;
    }
    const micStream = this.micStream;
    if (micStream) {
      try {
        micStream.getTracks().forEach(track => track.stop());
      } catch (e) {}
      this.micStream = null;
    }
    const audioCtx = this.audioCtx;
    if (audioCtx) {
      try {
        audioCtx.close();
      } catch (e) {}
      this.audioCtx = null;
    }
  }

  private static handleServerMessage(msg: any) {
    if (msg.serverContent?.modelTurn?.parts) {
      for (const part of msg.serverContent.modelTurn.parts) {
        if (part.text) {
          this.logMessage("model", part.text);
        }
        if (part.inlineData && part.inlineData.mimeType?.startsWith("audio/pcm")) {
          this.playAudioChunk(part.inlineData.data);
        }
      }
    }

    if (msg.serverContent?.turnComplete) {
      this.updateUIState("listening", "Listening");
    }

    if (msg.toolCall?.functionCalls) {
      this.handleToolCalls(msg.toolCall.functionCalls);
    }
  }

  private static playAudioChunk(base64Data: string) {
    const audioCtx = this.audioCtx;
    const analyserNode = this.analyserNode;
    if (!audioCtx || !analyserNode) return;

    this.updateUIState("speaking", "Speaking");

    const arrayBuffer = this.base64ToArrayBuffer(base64Data);
    const float32Data = this.pcmToFloat32(arrayBuffer);

    const audioBuffer = audioCtx.createBuffer(1, float32Data.length, 24000);
    audioBuffer.getChannelData(0).set(float32Data);

    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    
    source.connect(analyserNode);

    const currentTime = audioCtx.currentTime;
    const startTime = Math.max(currentTime, this.nextPlayTime);
    source.start(startTime);
    this.nextPlayTime = startTime + audioBuffer.duration;
  }

  private static async handleToolCalls(functionCalls: any[]) {
    const responses: any[] = [];

    for (const call of functionCalls) {
      const { name, id } = call;
      Zotero.debug(`[Paper Talk] Executing tool call: ${name} (id: ${id})`);

      let result: any = {};
      try {
        if (name === "getCurrentPage") {
          const page = this.activeReader?.state?.pageIndex !== undefined ? this.activeReader.state.pageIndex + 1 : 1;
          result = { pageNumber: page };
        } else if (name === "getSelectedText") {
          const text = this.activeReader ? addon.data.ztoolkit.Reader.getSelectedText(this.activeReader) : "";
          result = { selectedText: text };
          if (text) {
            this.logMessage("system", `Tool Call: getSelectedText -> "${text.substring(0, 60)}..."`);
          }
        }
      } catch (e: any) {
        result = { error: e.message || String(e) };
      }

      responses.push({
        name,
        id,
        response: { output: result }
      });
    }

    const session = this.session;
    if (session) {
      session.sendToolResponse({
        functionResponses: responses
      });
    }
  }

  private static resampleAndConvertToPCM(inputBuffer: Float32Array, inputSampleRate: number, outputSampleRate: number): Int16Array {
    const samplingRateRatio = inputSampleRate / outputSampleRate;
    const numOutputSamples = Math.round(inputBuffer.length / samplingRateRatio);
    const result = new Int16Array(numOutputSamples);
    
    for (let i = 0; i < numOutputSamples; i++) {
      const nextOffset = Math.round((i + 1) * samplingRateRatio);
      let accum = 0;
      let count = 0;
      for (let p = Math.round(i * samplingRateRatio); p < nextOffset && p < inputBuffer.length; p++) {
        accum += inputBuffer[p];
        count++;
      }
      const average = count > 0 ? accum / count : 0;
      const val = Math.max(-1, Math.min(1, average));
      result[i] = val < 0 ? val * 0x8000 : val * 0x7FFF;
    }
    return result;
  }

  private static pcmToFloat32(arrayBuffer: ArrayBuffer): Float32Array {
    const int16Array = new Int16Array(arrayBuffer);
    const float32Array = new Float32Array(int16Array.length);
    for (let i = 0; i < int16Array.length; i++) {
      float32Array[i] = int16Array[i] / (int16Array[i] < 0 ? 0x8000 : 0x7FFF);
    }
    return float32Array;
  }

  private static arrayBufferToBase64(buffer: ArrayBuffer): string {
    const body = this.activeBody;
    const doc = body ? body.ownerDocument : null;
    const win = (doc && doc.defaultView) || Zotero.getMainWindow();
    let binary = "";
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return win.btoa(binary);
  }

  private static base64ToArrayBuffer(base64: string): ArrayBuffer {
    const body = this.activeBody;
    const doc = body ? body.ownerDocument : null;
    const win = (doc && doc.defaultView) || Zotero.getMainWindow();
    const binaryString = win.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }
}

class Visualizer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private animationFrameId: number | null = null;
  public volume = 0;
  public state: "disconnected" | "connecting" | "connected" | "listening" | "speaking" = "disconnected";

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  }

  getCanvas() {
    return this.canvas;
  }

  start() {
    this.stop();
    const doc = this.canvas.ownerDocument;
    const win = (doc && doc.defaultView) || Zotero.getMainWindow();
    let phase = 0;
    const draw = () => {
      this.animationFrameId = win.requestAnimationFrame(draw);
      
      const width = this.canvas.width;
      const height = this.canvas.height;
      this.ctx.clearRect(0, 0, width, height);

      const colors = [
        "rgba(98, 54, 255, 0.4)",
        "rgba(155, 81, 224, 0.35)",
        "rgba(24, 144, 255, 0.25)"
      ];

      let baseColor = colors[2];
      if (this.state === "listening") {
        baseColor = colors[0];
      } else if (this.state === "speaking") {
        baseColor = colors[1];
      } else if (this.state === "disconnected") {
        this.ctx.beginPath();
        this.ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
        this.ctx.lineWidth = 2;
        this.ctx.moveTo(0, height / 2);
        this.ctx.lineTo(width, height / 2);
        this.ctx.stroke();
        return;
      }

      phase += 0.07;
      const numWaves = 3;

      for (let w = 0; w < numWaves; w++) {
        this.ctx.beginPath();
        this.ctx.strokeStyle = w === 0 ? baseColor : baseColor.replace(/[\d\.]+\)$/, `${0.2 - w * 0.05})`);
        this.ctx.lineWidth = w === 0 ? 2 : 1;

        const ampFactor = this.state === "speaking" ? 40 : 25;
        const amplitude = (this.volume * ampFactor + 2) * (1 - w * 0.25);
        const frequency = 0.012 + w * 0.004;

        for (let x = 0; x < width; x++) {
          const y = height / 2 + Math.sin(x * frequency - phase + w * Math.PI / 3) * amplitude * Math.sin(x * Math.PI / width);
          if (x === 0) {
            this.ctx.moveTo(x, y);
          } else {
            this.ctx.lineTo(x, y);
          }
        }
        this.ctx.stroke();
      }
    };
    draw();
  }

  stop() {
    const doc = this.canvas.ownerDocument;
    const win = (doc && doc.defaultView) || Zotero.getMainWindow();
    if (this.animationFrameId !== null) {
      win.cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }
}
