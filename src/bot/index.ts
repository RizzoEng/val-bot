import { logger } from "../lib/logger";
import { client } from "./client";
import { joinChannel, registerVoiceTracking, seedActiveSessions } from "./vc";
import { registerCommands, registerInteractionHandler } from "./commands";

const TOKEN = process.env["DISCORD_BOT_TOKEN"];
if (!TOKEN) throw new Error("DISCORD_BOT_TOKEN is required");
if (!process.env["DISCORD_GUILD_ID"]) throw new Error("DISCORD_GUILD_ID is required");
if (!process.env["DISCORD_VOICE_CHANNEL_ID"]) throw new Error("DISCORD_VOICE_CHANNEL_ID is required");

registerVoiceTracking();
registerInteractionHandler();

client.once("clientReady", async (readyClient) => {
  logger.info({ tag: readyClient.user.tag }, "Discord bot ready");

  await registerCommands(readyClient.user.id);

  const guildId = process.env["DISCORD_GUILD_ID"]!;
  const guild = await readyClient.guilds.fetch(guildId);
  await seedActiveSessions(guild);

  await joinChannel();
});

client.on("error", (err) => {
  logger.error({ err }, "Discord client error");
});

client.login(TOKEN).catch((err) => {
  logger.error({ err }, "Failed to login to Discord");
  process.exit(1);
});

export { client };
