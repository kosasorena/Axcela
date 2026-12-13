const { REST, Routes, SlashCommandBuilder } = require("discord.js");

if (!process.env.DISCORD_TOKEN) {
  throw new Error("DISCORD_TOKEN environment variable is required.");
}

const commands = [
  new SlashCommandBuilder().setName("join").setDescription("自分のVCにAxcelaBotを呼び出す"),
  new SlashCommandBuilder().setName("leave").setDescription("AxcelaBotをVCから退出させる"),
  new SlashCommandBuilder().setName("listen").setDescription("音声認識のON/OFF")
    .addBooleanOption(o => o.setName("enabled").setDescription("trueでON、falseでOFF").setRequired(true)),
  new SlashCommandBuilder().setName("status").setDescription("Botの状態を確認する")
].map(c => c.toJSON());

(async () => {
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  const app = await rest.get(Routes.oauth2CurrentApplication());
  await rest.put(Routes.applicationCommands(app.id), { body: commands });
  console.log(`Registered global commands for application ${app.id}`);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
