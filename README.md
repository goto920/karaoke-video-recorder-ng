# 🎤 カラオケ練習マシン (Karaoke Practice Recorder NG)

ブラウザだけで完結する、高音質・低遅延ボーカルレコーディング＆カラオケ練習用 PWA アプリケーションです。  
通話用フィルターによる音質劣化や録音時のジッターを排除し、スマホ・iPad・PC だけで本格的なボーカル録音・エフェクト処理・MP4/MP3書き出しまでを手軽に行えます。

## 🔗 Live Demo
- **Web App**: [https://goto920.github.io/karaoke-video-recorder-ng/](https://goto920.github.io/karaoke-video-recorder-ng/)


---
## ✨ 主な特徴・機能

### 1. ピュアな高音質マイク録音
- **通話用フィルター全 OFF**: `getUserMedia` の `echoCancellation` / `noiseSuppression` / `autoGainControl` をすべて無効化し、歌声本来のダイナミクスを原音のまま収録。
- **AudioWorklet による専用スレッド直取り**: メインスレッド（UI描画）の負荷変動に影響されない 48kHz Float32 PCM データのダイレクト収録。
- **本格 dBFS VUメーター & クリップ検知**: 時定数平滑化（短時間平均）を適用した dBFS メーター（`-12dB` 目標マーカー付き）と、`0dB` 音割れ警告（CLIP）インジケーター。

### 2. 柔軟な収録モード & デバイス制御
- **動画＋音声 / 音声のみ 切り替え**: カメラを使わず声と伴奏だけを記録できる「音声のみモード」を搭載。
- **フロント / バックカメラ切り替え**: `facingMode` 制御により PC・iPhone・Android でイン／アウトカメラを切り替え可能。
- **画面スリープ防止 (Wake Lock API)**: カウントダウン・録画・再生・エクスポート中の端末自動消灯を防止。
- **3秒カウントダウン & 経過時間表示**: 録画中の経過タイムコードをリアルタイム表示。

### 3. シームレスなプレビュー & タイミング調整
- **DelayNode によるノンフリーズ補正**: 再生を止めずに歌声のタイミングを前後にスライドして調整可能。
- **3段階スケール切替 (`200ms` / `500ms` / `1000ms`) + `±5ms` ステッパー**: 有線イヤホンから遅延の大きい Android・Bluetooth 環境まで幅広くカバー。
- **3系統ミキサー**: 伴奏（BGM）・歌声（最大 300% ブースト）・マスター音量の個別調整、シークバー、頭出し、フルスクリーン表示に対応。

### 4. スタジオ・エフェクトラック（非破壊・ワンノブ操作）
原音は完全ドライ（無加工）で録音し、再生・書き出し時に Web Audio API によるリアルタイムエフェクトを適用します。
- **Clarity (3バンド EQ)**: 80Hz ローカット ＋ 350Hz こもり除去 ＋ 3.5kHz 抜けブーストをワンノブで連動制御。
- **1-Knob Comp**: スレッショルド・レシオ・自動メイクアップゲインが連動する PA コンソール風コンプレッサー。
- **Plate Reverb**: ブラウザ内で動的合成した高域ダンピング付きインパルス応答による `ConvolverNode` プレートリバーブ。
- **Ping-Pong Echo**: BPM スライダー & **TAP テンポ** に連動し、8分音符／付点8分音符で左右交互に跳ね返るステレオディレイ。
- **Mastering & Limiter**: `OFF / Natural / Loud` の3段階マキシマイザーと `-0.5dBFS` 天井保護リミッター。

### 5. 選べる 2 種類のエクスポート（書き出し）
- **A) 完成ミックス版（標準・シェア向け）**
  - 動画モード: `OfflineAudioContext` でミックスダウンした音声とカメラ映像を **`ffmpeg.wasm`**（`libx264` + `aac`）で MP4 動画へ結合出力。
  - 音声のみモード: **`@breezystack/lamejs`** により高品質 MP3（192kbps）へ高速エンコードして出力。
- **C) 個別トラック書き出し（DAW・本格ミックス向け）**
  - 「無加工ドライボーカル（タイミング補正・頭出し済み WAV）」「伴奏トラック（WAV）」「カメラ映像」を個別に一括保存。

### 6. PWA & ユーザビリティ
- **PWA 対応**: Android / iOS / iPadOS のホーム画面に追加可能（更新通知トースト・手動リロードボタン搭載）。
- **日英バイリンガル対応**: ブラウザ言語設定（日本語 / 英語）の自動判定とヘッダーでの即時切り替え。
- **ガイドモーダル (`?`)**: 推奨入力レベル、カメラ距離、デバイス別の遅延ゼロ歌唱テク（骨伝導／片耳スタイル／ダイレクトモニター等）を内蔵。

---

## 🛠 技術スタック

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4 (`@tailwindcss/vite`)
- **Audio Engine**: Web Audio API (`AudioWorkletNode`, `OfflineAudioContext`, `ConvolverNode`, `DynamicsCompressorNode`, `BiquadFilterNode`, `DelayNode`)
- **Video / Audio Export**:
  - `@ffmpeg/ffmpeg` / `@ffmpeg/util` (`ffmpeg.wasm` v0.12)
  - `@breezystack/lamejs` (MP3 Encoder)
- **PWA & Icons**: `vite-plugin-pwa`, `lucide-react`

---

## 📱 動作環境（推奨）

`AudioWorklet`、`MediaRecorder`、`BigInt`、`WebAssembly` を利用するため、以下のモダン環境を対象としています（非対応ブラウザでは案内画面が表示されます）。

- **PC**: Chrome, Firefox, Edge (Ubuntu / Windows / macOS)
- **iOS / iPadOS**: Safari (iOS 15.4 以降推奨)
- **Android**: Chrome

※ 推奨録画時間の目安は **1テイク最大 10分**（音声のみモードは 30分以上）です。

---

## 🚀 ローカル開発・ビルド・デプロイ

### インストール
```bash
npm install
```

### 開発サーバの起動
```bash
npm run dev
```

### プロダクションビルド
```bash
npm run build
```

### GitHub Pagesへのデプロイ
```bash
npm run deploy
```

🗺 今後の拡張予定（別ブランチにて進行中）
相互相関（FFT Cross-Correlation）を用いたオーディオ遅延自動キャリブレーション＆棒叩きテストによる2軸同期
A-B 区間リピート＆部分差し替え録音
再生スピード・ピッチ（キー）可変プレイヤー（Signalsmith Stretch）統合

