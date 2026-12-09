import { Mp3Encoder } from '@breezystack/lamejs';

function createOfflinePlateIR(ctx: BaseAudioContext, durationSec = 1.8, decay = 2.5): AudioBuffer {
  const length = ctx.sampleRate * durationSec;
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  for (let i = 0; i < length; i++) {
    const t = i / length;
    const env = Math.exp(-t * decay);
    const damping = Math.exp(-t * decay * 1.5);
    left[i] = (Math.random() * 2 - 1) * env * damping;
    right[i] = (Math.random() * 2 - 1) * env * damping;
  }
  return buffer;
}

/**
 * AudioBuffer を高品質 MP3 Blob (192kbps) に変換する
 */
export function audioBufferToMp3Blob(buffer: AudioBuffer, kbps = 192): Blob {
  const channels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const mp3encoder = new Mp3Encoder(channels, sampleRate, kbps);
  const mp3Data: Uint8Array[] = []; // 型を Uint8Array[] に統一

  const numSamples = buffer.length;
  const leftFloat = buffer.getChannelData(0);
  const rightFloat = channels > 1 ? buffer.getChannelData(1) : leftFloat;

  const sampleBlockSize = 1152;
  const leftChunk = new Int16Array(sampleBlockSize);
  const rightChunk = new Int16Array(sampleBlockSize);

  let chunkIdx = 0;
  for (let i = 0; i < numSamples; i++) {
    let sL = Math.max(-1, Math.min(1, leftFloat[i]));
    leftChunk[chunkIdx] = sL < 0 ? sL * 0x8000 : sL * 0x7fff;

    let sR = Math.max(-1, Math.min(1, rightFloat[i]));
    rightChunk[chunkIdx] = sR < 0 ? sR * 0x8000 : sR * 0x7fff;

    chunkIdx++;

    if (chunkIdx === sampleBlockSize) {
      const mp3buf = channels === 1
        ? mp3encoder.encodeBuffer(leftChunk)
        : mp3encoder.encodeBuffer(leftChunk, rightChunk);
      if (mp3buf.length > 0) {
        mp3Data.push(new Uint8Array(mp3buf.buffer, mp3buf.byteOffset, mp3buf.byteLength));
      }
      chunkIdx = 0;
    }
  }

  if (chunkIdx > 0) {
    const remainingL = leftChunk.subarray(0, chunkIdx);
    const remainingR = rightChunk.subarray(0, chunkIdx);
    const mp3buf = channels === 1
      ? mp3encoder.encodeBuffer(remainingL)
      : mp3encoder.encodeBuffer(remainingL, remainingR);
    if (mp3buf.length > 0) {
      mp3Data.push(new Uint8Array(mp3buf.buffer, mp3buf.byteOffset, mp3buf.byteLength));
    }
  }

  const flushBuf = mp3encoder.flush();
  if (flushBuf.length > 0) {
    mp3Data.push(new Uint8Array(flushBuf.buffer, flushBuf.byteOffset, flushBuf.byteLength));
  }

  return new Blob(mp3Data as unknown as BlobPart[], { type: 'audio/mp3' });
}

/**
 * AudioBuffer を 16-bit 48kHz リニア PCM WAV Blob に変換する
 */
export function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1;
  const bitDepth = 16;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;

  const numSamples = buffer.length;
  const dataSize = numSamples * blockAlign;
  const headerSize = 44;
  const totalSize = headerSize + dataSize;

  const arrayBuffer = new ArrayBuffer(totalSize);
  const view = new DataView(arrayBuffer);

  function writeString(offset: number, str: string) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  const channelData: Float32Array[] = [];
  for (let i = 0; i < numChannels; i++) {
    channelData.push(buffer.getChannelData(i));
  }

  for (let i = 0; i < numSamples; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      let sample = channelData[ch][i];
      sample = Math.max(-1, Math.min(1, sample));
      const intSample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, intSample, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

export interface RenderParams {
  vocalData: Float32Array;
  bgmBuffer: AudioBuffer | null;
  sampleRate: number;
  offsetMs: number;
  bgmVol: number;
  vocalVol: number;
  masterVol: number;
  clarity: number;
  comp: number;
  reverb: number;
  delay: number;
  bpm: number;
  maximizer: 'off' | 'natural' | 'loud';
}

export async function renderMasterMix(params: RenderParams): Promise<AudioBuffer> {
  const {
    vocalData,
    bgmBuffer,
    sampleRate,
    offsetMs,
    bgmVol,
    vocalVol,
    masterVol,
    clarity,
    comp,
    reverb,
    delay,
    bpm,
    maximizer,
  } = params;

  const vocalDuration = vocalData.length / sampleRate;
  const bgmDuration = bgmBuffer ? bgmBuffer.duration : 0;
  const totalDuration = Math.max(vocalDuration, bgmDuration) + 1.5;

  const offlineCtx = new OfflineAudioContext(2, Math.ceil(totalDuration * sampleRate), sampleRate);

  const masterLimiter = offlineCtx.createDynamicsCompressor();
  masterLimiter.threshold.value = -0.5;
  masterLimiter.ratio.value = 20;
  masterLimiter.attack.value = 0.001;
  masterLimiter.release.value = 0.05;
  masterLimiter.connect(offlineCtx.destination);

  const masterGain = offlineCtx.createGain();
  masterGain.gain.value = masterVol;

  const maximizerComp = offlineCtx.createDynamicsCompressor();
  maximizerComp.attack.value = 0.005;
  maximizerComp.release.value = 0.15;

  const maximizerMakeup = offlineCtx.createGain();

  if (maximizer === 'off') {
    maximizerComp.threshold.value = 0;
    maximizerComp.ratio.value = 1;
    maximizerMakeup.gain.value = 1.0;
  } else if (maximizer === 'natural') {
    maximizerComp.threshold.value = -14;
    maximizerComp.ratio.value = 2.5;
    maximizerMakeup.gain.value = 1.25;
  } else {
    maximizerComp.threshold.value = -20;
    maximizerComp.ratio.value = 4.0;
    maximizerMakeup.gain.value = 1.6;
  }

  maximizerComp.connect(maximizerMakeup);
  maximizerMakeup.connect(masterGain);
  masterGain.connect(masterLimiter);

  if (bgmBuffer) {
    const bgmSource = offlineCtx.createBufferSource();
    bgmSource.buffer = bgmBuffer;
    const bgmGain = offlineCtx.createGain();
    bgmGain.gain.value = bgmVol;
    bgmSource.connect(bgmGain);
    bgmGain.connect(maximizerComp);
    bgmSource.start(0);
  }

  const vocalBuffer = offlineCtx.createBuffer(1, vocalData.length, sampleRate);
  vocalBuffer.getChannelData(0).set(vocalData);
  const vocalSource = offlineCtx.createBufferSource();
  vocalSource.buffer = vocalBuffer;

  const vocalStartTime = Math.max(0, offsetMs / 1000);
  const vocalBufferOffset = Math.max(0, -offsetMs / 1000);

  const eqLowCut = offlineCtx.createBiquadFilter();
  eqLowCut.type = 'highpass';
  eqLowCut.frequency.value = 80;

  const eqMidCut = offlineCtx.createBiquadFilter();
  eqMidCut.type = 'peaking';
  eqMidCut.frequency.value = 350;
  eqMidCut.Q.value = 1.0;
  eqMidCut.gain.value = -5 * (clarity / 100);

  const eqHighBoost = offlineCtx.createBiquadFilter();
  eqHighBoost.type = 'peaking';
  eqHighBoost.frequency.value = 3500;
  eqHighBoost.Q.value = 1.2;
  eqHighBoost.gain.value = 6 * (clarity / 100);

  const vocalComp = offlineCtx.createDynamicsCompressor();
  const compFactor = comp / 100;
  vocalComp.threshold.value = -4 - 24 * compFactor;
  vocalComp.ratio.value = 1.5 + 4.5 * compFactor;
  vocalComp.attack.value = 0.003;
  vocalComp.release.value = 0.25;

  const compMakeup = offlineCtx.createGain();
  compMakeup.gain.value = 1.0 + 1.0 * compFactor;

  const vocalDryOut = offlineCtx.createGain();

  vocalSource.connect(eqLowCut);
  eqLowCut.connect(eqMidCut);
  eqMidCut.connect(eqHighBoost);
  eqHighBoost.connect(vocalComp);
  vocalComp.connect(compMakeup);
  compMakeup.connect(vocalDryOut);

  const reverbConvolver = offlineCtx.createConvolver();
  reverbConvolver.buffer = createOfflinePlateIR(offlineCtx);
  const reverbWetGain = offlineCtx.createGain();
  reverbWetGain.gain.value = (reverb / 100) * 0.65;

  vocalDryOut.connect(reverbConvolver);
  reverbConvolver.connect(reverbWetGain);

  const t8th = 30 / bpm;
  const tDotted8th = 45 / bpm;
  const delayLeft = offlineCtx.createDelay(1.0);
  delayLeft.delayTime.value = t8th;
  const delayRight = offlineCtx.createDelay(1.0);
  delayRight.delayTime.value = tDotted8th;
  const delayFeedback = offlineCtx.createGain();
  delayFeedback.gain.value = 0.35;

  const delayPannerL = offlineCtx.createStereoPanner ? offlineCtx.createStereoPanner() : null;
  const delayPannerR = offlineCtx.createStereoPanner ? offlineCtx.createStereoPanner() : null;
  if (delayPannerL) delayPannerL.pan.value = -0.7;
  if (delayPannerR) delayPannerR.pan.value = 0.7;

  const delayWetGain = offlineCtx.createGain();
  delayWetGain.gain.value = (delay / 100) * 0.45;

  vocalDryOut.connect(delayLeft);
  delayLeft.connect(delayRight);
  delayRight.connect(delayFeedback);
  delayFeedback.connect(delayLeft);

  if (delayPannerL && delayPannerR) {
    delayLeft.connect(delayPannerL);
    delayRight.connect(delayPannerR);
    delayPannerL.connect(delayWetGain);
    delayPannerR.connect(delayWetGain);
  } else {
    delayLeft.connect(delayWetGain);
    delayRight.connect(delayWetGain);
  }

  const vocalMainGain = offlineCtx.createGain();
  vocalMainGain.gain.value = vocalVol;

  vocalDryOut.connect(vocalMainGain);
  reverbWetGain.connect(vocalMainGain);
  delayWetGain.connect(vocalMainGain);
  vocalMainGain.connect(maximizerComp);

  vocalSource.start(vocalStartTime, vocalBufferOffset);

  return await offlineCtx.startRendering();
}

export async function renderDryVocalStem(
  vocalData: Float32Array,
  sampleRate: number,
  offsetMs: number,
  totalLengthSec: number
): Promise<AudioBuffer> {
  const offlineCtx = new OfflineAudioContext(1, Math.ceil(totalLengthSec * sampleRate), sampleRate);

  const vocalBuffer = offlineCtx.createBuffer(1, vocalData.length, sampleRate);
  vocalBuffer.getChannelData(0).set(vocalData);

  const vocalSource = offlineCtx.createBufferSource();
  vocalSource.buffer = vocalBuffer;

  const vocalStartTime = Math.max(0, offsetMs / 1000);
  const vocalBufferOffset = Math.max(0, -offsetMs / 1000);

  vocalSource.connect(offlineCtx.destination);
  vocalSource.start(vocalStartTime, vocalBufferOffset);

  return await offlineCtx.startRendering();
}

export function downloadFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);
}
