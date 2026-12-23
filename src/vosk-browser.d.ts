declare module 'vosk-browser' {
  export interface VoskModelLoadMessage {
    event: 'load';
    result: boolean;
  }
  export interface VoskErrorEvent {
    event: 'error';
    error?: string;
    recognizerId?: string;
  }
  export interface VoskResultEvent {
    event: 'result';
    recognizerId: string;
    result: {
      text?: string;
      result?: Array<{ conf: number; start: number; end: number; word: string }>;
    };
  }
  export interface VoskPartialResultEvent {
    event: 'partialresult';
    recognizerId: string;
    result: { partial?: string };
  }

  export interface VoskRecognizer {
    id: string;
    on(event: 'result', listener: (message: VoskResultEvent) => void): void;
    on(event: 'partialresult', listener: (message: VoskPartialResultEvent) => void): void;
    on(event: 'error', listener: (message: VoskErrorEvent) => void): void;
    on(event: string, listener: (message: unknown) => void): void;
    acceptWaveform(buffer: AudioBuffer): void;
    acceptWaveformFloat(buffer: Float32Array, sampleRate: number): void;
    retrieveFinalResult(): void;
    remove(): void;
  }

  export class Model {
    constructor(modelUrl: string, logLevel?: number);
    readonly ready: boolean;
    on(event: 'load', listener: (message: VoskModelLoadMessage) => void): void;
    on(event: 'error', listener: (message: VoskErrorEvent) => void): void;
    on(event: string, listener: (message: unknown) => void): void;
    terminate(): void;
    setLogLevel(level: number): void;
    readonly KaldiRecognizer: new (sampleRate: number, grammar?: string) => VoskRecognizer;
  }

  export function createModel(modelUrl: string, logLevel?: number): Promise<Model>;
}
