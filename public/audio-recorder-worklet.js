class AudioRecorderWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.isRecording = false;
    this.scheduledStartTime = -1; // START_AT 用 (-1 は未指定)

    this.smoothedRms = 0;
    this.sampleCount = 0;
    this.accumulatedSum = 0;
    this.hasClippedInWindow = false;

    this.port.onmessage = (event) => {
      const { command, startTime } = event.data;
      if (command === 'START') {
        this.scheduledStartTime = -1;
        this.isRecording = true;
      } else if (command === 'START_AT' && typeof startTime === 'number') {
        this.isRecording = false;
        this.scheduledStartTime = startTime;
      } else if (command === 'STOP') {
        this.isRecording = false;
        this.scheduledStartTime = -1;
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0) {
      const channelData = input[0];
      const blockDuration = channelData.length / sampleRate;

      // VUメーター計算
      let sum = 0;
      for (let i = 0; i < channelData.length; i++) {
        const val = channelData[i];
        sum += val * val;
        if (val >= 0.98 || val <= -0.98) {
          this.hasClippedInWindow = true;
        }
      }

      this.accumulatedSum += sum;
      this.sampleCount += channelData.length;

      if (this.sampleCount >= 1920) {
        const instantRms = Math.sqrt(this.accumulatedSum / this.sampleCount);
        const alpha = instantRms > this.smoothedRms ? 0.35 : 0.15;
        this.smoothedRms = alpha * instantRms + (1 - alpha) * this.smoothedRms;

        let db = -60;
        if (this.smoothedRms > 0.0001) {
          db = 20 * Math.log10(this.smoothedRms);
        }

        this.port.postMessage({
          type: 'VU',
          db: Math.max(-60, Math.round(db * 10) / 10),
          clipped: this.hasClippedInWindow
        });

        this.accumulatedSum = 0;
        this.sampleCount = 0;
        this.hasClippedInWindow = false;
      }

      // ★ サンプル精度の予約録音開始チェック (Workletの currentTime を使用)
      if (!this.isRecording && this.scheduledStartTime >= 0) {
        if (currentTime + blockDuration > this.scheduledStartTime) {
          this.isRecording = true;
          const startSampleOffset = Math.max(
            0,
            Math.min(
              channelData.length - 1,
              Math.round((this.scheduledStartTime - currentTime) * sampleRate)
            )
          );
          this.scheduledStartTime = -1;

          const sliced = channelData.slice(startSampleOffset);
          this.port.postMessage(
            { type: 'DATA', buffer: sliced.buffer },
            [sliced.buffer]
          );
          return true;
        }
      }

      // 通常の録音中データ転送
      if (this.isRecording) {
        const bufferCopy = new Float32Array(channelData);
        this.port.postMessage(
          { type: 'DATA', buffer: bufferCopy.buffer },
          [bufferCopy.buffer]
        );
      }
    }
    return true;
  }
}

registerProcessor('audio-recorder-worklet', AudioRecorderWorklet);
