/** Sample rate (Hz) for microphone input sent to Gemini Live API */
export const AUDIO_INPUT_SAMPLE_RATE = 16000;

/** Sample rate (Hz) for audio output received from Gemini Live API */
export const AUDIO_OUTPUT_SAMPLE_RATE = 24000;

/** Buffer size for ScriptProcessorNode audio capture */
export const AUDIO_BUFFER_SIZE = 2048;

/** Maximum number of characters of PDF text to send per session */
export const PDF_TEXT_MAX_CHARS = 50000;

/** Default Gemini Live model to use if not configured in preferences */
export const DEFAULT_MODEL = "gemini-2.0-flash-live-preview";

/** Default voice name for Gemini Live speech output */
export const DEFAULT_VOICE = "Zephyr";
