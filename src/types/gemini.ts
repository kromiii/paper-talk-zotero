/** Inline audio/text data embedded in a model response part */
export interface GeminiInlineData {
  data: string;
  mimeType?: string;
  MimeType?: string;
}

/** A single part of a model turn response */
export interface GeminiPart {
  text?: string;
  Text?: string;
  inlineData?: GeminiInlineData;
  InlineData?: GeminiInlineData;
}

/** A turn produced by the model */
export interface GeminiModelTurn {
  parts?: GeminiPart[];
  Parts?: GeminiPart[];
}

/** Server-side content including model turns and turn completion signals */
export interface GeminiServerContent {
  modelTurn?: GeminiModelTurn;
  ModelTurn?: GeminiModelTurn;
  turnComplete?: boolean;
  TurnComplete?: boolean;
  interrupted?: boolean;
  Interrupted?: boolean;
}

/** A single function call requested by the model */
export interface GeminiFunctionCall {
  name: string;
  id: string;
  args?: Record<string, unknown>;
}

/** A tool call message containing one or more function calls */
export interface GeminiToolCall {
  functionCalls?: GeminiFunctionCall[];
  FunctionCalls?: GeminiFunctionCall[];
}

export interface GeminiSessionResumptionUpdate {
  resumable?: boolean;
  newHandle?: string;
  Resumable?: boolean;
  NewHandle?: string;
}

export interface GeminiGoAway {
  timeLeft?: string;
  TimeLeft?: string;
}

/** Top-level message received from the Gemini Live API server */
export interface GeminiServerMessage {
  serverContent?: GeminiServerContent;
  ServerContent?: GeminiServerContent;
  toolCall?: GeminiToolCall;
  ToolCall?: GeminiToolCall;
  setupComplete?: boolean;
  sessionResumptionUpdate?: GeminiSessionResumptionUpdate;
  SessionResumptionUpdate?: GeminiSessionResumptionUpdate;
  goAway?: GeminiGoAway;
  GoAway?: GeminiGoAway;
}
