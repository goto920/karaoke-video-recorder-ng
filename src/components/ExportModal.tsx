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
}

export const ExportModal: React.FC<Props> = ({
  isOpen,
  onClose,
  videoBlob,
  bgmBuffer,
  vocalData,
  sampleRate,
  renderParams,
}) => {
  if (!isOpen) return null;

  const [isProcessing, setIsProcessing] = useState(false);
  const [progressMsg, setProgressMsg] = useState('');
  const [progressPct, setProgressPct] = useState(0);

  // A) 完成ミックス版の書き出し
  const handleExportMaster = async () => {
    setIsProcessing(true);
    setProgressPct(10);
    setProgressMsg('音声をスタジオクオリティでミックスダウン中...');

    try {
      const masterAudioBuffer = await renderMasterMix({
        ...renderParams,
        vocalData,
        bgmBuffer,
        sampleRate,
      });
      setProgressPct(50);

      const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');

      if (videoBlob) {
        // 動画モード: 映像と合体 (MP4 / WebM)
        setProgressMsg('映像とミックス音声を合体（多重化）中...');
        const mergedVideo = await mergeVideoAndAudio(
          videoBlob,
          masterAudioBuffer,
          (pct: number) => {
            setProgressPct(50 + Math.round(pct * 0.45));
          }
        );
        setProgressPct(100);
        setProgressMsg('ダウンロードを開始します！');

        const ext = mergedVideo.type.includes('mp4') ? 'mp4' : 'webm';
        downloadFile(mergedVideo, `karaoke_mix_${timestamp}.${ext}`);
      } else {
        // 音声のみモード: 高品質 MP3 (192kbps) で書き出し！
        setProgressMsg('高品質 MP3 にエンコード中...');
        const mp3Blob = audioBufferToMp3Blob(masterAudioBuffer, 192);
        setProgressPct(100);
        setProgressMsg('ダウンロードを開始します！');
        downloadFile(mp3Blob, `karaoke_mix_${timestamp}.mp3`);
      }

      setTimeout(() => {
        setIsProcessing(false);
        onClose();
      }, 1200);
    } catch (err) {
      console.error(err);
      alert('書き出し処理中にエラーが発生しました');
      setIsProcessing(false);
    }
  };

  // C) 個別トラック (STEM) 書き出し
  const handleExportStems = async () => {
    setIsProcessing(true);
    setProgressPct(20);
    setProgressMsg('無加工ボーカル（補正済み）を生成中...');

    try {
      const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
      const totalDuration = Math.max(
        vocalData.length / sampleRate,
        bgmBuffer ? bgmBuffer.duration : 0
      );

      // 1. 無加工ドライボーカル (WAV / タイミング補正済み)
      const dryVocalBuffer = await renderDryVocalStem(
        vocalData,
        sampleRate,
        renderParams.offsetMs,
        totalDuration
      );
      setProgressPct(50);
      const vocalWav = audioBufferToWavBlob(dryVocalBuffer);
      downloadFile(vocalWav, `stem_vocal_dry_${timestamp}.wav`);

      // 2. 伴奏 (WAV)
      if (bgmBuffer) {
        setProgressMsg('伴奏トラックを保存中...');
        const bgmWav = audioBufferToWavBlob(bgmBuffer);
        downloadFile(bgmWav, `stem_backing_track_${timestamp}.wav`);
      }
      setProgressPct(80);

      // 3. 動画トラック
      if (videoBlob) {
        setProgressMsg('動画ファイルを保存中...');
        const ext = videoBlob.type.includes('mp4') ? 'mp4' : 'webm';
        downloadFile(videoBlob, `stem_video_${timestamp}.${ext}`);
      }

      setProgressPct(100);
      setProgressMsg('全トラックの保存が完了しました！');

      setTimeout(() => {
        setIsProcessing(false);
        onClose();
      }, 1200);
    } catch (err) {
      console.error(err);
      alert('トラック書き出し中にエラーが発生しました');
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
      <div className="bg-slate-900 border border-slate-800 w-full max-w-md rounded-2xl p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 text-indigo-400 font-bold text-base">
            <Download className="w-5 h-5" />
            <span>書き出し形式の選択</span>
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
            <div className="space-y-1 w-full max-w-xs">
              <p className="text-sm font-bold text-white">{progressMsg}</p>
              <div className="w-full bg-slate-950 h-2.5 rounded-full overflow-hidden p-0.5 border border-slate-800">
                <div
                  className="bg-indigo-600 h-full rounded-full transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="text-[11px] font-mono text-slate-400">{progressPct}%</span>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {/* A: 完成ミックス版 */}
            <button
              onClick={handleExportMaster}
              className="w-full text-left bg-indigo-600/10 hover:bg-indigo-600/20 border border-indigo-500/30 hover:border-indigo-500/60 p-4 rounded-xl transition cursor-pointer space-y-1.5 group active:scale-[0.98]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-indigo-300 font-bold text-sm">
                  <Disc className="w-4 h-4 text-indigo-400 group-hover:rotate-45 transition-transform" />
                  <span>A) 完成ミックス版（おすすめ）</span>
                </div>
                <span className="text-[10px] bg-indigo-500/20 text-indigo-300 px-2 py-0.5 rounded-full font-semibold">
                  {videoBlob ? '動画' : 'MP3 (192k)'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                {videoBlob
                  ? '調整したエフェクトと歌声が綺麗に合体した完成動画を出力します。そのままSNSやシェアに最適です。'
                  : '全エフェクトが適用された高音質マスター音声を誰でもどこでも開ける軽量な MP3 形式で出力します。'}
              </p>
            </button>

            {/* C: 個別トラック (STEM) */}
            <button
              onClick={handleExportStems}
              className="w-full text-left bg-slate-950/60 hover:bg-slate-800/60 border border-slate-800 hover:border-slate-700 p-4 rounded-xl transition cursor-pointer space-y-1.5 group active:scale-[0.98]"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-slate-200 font-bold text-sm">
                  <Layers className="w-4 h-4 text-slate-400 group-hover:scale-110 transition-transform" />
                  <span>C) 個別トラック書き出し（DAW用）</span>
                </div>
                <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full font-semibold">
                  {videoBlob ? '3ファイル' : '2ファイル (WAV)'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                {videoBlob
                  ? '「カメラ動画」「伴奏WAV」「無加工ボーカルWAV」を個別に保存します。ボーカルはタイミング補正済みのため、DAWに貼るだけで合います。'
                  : '「伴奏WAV」と「無加工ボーカルWAV（補正済み）」を劣化ゼロで個別に保存します。ご自身のDAWでミックスしたい方向けです。'}
              </p>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
