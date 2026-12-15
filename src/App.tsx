// src/App.tsx
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useWakeLock } from './hooks/useWakeLock';
import { checkBrowserSupport } from './core/compatibility';
import { UnsupportedNotice } from './components/UnsupportedNotice';
import { PreviewPlayer } from './components/PreviewPlayer';
import { ReloadPrompt } from './components/ReloadPrompt';
import { HelpModal } from './components/HelpModal';
import { CalibrationModal } from './components/CalibrationModal';
import { createSafeMediaRecorder } from './core/video/mediaRecorderHelper';
import { BgmStretchEngine } from './core/audio/BgmStretchEngine';
import { translations, getInitialLanguage, type Language } from './i18n';
import {
  Mic,
  Video,
  Volume2,
  Globe,
  Music,
  Square,
  CircleDot,
  Settings2,
  RotateCw,
  RotateCcw,
  HelpCircle,
  Sparkles,
  Play,
  Loader2,
} from 'lucide-react';

type AppState = 'IDLE' | 'COUNTDOWN' | 'RECORDING' | 'PREVIEW';
type RecordMode = 'video' | 'audio';
type CameraFacing = 'user' | 'environment';

const LS_AUDIO_OFFSET = 'karaoke_audio_offset_ms';
const LS_VIDEO_OFFSET = 'karaoke_video_offset_ms';

export default function App() {
  const [lang, setLang] = useState<Language>(getInitialLanguage);
  const t = translations[lang];

  const [support, setSupport] = useState<{ supported: boolean; reasons: string[] } | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [appState, setAppState] = useState<AppState>('IDLE');
  const [recordMode, setRecordMode] = useState<RecordMode>('video');
  const [countdown, setCountdown] = useState(3);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [isCalibrationOpen, setIsCalibrationOpen] = useState(false);
  const [isPreparingPreview, setIsPreparingPreview] = useState(false);

  const [savedAudioOffsetMs, setSavedAudioOffsetMs] = useState<number>(() => {
    const val = localStorage.getItem(LS_AUDIO_OFFSET);
    return val !== null ? parseInt(val, 10) : -60;
  });
  const [savedVideoOffsetMs, setSavedVideoOffsetMs] = useState<number>(() => {
    const val = localStorage.getItem(LS_VIDEO_OFFSET);
    return val !== null ? parseInt(val, 10) : 0;
  });

  useWakeLock(appState === 'COUNTDOWN' || appState === 'RECORDING');

  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recTimerRef = useRef<number | null>(null);

  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>('');
  const [selectedFacing, setSelectedFacing] = useState<CameraFacing>('user');

  const [vuDb, setVuDb] = useState(-60);
  const [isClipped, setIsClipped] = useState(false);
  const [monitorEnabled] = useState(false);
  const [monitorVolume] = useState(0.5);

  const [bgmName, setBgmName] = useState<string>('');
  const [bgmVol, setBgmVol] = useState(0.8);
  const [bgmSemitones, setBgmSemitones] = useState(0);
  const [bgmTempo, setBgmTempo] = useState(1.0);
  const [isBgmPreviewing, setIsBgmPreviewing] = useState(false);
  const [hasBgmLoaded, setHasBgmLoaded] = useState(false);

  const bgmEngineRef = useRef<BgmStretchEngine | null>(null);
  const [previewBgmBuffer, setPreviewBgmBuffer] = useState<AudioBuffer | null>(null);

  const recordedChunksRef = useRef<Float32Array[]>([]);
  const [recordedVocal, setRecordedVocal] = useState<Float32Array | null>(null);
  const [recordedVideoBlob, setRecordedVideoBlob] = useState<Blob | null>(null);

  const calibrationDataHandlerRef = useRef<((chunk: Float32Array) => void) | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const monitorGainRef = useRef<GainNode | null>(null);
  const clipTimerRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const videoBlobsRef = useRef<Blob[]>([]);

  useEffect(() => {
    setSupport(checkBrowserSupport());
  }, []);

  const handleLanguageChange = (newLang: Language) => {
    setLang(newLang);
    localStorage.setItem('karaoke_lang', newLang);
  };

  const handleSaveOffsets = (audioMs: number, videoMs: number) => {
    setSavedAudioOffsetMs(audioMs);
    setSavedVideoOffsetMs(videoMs);
    localStorage.setItem(LS_AUDIO_OFFSET, String(audioMs));
    localStorage.setItem(LS_VIDEO_OFFSET, String(videoMs));
  };

  useEffect(() => {
    if (monitorGainRef.current) {
      monitorGainRef.current.gain.value = monitorEnabled ? monitorVolume : 0;
    }
  }, [monitorEnabled, monitorVolume]);

  useEffect(() => {
    bgmEngineRef.current?.setVolume(bgmVol);
  }, [bgmVol]);

  useEffect(() => {
    bgmEngineRef.current?.setSemitones(bgmSemitones);
  }, [bgmSemitones]);

  useEffect(() => {
    bgmEngineRef.current?.setTempo(bgmTempo);
  }, [bgmTempo]);

  useEffect(() => {
    if (appState === 'IDLE' && isReady && videoRef.current && videoStreamRef.current && recordMode === 'video') {
      videoRef.current.srcObject = videoStreamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [appState, isReady, recordMode]);

  const refreshDevices = async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const mics = devices.filter((d) => d.kind === 'audioinput');
    setAudioDevices(mics);
  };

  const startDevices = async () => {
    try {
      if (videoStreamRef.current) {
        videoStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      const combinedStream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: selectedFacing,
          aspectRatio: { ideal: 16 / 9 },
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      const audioTrack = combinedStream.getAudioTracks()[0];
      setSelectedMicId(audioTrack.getSettings().deviceId || '');

      const videoStream = new MediaStream(combinedStream.getVideoTracks());
      videoStreamRef.current = videoStream;
      if (videoRef.current && recordMode === 'video') {
        videoRef.current.srcObject = videoStream;
        await videoRef.current.play().catch(() => {});
      }

      const audioCtx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      const workletUrl = `${import.meta.env.BASE_URL}audio-recorder-worklet.js?t=${Date.now()}`;
      await audioCtx.audioWorklet.addModule(workletUrl);
      audioCtxRef.current = audioCtx;

      const engine = new BgmStretchEngine(audioCtx);
      engine.setVolume(bgmVol);
      bgmEngineRef.current = engine;

      const micStream = new MediaStream([audioTrack]);
      const micSource = audioCtx.createMediaStreamSource(micStream);
      micSourceRef.current = micSource;

      const workletNode = new AudioWorkletNode(audioCtx, 'audio-recorder-worklet');
      workletNodeRef.current = workletNode;

      const monitorGain = audioCtx.createGain();
      monitorGain.gain.value = monitorEnabled ? monitorVolume : 0;
      monitorGainRef.current = monitorGain;

      micSource.connect(monitorGain);
      monitorGain.connect(audioCtx.destination);

      workletNode.port.onmessage = (e) => {
        if (e.data.type === 'VU') {
          let currentDb = -60;
          if (typeof e.data.db === 'number') {
            currentDb = e.data.db;
          } else if (typeof e.data.level === 'number' && e.data.level > 0.0001) {
            currentDb = 20 * Math.log10(e.data.level);
          }
          setVuDb(currentDb);

          if (e.data.clipped) {
            setIsClipped(true);
            if (clipTimerRef.current) clearTimeout(clipTimerRef.current);
            clipTimerRef.current = window.setTimeout(() => setIsClipped(false), 1500);
          }
        } else if (e.data.type === 'DATA') {
          const chunk = new Float32Array(e.data.buffer);
          if (calibrationDataHandlerRef.current) {
            calibrationDataHandlerRef.current(chunk);
          } else {
            recordedChunksRef.current.push(chunk);
          }
        }
      };
      micSource.connect(workletNode);

      await refreshDevices();
      setIsReady(true);
    } catch (err: unknown) {
      console.error(err);
      const errorMsg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      alert(`${t.alertDeviceError}\n(${errorMsg})`);
    }
  };

  const handleMicChange = async (deviceId: string) => {
    setSelectedMicId(deviceId);
    if (!audioCtxRef.current || !workletNodeRef.current || !monitorGainRef.current) return;

    try {
      const newMicStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: deviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });

      micSourceRef.current?.disconnect();
      const newSource = audioCtxRef.current.createMediaStreamSource(newMicStream);
      newSource.connect(monitorGainRef.current);
      newSource.connect(workletNodeRef.current);
      micSourceRef.current = newSource;
    } catch (err) {
      console.error('Failed to change mic:', err);
    }
  };

  const handleFacingChange = async (facing: CameraFacing) => {
    setSelectedFacing(facing);
    try {
      if (videoStreamRef.current) {
        videoStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      const newCamStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { exact: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          aspectRatio: { ideal: 16 / 9 },
        },
        audio: false,
      });

      videoStreamRef.current = newCamStream;
      if (videoRef.current && recordMode === 'video') {
        videoRef.current.srcObject = newCamStream;
        await videoRef.current.play().catch(() => {});
      }
    } catch (err) {
      console.error('Failed to change camera facing:', err);
      alert(lang === 'ja' ? 'カメラの切り替えに失敗しました。' : 'Failed to switch camera.');
    }
  };

  const handleBgmFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !bgmEngineRef.current) return;

    try {
      setIsBgmPreviewing(false);
      await bgmEngineRef.current.loadFile(file);
      setBgmName(file.name);
      setHasBgmLoaded(true);
    } catch (err) {
      console.error(err);
      alert(lang === 'ja' ? '音声ファイルのデコードに失敗しました。' : 'Failed to decode audio file.');
    }
  };

  const toggleBgmPreview = async () => {
    if (!bgmEngineRef.current || !hasBgmLoaded) return;
    if (isBgmPreviewing) {
      bgmEngineRef.current.stop();
      setIsBgmPreviewing(false);
    } else {
      setIsBgmPreviewing(true);
      await bgmEngineRef.current.playPreview(0);
    }
  };

  const handleStartCountdown = async () => {
    if (isBgmPreviewing) {
      bgmEngineRef.current?.stop();
      setIsBgmPreviewing(false);
    }

    if (hasBgmLoaded && bgmEngineRef.current) {
      await bgmEngineRef.current.prepareNode();
    }

    setAppState('COUNTDOWN');
    setCountdown(3);

    let count = 3;
    const timer = setInterval(() => {
      count -= 1;
      if (count > 0) {
        setCountdown(count);
      } else {
        clearInterval(timer);
        startRecording();
      }
    }, 1000);
  };

  const startRecording = async () => {
    if (!audioCtxRef.current || !workletNodeRef.current) return;
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') await ctx.resume();

    setAppState('RECORDING');
    setRecordingSeconds(0);
    recordedChunksRef.current = [];
    videoBlobsRef.current = [];

    if (recTimerRef.current) clearInterval(recTimerRef.current);
    recTimerRef.current = window.setInterval(() => {
      setRecordingSeconds((prev) => prev + 1);
    }, 1000);

    const scheduledTime = ctx.currentTime + 0.08;

    if (recordMode === 'video' && videoStreamRef.current) {
      const recorder = createSafeMediaRecorder(videoStreamRef.current);
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          videoBlobsRef.current.push(e.data);
        }
      };
      recorder.start(100);
      mediaRecorderRef.current = recorder;
    }

    workletNodeRef.current.port.postMessage({ command: 'START_AT', startTime: scheduledTime });

    if (hasBgmLoaded && bgmEngineRef.current) {
      await bgmEngineRef.current.startAt(scheduledTime, 0);
    }
  };

  const stopRecording = async () => {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }

    bgmEngineRef.current?.stop();
    workletNodeRef.current?.port.postMessage({ command: 'STOP' });

    const totalLength = recordedChunksRef.current.reduce((acc, c) => acc + c.length, 0);
    const mergedVocal = new Float32Array(totalLength);
    let offset = 0;
    for (const chunk of recordedChunksRef.current) {
      mergedVocal.set(chunk, offset);
      offset += chunk.length;
    }
    setRecordedVocal(mergedVocal);

    const vocalDurSec = audioCtxRef.current ? totalLength / audioCtxRef.current.sampleRate : 0;

    const finishVideoPromise = new Promise<Blob | null>((resolve) => {
      if (recordMode === 'video' && mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.onstop = () => {
          const mimeType = mediaRecorderRef.current?.mimeType || 'video/webm';
          resolve(new Blob(videoBlobsRef.current, { type: mimeType }));
        };
        mediaRecorderRef.current.stop();
      } else {
        resolve(null);
      }
    });

    setIsPreparingPreview(true);
    try {
      const [videoBlob, processedBgm] = await Promise.all([
        finishVideoPromise,
        bgmEngineRef.current
          ? bgmEngineRef.current.getProcessedBufferForPreview(vocalDurSec)
          : Promise.resolve(null),
      ]);

      setRecordedVideoBlob(videoBlob);
      setPreviewBgmBuffer(processedBgm);
      setAppState('PREVIEW');
    } finally {
      setIsPreparingPreview(false);
    }
  };

  const handleResetToIdle = () => {
    if (recTimerRef.current) clearInterval(recTimerRef.current);
    setRecordedVideoBlob(null);
    setRecordedVocal(null);
    setPreviewBgmBuffer(null);
    videoBlobsRef.current = [];
    recordedChunksRef.current = [];
    setRecordingSeconds(0);
    setAppState('IDLE');
  };

  const formatRecTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  if (!support) return null;
  if (!support.supported) {
    return <UnsupportedNotice reasons={support.reasons} />;
  }

  const safeDb = typeof vuDb === 'number' ? vuDb : -60;
  const minDb = -48;
  const maxDb = 0;
  const meterPercent = Math.min(
    100,
    Math.max(0, Math.round(((safeDb - minDb) / (maxDb - minDb)) * 100))
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-2 md:p-4 flex flex-col items-center">
      <header className="w-full max-w-2xl flex items-center justify-between py-2 border-b border-slate-800 mb-3">
        <h1 className="text-lg font-bold tracking-tight flex items-center gap-2">
          <span>🎤</span> {t.appTitle}
        </h1>

        <div className="flex items-center gap-2">
          <span className="text-[11px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-full font-medium hidden sm:inline-block">
            {t.compatOk}
          </span>

          <button
            onClick={() => setIsHelpOpen(true)}
            title={t.helpTitle}
            className="p-1 text-slate-400 hover:text-indigo-300 bg-slate-900 border border-slate-800 rounded-lg hover:bg-slate-800 transition active:scale-95 cursor-pointer"
          >
            <HelpCircle className="w-4 h-4 text-indigo-400" />
          </button>

          <button
            onClick={() => window.location.reload()}
            title={t.reloadTooltip}
            className="p-1 text-slate-400 hover:text-slate-200 bg-slate-900 border border-slate-800 rounded-lg hover:bg-slate-800 transition active:scale-95 cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>

          <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[11px]">
            <Globe className="w-3 h-3 text-slate-400 ml-1 mr-0.5" />
            <button
              onClick={() => handleLanguageChange('ja')}
              className={`px-1.5 py-0.5 rounded transition cursor-pointer ${
                lang === 'ja' ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              日本語
            </button>
            <button
              onClick={() => handleLanguageChange('en')}
              className={`px-1.5 py-0.5 rounded transition cursor-pointer ${
                lang === 'en' ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              EN
            </button>
          </div>
        </div>
      </header>

      <main className="w-full max-w-2xl flex flex-col gap-3">
        {appState === 'IDLE' && (
          <div className="flex bg-slate-900 border border-slate-800 p-1 rounded-xl self-center w-full sm:w-auto text-xs font-semibold">
            <button
              onClick={() => setRecordMode('video')}
              className={`flex-1 sm:flex-none px-4 py-1.5 rounded-lg transition cursor-pointer flex items-center justify-center gap-1.5 ${
                recordMode === 'video' ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Video className="w-3.5 h-3.5" />
              <span>{t.modeVideo}</span>
            </button>
            <button
              onClick={() => setRecordMode('audio')}
              className={`flex-1 sm:flex-none px-4 py-1.5 rounded-lg transition cursor-pointer flex items-center justify-center gap-2 ${
                recordMode === 'audio' ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Mic className="w-3.5 h-3.5" />
              <span>{t.modeAudio}</span>
            </button>
          </div>
        )}

        {appState === 'PREVIEW' && recordedVocal && audioCtxRef.current ? (
          <PreviewPlayer
            videoBlob={recordedVideoBlob}
            vocalData={recordedVocal}
            bgmBuffer={previewBgmBuffer}
            audioCtx={audioCtxRef.current}
            lang={lang}
            bgmVol={bgmVol}
            initialAudioOffsetMs={savedAudioOffsetMs}
            initialVideoOffsetMs={savedVideoOffsetMs}
            onSaveOffsets={handleSaveOffsets}
            onOpenCalibration={() => setIsCalibrationOpen(true)}
            onReset={handleResetToIdle}
          />
        ) : (
          <>
            <div
              className="relative w-full mx-auto bg-black rounded-2xl overflow-hidden border border-slate-800 shadow-2xl flex items-center justify-center"
              style={{ aspectRatio: '16/9', maxHeight: '42vh' }}
            >
              {recordMode === 'video' ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-contain bg-black ${selectedFacing === 'user' ? '-scale-x-100' : ''}`}
                />
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 text-center p-4">
                  <div className="w-14 h-14 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-indigo-400">
                    <Mic className="w-7 h-7" />
                  </div>
                  <p className="text-xs font-semibold text-slate-300">{t.audioOnlyActive}</p>
                </div>
              )}

              {!isReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/90 backdrop-blur-sm gap-3 p-4 text-center">
                  <div className="flex gap-3 text-slate-400">
                    <Video className="w-6 h-6 animate-pulse" />
                    <Mic className="w-6 h-6 animate-pulse" />
                  </div>
                  <p className="text-xs text-slate-300 max-w-xs leading-relaxed">
                    {t.cameraPreviewDesc}
                  </p>
                  <button
                    onClick={startDevices}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-5 py-2 rounded-xl transition shadow-lg shadow-indigo-500/20 active:scale-95 cursor-pointer text-xs"
                  >
                    {t.btnStartDevices}
                  </button>
                </div>
              )}

              {appState === 'COUNTDOWN' && (
                <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm">
                  <span className="text-6xl font-black text-indigo-400 animate-ping font-mono">
                    {countdown}
                  </span>
                </div>
              )}

              {isPreparingPreview && (
                <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-slate-950/85 backdrop-blur-sm gap-2">
                  <Loader2 className="w-8 h-8 text-indigo-400 animate-spin" />
                  <span className="text-xs font-semibold text-slate-200">{t.preparingPreview}</span>
                </div>
              )}

              {isReady && !isPreparingPreview && (
                <div className="absolute bottom-3 right-3 z-20">
                  {appState === 'IDLE' ? (
                    <button
                      onClick={handleStartCountdown}
                      className="bg-red-600 hover:bg-red-500 text-white font-bold px-5 py-2 rounded-xl transition shadow-xl shadow-red-600/40 active:scale-95 cursor-pointer flex items-center gap-2 text-xs backdrop-blur-md bg-opacity-90"
                    >
                      <CircleDot className="w-4 h-4" />
                      <span>{t.btnRecordStart}</span>
                    </button>
                  ) : appState === 'RECORDING' ? (
                    <button
                      onClick={stopRecording}
                      className="bg-slate-900 hover:bg-slate-800 text-red-400 font-bold px-5 py-2 rounded-xl transition border border-red-500/60 shadow-xl active:scale-95 cursor-pointer flex items-center gap-2 text-xs backdrop-blur-md bg-opacity-90 animate-pulse"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>{t.btnRecordStop} ({formatRecTime(recordingSeconds)})</span>
                    </button>
                  ) : null}
                </div>
              )}

              {appState === 'RECORDING' && (
                <div className="absolute top-3 left-3 flex items-center gap-1.5 bg-red-600/95 text-white text-[11px] px-2.5 py-1 rounded-full font-bold shadow-lg font-mono">
                  <CircleDot className="w-3 h-3 animate-ping" />
                  <span>{recordMode === 'video' ? t.recordingBadge : t.recordingBadgeAudio}</span>
                  <span className="bg-black/30 px-1 py-0.5 rounded">{formatRecTime(recordingSeconds)}</span>
                </div>
              )}
            </div>

            {isReady && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <label className="flex-1 flex items-center gap-2 text-slate-300 bg-slate-800/80 hover:bg-slate-800 px-3 py-2 rounded-lg border border-slate-700 cursor-pointer transition min-w-0">
                      <Music className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className="truncate">{bgmName ? bgmName : t.selectBgm}</span>
                      <input
                        type="file"
                        accept="audio/*,.wav,.mp3,.aac,.m4a,.opus,.webm,video/*,.mp4"
                        onChange={handleBgmFileChange}
                        className="hidden"
                      />
                    </label>

                    {hasBgmLoaded && appState === 'IDLE' && (
                      <button
                        onClick={toggleBgmPreview}
                        className={`px-3 py-2 rounded-lg font-semibold transition cursor-pointer flex items-center gap-1 shrink-0 ${
                          isBgmPreviewing
                            ? 'bg-amber-600/30 text-amber-300 border border-amber-500/40'
                            : 'bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-300 border border-indigo-500/40'
                        }`}
                      >
                        {isBgmPreviewing ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        <span className="text-[11px]">{isBgmPreviewing ? t.btnStopListen : t.btnListen}</span>
                      </button>
                    )}
                  </div>

                  {hasBgmLoaded && (
                    <div className="space-y-2 pt-1 border-t border-slate-800/60">
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] text-slate-400">
                          <span>{t.bgmVolume}</span>
                          <span className="font-mono text-indigo-400">{Math.round(bgmVol * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="1.5"
                          step="0.05"
                          value={bgmVol}
                          onChange={(e) => setBgmVol(parseFloat(e.target.value))}
                          className="w-full h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                        <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2 space-y-1">
                          <div className="flex justify-between items-center text-slate-400">
                            <span>{t.keyLabel}</span>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-indigo-400">
                                {bgmSemitones > 0 ? `+${bgmSemitones}` : bgmSemitones}
                              </span>
                              <button
                                onClick={() => setBgmSemitones(0)}
                                disabled={appState !== 'IDLE' || bgmSemitones === 0}
                                title={t.resetValue}
                                className="text-slate-400 hover:text-white transition cursor-pointer disabled:opacity-30"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <button
                              onClick={() => setBgmSemitones((s) => Math.max(-12, s - 1))}
                              disabled={appState !== 'IDLE'}
                              className="flex-1 bg-slate-800 hover:bg-slate-700 py-1 rounded font-mono font-bold cursor-pointer disabled:opacity-40"
                            >
                              ♭ -1
                            </button>
                            <button
                              onClick={() => setBgmSemitones((s) => Math.min(12, s + 1))}
                              disabled={appState !== 'IDLE'}
                              className="flex-1 bg-slate-800 hover:bg-slate-700 py-1 rounded font-mono font-bold cursor-pointer disabled:opacity-40"
                            >
                              ♯ +1
                            </button>
                          </div>
                        </div>

                        <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2 space-y-1">
                          <div className="flex justify-between items-center text-slate-400">
                            <span>{t.speedLabel}</span>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-emerald-400">
                                {bgmTempo.toFixed(2)}x
                              </span>
                              <button
                                onClick={() => setBgmTempo(1.0)}
                                disabled={appState !== 'IDLE' || bgmTempo === 1.0}
                                title={t.resetValue}
                                className="text-slate-400 hover:text-white transition cursor-pointer disabled:opacity-30"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                          <input
                            type="range"
                            min="0.6"
                            max="1.4"
                            step="0.05"
                            value={bgmTempo}
                            disabled={appState !== 'IDLE'}
                            onChange={(e) => setBgmTempo(parseFloat(e.target.value))}
                            className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-emerald-500 disabled:opacity-40 mt-1"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* デバイス選択 (マイクはOS名称そのまま、カメラ切替は日英切替) */}
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-300 text-[11px]">
                    <Settings2 className="w-3.5 h-3.5 text-indigo-400" />
                    <span>{t.deviceSelectTitle}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <select
                      value={selectedMicId}
                      onChange={(e) => handleMicChange(e.target.value)}
                      className="bg-slate-950 border border-slate-800 rounded p-1.5 text-slate-200 outline-none text-[11px] truncate cursor-pointer"
                    >
                      {audioDevices.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || `${t.micFallback} ${i + 1}`}
                        </option>
                      ))}
                    </select>

                    {recordMode === 'video' && (
                      <select
                        value={selectedFacing}
                        onChange={(e) => handleFacingChange(e.target.value as CameraFacing)}
                        className="bg-slate-950 border border-slate-800 rounded p-1.5 text-slate-200 outline-none text-[11px] truncate cursor-pointer"
                      >
                        <option value="user">{t.camFront}</option>
                        <option value="environment">{t.camBack}</option>
                      </select>
                    )}
                  </div>
                </div>

                <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2.5 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/60">
                    <button
                      onClick={() => setIsCalibrationOpen(true)}
                      disabled={appState !== 'IDLE'}
                      className="flex items-center gap-1.5 bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/40 px-3 py-1.5 rounded-lg font-semibold text-[11px] transition active:scale-95 cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                      <span>{t.btnCalibration}</span>
                    </button>

                    <div className="flex items-center gap-2 font-mono text-[10px] text-slate-400">
                      <span className="bg-slate-950 px-2 py-1 rounded border border-slate-800">
                        Audio: <strong className="text-indigo-400">{savedAudioOffsetMs}ms</strong>
                      </span>
                      {recordMode === 'video' && (
                        <span className="bg-slate-950 px-2 py-1 rounded border border-slate-800">
                          Video: <strong className="text-emerald-400">{savedVideoOffsetMs}ms</strong>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-1.5 text-slate-300 font-medium">
                      <Volume2 className="w-3.5 h-3.5 text-indigo-400" />
                      <span>{t.micLevelTitle}</span>
                    </div>
                    <div className="flex items-center gap-2 font-mono">
                      <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${isClipped ? 'bg-red-500 text-white' : 'bg-slate-800 text-slate-500'}`}>
                        {t.clipLabel}
                      </span>
                      <span className="text-slate-400">{safeDb <= -50 ? '-∞ dB' : `${safeDb.toFixed(1)} dB`}</span>
                    </div>
                  </div>

                  <div className="w-full bg-slate-950 h-2 rounded-full overflow-hidden p-0.5 border border-slate-800">
                    <div
                      className={`h-full rounded-full transition-all duration-75 ${isClipped || safeDb >= -3 ? 'bg-red-500' : safeDb >= -18 ? 'bg-emerald-400' : 'bg-slate-600'}`}
                      style={{ width: `${meterPercent}%` }}
                    />
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      <footer className="w-full max-w-2xl text-center py-2 text-[10px] text-slate-600 font-mono">
        Build: {__BUILD_DATE__}
      </footer>

      <HelpModal isOpen={isHelpOpen} onClose={() => setIsHelpOpen(false)} lang={lang} />
      <CalibrationModal
        isOpen={isCalibrationOpen}
        onClose={() => setIsCalibrationOpen(false)}
        lang={lang}
        audioCtx={audioCtxRef.current}
        workletNode={workletNodeRef.current}
        videoStream={videoStreamRef.current}
        registerDataHandler={(handler) => {
          calibrationDataHandlerRef.current = handler;
        }}
        initialAudioOffsetMs={savedAudioOffsetMs}
        initialVideoOffsetMs={savedVideoOffsetMs}
        onSave={handleSaveOffsets}
      />
      <ReloadPrompt lang={lang} />
    </div>
  );
}
