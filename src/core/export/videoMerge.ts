import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';

let ffmpeg: FFmpeg | null = null;

async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpeg && ffmpeg.loaded) {
    return ffmpeg;
  }

  ffmpeg = new FFmpeg();
  ffmpeg.on('log', () => {});

  const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm';
  await ffmpeg.load({
    coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
    wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
  });

  return ffmpeg;
}

export async function mergeVideoAndAudio(
  videoBlob: Blob,
  audioBuffer: AudioBuffer,
  onProgress?: (progressPct: number, msg: string) => void,
  videoOffsetMs = 0 // ★ 映像リップシンクオフセットを追加
): Promise<Blob> {
  try {
    if (onProgress) onProgress(10, 'FFmpeg (Wasm) を初期化中...');
    const ff = await getFFmpeg();

    if (onProgress) onProgress(20, 'ファイルを仮想メモリに書き込み中...');

    const wavBlob = audioBufferToWavBlobForMux(audioBuffer);

    const videoInputName = 'input_video.webm';
    const audioInputName = 'input_audio.wav';
    const outputName = 'output.mp4';

    await ff.writeFile(videoInputName, await fetchFile(videoBlob));
    await ff.writeFile(audioInputName, await fetchFile(wavBlob));

    if (onProgress) onProgress(40, 'FFmpeg で映像と音声を結合中 (H.264 変換)...');

    // ★ videoOffsetMs の適用
    const ffmpegArgs: string[] = [];
    if (videoOffsetMs < 0) {
      // 映像が遅れているので、頭を少しトリミングして進める
      const skipSec = Math.abs(videoOffsetMs / 1000).toFixed(3);
      ffmpegArgs.push('-ss', skipSec);
    } else if (videoOffsetMs > 0) {
      // 映像を遅らせる場合
      const delaySec = (videoOffsetMs / 1000).toFixed(3);
      ffmpegArgs.push('-itsoffset', delaySec);
    }

    ffmpegArgs.push(
      '-i', videoInputName,
      '-i', audioInputName,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-shortest',
      outputName
    );

    try {
      await ff.exec(ffmpegArgs);
    } catch {
      // Aborted() による例外は無視
    }

    if (onProgress) onProgress(90, '結合ファイルを読み込み中...');

    const data = await ff.readFile(outputName);

    let uint8Array: Uint8Array;
    if (typeof data === 'string') {
      uint8Array = new TextEncoder().encode(data);
    } else {
      uint8Array = new Uint8Array(data);
    }

    if (uint8Array.byteLength === 0) {
      throw new Error('Generated output file is 0 bytes!');
    }

    const outputBlob = new Blob([uint8Array.buffer as ArrayBuffer], { type: 'video/mp4' });

    await ff.deleteFile(videoInputName);
    await ff.deleteFile(audioInputName);
    await ff.deleteFile(outputName);

    if (onProgress) onProgress(100, '完了！');
    return outputBlob;
  } catch (err) {
    console.error('FFmpeg mux error:', err);
    throw err;
  }
}

function audioBufferToWavBlobForMux(buffer: AudioBuffer): Blob {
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
