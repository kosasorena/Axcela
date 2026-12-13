
const http = require("node:http");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const {
  Client, GatewayIntentBits, Events, PermissionFlagsBits,
  SlashCommandBuilder, REST, Routes
} = require("discord.js");
const {
  joinVoiceChannel, createAudioPlayer, createAudioResource,
  AudioPlayerStatus, VoiceConnectionStatus, entersState,
  EndBehaviorType, StreamType
} = require("@discordjs/voice");
const prism = require("prism-media");
const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";

const TOKEN = process.env.DISCORD_TOKEN;
const PORT = Number(process.env.PORT || 10000);
const ENGINE_URL = "http://127.0.0.1:8765";

if (!TOKEN) {
  throw new Error("DISCORD_TOKEN environment variable is required.");
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates
  ]
});

const guildStates = new Map();
let engineProcess;

function startEngine() {
  engineProcess = spawn("python", ["engine/server.py"], {
    stdio: ["ignore", "inherit", "inherit"],
    env: process.env
  });

  engineProcess.on("exit", code => {
    console.error(`Voice engine exited with code ${code}`);
    if (code !== 0) process.exit(1);
  });
}

async function waitForEngine() {
  const until = Date.now() + 180000;

  while (Date.now() < until) {
    try {
      const response = await fetch(`${ENGINE_URL}/health`);
      if (response.ok) return;
    } catch {}

    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  throw new Error(
    "Local Vosk/Piper engine did not become ready within 180 seconds."
  );
}

function localReply(query) {
  const q = query.replace(/[、。,.!！?？\s]/g, "");
  const now = new Date();

  if (!q) return "はい、何でしょうか？";

  if (/こんにちは|おはよう|こんばんは/.test(q)) {
    return "こんにちは。アクセラです。";
  }

  if (/名前|誰/.test(q)) {
    return "私はアクセラです。";
  }

  if (/何時|時刻/.test(q)) {
    return `現在の時刻は${new Intl.DateTimeFormat("ja-JP", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Asia/Tokyo"
    }).format(now)}です。`;
  }

  if (/今日.*日付|日付|何月何日|何日/.test(q)) {
    return `今日は${new Intl.DateTimeFormat("ja-JP", {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "long",
      timeZone: "Asia/Tokyo"
    }).format(now)}です。`;
  }

  if (/ありがとう|サンキュー/.test(q)) {
    return "どういたしまして。";
  }

  if (/ヘルプ|何ができる/.test(q)) {
    return "現在は時刻、日付、挨拶などの簡単なコマンドに対応しています。";
  }

  return "その質問にはまだ対応していません。現在はローカル定型応答モードです。";
}

// 音声認識結果の正規化
function normalizeWakeText(value) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[、。,.!！?？\s・]/g, "")
    .replace(/[\u30a1-\u30f6]/g, ch =>
      String.fromCharCode(ch.charCodeAt(0) - 0x60)
    );
}

// レーベンシュタイン距離
function levenshtein(a, b) {
  const row = Array.from(
    { length: b.length + 1 },
    (_, i) => i
  );

  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;

    for (let j = 1; j <= b.length; j++) {
      const above = row[j];

      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)
      );

      diagonal = above;
    }
  }

  return row[b.length];
}

// ウェイクワード検出
function findWakeWord(transcript) {
  const normalized = normalizeWakeText(transcript);
  const wake = "あくせら";

  const aliases = [
    "あくせら",
    "あくせーら",
    "あくせらー"
  ];

  for (const alias of aliases) {
    const at = normalized.indexOf(alias);

    if (at !== -1) {
      return normalized.slice(at + alias.length);
    }
  }

  let best = null;

  for (let start = 0; start < normalized.length; start++) {
    for (let size = 3; size <= 5; size++) {
      const candidate = normalized.slice(start, start + size);

      if (candidate.length !== size) continue;

      const distance = levenshtein(candidate, wake);

      if (
        distance <= 1 &&
        (!best ||
          distance < best.distance ||
          (distance === best.distance && start < best.start))
      ) {
        best = {
          distance,
          start,
          end: start + size
        };
      }
    }
  }

  return best
    ? normalized.slice(best.end)
    : null;
}

// Discord音声をVosk用PCMへ変換
async function pcm48StereoTo16Mono(pcm) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(ffmpegPath, [
      "-hide_banner",
      "-loglevel", "error",
      "-f", "s16le",
      "-ar", "48000",
      "-ac", "2",
      "-i", "pipe:0",
      "-f", "s16le",
      "-ar", "16000",
      "-ac", "1",
      "pipe:1"
    ], {
      stdio: ["pipe", "pipe", "pipe"]
    });

    const chunks = [];
    let error = "";

    ffmpeg.stdout.on("data", chunk => chunks.push(chunk));

    ffmpeg.stderr.on("data", chunk => {
      error += chunk.toString();
    });

    ffmpeg.once("error", reject);

    ffmpeg.once("close", code => {
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(
          `ffmpeg input conversion failed: ${error}`
        ));
      }
    });

    ffmpeg.stdin.end(pcm);
  });
}

// Vosk音声認識
async function transcribe(pcm) {
  const mono16 = await pcm48StereoTo16Mono(pcm);

  const response = await fetch(
    `${ENGINE_URL}/transcribe`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream"
      },
      body: mono16
    }
  );

  if (!response.ok) {
    throw new Error(
      `Vosk error: ${response.status} ${await response.text()}`
    );
  }

  const data = await response.json();

  return (data.text || "").trim();
}

// Piper音声合成
async function speak(state, text) {
  const response = await fetch(
    `${ENGINE_URL}/tts`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        text: text.slice(0, 300)
      })
    }
  );

  if (!response.ok) {
    throw new Error(
      `Piper error: ${response.status} ${await response.text()}`
    );
  }

  const wav = Buffer.from(await response.arrayBuffer());

  const ffmpeg = spawn(ffmpegPath, [
    "-hide_banner",
    "-loglevel", "error",
    "-i", "pipe:0",
    "-f", "s16le",
    "-ar", "48000",
    "-ac", "2",
    "pipe:1"
  ], {
    stdio: ["pipe", "pipe", "pipe"]
  });

  const resource = createAudioResource(
    ffmpeg.stdout,
    { inputType: StreamType.Raw }
  );

  const idlePromise = once(
    state.player,
    AudioPlayerStatus.Idle
  );

  state.player.play(resource);
  ffmpeg.stdin.end(wav);

  await idlePromise;
}

// 音声処理
async function handleVoice(state, pcm) {
  try {
    if (pcm.length < 24000) {
      console.log("[Voice] 音声が短すぎます");
      return;
    }

    const transcript = await transcribe(pcm);

    if (!transcript) {
      console.log("[Vosk] 認識結果なし");
      return;
    }

    console.log(`[Vosk] 認識結果: "${transcript}"`);

    const request = findWakeWord(transcript);

    if (request === null) {
      console.log("[WakeWord] 呼びかけを検出できませんでした");
      return;
    }

    console.log(
      `[WakeWord] 検出成功 / 後続発話: "${request}"`
    );

    const reply = localReply(request);

    console.log(`[Axcela] ${reply}`);

    await speak(state, reply);

  } catch (error) {
    console.error("Voice pipeline error:", error);

    try {
      await speak(
        state,
        "すみません。音声を処理できませんでした。"
      );
    } catch (ttsError) {
      console.error("Piper playback error:", ttsError);
    }
  }
}

// VC音声受信
function attachReceiver(state) {
  state.speakingHandler = userId => {
    if (
      !state.listening ||
      state.busy ||
      userId === client.user.id
    ) {
      return;
    }

    const guild = client.guilds.cache.get(state.guildId);
    const member = guild?.members.cache.get(userId);

    if (!member || member.user.bot) return;

    state.busy = true;

    console.log(`[Voice] 音声受信開始: user=${userId}`);

    const opus = state.connection.receiver.subscribe(
      userId,
      {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: 1100
        }
      }
    );

    const decoder = new prism.opus.Decoder({
      rate: 48000,
      channels: 2,
      frameSize: 960
    });

    const chunks = [];

    decoder.on("data", chunk => chunks.push(chunk));

    decoder.once("error", err => {
      console.error("Opus decode error:", err);
      state.busy = false;
    });

    decoder.once("end", async () => {
      const pcm = Buffer.concat(chunks);

      console.log(
        `[Voice] 音声受信終了: ${pcm.length} bytes`
      );

      try {
        await handleVoice(state, pcm);
      } finally {
        state.busy = false;
      }
    });

    opus.once("error", err => {
      console.error("Opus receive error:", err);
      state.busy = false;
    });

    opus.pipe(decoder);
  };

  state.connection.receiver.speaking.on(
    "start",
    state.speakingHandler
  );
}

// 聞き取り停止
function stopListening(state) {
  state.listening = false;

  if (state.speakingHandler) {
    state.connection.receiver.speaking.off(
      "start",
      state.speakingHandler
    );

    state.speakingHandler = null;
  }
}

// スラッシュコマンド
const commands = [
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("自分のVCにAxcelaBotを呼び出す"),

  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("AxcelaBotをVCから退出させる"),

  new SlashCommandBuilder()
    .setName("listen")
    .setDescription("音声認識のON/OFF")
    .addBooleanOption(option =>
      option
        .setName("enabled")
        .setDescription("trueでON、falseでOFF")
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Botの状態を確認する")
].map(command => command.toJSON());

// コマンド登録
async function registerCommands() {
  const rest = new REST({ version: "10" })
    .setToken(TOKEN);

  const app = await rest.get(
    Routes.oauth2CurrentApplication()
  );

  await rest.put(
    Routes.applicationCommands(app.id),
    { body: commands }
  );

  console.log("Global slash commands registered.");
}

// Bot起動
client.once(Events.ClientReady, clientInstance => {
  console.log(`Logged in as ${clientInstance.user.tag}`);
});

// コマンド処理
client.on(Events.InteractionCreate, async interaction => {
  if (
    !interaction.isChatInputCommand() ||
    !interaction.guild
  ) {
    return;
  }

  try {
    if (interaction.commandName === "join") {
      const channel = interaction.member.voice?.channel;

      if (!channel) {
        return interaction.reply({
          content: "先にVCへ参加してください。",
          ephemeral: true
        });
      }

      const perms = channel.permissionsFor(client.user);

      if (
        !perms?.has([
          PermissionFlagsBits.Connect,
          PermissionFlagsBits.Speak
        ])
      ) {
        return interaction.reply({
          content: "VCへの接続・発言権限がありません。",
          ephemeral: true
        });
      }

      if (guildStates.has(interaction.guild.id)) {
        return interaction.reply({
          content: "すでにVCへ接続しています。",
          ephemeral: true
        });
      }

      const connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: interaction.guild.id,
        adapterCreator: interaction.guild.voiceAdapterCreator,
        selfDeaf: false,
        selfMute: false
      });

      const player = createAudioPlayer();

      connection.subscribe(player);

      const state = {
        guildId: interaction.guild.id,
        connection,
        player,
        listening: false,
        busy: false,
        speakingHandler: null
      };

      guildStates.set(interaction.guild.id, state);

      connection.on(
        VoiceConnectionStatus.Disconnected,
        () => {
          stopListening(state);
          guildStates.delete(interaction.guild.id);
        }
      );

      await entersState(
        connection,
        VoiceConnectionStatus.Ready,
        20000
      );

      return interaction.reply(
        "VCに接続しました。参加者に音声処理を説明して同意を得てから `/listen enabled:true` を実行してください。"
      );
    }

    if (interaction.commandName === "listen") {
      const state = guildStates.get(interaction.guild.id);

      if (!state) {
        return interaction.reply({
          content: "先に `/join` を実行してください。",
          ephemeral: true
        });
      }

      const enabled = interaction.options.getBoolean(
        "enabled",
        true
      );

      if (enabled) {
        if (!state.listening) {
          state.listening = true;
          attachReceiver(state);
        }

        await interaction.reply(
          "聞き取りをONにしました。音声はローカルVoskで処理されます。"
        );

        state.busy = true;

        try {
          await speak(state, "はい。アクセラです。");
        } finally {
          state.busy = false;
        }

      } else {
        stopListening(state);

        return interaction.reply(
          "聞き取りをOFFにしました。"
        );
      }

      return;
    }

    if (interaction.commandName === "leave") {
      const state = guildStates.get(interaction.guild.id);

      if (!state) {
        return interaction.reply({
          content: "VCに接続していません。",
          ephemeral: true
        });
      }

      stopListening(state);
      state.connection.destroy();

      guildStates.delete(interaction.guild.id);

      return interaction.reply(
        "VCから退出しました。"
      );
    }

    if (interaction.commandName === "status") {
      const state = guildStates.get(interaction.guild.id);

      return interaction.reply({
        content: state
          ? `VC接続中 / 聞き取り: ${state.listening ? "ON" : "OFF"}`
          : "VC未接続",
        ephemeral: true
      });
    }

  } catch (error) {
    console.error(error);

    const message =
      "エラーが発生しました。RenderのログとBot権限を確認してください。";

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({
        content: message,
        ephemeral: true
      }).catch(() => {});
    } else {
      await interaction.reply({
        content: message,
        ephemeral: true
      }).catch(() => {});
    }
  }
});

// HTTPヘルスチェック
async function main() {
  const server = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/healthz") {
      res.writeHead(200, {
        "content-type": "application/json"
      });

      return res.end(JSON.stringify({
        ok: true,
        bot: client.isReady()
      }));
    }

    res.writeHead(404);
    res.end("Not found");
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Health server listening on ${PORT}`);
  });

  startEngine();

  await waitForEngine();
  await client.login(TOKEN);

  if (process.env.REGISTER_COMMANDS === "true") {
    await registerCommands();
  }
}

main().catch(error => {
  console.error("Fatal startup error:", error);
  process.exit(1);
});

// 終了処理
process.on("SIGTERM", () => {
  for (const state of guildStates.values()) {
    stopListening(state);
    state.connection.destroy();
  }

  if (engineProcess) {
    engineProcess.kill("SIGTERM");
  }

  client.destroy();
  process.exit(0);
});
