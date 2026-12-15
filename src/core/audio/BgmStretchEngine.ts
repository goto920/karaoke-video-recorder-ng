import SignalsmithStretch from 'signalsmith-stretch';

export class BgmStretchEngine {
  private ctx: AudioContext;
  private stretchNode: any = null;
  private gainNode: GainNode | null = null;

  private rawAudioBuffer: AudioBuffer | null = null;
  private channelBuffers: Float32Array[] = [];
  private sampleRate = 48000;
  private numberOfChannels = 2;
  private isNodeReady = false;

  public duration = 0;
  public tempo = 1.0;
  public semitones = 0;
  public volume = 0.8;
  public isPlaying = false;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
  }

  /**
   * 既存の音声データと Wasm バッファを確実に解放（メモリリーク防止）
   */
  public async disposeCurrentSound() {
    this.stop();

    if (this.stretchNode) {
      try {
        if (typeof this.stretchNode.dropBuffers === 'function') {
          await this.stretchNode.dropBuffers();
        }
        this.stretchNode.disconnect();
      } catch {}
    }

    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {}
    }

    this.rawAudioBuffer = null;
    this.channelBuffers = [];
    this.duration = 0;
    this.isNodeReady = false;
  }

  /**
   * 【第1段階】ファイル選択時はデコードのみ行う（Safariの権限切れ防止）
   */
  public async loadFile(file: File): Promise<AudioBuffer> {
    await this.disposeCurrentSound();

    const arrayBuffer = await file.arrayBuffer();
    const decoded = await this.ctx.decodeAudioData(arrayBuffer);

    this.rawAudioBuffer = decoded;
    this.duration = decoded.duration;
    this.sampleRate = decoded.sampleRate;
    this.numberOfChannels = decoded.numberOfChannels;

    this.channelBuffers = [];
    for (let c = 0; c < this.numberOfChannels; c++) {
      this.channelBuffers.push(decoded.getChannelData(c));
    }

    this.isNodeReady = false;
    return decoded;
  }

  /**
   * 【第2段階】ユーザー操作（試聴・録音開始ボタン押下時）に Wasm ノードを安全に構築・バッファ投入
   */
  public async prepareNode(): Promise<void> {
    if (this.channelBuffers.length === 0) return;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.isNodeReady) return;

    if (!this.stretchNode) {
      this.stretchNode = await SignalsmithStretch(this.ctx);
    }

    await this.stretchNode.addBuffers(this.channelBuffers);

    if (!this.gainNode) {
      this.gainNode = this.ctx.createGain();
    }
    this.gainNode.gain.value = this.volume;

    this.stretchNode.connect(this.gainNode);
    this.gainNode.connect(this.ctx.destination);
    this.isNodeReady = true;
  }

  /**
   * 指定した AudioContext 時刻で正確に再生開始（0サンプル誤差の録音同期用）
   */
  public async startAt(outputTime: number, offsetSec = 0) {
    if (this.channelBuffers.length === 0) return;
    await this.prepareNode();

    const safeOffset = Math.max(0, Math.min(offsetSec, this.duration));
    this.stretchNode.schedule({
      output: outputTime,
      active: true,
      input: safeOffset,
      rate: this.tempo,
      semitones: this.semitones,
    });
    this.isPlaying = true;
  }

  /**
   * 事前試聴用の即時再生
   */
  public async playPreview(offsetSec = 0) {
    if (this.channelBuffers.length === 0) return;
    await this.prepareNode();
    // AudioEngine.ts 実機検証済みの安定化ウェイト
    await new Promise((r) => setTimeout(r, 30));
    await this.startAt(this.ctx.currentTime + 0.05, offsetSec);
  }

  public stop() {
    if (this.stretchNode) {
      try {
        this.stretchNode.schedule({ active: false });
      } catch {}
    }
    this.isPlaying = false;
  }

  public setTempo(tempo: number) {
    this.tempo = tempo;
    if (this.stretchNode && this.isPlaying) {
      this.stretchNode.schedule({ rate: tempo });
    }
  }

  public setSemitones(semitones: number) {
    this.semitones = semitones;
    if (this.stretchNode && this.isPlaying) {
      this.stretchNode.schedule({ semitones });
    }
  }

  public setVolume(vol: number) {
    this.volume = vol;
    if (this.gainNode) {
      this.gainNode.gain.value = vol;
    }
  }

  public getRawBuffer(): AudioBuffer | null {
    return this.rawAudioBuffer;
  }

  /**
   * プレビュー・エクスポート用に、現在のキー・テンポ設定が適用された AudioBuffer をオフライン生成
   * ※ 変更なし (tempo === 1.0 && semitones === 0) の場合は一瞬で生バッファを返す
   */
  public async getProcessedBufferForPreview(recordedDurationSec?: number): Promise<AudioBuffer | null> {
    if (!this.rawAudioBuffer || this.channelBuffers.length === 0) return null;

    // 変更がなければ元のバッファをそのまま返す（計算コストゼロ）
    if (this.tempo === 1.0 && this.semitones === 0) {
      return this.rawAudioBuffer;
    }

    // 実際に演奏されるトータル長さを算出（録音尺が分かっている場合は余裕+2秒で高速化）
    const fullStretchedSec = this.duration / this.tempo;
    const renderDurationSec = recordedDurationSec
      ? Math.min(fullStretchedSec, recordedDurationSec + 2.0)
      : fullStretchedSec;

    const totalFrames = Math.ceil(Math.max(0.5, renderDurationSec) * this.sampleRate);
    const OfflineCtx = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
    const offlineCtx = new OfflineCtx(this.numberOfChannels, totalFrames, this.sampleRate);

    const offlineStretch = await SignalsmithStretch(offlineCtx, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [this.numberOfChannels],
    });

    offlineStretch.connect(offlineCtx.destination);
    await offlineStretch.addBuffers(this.channelBuffers);

    offlineStretch.schedule({
      output: 0,
      active: true,
      input: 0,
      rate: this.tempo,
      semitones: this.semitones,
    });

    // AudioEngine.ts と同様のスケジュール安定ウェイト
    await new Promise((resolve) => setTimeout(resolve, 50));

    const renderedBuffer = await offlineCtx.startRendering();
    await offlineStretch.dropBuffers?.();

    return renderedBuffer;
  }
}
