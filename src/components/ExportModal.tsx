import React, { useState } from 'react';
import { X, Download, Disc, Layers, Loader2, CheckCircle2 } from 'lucide-react';
import {
  renderMasterMix,
  renderDryVocalStem,
  audioBufferToMp3Blob,
  audioBufferToWavBlob,
  downloadFile,
  type RenderParams,
} from '../core/export/audioExport';
import { mergeVideoAndAudio } from '../core/export/videoMerge';
import { useWakeLock } from '../hooks/useWakeLock';
import { type Language } from '../i18n';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  videoBlob: Blob | null;
  bgmBuffer: AudioBuffer | null;
  vocalData: Float32Array;
  sampleRate: number;
  renderParams: Omit<RenderParams, 'vocalData' | 'bgmBuffer' | 'sampleRate'>;
  videoOffsetMs: number;
}

export const ExportModal: React.FC<Props> = ({
  isOpen,
  onClose,
  lang,
  videoBlob,
  bgmBuffer,
  vocalData,
  sampleRate,
  renderParams,
  videoOffsetMs,
}) => {
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressMsg, setProgressMsg] = useState('');
  const [progressPct, setProgressPct] = useState(0);

  useWakeLock(isOpen && isProcessing);

  if (!isOpen) return null;

  const handleExportMaster = async () => {
    setIsProcessing(true);
    setProgressPct(10);
    setProgressMsg(lang === 'ja' ? '音声をスタジオクオリティでミックスダウン中...' : 'Mixing audio to studio quality...');

    try {
      const masterAudioBuffer = await renderMasterMix({
        ...renderParams,
        vocalData,
        bgmBuffer,
        sampleRate,
      });
      setProgressPct(40);

      const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');

      if (videoBlob) {
        setProgressMsg(lang === 'ja' ? '映像と音声を合体中...' : 'Merging video and audio...');

        const fakeProgress = setInterval(() => {
          setProgressPct((prev) => (prev < 95 ? prev + 1 : prev));
        }, 500);

        const mergedVideo = await mergeVideoAndAudio(
          videoBlob,
          masterAudioBuffer,
          (_pct: number, msg: string) => {
            setProgressMsg(msg);
          },
          videoOffsetMs
        );

        clearInterval(fakeProgress);
        setProgressPct(100);
        setProgressMsg(lang === 'ja' ? 'ダウンロードを開始します！' : 'Starting download!');

        const ext = mergedVideo.type.includes('mp4') ? 'mp4' : 'webm';
        downloadFile(mergedVideo, `karaoke_mix_${timestamp}.${ext}`);
      } else {
        setProgressPct(100);
        setProgressMsg(lang === 'ja' ? 'ダウンロードを開始します！' : 'Starting download!');
        const mp3Blob = audioBufferToMp3Blob(masterAudioBuffer, 192);
        downloadFile(mp3Blob, `karaoke_mix_${timestamp}.mp3`);
      }

      setTimeout(() => {
        setIsProcessing(false);
        onClose();
      }, 1200);
    } catch (err) {
      console.error(err);
      alert(lang === 'ja' ? '書き出し処理中にエラーが発生しました' : 'Export failed');
      setIsProcessing(false);
    }
  };

  const handleExportStems = async () => {
    setIsProcessing(true);
    setProgressPct(20);
    setProgressMsg(lang === 'ja' ? '無加工ボーカル（補正済み）を生成中...' : 'Generating dry vocal...');

    try {
      const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
      const totalDuration = Math.max(
        vocalData.length / sampleRate,
        bgmBuffer ? bgmBuffer.duration : 0
      );

      const dryVocalBuffer = await renderDryVocalStem(
        vocalData,
        sampleRate,
        renderParams.offsetMs,
        totalDuration
      );
      setProgressPct(50);
      const vocalWav = audioBufferToWavBlob(dryVocalBuffer);
      downloadFile(vocalWav, `stem_vocal_dry_${timestamp}.wav`);

      if (bgmBuffer) {
        setProgressMsg(lang === 'ja' ? '伴奏を保存中...' : 'Saving backing track...');
        const bgmWav = audioBufferToWavBlob(bgmBuffer);
        downloadFile(bgmWav, `stem_backing_track_${timestamp}.wav`);
      }
      setProgressPct(80);

      if (videoBlob) {
        setProgressMsg(lang === 'ja' ? '動画を保存中...' : 'Saving video...');
        const ext = videoBlob.type.includes('mp4') ? 'mp4' : 'webm';
        downloadFile(videoBlob, `stem_video_${timestamp}.${ext}`);
      }

      setProgressPct(100);
      setProgressMsg(lang === 'ja' ? '全トラックの保存が完了しました！' : 'All tracks saved!');

      setTimeout(() => {
        setIsProcessing(false);
        onClose();
      }, 1200);
    } catch (err) {
      console.error(err);
      alert(lang === 'ja' ? 'トラック書き出し中にエラーが発生しました' : 'Stem export failed');
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
      <div className="bg-slate-900 border border-slate-800 w-full max-w-md rounded-2xl p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 text-indigo-400 font-bold text-base">
            <Download className="w-5 h-5" />
            <span>Export</span>
          </div>
          {!isProcessing && (
            <button
              onClick={onClose}
              className="p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-lg transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {isProcessing ? (
          <div className="py-8 flex flex-col items-center justify-center gap-4 text-center">
            {progressPct === 100 ? (
              <CheckCircle2 className="w-12 h-12 text-emerald-400 animate-bounce" />
            ) : (
              <Loader2 className="w-12 h-12 text-indigo-400 animate-spin" />
            )}
            <div className="space-y-2 w-full max-w-xs">
              <p className="text-xs font-bold text-white leading-relaxed">{progressMsg}</p>
              <div className="w-full bg-slate-950 h-2.5 rounded-full overflow-hidden p-0.5 border border-slate-800">
                <div
                  className="bg-indigo-600 h-full rounded-full transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <button
              onClick={handleExportMaster}
              className="w-full text-left bg-indigo-600/10 hover:bg-indigo-600/20 border border-indigo-500/30 hover:border-indigo-500/60 p-4 rounded-xl transition cursor-pointer space-y-1.5 group active:scale-[0.98]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-indigo-300 font-bold text-sm">
                  <Disc className="w-4 h-4 text-indigo-400 group-hover:rotate-45 transition-transform" />
                  <span>A) {lang === 'ja' ? '完成ミックス版' : 'Master Mix'}</span>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                {videoBlob
                  ? (lang === 'ja' ? '映像とエフェクト済み音声を合体した完成動画を出力します。' : 'Output complete video with effects.')
                  : (lang === 'ja' ? 'エフェクト済みマスター音声を MP3 で出力します。' : 'Output mastered MP3 audio.')}
              </p>
            </button>

            <button
              onClick={handleExportStems}
              className="w-full text-left bg-slate-950/60 hover:bg-slate-800/60 border border-slate-800 hover:border-slate-700 p-4 rounded-xl transition cursor-pointer space-y-1.5 group active:scale-[0.98]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-slate-200 font-bold text-sm">
                  <Layers className="w-4 h-4 text-slate-400 group-hover:scale-110 transition-transform" />
                  <span>C) {lang === 'ja' ? '個別トラック書き出し' : 'Export Stems'}</span>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                {lang === 'ja' ? '伴奏、ボーカル(無加工)、動画を個別に保存。' : 'Export individual tracks for DAW.'}
              </p>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
