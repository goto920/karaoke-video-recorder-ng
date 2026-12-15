/**
 * オーディオ往復遅延（Round-Trip Latency）自動測定エンジン
 * 不等間隔のログチャープ信号 + 高速 FFT 相互相関を使用
 */

export interface CalibrationResult {
  latencyMs: number;      // 推定された遅延時間 (ms)
  confidence: number;     // 信頼度スコア (ピーク対平均比、目安: 8.0以上で確実)
  success: boolean;       // 測定成功判定
  referenceSignal: Float32Array;
  recordedSignal: Float32Array;
}

// テスト信号の全体の長さ (秒) ※1.0秒分の最大遅延余裕を含む
export const TEST_SIGNAL_DURATION_SEC = 1.0;
export const RECORD_DURATION_SEC = 2.2;

/**
 * 1発のログチャープ音 (400Hz -> 3200Hz) をバッファに書き込む
 */
function writeLogChirp(
  buffer: Float32Array,
  sampleRate: number,
  startSec: number,
  durationSec = 0.05,
  fStart = 400,
  fEnd = 3200,
  amplitude = 0.7
) {
  const startIdx = Math.floor(startSec * sampleRate);
  const numSamples = Math.floor(durationSec * sampleRate);
  const k = Math.log(fEnd / fStart) / durationSec;

  for (let i = 0; i < numSamples; i++) {
    const idx = startIdx + i;
    if (idx >= buffer.length) break;

    const t = i / sampleRate;
    // 位相積分
    const phase = (2 * Math.PI * fStart * (Math.exp(k * t) - 1)) / k;
    // ハニング窓によるフェードイン・アウト (クリックノイズ防止)
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (numSamples - 1)));
    buffer[idx] += Math.sin(phase) * window * amplitude;
  }
}

/**
 * 誤検出しない「不等間隔・異音高」の基準テスト信号を生成
 */
export function generateCalibrationSignal(sampleRate: number): Float32Array {
  const length = Math.floor(TEST_SIGNAL_DURATION_SEC * sampleRate);
  const signal = new Float32Array(length);

  // 不等間隔の3発のチャープ (0.10s, 0.37s, 0.78s)
  writeLogChirp(signal, sampleRate, 0.10, 0.05, 450, 2800, 0.75);
  writeLogChirp(signal, sampleRate, 0.37, 0.05, 600, 3400, 0.75);
  writeLogChirp(signal, sampleRate, 0.78, 0.05, 500, 3100, 0.75);

  return signal;
}

/**
 * インプレース Radix-2 Cooley-Tukey FFT
 */
function fft(real: Float32Array, imag: Float32Array, inverse = false) {
  const n = real.length;

  // ビット反転並べ替え
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  // バタフライ演算
  const dir = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angle = (dir * 2 * Math.PI) / len;
    const wLenR = Math.cos(angle);
    const wLenI = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wR = 1;
      let wI = 0;
      for (let k = 0; k < halfLen; k++) {
        const uR = real[i + k];
        const uI = imag[i + k];
        const tR = wR * real[i + k + halfLen] - wI * imag[i + k + halfLen];
        const tI = wR * imag[i + k + halfLen] + wI * real[i + k + halfLen];

        real[i + k] = uR + tR;
        imag[i + k] = uI + tI;
        real[i + k + halfLen] = uR - tR;
        imag[i + k + halfLen] = uI - tI;

        const nextWR = wR * wLenR - wI * wLenI;
        wI = wR * wLenI + wI * wLenR;
        wR = nextWR;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      real[i] /= n;
      imag[i] /= n;
    }
  }
}

/**
 * 基準信号と録音信号から高速相互相関で遅延 (ms) を推定する
 */
export function estimateAudioLatency(
  reference: Float32Array,
  recorded: Float32Array,
  sampleRate: number
): CalibrationResult {
  // FFT サイズは (ref + rec) を収容できる最小の 2 のべき乗
  const minSize = reference.length + recorded.length;
  let fftSize = 1;
  while (fftSize < minSize) fftSize <<= 1;

  const refR = new Float32Array(fftSize);
  const refI = new Float32Array(fftSize);
  const recR = new Float32Array(fftSize);
  const recI = new Float32Array(fftSize);

  // DCオフセット除去しつつコピー
  let recMean = 0;
  for (let i = 0; i < recorded.length; i++) recMean += recorded[i];
  recMean /= Math.max(1, recorded.length);

  for (let i = 0; i < reference.length; i++) refR[i] = reference[i];
  for (let i = 0; i < recorded.length; i++) recR[i] = recorded[i] - recMean;

  // 1. 両信号を FFT
  fft(refR, refI, false);
  fft(recR, recI, false);

  // 2. クロスパワースペクトル: conj(FFT(ref)) * FFT(rec)
  // ラグ k において recorded[n + k] と reference[n] の一致度が出る
  const corrR = new Float32Array(fftSize);
  const corrI = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    const aR = refR[i];
    const aI = -refI[i]; // 複素共役
    const bR = recR[i];
    const bI = recI[i];
    corrR[i] = aR * bR - aI * bI;
    corrI[i] = aR * bI + aI * bR;
  }

  // 3. 逆 FFT で相互相関関数を得る
  fft(corrR, corrI, true);

  // 4. 探索範囲: 0ms 〜 1100ms の正のラグ領域で最大ピークを探す
  const minLag = 0;
  const maxLag = Math.min(fftSize - 1, Math.floor(1.1 * sampleRate));

  let maxAbsVal = 0;
  let bestLag = 0;
  let sumAbsVal = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    // 位相反転しているマイク/スピーカーもあるため絶対値でピーク評価
    const absVal = Math.abs(corrR[lag]);
    sumAbsVal += absVal;
    if (absVal > maxAbsVal) {
      maxAbsVal = absVal;
      bestLag = lag;
    }
  }

  const meanAbsVal = sumAbsVal / (maxLag - minLag + 1);
  // 信頼度: ピークが平均ノイズフロアの何倍突出しているか
  const confidence = meanAbsVal > 0 ? maxAbsVal / meanAbsVal : 0;
  const latencyMs = Math.round((bestLag / sampleRate) * 1000);

  // 信頼度が 5.0 以上、かつ録音レベルが極端に無音でなければ成功とみなす
  let recMaxAmp = 0;
  for (let i = 0; i < recorded.length; i++) {
    const a = Math.abs(recorded[i]);
    if (a > recMaxAmp) recMaxAmp = a;
  }

  const success = confidence >= 5.0 && recMaxAmp >= 0.005;

  return {
    latencyMs,
    confidence: Math.round(confidence * 10) / 10,
    success,
    referenceSignal: reference,
    recordedSignal: recorded,
  };
}
