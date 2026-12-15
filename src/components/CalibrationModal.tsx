import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  Volume2,
  Video,
  Play,
  Square,
  Check,
  Sparkles,
  RefreshCw,
  Mic,
  AlertTriangle,
} from 'lucide-react';
import {
  generateCalibrationSignal,
  estimateAudioLatency,
  RECORD_DURATION_SEC,
  type CalibrationResult,
} from '../core/audio/latencyCalibrator';
import { createSafeMediaRecorder } from '../core/video/mediaRecorderHelper';
import { type Language } from '../i18n';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  audioCtx: AudioContext | null;
  workletNode: AudioWorkletNode | null;
  videoStream: MediaStream | null;
  registerDataHandler: (handler: ((chunk: Float32Array) => void) | null) => void;
  initialAudioOffsetMs: number;
  initialVideoOffsetMs: number;
  onSave: (audioOffsetMs: number, videoOffsetMs: number) => void;
}

export const CalibrationModal: React.FC<Props> = ({
  isOpen,
  onClose,
  lang,
  audioCtx,
  workletNode,
  videoStream,
  registerDataHandler,
  initialAudioOffsetMs,
  initialVideoOffsetMs,
  onSave,
}) => {
  const [activeTab, setActiveTab] = useState<'audio' | 'video'>('audio');

  const [audioOffsetMs, setAudioOffsetMs] = useState(initialAudioOffsetMs);
  const [isMeasuringAudio, setIsMeasuringAudio] = useState(false);
  const [audioResult, setAudioResult] = useState<CalibrationResult | null>(null);
  const [isVerifyingAudio, setIsVerifyingAudio] = useState(false);

  const [videoOffsetMs, setVideoOffsetMs] = useState(initialVideoOffsetMs);
  const [isRecordingVideoTest, setIsRecordingVideoTest] = useState(false);
  const [videoTestCountdown, setVideoTestCountdown] = useState(0);
  const [testVideoBlob, setTestVideoBlob] = useState<Blob | null>(null);
  const [testVocalData, setTestVocalData] = useState<Float32Array | null>(null);
  const [isLoopPlaying, setIsLoopPlaying] = useState(false);

  const recChunksRef = useRef<Float32Array[]>([]);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const testVideoUrlRef = useRef<string>('');
  const loopTimerRef = useRef<number | null>(null);
  const verifySourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const seekDebounceRef = useRef<number | null>(null);

  const stopAllAudioPlayback = useCallback(() => {
    verifySourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {}
    });
    verifySourcesRef.current = [];
    setIsVerifyingAudio(false);
    setIsLoopPlaying(false);
    if (loopTimerRef.current) {
      clearTimeout(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    if (previewVideoRef.current) {
      previewVideoRef.current.pause();
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setAudioOffsetMs(initialAudioOffsetMs);
      setVideoOffsetMs(initialVideoOffsetMs);
    }
    return () => {
      stopAllAudioPlayback();
      registerDataHandler(null);
      if (testVideoUrlRef.current) URL.revokeObjectURL(testVideoUrlRef.current);
      if (loopTimerRef.current) clearTimeout(loopTimerRef.current);
    };
  }, [isOpen, initialAudioOffsetMs, initialVideoOffsetMs, stopAllAudioPlayback]);

  // ライブカメラ映像の接続
  useEffect(() => {
    if (isOpen && activeTab === 'video' && !testVideoBlob && liveVideoRef.current && videoStream) {
      liveVideoRef.current.srcObject = videoStream;
      liveVideoRef.current.play().catch(() => {});
    }
  }, [isOpen, activeTab, testVideoBlob, videoStream]);

  // テスト録画完了後、プレビュービデオ要素に録画BlobのURLを確実にセット
  useEffect(() => {
    if (testVideoBlob && previewVideoRef.current && testVideoUrlRef.current) {
      previewVideoRef.current.srcObject = null;
      previewVideoRef.current.src = testVideoUrlRef.current;
      previewVideoRef.current.load();
    }
  }, [testVideoBlob]);

  // 1. オーディオ往復遅延（RTL）自動測定
  const handleMeasureAudio = async () => {
    if (!audioCtx || !workletNode) {
      alert(lang === 'ja' ? '先にカメラとマイクを起動してください。' : 'Please start camera & mic first.');
      return;
    }
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    stopAllAudioPlayback();
    setIsMeasuringAudio(true);
    setAudioResult(null);
    recChunksRef.current = [];

    registerDataHandler((chunk) => {
      recChunksRef.current.push(chunk);
    });

    const sampleRate = audioCtx.sampleRate;
    const refSignal = generateCalibrationSignal(sampleRate);
    const refBuffer = audioCtx.createBuffer(1, refSignal.length, sampleRate);
    refBuffer.getChannelData(0).set(refSignal);

    const startTime = audioCtx.currentTime + 0.15;

    const src = audioCtx.createBufferSource();
    src.buffer = refBuffer;
    src.connect(audioCtx.destination);
    src.start(startTime);

    workletNode.port.postMessage({ command: 'START_AT', startTime });

    setTimeout(() => {
      workletNode.port.postMessage({ command: 'STOP' });
      registerDataHandler(null);

      const totalLen = recChunksRef.current.reduce((acc, c) => acc + c.length, 0);
      const recorded = new Float32Array(totalLen);
      let off = 0;
      for (const c of recChunksRef.current) {
        recorded.set(c, off);
        off += c.length;
      }

      const result = estimateAudioLatency(refSignal, recorded, sampleRate);
      setAudioResult(result);
      if (result.success) {
        setAudioOffsetMs(-result.latencyMs);
      }
      setIsMeasuringAudio(false);
    }, (RECORD_DURATION_SEC + 0.25) * 1000);
  };

  // 確認再生
  const handleVerifyAudio = () => {
    if (!audioCtx || !audioResult) return;
    if (isVerifyingAudio) {
      stopAllAudioPlayback();
      return;
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const sampleRate = audioCtx.sampleRate;
    const refBuf = audioCtx.createBuffer(1, audioResult.referenceSignal.length, sampleRate);
    refBuf.getChannelData(0).set(audioResult.referenceSignal);

    const recBuf = audioCtx.createBuffer(1, audioResult.recordedSignal.length, sampleRate);
    recBuf.getChannelData(0).set(audioResult.recordedSignal);

    const now = audioCtx.currentTime + 0.05;
    const baseDelay = 1.2;

    const refSrc = audioCtx.createBufferSource();
    refSrc.buffer = refBuf;
    const refGain = audioCtx.createGain();
    refGain.gain.value = 0.5;
    refSrc.connect(refGain);
    refGain.connect(audioCtx.destination);

    const recSrc = audioCtx.createBufferSource();
    recSrc.buffer = recBuf;
    const recGain = audioCtx.createGain();
    recGain.gain.value = 1.2;
    recSrc.connect(recGain);
    recGain.connect(audioCtx.destination);

    refSrc.start(now + baseDelay);
    const recStartTime = Math.max(now, now + baseDelay + audioOffsetMs / 1000);
    recSrc.start(recStartTime);

    verifySourcesRef.current = [refSrc, recSrc];
    setIsVerifyingAudio(true);

    refSrc.onended = () => {
      setIsVerifyingAudio(false);
    };
  };

  // 2. 映像リップシンク 5秒スティック/手拍子テスト
  const handleStartVideoTest = async () => {
    if (!audioCtx || !workletNode || !videoStream) {
      alert(lang === 'ja' ? '先にカメラとマイクを起動してください。' : 'Please start camera & mic first.');
      return;
    }
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    stopAllAudioPlayback();
    setTestVideoBlob(null);
    setTestVocalData(null);
    recChunksRef.current = [];
    setIsRecordingVideoTest(true);
    setVideoTestCountdown(5);

    registerDataHandler((chunk) => {
      recChunksRef.current.push(chunk);
    });

    const startTime = audioCtx.currentTime + 0.05;
    workletNode.port.postMessage({ command: 'START_AT', startTime });

    const blobs: Blob[] = [];
    const recorder = createSafeMediaRecorder(videoStream);
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) blobs.push(e.data);
    };
    recorder.start(100);

    let secLeft = 5;
    const interval = setInterval(() => {
      secLeft -= 1;
      setVideoTestCountdown(secLeft);
      if (secLeft <= 0) {
        clearInterval(interval);
        workletNode.port.postMessage({ command: 'STOP' });
        registerDataHandler(null);

        const totalLen = recChunksRef.current.reduce((acc, c) => acc + c.length, 0);
        const merged = new Float32Array(totalLen);
        let off = 0;
        for (const c of recChunksRef.current) {
          merged.set(c, off);
          off += c.length;
        }
        setTestVocalData(merged);

        recorder.onstop = () => {
          const mime = recorder.mimeType || 'video/webm';
          const blob = new Blob(blobs, { type: mime });
          if (testVideoUrlRef.current) URL.revokeObjectURL(testVideoUrlRef.current);
          testVideoUrlRef.current = URL.createObjectURL(blob);
          setTestVideoBlob(blob);
          setIsRecordingVideoTest(false);
        };
        recorder.stop();
      }
    }, 1000);
  };

  const playVideoTestLoop = (overrideVideoOffset = videoOffsetMs) => {
    if (!audioCtx || !testVocalData || !previewVideoRef.current) return;
    stopAllAudioPlayback();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const runOnce = () => {
      if (!previewVideoRef.current || !testVocalData) return;
      const now = audioCtx.currentTime + 0.05;
      const baseDelay = 1.2;

      const vBuf = audioCtx.createBuffer(1, testVocalData.length, audioCtx.sampleRate);
      vBuf.getChannelData(0).set(testVocalData);
      const vocalSrc = audioCtx.createBufferSource();
      vocalSrc.buffer = vBuf;
      const vGain = audioCtx.createGain();
      vGain.gain.value = 1.5;
      vocalSrc.connect(vGain);
      vGain.connect(audioCtx.destination);

      const audioStart = Math.max(now, now + baseDelay + audioOffsetMs / 1000);
      vocalSrc.start(audioStart);
      verifySourcesRef.current = [vocalSrc];

      const vOffsetSec = overrideVideoOffset / 1000;
      const videoStartTimeInClip = Math.max(0, -vOffsetSec);
      const videoPlayDelayMs = (0.05 + baseDelay + Math.max(0, vOffsetSec)) * 1000;

      const vid = previewVideoRef.current;
      if (vid.src !== testVideoUrlRef.current) {
        vid.src = testVideoUrlRef.current;
      }
      vid.pause();
      vid.currentTime = videoStartTimeInClip;

      setTimeout(() => {
        vid.play().catch(() => {});
      }, videoPlayDelayMs);

      setIsLoopPlaying(true);

      loopTimerRef.current = window.setTimeout(() => {
        runOnce();
      }, 6500);
    };

    runOnce();
  };

  const handleVideoOffsetChange = (newOffset: number) => {
    setVideoOffsetMs(newOffset);
    if (isLoopPlaying) {
      if (seekDebounceRef.current) clearTimeout(seekDebounceRef.current);
      seekDebounceRef.current = window.setTimeout(() => {
        playVideoTestLoop(newOffset);
      }, 150);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-950/85 backdrop-blur-md">
      <div className="bg-slate-900 border border-slate-800 w-full max-w-lg rounded-2xl p-5 shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 text-indigo-400 font-bold text-base">
            <Sparkles className="w-5 h-5" />
            <span>{lang === 'ja' ? 'タイミング同期キャリブレーション' : 'Sync Calibration'}</span>
          </div>
          <button
            onClick={() => {
              stopAllAudioPlayback();
              onClose();
            }}
            className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex bg-slate-950 border border-slate-800 p-1 rounded-xl text-xs font-semibold">
          <button
            onClick={() => {
              stopAllAudioPlayback();
              setActiveTab('audio');
            }}
            className={`flex-1 py-2 rounded-lg transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'audio' ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>{lang === 'ja' ? '① 音声の同期 (自動)' : '1. Audio Sync (Auto)'}</span>
          </button>
          <button
            onClick={() => {
              stopAllAudioPlayback();
              setActiveTab('video');
            }}
            className={`flex-1 py-2 rounded-lg transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'video' ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Video className="w-3.5 h-3.5" />
            <span>{lang === 'ja' ? '② 映像の同期 (棒叩き)' : '2. Video Sync (Clap)'}</span>
          </button>
        </div>

        {activeTab === 'audio' && (
          <div className="space-y-4 text-xs">
            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 space-y-2 leading-relaxed text-slate-300">
              <p className="font-bold text-indigo-300">
                {lang === 'ja'
                  ? '🎵 BGMと歌声のズレ（往復遅延）を自動計測します'
                  : '🎵 Auto-measure Audio Round-Trip Latency'}
              </p>
              <p className="text-[11px] text-slate-400">
                {lang === 'ja'
                  ? 'テスト音（「ピュイッ！」×3回）を鳴らしてマイクで拾います。イヤホンの片方をマイク穴にピタッと近づけるか、スピーカーから音を出した状態で「自動測定」を押してください。'
                  : 'Hold one earphone close to the mic (or use device speaker) and press Start. 3 chirp tones will be played and analyzed.'}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={handleMeasureAudio}
                disabled={isMeasuringAudio}
                className="flex-1 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold py-2.5 px-4 rounded-xl transition shadow active:scale-95 cursor-pointer flex items-center justify-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${isMeasuringAudio ? 'animate-spin' : ''}`} />
                <span>
                  {isMeasuringAudio
                    ? lang === 'ja'
                      ? '測定中 (約2秒)...'
                      : 'Measuring...'
                    : lang === 'ja'
                    ? '自動測定スタート'
                    : 'Start Auto Calibration'}
                </span>
              </button>
            </div>

            {audioResult && (
              <div
                className={`p-3.5 rounded-xl border space-y-2 ${
                  audioResult.success
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                }`}
              >
                {audioResult.success ? (
                  <>
                    <div className="flex items-center justify-between font-bold">
                      <span>✅ {lang === 'ja' ? '測定成功！' : 'Calibration Success!'}</span>
                      <span className="font-mono text-sm">
                        -{audioResult.latencyMs} ms
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300">
                      {lang === 'ja'
                        ? `信頼度スコア: ${audioResult.confidence}（良好）。下の「確認再生」で2つの音が1つに重なって聴こえるかチェックできます。`
                        : `Confidence: ${audioResult.confidence}. Press Verify below to confirm the two tones align as one.`}
                    </p>
                  </>
                ) : (
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-bold">
                        {lang === 'ja' ? 'テスト音をうまく拾えませんでした' : 'Could not detect test tones clearly'}
                      </p>
                      <p className="text-[11px] text-slate-300">
                        {lang === 'ja'
                          ? `信頼度: ${audioResult.confidence}。イヤホンまたはスピーカーの音量を上げ、マイクのすぐ近くで再度お試しください。`
                          : `Confidence: ${audioResult.confidence}. Increase volume and bring speaker/earphone closer to the mic.`}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-slate-300 font-medium">
                  {lang === 'ja' ? '現在の音声補正値 (Audio Offset)' : 'Current Audio Offset'}
                </span>
                <span className="font-mono font-bold text-indigo-400 text-sm">
                  {audioOffsetMs > 0 ? `+${audioOffsetMs}` : audioOffsetMs} ms
                </span>
              </div>
              <input
                type="range"
                min="-1000"
                max="100"
                step="5"
                value={audioOffsetMs}
                onChange={(e) => setAudioOffsetMs(parseInt(e.target.value, 10))}
                className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
              />

              {audioResult && (
                <button
                  onClick={handleVerifyAudio}
                  className="w-full bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold py-2 rounded-lg transition cursor-pointer flex items-center justify-center gap-2"
                >
                  {isVerifyingAudio ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>
                    {isVerifyingAudio
                      ? lang === 'ja'
                        ? '停止'
                        : 'Stop'
                      : lang === 'ja'
                      ? '🔊 確認再生（1つの音に重なれば完璧！）'
                      : '🔊 Verify Alignment (Should sound as one)'}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}

        {activeTab === 'video' && (
          <div className="space-y-4 text-xs">
            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 space-y-1.5 leading-relaxed text-slate-300">
              <p className="font-bold text-emerald-300">
                {lang === 'ja'
                  ? '🥁 棒叩き／手拍子によるカメラ遅延キャリブレーション'
                  : '🥁 Stick / Clap Camera Sync Calibration'}
              </p>
              <p className="text-[11px] text-slate-400">
                {lang === 'ja'
                  ? '「5秒テスト録画」を押し、カメラの前でドラムスティック（または棒・手拍子）を 2〜3回「パン！」と叩いてください。その後ループ再生しながら、叩く瞬間と音を一致させます。'
                  : 'Press Record 5s Test and clap or hit sticks 2-3 times in front of the camera. Then align the visual impact with the sound.'}
              </p>
            </div>

            <div className="relative aspect-video bg-black rounded-xl overflow-hidden border border-slate-800 flex items-center justify-center">
              {testVideoBlob ? (
                <video
                  key="preview-vid"
                  ref={previewVideoRef}
                  playsInline
                  muted
                  className="w-full h-full object-contain -scale-x-100"
                />
              ) : (
                <video
                  key="live-cam"
                  ref={liveVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-contain -scale-x-100"
                />
              )}

              {isRecordingVideoTest && (
                <div className="absolute inset-0 bg-slate-950/40 flex flex-col items-center justify-center gap-2">
                  <span className="text-4xl font-black text-red-400 font-mono animate-pulse">
                    {videoTestCountdown}s
                  </span>
                  <span className="bg-red-600 text-white px-3 py-1 rounded-full font-bold text-xs">
                    {lang === 'ja' ? 'カメラの前で棒か手を叩いてください！' : 'Clap or hit sticks now!'}
                  </span>
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <button
                onClick={handleStartVideoTest}
                disabled={isRecordingVideoTest}
                className="flex-1 bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold py-2 rounded-xl transition cursor-pointer flex items-center justify-center gap-2"
              >
                <Mic className="w-4 h-4" />
                <span>
                  {testVideoBlob
                    ? lang === 'ja'
                      ? '5秒テストを撮り直す'
                      : 'Re-record 5s Test'
                    : lang === 'ja'
                    ? '5秒テスト録画スタート'
                    : 'Start 5s Test'}
                </span>
              </button>

              {testVideoBlob && (
                <button
                  onClick={() => (isLoopPlaying ? stopAllAudioPlayback() : playVideoTestLoop())}
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-2 rounded-xl transition cursor-pointer flex items-center justify-center gap-2"
                >
                  {isLoopPlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>
                    {isLoopPlaying
                      ? lang === 'ja'
                        ? '再生停止'
                        : 'Stop Loop'
                      : lang === 'ja'
                      ? 'ループ再生して合わせる'
                      : 'Play Loop & Align'}
                  </span>
                </button>
              )}
            </div>

            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-slate-300 font-medium">
                  {lang === 'ja' ? '映像の遅延補正 (Video Offset)' : 'Video Offset'}
                </span>
                <span className="font-mono font-bold text-emerald-400 text-sm">
                  {videoOffsetMs > 0 ? `+${videoOffsetMs}` : videoOffsetMs} ms
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleVideoOffsetChange(Math.max(-800, videoOffsetMs - 10))}
                  className="px-2 py-1 bg-slate-800 hover:bg-slate-700 rounded font-mono text-[11px] cursor-pointer"
                >
                  -10ms
                </button>
                <input
                  type="range"
                  min="-800"
                  max="200"
                  step="5"
                  value={videoOffsetMs}
                  onChange={(e) => handleVideoOffsetChange(parseInt(e.target.value, 10))}
                  className="flex-1 h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-emerald-500"
                />
                <button
                  onClick={() => handleVideoOffsetChange(Math.min(200, videoOffsetMs + 10))}
                  className="px-2 py-1 bg-slate-800 hover:bg-slate-700 rounded font-mono text-[11px] cursor-pointer"
                >
                  +10ms
                </button>
              </div>
              <div className="flex justify-between text-[10px] text-slate-500 font-mono">
                <span>{lang === 'ja' ? '◀ 映像を進める (-800ms)' : '◀ Advance Video (-800ms)'}</span>
                <span>0ms</span>
                <span>{lang === 'ja' ? '映像を遅らせる (+200ms) ▶' : 'Delay Video (+200ms) ▶'}</span>
              </div>
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-slate-800 flex gap-3">
          <button
            onClick={() => {
              stopAllAudioPlayback();
              onSave(audioOffsetMs, videoOffsetMs);
              onClose();
            }}
            className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-2.5 rounded-xl transition shadow-lg active:scale-95 cursor-pointer flex items-center justify-center gap-2 text-xs"
          >
            <Check className="w-4 h-4" />
            <span>
              {lang === 'ja'
                ? 'この設定を保存して適用する'
                : 'Save & Apply Calibration'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
