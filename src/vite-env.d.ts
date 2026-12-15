/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

declare const __BUILD_DATE__: string;

// lamejs の型定義
declare module '@breezystack/lamejs' {
  export class Mp3Encoder {
    constructor(channels: number, sampleRate: number, kbps: number);
    encodeBuffer(left: Int16Array, right?: Int16Array): Int8Array;
    flush(): Int8Array;
  }
}

declare module 'signalsmith-stretch' {
  export default function SignalsmithStretch(
    ctx: BaseAudioContext,
    options?: {
      numberOfInputs?: number;
      numberOfOutputs?: number;
      outputChannelCount?: number[];
    }
  ): Promise<any>;
}
