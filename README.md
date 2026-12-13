# AxcelaBot v2.0 — Render Free + Vosk + Piper

日本語のDiscord VC音声アシスタント試作版です。OpenAI / Google Cloud / VOICEVOXのAPIには接続しません。

## 構成
- discord.js v14 + @discordjs/voice: Discord接続と音声受信（Opusはopusscriptで処理し、ネイティブビルド依存を回避）
- Vosk `vosk-model-small-ja-0.22`: オフライン日本語音声認識
- Piper `ja_JP-hi_fi_captain-medium`: ローカル日本語音声合成
- FFmpeg: Discordの48kHz stereo PCMをVosk用16kHz mono PCMに変換
- Render Web Service: HTTPヘルスチェックとBotプロセスを同一コンテナで実行

Qiita記事の「VCから音声を受信し、PCMにして音声認識へ渡す」という考え方を参考にしています。ただし記事はdiscord.js v11とGoogle Speech APIを使った2018年の記事のため、現行のdiscord.js v14 / `@discordjs/voice` とローカルVoskへ置き換えています。記事中の古いdiscord.js内部ファイルの直接編集は行いません。

## 必要なもの
- GitHubアカウント
- Renderアカウント
- Discord Botトークン
- DiscordサーバーでBotを招待できる権限

## GitHubへアップロード
1. このZIPを展開します。
2. GitHubで新しい空のRepositoryを作ります。
3. 展開したファイルをRepositoryのルートへアップロードしてCommitします。
4. `DISCORD_TOKEN` や秘密情報をファイルに書き込まないでください。

## Render Web Serviceへデプロイ
1. Render Dashboardで **New → Web Service** を選びます。
2. GitHubを接続し、AxcelaBotのRepositoryを選択します。
3. RuntimeはDocker、PlanはFreeを選びます。
4. `render.yaml` が設定を読み取ります。`DISCORD_TOKEN` はRenderのEnvironment画面で追加します。
5. Build & Deployを実行します。

### Render Environment
| Key | Value |
|---|---|
| `DISCORD_TOKEN` | Discord Botトークン |
| `REGISTER_COMMANDS` | 初回だけ `true`。登録後は `false` に戻す |

`REGISTER_COMMANDS=true` にすると起動時にグローバルスラッシュコマンドを登録します。登録後は `false` に戻してください。グローバルコマンド反映には時間がかかることがあります。

## Discord Bot設定
Developer PortalでBotを作成し、OAuth2 URL Generatorから `bot` と `applications.commands` を選び、次の権限を付与します。
- View Channels
- Connect
- Speak

BotトークンはRenderのEnvironmentにだけ保存し、GitHubへ絶対にコミットしないでください。

## コマンド
- `/join`: 自分が参加中のVCへBotを呼ぶ
- `/listen enabled:true`: 音声認識を開始
- `/listen enabled:false`: 音声認識を停止
- `/status`: 状態確認
- `/leave`: VCから退出

使い方: VC参加者へ音声処理について説明して同意を得た後に `/listen enabled:true` を実行し、「アクセラ、今何時？」などと話しかけます。

## 現在の応答機能
- ウェイクワード「アクセラ」「あくせら」を検出
- 日付、時刻、挨拶、名前、ありがとう、ヘルプへの定型応答

**自由会話のLLMはまだ搭載していません。** 音声認識と音声合成はローカルですが、返答ロジックは定型ルールです。

## Render Freeの重要な制約
- Free Web Serviceは15分間、受信HTTPリクエストまたは既存WebSocket接続上の受信メッセージがないとスリープします。Discord Gateway接続だけでスリープを確実に防げるとは保証できません。
- Voskモデルは音声認識要求ごとにロード・解放し、Piper実行時とのメモリ競合を抑える構成です。その分、認識開始まで数秒かかる場合があります。スリープ後の再起動やデプロイ後は初期化にも時間がかかります。
- Freeインスタンスは512MB RAMです。メモリ節約のためVoskを要求ごとにロード・解放し、Piperは認識終了後に起動しますが、それでもNode.js・音声処理の合計でメモリ不足になる可能性があります。Render Freeでの実機検証が必要です。
- Free Web Serviceのファイルシステムは一時的ですが、この構成ではモデルをDockerイメージのビルド時に含めるため、実行時にモデルファイルを書き換える必要はありません。
- Render Freeは常時稼働や本番用途を保証するプランではありません。長時間のVC利用に失敗する場合があります。

## 音声モデルのライセンス
- Vosk small Japanese model: Apache 2.0
- Piper本体: GPL-3.0
- Piperの `hi_fi_captain` 音声モデル: 配布元のモデルカードに記載された条件を確認してください。モデルの利用条件はPiper本体のライセンスと別です。

## プライバシー
聞き取りONの間、BotはVC参加者の発話音声を受信し、同じRenderコンテナ内のVoskで認識します。認識した音声データをOpenAIやGoogle Cloudなどの音声APIへ送信しません。音声ファイルも保存しません。参加者全員へ事前に説明し、同意を得てください。

## ローカルでの開発
Dockerを使う方法を推奨します。Renderと同じDockerfileで起動できます。

```bash
docker build -t axcela-bot .
docker run --rm -p 10000:10000 \
  -e DISCORD_TOKEN="YOUR_BOT_TOKEN" \
  axcela-bot
```

スラッシュコマンド登録を行う場合:

```bash
docker run --rm -p 10000:10000 \
  -e DISCORD_TOKEN="YOUR_BOT_TOKEN" \
  -e REGISTER_COMMANDS=true \
  axcela-bot
```

## 参考
- Qiita: https://qiita.com/atticatticattic/items/c9e7d5248fda563d68b5
- Render Free docs: https://render.com/docs/free
- Render Web Services: https://render.com/docs/web-services
- Vosk models: https://alphacephei.com/vosk/models
- Piper: https://github.com/OHF-Voice/piper1-gpl
- Piper voice catalog: https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/VOICES.md
