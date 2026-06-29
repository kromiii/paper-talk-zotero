import {
  AUDIO_INPUT_SAMPLE_RATE,
  AUDIO_OUTPUT_SAMPLE_RATE,
  AUDIO_BUFFER_SIZE,
} from "../constants";

/**
 * Manages all audio I/O for a Paper Talk session.
 *
 * Responsibilities:
 * - Initializing AudioContext and microphone stream (must be called inside a
 *   user-gesture handler to satisfy browser autoplay policies)
 * - Capturing microphone audio, resampling to 16kHz PCM, and delivering it
 *   as base64-encoded chunks for streaming to the Gemini Live API
 * - Playing back base64-encoded 24kHz PCM audio received from the API
 * - Releasing all audio resources on dispose()
 */
export class AudioProcessor {
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private activeSources: Set<AudioBufferSourceNode> = new Set();

  /** Scheduled end time of the last queued audio buffer (AudioContext time) */
  nextPlayTime = 0;

  /**
   * Initializes AudioContext and requests microphone access.
   * Must be called within a user gesture (e.g. button click) handler.
   */
  async initialize(win: Window): Promise<void> {
    const AudioContextClass =
      (win as any).AudioContext || (win as any).webkitAudioContext;
    const audioCtx = new AudioContextClass() as AudioContext;
    this.audioCtx = audioCtx;

    const micStream = await (win.navigator as any).mediaDevices.getUserMedia({
      audio: true,
    });
    this.micStream = micStream;

    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    this.nextPlayTime = audioCtx.currentTime;
  }

  /**
   * Starts capturing microphone audio and streaming it as base64 PCM chunks.
   * @param onAudioChunk Called with each base64-encoded 16kHz PCM chunk
   * @throws If `initialize()` has not been called
   */
  startCapture(onAudioChunk: (base64: string) => void): void {
    const { audioCtx, micStream } = this;
    if (!audioCtx || !micStream) {
      throw new Error(
        "AudioProcessor not initialized. Call initialize() first.",
      );
    }

    const analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 256;
    analyserNode.connect(audioCtx.destination);
    this.analyserNode = analyserNode;

    const source = audioCtx.createMediaStreamSource(micStream);
    const scriptNode = audioCtx.createScriptProcessor(AUDIO_BUFFER_SIZE, 1, 1);
    this.scriptNode = scriptNode;

    const inputSampleRate = audioCtx.sampleRate;

    scriptNode.onaudioprocess = ((e: AudioProcessingEvent) => {
      const inputData = e.inputBuffer.getChannelData(0);
      const pcmData = this.resampleAndConvertToPCM(
        inputData,
        inputSampleRate,
        AUDIO_INPUT_SAMPLE_RATE,
      );
      const pcmBytes = new Uint8Array(
        pcmData.buffer,
        pcmData.byteOffset,
        pcmData.byteLength,
      );
      onAudioChunk(this.arrayBufferToBase64(pcmBytes));
    }) as any;

    source.connect(scriptNode);
    scriptNode.connect(audioCtx.destination);
  }

  /**
   * Decodes and queues a base64-encoded 24kHz PCM audio chunk for playback.
   * Chunks are scheduled sequentially using `nextPlayTime` to prevent gaps.
   */
  playAudioChunk(base64Data: string): void {
    const { audioCtx, analyserNode } = this;
    if (!audioCtx || !analyserNode) {
      Zotero.debug(
        "[Paper Talk] Cannot play audio chunk: AudioContext not ready.",
      );
      return;
    }

    try {
      if (audioCtx.state === "suspended") {
        audioCtx
          .resume()
          .catch((e) =>
            Zotero.debug(
              `[Paper Talk] Failed to resume AudioContext during playback: ${e}`,
            ),
          );
      }

      const arrayBuffer = this.base64ToArrayBuffer(base64Data);
      const float32Data = this.pcmToFloat32(arrayBuffer);

      const currentTime = audioCtx.currentTime;
      const startTime = Math.max(currentTime, this.nextPlayTime);

      const audioBuffer = audioCtx.createBuffer(
        1,
        float32Data.length,
        AUDIO_OUTPUT_SAMPLE_RATE,
      );
      const channelData = audioBuffer.getChannelData(0);
      try {
        channelData.set(float32Data);
      } catch {
        // Fallback for cases where XrayWrapper blocks direct set() call
        for (let i = 0; i < float32Data.length; i++) {
          channelData[i] = float32Data[i];
        }
      }

      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(analyserNode);
      this.activeSources.add(source);
      source.onended = () => {
        this.activeSources.delete(source);
      };
      source.start(startTime);
      this.nextPlayTime = startTime + audioBuffer.duration;
    } catch (e: any) {
      Zotero.debug(`[Paper Talk] Error in playAudioChunk: ${e.message || e}`);
    }
  }

  /** Stops all currently playing audio chunks and clears the queue */
  stopPlayback(): void {
    Zotero.debug(
      "[Paper Talk] Stopping audio playback due to user interruption.",
    );
    for (const source of this.activeSources) {
      try {
        source.stop();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
    if (this.audioCtx) {
      this.nextPlayTime = this.audioCtx.currentTime;
    }
  }

  /**
   * Stops audio capture and releases all AudioContext and stream resources.
   * Safe to call multiple times.
   */
  dispose(): void {
    this.stopPlayback();
    if (this.scriptNode) {
      try {
        this.scriptNode.disconnect();
      } catch {
        // ignore
      }
      this.scriptNode = null;
    }
    if (this.analyserNode) {
      try {
        this.analyserNode.disconnect();
      } catch {
        // ignore
      }
      this.analyserNode = null;
    }
    if (this.micStream) {
      try {
        this.micStream.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore
      }
      this.micStream = null;
    }
    if (this.audioCtx) {
      try {
        this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }
    this.nextPlayTime = 0;
  }

  /**
   * Downsamples Float32 audio and converts to Int16 PCM.
   * Uses averaging over input samples to reduce aliasing.
   */
  private resampleAndConvertToPCM(
    inputBuffer: Float32Array,
    inputSampleRate: number,
    outputSampleRate: number,
  ): Int16Array {
    const ratio = inputSampleRate / outputSampleRate;
    const numOutputSamples = Math.round(inputBuffer.length / ratio);
    const result = new Int16Array(numOutputSamples);

    for (let i = 0; i < numOutputSamples; i++) {
      const nextOffset = Math.round((i + 1) * ratio);
      let accum = 0;
      let count = 0;
      for (
        let p = Math.round(i * ratio);
        p < nextOffset && p < inputBuffer.length;
        p++
      ) {
        accum += inputBuffer[p];
        count++;
      }
      const average = count > 0 ? accum / count : 0;
      const val = Math.max(-1, Math.min(1, average));
      result[i] = val < 0 ? val * 0x8000 : val * 0x7fff;
    }
    return result;
  }

  /** Converts raw Int16 PCM bytes (ArrayBuffer) to Float32 samples */
  private pcmToFloat32(arrayBuffer: ArrayBuffer): Float32Array {
    const alignedLength = arrayBuffer.byteLength - (arrayBuffer.byteLength % 2);
    const int16Array = new Int16Array(arrayBuffer, 0, alignedLength / 2);
    const float32Array = new Float32Array(int16Array.length);
    for (let i = 0; i < int16Array.length; i++) {
      float32Array[i] = int16Array[i] / (int16Array[i] < 0 ? 0x8000 : 0x7fff);
    }
    return float32Array;
  }

  /** Encodes a Uint8Array or ArrayBuffer to a base64 string via the main window's btoa */
  private arrayBufferToBase64(bufferOrView: ArrayBuffer | Uint8Array): string {
    const win = Zotero.getMainWindow() as any;
    const bytes =
      bufferOrView instanceof Uint8Array
        ? bufferOrView
        : new Uint8Array(bufferOrView);
    let binary = "";
    const chunkSize = 8192;
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
      const chunk = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, chunk as any);
    }
    return win.btoa(binary);
  }

  /** Decodes a base64 string to an ArrayBuffer via the main window's atob */
  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const win = Zotero.getMainWindow() as any;
    const binaryString = win.atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }
}
