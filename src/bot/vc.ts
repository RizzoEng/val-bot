import { ChannelType, type VoiceBasedChannel, type VoiceState, type Guild } from "discord.js";
import {
  joinVoiceChannel,
  VoiceConnectionStatus,
  entersState,
  type VoiceConnection,
} from "@discordjs/voice";
import { eq, and, sql } from "drizzle-orm";
import { db, usersTable, vcSessionsTable } from "../db";
import { logger } from "../lib/logger";
import { client } from "./client";

const RECONNECT_DELAY_MS = 5_000;
const COINS_PER_HOUR = 10;

let activeChannelId = process.env["DISCORD_VOICE_CHANNEL_ID"]!;
let activeConnection: VoiceConnection | null = null;
let reconnecting = false;

export async function joinChannel(overrideChannelId?: string): Promise<void> {
  if (reconnecting) return;
  reconnecting = true;

  const channelId = overrideChannelId ?? activeChannelId;

  try {
    const guildId = process.env["DISCORD_GUILD_ID"]!;
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);

    if (!channel || channel.type !== ChannelType.GuildVoice) {
      logger.error({ channelId }, "Channel not found or not a voice channel");
      scheduleReconnect();
      return;
    }

    const voiceChannel = channel as VoiceBasedChannel;
    logger.info({ guild: guild.name, channel: voiceChannel.name }, "Joining voice channel");

    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: true,
    });

    activeConnection = connection;
    activeChannelId = channelId;

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      logger.warn("Disconnected — attempting auto-reconnect");
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
        logger.info("Reconnected automatically");
      } catch {
        connection.destroy();
        activeConnection = null;
        reconnecting = false;
        scheduleReconnect();
      }
    });

    connection.on(VoiceConnectionStatus.Destroyed, () => {
      logger.warn("Connection destroyed — will rejoin");
      activeConnection = null;
      reconnecting = false;
      scheduleReconnect();
    });

    await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
    logger.info({ guild: guild.name, channel: voiceChannel.name }, "Successfully in voice channel");
    reconnecting = false;
  } catch (err) {
    logger.error({ err }, "Failed to join voice channel");
    activeConnection = null;
    reconnecting = false;
    scheduleReconnect();
  }
}

export async function moveToChannel(channelId: string): Promise<void> {
  if (activeConnection) {
    activeConnection.destroy();
    activeConnection = null;
  }
  reconnecting = false;
  activeChannelId = channelId;
  await joinChannel(channelId);
}

function scheduleReconnect(): void {
  logger.info({ delayMs: RECONNECT_DELAY_MS }, "Scheduling reconnect");
  setTimeout(() => {
    joinChannel().catch((err) => logger.error({ err }, "Reconnect attempt failed"));
  }, RECONNECT_DELAY_MS);
}

export async function getOrCreateUser(userId: string, guildId: string) {
  const existing = await db
    .select()
    .from(usersTable)
    .where(and(eq(usersTable.userId, userId), eq(usersTable.guildId, guildId)))
    .limit(1);

  if (existing.length > 0) return existing[0]!;

  const [created] = await db
    .insert(usersTable)
    .values({ userId, guildId, coins: 0, totalVcMinutes: 0, dailyStreak: 0 })
    .returning();
  return created!;
}

export async function handleVoiceJoin(userId: string, guildId: string): Promise<void> {
  if (userId === client.user?.id) return;
  await getOrCreateUser(userId, guildId);

  await db
    .delete(vcSessionsTable)
    .where(and(eq(vcSessionsTable.userId, userId), eq(vcSessionsTable.guildId, guildId)));

  await db.insert(vcSessionsTable).values({ userId, guildId });
  logger.info({ userId }, "VC session started");
}

export async function handleVoiceLeave(userId: string, guildId: string): Promise<void> {
  if (userId === client.user?.id) return;

  const sessions = await db
    .select()
    .from(vcSessionsTable)
    .where(and(eq(vcSessionsTable.userId, userId), eq(vcSessionsTable.guildId, guildId)))
    .limit(1);

  if (sessions.length === 0) return;

  const session = sessions[0]!;
  const minutesSpent = Math.floor((Date.now() - session.joinedAt.getTime()) / 60_000);
  const coinsEarned = Math.floor((minutesSpent / 60) * COINS_PER_HOUR);

  await db
    .delete(vcSessionsTable)
    .where(and(eq(vcSessionsTable.userId, userId), eq(vcSessionsTable.guildId, guildId)));

  if (minutesSpent > 0) {
    await db
      .update(usersTable)
      .set({
        totalVcMinutes: sql`${usersTable.totalVcMinutes} + ${minutesSpent}`,
        coins: sql`${usersTable.coins} + ${coinsEarned}`,
      })
      .where(and(eq(usersTable.userId, userId), eq(usersTable.guildId, guildId)));

    logger.info({ userId, minutesSpent, coinsEarned }, "VC session ended, coins awarded");
  } else {
    logger.info({ userId }, "VC session ended (too short for coins)");
  }
}

export async function seedActiveSessions(guild: Guild): Promise<void> {
  const channels = await guild.channels.fetch();
  let seeded = 0;

  for (const [, channel] of channels) {
    if (!channel || channel.type !== ChannelType.GuildVoice) continue;
    const voiceChannel = channel as VoiceBasedChannel;

    for (const [memberId] of voiceChannel.members) {
      if (memberId === client.user?.id) continue;
      const existing = await db
        .select()
        .from(vcSessionsTable)
        .where(and(eq(vcSessionsTable.userId, memberId), eq(vcSessionsTable.guildId, guild.id)))
        .limit(1);

      if (existing.length === 0) {
        await getOrCreateUser(memberId, guild.id);
        await db.insert(vcSessionsTable).values({ userId: memberId, guildId: guild.id });
        seeded++;
      }
    }
  }

  if (seeded > 0) logger.info({ seeded }, "Seeded VC sessions for members already in VC");
}

export function registerVoiceTracking(): void {
  client.on("voiceStateUpdate", async (oldState: VoiceState, newState: VoiceState) => {
    const userId = newState.id;
    const guildId = newState.guild.id;

    const wasInVc = oldState.channelId !== null;
    const isInVc = newState.channelId !== null;

    try {
      if (!wasInVc && isInVc) {
        await handleVoiceJoin(userId, guildId);
      } else if (wasInVc && !isInVc) {
        await handleVoiceLeave(userId, guildId);
      } else if (wasInVc && isInVc && oldState.channelId !== newState.channelId) {
        await handleVoiceLeave(userId, guildId);
        await handleVoiceJoin(userId, guildId);
      }
    } catch (err) {
      logger.error({ err, userId }, "voiceStateUpdate handler failed");
    }
  });
}
