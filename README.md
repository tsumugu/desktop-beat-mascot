# Desktop Beat Mascot

音楽を一緒に聴いてくれるデスクトップマスコット。楽曲の音響・展開と、キャラクターの内部状態から、横ノリ・縦ノリ・手振り・拳振り・ジャンプなどを選びます。

## 起動

macOS / Apple Silicon を中心に開発しています。

```sh
npm ci
npm start
```

起動するのは Electron の通常画面です。すぐに無音デモを試せます。

- **曲を開く**: ローカルの音楽ファイルを再生しながら解析。
- **システム音声**: Electron の画面・音声キャプチャから再生中のシステム音声を入力します。必要に応じて macOS の「画面とシステムオーディオの収録」権限を許可してください。利用できない環境では「くわしく → 入力・出力デバイス」から BlackHole 等の入力デバイスを選べます。
- **小窓で表示**: 同じキャラクター・音声・行動状態のまま、透明で最前面の小窓に切り替えます。キャラクターをドラッグして移動、空いている透明領域はクリックスルー。「通常画面」で設定画面に戻ります。
- 音声入力を終了するには「おためし」に戻すか終了してください。一時停止は動きの停止で、共有の終了とは異なります。

通常画面でのポーズプレビューと「くわしく」の診断は従来の試作から引き継いでいます。システム音声共有は明示的な操作で開始し、マイク入力も選択するまで開始しません。映像は表示・保存せず、音楽の解析は端末内で行います。

## ローカルのモデル推論（任意）

Python 3.11 と Swift コンパイラがある Apple Silicon Mac では、明示的にセットアップすると、Sound Analysis のリアルタイム歌唱判定、および All-In-One MLX / Demucs の展開・歌唱解析を使用できます。モデル未導入でも Web Audio の軽量解析は動きます。

```sh
# Sound Analysis + MLX（初回の依存関係・モデル取得に通信が必要）
npm run setup:analysis
# 歌唱有無の Sound Analysis のみ（MLX をインストールしない）
npm run setup:analysis -- --native-only
npm start
```

セットアップ先は `~/Library/Application Support/desktop-mascot/analysis` です。`DESKTOP_MASCOT_ANALYSIS_DIR` を指定すると変更できます（既に構築済みの試作の `.venv` / `.vocal-stream` があるフォルダも再利用可能）。起動・終了に合わせて、Electron がループバックの推論サーバーを起動・終了します。インストールや更新を起動時に勝手に行いません。

詳しくは [解析・素材の設計メモ](analysis/README-structure.md) を参照してください。歌唱・サビなどは推定であり、区間のラベルだけで行動を固定しません。

## 開発

```sh
npm run build   # renderer/dist/ にアセット内包HTMLを生成
npm test        # 行動・構造・リアルタイム・統合・Python契約テスト
npm run dist    # macOS arm64 .app を dist-app/ にパッケージ
```

| ファイル | 役割 |
|---|---|
| `main.js`, `preload.js` | Electronウィンドウ、透明小窓、システム音声、ローカル解析プロセス |
| `renderer/beat/shell.html`, `app.js` | 確認済みUI、キャラクター描画、音声入力、ネイティブ小窓アダプター |
| `renderer/beat/behavior.mjs` | リスナー状態と行動モデル、ポーズ生成 |
| `renderer/beat/structure.mjs`, `live.mjs` | 楽曲構造・反復・ストリーミング推定 |
| `renderer/beat/layout.json` | キャラクター用レイアウト・リグ |
| `assets/parts/` | 既存素材と手・袖・口の派生PNG |
| `scripts/build-beat.cjs` | 承認済みの単体HTML方式を再現するデスクトップ用ビルド |
| `analysis/` | ローカル推論サーバー、Swift Sound Analysis、任意セットアップ |

従来の PixiJS / Meyda レンダラーと素材エディター（`npm run editor`）は参照用に残しています。新しい通常起動は `renderer/beat` を使います。

## 検証上の制約

OSのシステム音声キャプチャはmacOSのバージョン、Electronの版、権限に依存します。すべての音源・歌唱に対する分類精度を保証するものではありません。
