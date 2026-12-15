import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Download,
  Sliders,
  Volume2,
  Mic,
  Video,
  ChevronDown,
  Sparkles,
  SlidersHorizontal,
  SkipBack,
  Maximize2,
  CircleDot,
  Save,
} from 'lucide-react';
import { useWakeLock } from '../hooks/useWakeLock';
import { ExportModal } from './ExportModal';
import { translations, type Language } from '../i18n';

type ScaleMode = 200 | 500 | 1000;

interface Props {
  videoBlob: Blob | null;
  vocalData: Float32Array;
  bgmBuffer: AudioBuffer | null;
  audioCtx: AudioContext;
  lang: Language;
  bgmVol: number;
  initialAudioOffsetMs: number;
  initialVideoOffsetMs: number;
  onSaveOffsets: (audioMs: number, videoMs: number) => void;
  onOpenCalibration: () => void;
  onReset: () => void;
}

function createPlateReverbIR(ctx: AudioContext, durationSec = 2.0, decay = 2.2): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = sampleRate * durationSec;
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  for (let i = 0; i < length; i++) {
    const t = i / length;
    const env = Math.exp(-t * decay);
    const damping = Math.exp(-t * decay * 1.4);
    left[i] = (Math.random() * 2 - 1) * env * damping;
    right[i] = (Math.random() * 2 - 1) * env * damping;
  }
  return buffer;
}

/**
 * 1本のバランス値 (-100 〜 +100) から BGM と Vocal の各ゲインを算出
 */
function calcGainsFromBalance(balance: number, baseBgmVol = 0.8) {
  if (balance <= 0) {
    // 左側 (-100 〜 0): BGM 最大化、Vocal を絞る
    const t = (balance + 100) / 100; // 0.0 -> 1.0
    return {
      bgm: baseBgmVol + 0.4 * (1 - t),
      vocal: 1.4 * t,
    };
  } else {
    // 右側 (0 〜 +100): BGM を絞り、Vocal を最大 3.0 (300%) までブースト
    const t = balance / 100; // 0.0 -> 1.0
    return {
      bgm: baseBgmVol * (1 - t),
      vocal: 1.4 + 1.6 * t,
    };
  }
}

export const PreviewPlayer: React.FC<Props> = ({
  videoBlob,
  vocalData,
  bgmBuffer,
  audioCtx,
  lang,
  bgmVol,
  initialAudioOffsetMs,
  initialVideoOffsetMs,
  onSaveOffsets,
  onOpenCalibration,
  onReset,
}) => {
  const t = translations[lang];

  const [isPlaying, setIsPlaying] = useState(false);
  useWakeLock(isPlaying);

  const [scaleMode, setScaleMode] = useState<ScaleMode>(500);
  const [audioOffsetMs, setAudioOffsetMs] = useState(initialAudioOffsetMs);
  const [videoOffsetMs, setVideoOffsetMs] = useState(initialVideoOffsetMs);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setAudioOffsetMs(initialAudioOffsetMs);
  }, [initialAudioOffsetMs]);

  useEffect(() => {
    setVideoOffsetMs(initialVideoOffsetMs);
  }, [initialVideoOffsetMs]);

  // ★ バランススライダー1本 (-100 〜 +100, デフォルト 0) と マスター音量
  const [mixBalance, setMixBalance] = useState(0);
  const [masterVol, setMasterVol] = useState(1.0);
  const [duration, setDuration] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);

  const { bgm: computedBgmVol, vocal: computedVocalVol } = calcGainsFromBalance(mixBalance, bgmVol);

  const animFrameRef = useRef<number | null>(null);
  const playbackBaseTimeRef = useRef<number>(0);
  const startOffsetRef = useRef<number>(0);
  const videoSyncDebounceRef = useRef<number | null>(null);

  const [showFxRack, setShowFxRack] = useState(false);
  const [clarity, setClarity] = useState(50);
  const [comp, setComp] = useState(50);
  const [reverb, setReverb] = useState(40); // デフォルト少し深めに
  const [delay, setDelay] = useState(0);
  const [bpm, setBpm] = useState(120);
  const [maximizer, setMaximizer] = useState<'off' | 'natural' | 'loud'>('natural');

  const tapTimesRef = useRef<number[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const videoUrlRef = useRef<string>('');

  const bgmSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const vocalSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const bgmGainRef = useRef<GainNode | null>(null);
  const vocalGainRef = useRef<GainNode | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const vocalDelayRef = useRef<DelayNode | null>(null);
  const vocalBufferRef = useRef<AudioBuffer | null>(null);

  const eqMidCutRef = useRef<BiquadFilterNode | null>(null);
  const eqHighBoostRef = useRef<BiquadFilterNode | null>(null);
  const compNodeRef = useRef<DynamicsCompressorNode | null>(null);
  const compMakeupGainRef = useRef<GainNode | null>(null);
  const reverbWetGainRef = useRef<GainNode | null>(null);
  const delayWetGainRef = useRef<GainNode | null>(null);
  const delayLeftRef = useRef<DelayNode | null>(null);
  const delayRightRef = useRef<DelayNode | null>(null);
  const maximizerCompRef = useRef<DynamicsCompressorNode | null>(null);
  const maximizerMakeupRef = useRef<GainNode | null>(null);
  const plateIRBufferRef = useRef<AudioBuffer | null>(null);
  const [isExportOpen, setIsExportOpen] = useState(false);

  const BASE_DELAY_SEC = 1.5;

  useEffect(() => {
    plateIRBufferRef.current = createPlateReverbIR(audioCtx);

    const vocalSec = vocalData && vocalData.length > 0 ? vocalData.length / audioCtx.sampleRate : 0;
    const bgmSec = bgmBuffer ? bgmBuffer.duration : 0;
    const maxDur = Math.max(vocalSec, bgmSec, 0.1);
    setDuration(maxDur);

    if (videoBlob) {
      videoUrlRef.current = URL.createObjectURL(videoBlob);
      if (videoRef.current) {
        videoRef.current.src = videoUrlRef.current;
        videoRef.current.defaultMuted = true;
        videoRef.current.muted = true;
        videoRef.current.onloadedmetadata = () => {
          if (videoRef.current?.duration) {
            setDuration((prev) => Math.max(prev, videoRef.current?.duration || 0));
          }
        };
      }
    }

    if (vocalData && vocalData.length > 0) {
      const vBuf = audioCtx.createBuffer(1, vocalData.length, audioCtx.sampleRate);
      vBuf.getChannelData(0).set(vocalData);
      vocalBufferRef.current = vBuf;
    }

    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      stopAudio();
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (videoSyncDebounceRef.current) clearTimeout(videoSyncDebounceRef.current);
    };
  }, [videoBlob, vocalData, bgmBuffer, audioCtx]);

  // バランスとマスター音量のリアルタイム反映
  useEffect(() => {
    if (bgmGainRef.current) bgmGainRef.current.gain.setTargetAtTime(computedBgmVol, audioCtx.currentTime, 0.02);
    if (vocalGainRef.current) vocalGainRef.current.gain.setTargetAtTime(computedVocalVol, audioCtx.currentTime, 0.02);
    if (masterGainRef.current) masterGainRef.current.gain.setTargetAtTime(masterVol, audioCtx.currentTime, 0.02);
  }, [computedBgmVol, computedVocalVol, masterVol, audioCtx]);

  useEffect(() => {
    if (vocalDelayRef.current && audioCtx) {
      const targetDelaySec = Math.max(0, BASE_DELAY_SEC + audioOffsetMs / 1000);
      vocalDelayRef.current.delayTime.setTargetAtTime(targetDelaySec, audioCtx.currentTime, 0.03);
    }
  }, [audioOffsetMs, audioCtx]);

  useEffect(() => {
    if (eqMidCutRef.current && eqHighBoostRef.current) {
      const factor = clarity / 100;
      eqMidCutRef.current.gain.setTargetAtTime(-5 * factor, audioCtx.currentTime, 0.05);
      eqHighBoostRef.current.gain.setTargetAtTime(6 * factor, audioCtx.currentTime, 0.05);
    }
  }, [clarity, audioCtx]);

  useEffect(() => {
    if (compNodeRef.current && compMakeupGainRef.current) {
      const factor = comp / 100;
      const threshold = -4 - 24 * factor;
      const ratio = 1.5 + 4.5 * factor;
      const makeup = 1.0 + 1.0 * factor;
      compNodeRef.current.threshold.setTargetAtTime(threshold, audioCtx.currentTime, 0.05);
      compNodeRef.current.ratio.setTargetAtTime(ratio, audioCtx.currentTime, 0.05);
      compMakeupGainRef.current.gain.setTargetAtTime(makeup, audioCtx.currentTime, 0.05);
    }
  }, [comp, audioCtx]);

  // ★ リバーブ：最大値大きめ (1.4)
  useEffect(() => {
    if (reverbWetGainRef.current) {
      const wet = (reverb / 100) * 1.4;
      reverbWetGainRef.current.gain.setTargetAtTime(wet, audioCtx.currentTime, 0.05);
    }
  }, [reverb, audioCtx]);

  // ★ エコー：最大値控えめ (0.22)
  useEffect(() => {
    if (delayWetGainRef.current) {
      const wet = (delay / 100) * 0.22;
      delayWetGainRef.current.gain.setTargetAtTime(wet, audioCtx.currentTime, 0.05);
    }
  }, [delay, audioCtx]);

  useEffect(() => {
    if (delayLeftRef.current && delayRightRef.current && audioCtx) {
      const t8th = 30 / bpm;
      const tDotted8th = 45 / bpm;
      delayLeftRef.current.delayTime.setTargetAtTime(t8th, audioCtx.currentTime, 0.05);
      delayRightRef.current.delayTime.setTargetAtTime(tDotted8th, audioCtx.currentTime, 0.05);
    }
  }, [bpm, audioCtx]);

  const handleTapTempo = () => {
    const now = performance.now();
    const times = tapTimesRef.current;
    times.push(now);
    if (times.length > 1 && now - times[times.length - 2] > 2000) {
      times.splice(0, times.length - 1);
    }
    if (times.length > 4) times.shift();
    if (times.length >= 2) {
      let totalDiff = 0;
      for (let i = 1; i < times.length; i++) {
        totalDiff += times[i] - times[i - 1];
      }
      const avgDiffMs = totalDiff / (times.length - 1);
      const calculatedBpm = Math.round(60000 / avgDiffMs);
      if (calculatedBpm >= 60 && calculatedBpm <= 220) {
        setBpm(calculatedBpm);
      }
    }
  };

  useEffect(() => {
    if (maximizerCompRef.current && maximizerMakeupRef.current) {
      if (maximizer === 'off') {
        maximizerCompRef.current.threshold.setTargetAtTime(0, audioCtx.currentTime, 0.05);
        maximizerCompRef.current.ratio.setTargetAtTime(1, audioCtx.currentTime, 0.05);
        maximizerMakeupRef.current.gain.setTargetAtTime(1.0, audioCtx.currentTime, 0.05);
      } else if (maximizer === 'natural') {
        maximizerCompRef.current.threshold.setTargetAtTime(-14, audioCtx.currentTime, 0.05);
        maximizerCompRef.current.ratio.setTargetAtTime(2.5, audioCtx.currentTime, 0.05);
        maximizerMakeupRef.current.gain.setTargetAtTime(1.25, audioCtx.currentTime, 0.05);
      } else if (maximizer === 'loud') {
        maximizerCompRef.current.threshold.setTargetAtTime(-20, audioCtx.currentTime, 0.05);
        maximizerCompRef.current.ratio.setTargetAtTime(4.0, audioCtx.currentTime, 0.05);
        maximizerMakeupRef.current.gain.setTargetAtTime(1.6, audioCtx.currentTime, 0.05);
      }
    }
  }, [maximizer, audioCtx]);

  const formatTime = (sec: number) => {
    if (isNaN(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const updateProgress = () => {
    if (!isPlaying) return;
    const elapsed = Math.max(0, audioCtx.currentTime - playbackBaseTimeRef.current);
    const cur = startOffsetRef.current + elapsed;

    setCurrentTime(cur);

    if (cur >= duration && duration > 0) {
      pauseAll();
      setCurrentTime(0);
      startOffsetRef.current = 0;
    } else {
      animFrameRef.current = requestAnimationFrame(updateProgress);
    }
  };

  const stopAudio = () => {
    try {
      bgmSourceRef.current?.stop();
      vocalSourceRef.current?.stop();
    } catch {}
    bgmSourceRef.current = null;
    vocalSourceRef.current = null;
  };

  const playAll = (fromOffset = 0, overrideVideoOffsetMs = videoOffsetMs) => {
    stopAudio();
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    const now = audioCtx.currentTime + 0.05;
    const baseTime = now + BASE_DELAY_SEC;
    playbackBaseTimeRef.current = baseTime;
    startOffsetRef.current = fromOffset;

    const masterLimiter = audioCtx.createDynamicsCompressor();
    masterLimiter.threshold.value = -0.5;
    masterLimiter.ratio.value = 20;
    masterLimiter.attack.value = 0.001;
    masterLimiter.release.value = 0.05;
    masterLimiter.connect(audioCtx.destination);

    const masterGain = audioCtx.createGain();
    masterGain.gain.value = masterVol;
    masterGainRef.current = masterGain;

    const maximizerComp = audioCtx.createDynamicsCompressor();
    maximizerComp.attack.value = 0.005;
    maximizerComp.release.value = 0.15;
    maximizerCompRef.current = maximizerComp;

    const maximizerMakeup = audioCtx.createGain();
    maximizerMakeupRef.current = maximizerMakeup;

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

    const bgmGain = audioCtx.createGain();
    bgmGain.gain.value = computedBgmVol;
    bgmGain.connect(maximizerComp);
    bgmGainRef.current = bgmGain;

    const vocalDelay = audioCtx.createDelay(3.0);
    vocalDelay.delayTime.value = Math.max(0, BASE_DELAY_SEC + audioOffsetMs / 1000);
    vocalDelayRef.current = vocalDelay;

    const eqLowCut = audioCtx.createBiquadFilter();
    eqLowCut.type = 'highpass';
    eqLowCut.frequency.value = 80;

    const eqMidCut = audioCtx.createBiquadFilter();
    eqMidCut.type = 'peaking';
    eqMidCut.frequency.value = 350;
    eqMidCut.Q.value = 1.0;
    eqMidCut.gain.value = -5 * (clarity / 100);
    eqMidCutRef.current = eqMidCut;

    const eqHighBoost = audioCtx.createBiquadFilter();
    eqHighBoost.type = 'peaking';
    eqHighBoost.frequency.value = 3500;
    eqHighBoost.Q.value = 1.2;
    eqHighBoost.gain.value = 6 * (clarity / 100);
    eqHighBoostRef.current = eqHighBoost;

    const vocalComp = audioCtx.createDynamicsCompressor();
    const compFactor = comp / 100;
    vocalComp.threshold.value = -4 - 24 * compFactor;
    vocalComp.ratio.value = 1.5 + 4.5 * compFactor;
    vocalComp.attack.value = 0.003;
    vocalComp.release.value = 0.25;
    compNodeRef.current = vocalComp;

    const compMakeup = audioCtx.createGain();
    compMakeup.gain.value = 1.0 + 1.0 * compFactor;
    compMakeupGainRef.current = compMakeup;

    const vocalDryOut = audioCtx.createGain();

    vocalDelay.connect(eqLowCut);
    eqLowCut.connect(eqMidCut);
    eqMidCut.connect(eqHighBoost);
    eqHighBoost.connect(vocalComp);
    vocalComp.connect(compMakeup);
    compMakeup.connect(vocalDryOut);

    const reverbConvolver = audioCtx.createConvolver();
    if (plateIRBufferRef.current) {
      reverbConvolver.buffer = plateIRBufferRef.current;
    }
    const reverbWetGain = audioCtx.createGain();
    reverbWetGain.gain.value = (reverb / 100) * 1.4; // 最大値大きめ
    reverbWetGainRef.current = reverbWetGain;

    vocalDryOut.connect(reverbConvolver);
    reverbConvolver.connect(reverbWetGain);

    const t8th = 30 / bpm;
    const tDotted8th = 45 / bpm;

    const delayLeft = audioCtx.createDelay(1.0);
    delayLeft.delayTime.value = t8th;
    delayLeftRef.current = delayLeft;

    const delayRight = audioCtx.createDelay(1.0);
    delayRight.delayTime.value = tDotted8th;
    delayRightRef.current = delayRight;

    const delayFeedback = audioCtx.createGain();
    delayFeedback.gain.value = 0.25; // 上品に控えめ

    const delayPannerL = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;
    const delayPannerR = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;
    if (delayPannerL) delayPannerL.pan.value = -0.7;
    if (delayPannerR) delayPannerR.pan.value = 0.7;

    const delayWetGain = audioCtx.createGain();
    delayWetGain.gain.value = (delay / 100) * 0.22; // 最大値小さめ
    delayWetGainRef.current = delayWetGain;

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

    const vocalMainGain = audioCtx.createGain();
    vocalMainGain.gain.value = computedVocalVol;
    vocalGainRef.current = vocalMainGain;

    vocalDryOut.connect(vocalMainGain);
    reverbWetGain.connect(vocalMainGain);
    delayWetGain.connect(vocalMainGain);

    vocalMainGain.connect(maximizerComp);

    if (bgmBuffer && fromOffset < bgmBuffer.duration) {
      const bgmSrc = audioCtx.createBufferSource();
      bgmSrc.buffer = bgmBuffer;
      bgmSrc.connect(bgmGain);
      bgmSrc.start(baseTime, fromOffset);
      bgmSourceRef.current = bgmSrc;
    }

    if (vocalBufferRef.current && fromOffset < vocalBufferRef.current.duration) {
      const vocalSrc = audioCtx.createBufferSource();
      vocalSrc.buffer = vocalBufferRef.current;
      vocalSrc.connect(vocalDelay);
      vocalSrc.start(now, fromOffset);
      vocalSourceRef.current = vocalSrc;
    }

    if (videoRef.current) {
      const vOffSec = overrideVideoOffsetMs / 1000;
      const videoStartPos = fromOffset + Math.max(0, -vOffSec);
      const videoPlayDelayMs = (0.05 + BASE_DELAY_SEC + Math.max(0, vOffSec)) * 1000;

      videoRef.current.currentTime = videoStartPos;
      setTimeout(() => {
        videoRef.current?.play().catch(() => {});
      }, videoPlayDelayMs);
    }

    setIsPlaying(true);
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    animFrameRef.current = requestAnimationFrame(updateProgress);
  };

  const pauseAll = () => {
    stopAudio();
    if (videoRef.current) {
      videoRef.current.pause();
    }
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    setIsPlaying(false);
  };

  const togglePlay = () => {
    if (isPlaying) {
      pauseAll();
    } else {
      playAll(currentTime);
    }
  };

  const handleRewind = () => {
    pauseAll();
    setCurrentTime(0);
    startOffsetRef.current = 0;
    if (videoRef.current) {
      videoRef.current.currentTime = Math.max(0, -videoOffsetMs / 1000);
    }
  };

  const handleSeek = (newTime: number) => {
    setCurrentTime(newTime);
    startOffsetRef.current = newTime;
    if (videoRef.current) {
      videoRef.current.currentTime = newTime + Math.max(0, -videoOffsetMs / 1000);
    }
    if (isPlaying) {
      playAll(newTime);
    }
  };

  const handleVideoOffsetChange = (newOffset: number) => {
    setVideoOffsetMs(newOffset);
    if (isPlaying) {
      if (videoSyncDebounceRef.current) clearTimeout(videoSyncDebounceRef.current);
      videoSyncDebounceRef.current = window.setTimeout(() => {
        playAll(currentTime, newOffset);
      }, 150);
    }
  };

  const handleSaveCurrentOffsets = () => {
    onSaveOffsets(audioOffsetMs, videoOffsetMs);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const toggleFullscreen = () => {
    if (!videoContainerRef.current) return;
    if (!document.fullscreenElement) {
      videoContainerRef.current.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };

  const getScaleRange = () => {
    switch (scaleMode) {
      case 200:
        return { min: -200, max: 30 };
      case 500:
        return { min: -500, max: 50 };
      case 1000:
        return { min: -1000, max: 50 };
    }
  };
  const { min: minRange, max: maxRange } = getScaleRange();

  return (
    <div className="w-full flex flex-col gap-4">
      <div
        ref={videoContainerRef}
        className="relative w-full max-w-lg mx-auto aspect-video max-h-[40vh] bg-slate-900 rounded-2xl overflow-hidden border border-slate-800 shadow-2xl flex items-center justify-center group"
      >
        {videoBlob ? (
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-contain bg-black -scale-x-100"
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 text-center p-6">
            <div className={`w-20 h-20 rounded-full bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 ${isPlaying ? 'scale-110 shadow-lg shadow-indigo-500/30' : ''} transition-transform duration-300`}>
              <Mic className={`w-10 h-10 ${isPlaying ? 'animate-pulse text-indigo-300' : ''}`} />
            </div>
            <div>
              <p className="text-base font-bold text-white">{t.audioPreviewTitle}</p>
              <p className="text-xs text-slate-400 mt-1">{t.audioPreviewDesc}</p>
            </div>
          </div>
        )}

        <div className="absolute top-3 left-3 flex items-center gap-2 bg-slate-950/70 backdrop-blur-md px-3 py-1 rounded-full border border-slate-800/80 text-[11px] font-mono text-slate-200 shadow">
          <CircleDot className={`w-3 h-3 ${isPlaying ? 'text-red-500 animate-pulse' : 'text-slate-500'}`} />
          <span>{formatTime(currentTime)}</span> / <span>{formatTime(duration)}</span>
        </div>

        {videoBlob && (
          <button
            onClick={toggleFullscreen}
            title={t.fullscreen}
            className="absolute bottom-3 right-3 p-2 bg-slate-950/70 hover:bg-slate-900 text-white rounded-xl backdrop-blur-sm opacity-80 group-hover:opacity-100 transition active:scale-95 cursor-pointer shadow"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* シークバー */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-1.5">
        <div className="flex justify-between text-[11px] font-mono text-slate-400">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
        <input
          type="range"
          min="0"
          max={duration || 100}
          step="0.1"
          value={currentTime}
          disabled={!duration}
          onChange={(e) => handleSeek(parseFloat(e.target.value))}
          className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500 disabled:opacity-50"
        />
      </div>

      {/* コントロールバー */}
      <div className="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-xl p-3">
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            onClick={handleRewind}
            title={t.btnRewind}
            className="p-2 text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg transition active:scale-95 cursor-pointer"
          >
            <SkipBack className="w-4 h-4" />
          </button>

          <button
            onClick={togglePlay}
            disabled={!duration}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-4 py-2 rounded-lg transition active:scale-95 cursor-pointer shadow disabled:opacity-50"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            <span>{isPlaying ? t.btnPause : t.btnPlay}</span>
          </button>

          <button
            onClick={() => {
              pauseAll();
              onReset();
            }}
            className="flex items-center gap-1.5 text-slate-400 hover:text-slate-200 text-xs px-2.5 py-2 rounded-lg hover:bg-slate-800 transition cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t.btnReRecord}</span>
          </button>
        </div>

        <button
          onClick={() => {
            pauseAll();
            setIsExportOpen(true);
          }}
          className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white font-medium px-4 py-2 rounded-lg transition active:scale-95 cursor-pointer shadow text-xs sm:text-sm"
        >
          <Download className="w-4 h-4" />
          <span>{videoBlob ? t.btnExport : t.btnExportAudio}</span>
        </button>
      </div>

      {/* タイミング同期 ＆ 2本統合ミキサー (バランス1本 + マスター1本) */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4">
        <div className="space-y-3 pb-3 border-b border-slate-800/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Sliders className="w-3.5 h-3.5 text-indigo-400" />
                <span>{t.timingSyncTitle}</span>
              </span>

              <button
                onClick={() => {
                  pauseAll();
                  onOpenCalibration();
                }}
                className="flex items-center gap-1 bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/40 px-2 py-0.5 rounded-md font-semibold text-[10px] transition active:scale-95 cursor-pointer"
              >
                <span>{t.btnCalibrationShort}</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center bg-slate-950 border border-slate-800 p-0.5 rounded-lg text-[10px] font-mono">
                <button
                  onClick={() => setScaleMode(200)}
                  className={`px-2 py-0.5 rounded transition cursor-pointer ${
                    scaleMode === 200 ? 'bg-indigo-600 text-white font-bold' : 'text-slate-400'
                  }`}
                >
                  200
                </button>
                <button
                  onClick={() => setScaleMode(500)}
                  className={`px-2 py-0.5 rounded transition cursor-pointer ${
                    scaleMode === 500 ? 'bg-indigo-600 text-white font-bold' : 'text-slate-400'
                  }`}
                >
                  500
                </button>
                <button
                  onClick={() => setScaleMode(1000)}
                  className={`px-2 py-0.5 rounded transition cursor-pointer ${
                    scaleMode === 1000 ? 'bg-indigo-600 text-white font-bold' : 'text-slate-400'
                  }`}
                >
                  1000
                </button>
              </div>

              <button
                onClick={handleSaveCurrentOffsets}
                className="flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-emerald-400 rounded-lg text-[10px] font-semibold transition cursor-pointer"
              >
                <Save className="w-3 h-3" />
                <span>{savedNotice ? t.savedOffsetsNotice : t.btnSaveOffsets}</span>
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-indigo-300 flex items-center gap-1 font-medium">
                <Mic className="w-3 h-3" />
                <span>{t.vocalSyncLabel}</span>
              </span>
              <span className="font-mono text-indigo-400 font-bold">
                {audioOffsetMs > 0 ? `+${audioOffsetMs}` : audioOffsetMs} ms
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setAudioOffsetMs((p) => Math.max(minRange, p - 5))}
                className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-[10px] font-mono rounded cursor-pointer"
              >
                -5
              </button>
              <input
                type="range"
                min={minRange}
                max={maxRange}
                step="5"
                value={audioOffsetMs}
                onChange={(e) => setAudioOffsetMs(parseInt(e.target.value, 10))}
                className="flex-1 h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
              />
              <button
                onClick={() => setAudioOffsetMs((p) => Math.min(maxRange, p + 5))}
                className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-[10px] font-mono rounded cursor-pointer"
              >
                +5
              </button>
            </div>
          </div>

          {videoBlob && (
            <div className="space-y-1 pt-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-emerald-300 flex items-center gap-1 font-medium">
                  <Video className="w-3 h-3" />
                  <span>{t.videoSyncLabel}</span>
                </span>
                <span className="font-mono text-emerald-400 font-bold">
                  {videoOffsetMs > 0 ? `+${videoOffsetMs}` : videoOffsetMs} ms
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleVideoOffsetChange(Math.max(minRange, videoOffsetMs - 10))}
                  className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-[10px] font-mono rounded cursor-pointer"
                >
                  -10
                </button>
                <input
                  type="range"
                  min={minRange}
                  max={maxRange}
                  step="5"
                  value={videoOffsetMs}
                  onChange={(e) => handleVideoOffsetChange(parseInt(e.target.value, 10))}
                  className="flex-1 h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-emerald-500"
                />
                <button
                  onClick={() => handleVideoOffsetChange(Math.min(maxRange, videoOffsetMs + 10))}
                  className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-[10px] font-mono rounded cursor-pointer"
                >
                  +10
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ★ 1本バランススライダー ＋ マスター音量 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* BGM ⇄ Vocal バランス */}
          <div className="space-y-1">
            <div className="flex justify-between items-center text-xs text-slate-300">
              <span>{t.mixBalance}</span>
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                <span className="text-indigo-400 font-bold">
                  {mixBalance === 0 ? '0' : mixBalance > 0 ? `+${mixBalance}` : mixBalance}
                </span>
                {mixBalance !== 0 && (
                  <button
                    onClick={() => setMixBalance(0)}
                    title={t.resetValue}
                    className="text-slate-400 hover:text-white p-0.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
            <input
              type="range"
              min="-100"
              max="100"
              step="5"
              value={mixBalance}
              onChange={(e) => setMixBalance(parseInt(e.target.value, 10))}
              className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
            <div className="flex justify-between text-[10px] text-slate-500 font-mono">
              <span>◀ {t.mixBgmSide}</span>
              <span>|</span>
              <span>{t.mixVocalSide} ▶</span>
            </div>
          </div>

          {/* マスター音量 */}
          <div className="space-y-1">
            <div className="flex justify-between text-xs text-slate-400">
              <span className="flex items-center gap-1 font-medium text-slate-300">
                <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>{t.masterVolume}</span>
              </span>
              <span className="font-mono text-emerald-400 font-bold">{Math.round(masterVol * 100)}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="1.5"
              step="0.05"
              value={masterVol}
              onChange={(e) => setMasterVol(parseFloat(e.target.value))}
              className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-emerald-500"
            />
          </div>
        </div>
      </div>

      {/* エフェクトラック */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden text-xs">
        <button
          onClick={() => setShowFxRack(!showFxRack)}
          className="w-full flex items-center justify-between p-3.5 text-left text-slate-300 hover:text-slate-100 hover:bg-slate-800/40 transition cursor-pointer font-medium"
        >
          <div className="flex items-center gap-2 text-indigo-300 font-semibold">
            <SlidersHorizontal className="w-4 h-4 text-indigo-400" />
            <span>{t.fxRackTitle}</span>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${
              showFxRack ? 'rotate-180 text-indigo-400' : ''
            }`}
          />
        </button>

        {showFxRack && (
          <div className="p-4 pt-2 border-t border-slate-800/60 space-y-5 bg-slate-950/60">
            <div className="space-y-3">
              <p className="text-[11px] font-bold text-indigo-400 tracking-wider uppercase flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t.fxRackVocalHeader}</span>
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
                <div className="bg-slate-900/90 border border-slate-800 p-2.5 rounded-lg space-y-1.5">
                  <div className="flex justify-between text-slate-400">
                    <span>{t.fxClarity}</span>
                    <span className="font-mono text-indigo-300">{clarity}%</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={clarity}
                    onChange={(e) => setClarity(parseInt(e.target.value, 10))}
                    className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                  />
                </div>

                <div className="bg-slate-900/90 border border-slate-800 p-2.5 rounded-lg space-y-1.5">
                  <div className="flex justify-between text-slate-400">
                    <span>{t.fxComp}</span>
                    <span className="font-mono text-indigo-300">{comp}%</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={comp}
                    onChange={(e) => setComp(parseInt(e.target.value, 10))}
                    className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                  />
                </div>

                <div className="bg-slate-900/90 border border-slate-800 p-2.5 rounded-lg space-y-1.5">
                  <div className="flex justify-between text-slate-400">
                    <span>{t.fxReverb}</span>
                    <span className="font-mono text-indigo-300">{reverb}%</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={reverb}
                    onChange={(e) => setReverb(parseInt(e.target.value, 10))}
                    className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                  />
                </div>

                <div className="bg-slate-900/90 border border-slate-800 p-2.5 rounded-lg space-y-2">
                  <div className="flex justify-between text-slate-400">
                    <span>{t.fxDelay}</span>
                    <span className="font-mono text-indigo-300">{delay}%</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={delay}
                    onChange={(e) => setDelay(parseInt(e.target.value, 10))}
                    className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                  />

                  <div className="pt-1.5 border-t border-slate-800/80 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-slate-400 font-mono">BPM: {bpm}</span>
                      <button
                        onClick={handleTapTempo}
                        className="px-2 py-0.5 bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-300 border border-indigo-500/40 rounded text-[9.5px] font-bold transition active:scale-90 cursor-pointer"
                      >
                        {t.fxTap}
                      </button>
                    </div>
                    <input
                      type="range"
                      min="60"
                      max="200"
                      value={bpm}
                      onChange={(e) => setBpm(parseInt(e.target.value, 10))}
                      className="w-full h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-3 pt-3 border-t border-slate-800/60">
              <p className="text-[11px] font-bold text-emerald-400 tracking-wider uppercase">
                {t.fxRackMasterHeader}
              </p>

              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-900/90 border border-slate-800 p-3 rounded-lg">
                <div className="space-y-0.5">
                  <span className="text-xs font-medium text-slate-200">{t.fxMaximizer}</span>
                  <p className="text-[10.5px] text-slate-400">{t.fxMaximizerDesc}</p>
                </div>

                <div className="flex items-center bg-slate-950 border border-slate-800 p-0.5 rounded-lg text-xs">
                  <button
                    onClick={() => setMaximizer('off')}
                    className={`px-3 py-1 rounded-md transition cursor-pointer ${
                      maximizer === 'off' ? 'bg-slate-800 text-white font-bold' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t.fxPresetOff}
                  </button>
                  <button
                    onClick={() => setMaximizer('natural')}
                    className={`px-3 py-1 rounded-md transition cursor-pointer ${
                      maximizer === 'natural' ? 'bg-indigo-600 text-white font-bold shadow' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t.fxPresetNatural}
                  </button>
                  <button
                    onClick={() => setMaximizer('loud')}
                    className={`px-3 py-1 rounded-md transition cursor-pointer ${
                      maximizer === 'loud' ? 'bg-emerald-600 text-white font-bold shadow' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t.fxPresetLoud}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <ExportModal
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        lang={lang}
        videoBlob={videoBlob}
        bgmBuffer={bgmBuffer}
        vocalData={vocalData}
        sampleRate={audioCtx.sampleRate}
        renderParams={{
          offsetMs: audioOffsetMs,
          bgmVol: computedBgmVol,
          vocalVol: computedVocalVol,
          masterVol,
          clarity,
          comp,
          reverb,
          delay,
          bpm,
          maximizer,
        }}
        videoOffsetMs={videoOffsetMs}
      />
    </div>
  );
};
