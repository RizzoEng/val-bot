import {
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  type Interaction,
  type ChatInputCommandInteraction,
  EmbedBuilder,
} from "discord.js";
import { eq, and, desc } from "drizzle-orm";
import { db, usersTable, shopRolesTable } from "../db";
import { logger } from "../lib/logger";
import { moveToChannel } from "./vc";

const TOKEN = process.env["DISCORD_BOT_TOKEN"]!;
const GUILD_ID = process.env["DISCORD_GUILD_ID"]!;

const DAILY_BASE = 50;
const DAILY_STREAK_BONUS = 10;
const DAILY_STREAK_MAX = 10;

const commands = [
  new SlashCommandBuilder()
    .setName("move")
    .setDescription("Move the bot to a different voice channel")
    .addChannelOption((opt) =>
      opt.setName("channel").setDescription("Voice channel to move to").setRequired(true)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.MoveMembers),

  new SlashCommandBuilder()
    .setName("balance")
    .setDescription("Check your coin balance and total VC time"),

  new SlashCommandBuilder()
    .setName("daily")
    .setDescription("Claim your daily coin reward (resets every 24h, streak gives bonus coins)"),

  new SlashCommandBuilder()
    .setName("gamble")
    .setDescription("Gamble your coins on a coin flip (50/50)")
    .addIntegerOption((opt) =>
      opt.setName("amount").setDescription("How many coins to bet (min 1)").setRequired(true).setMinValue(1)
    ),

  new SlashCommandBuilder()
    .setName("leaderboard")
    .setDescription("See the top coin earners in the server"),

  new SlashCommandBuilder()
    .setName("shop")
    .setDescription("Browse roles available for purchase"),

  new SlashCommandBuilder()
    .setName("addrole")
    .setDescription("Add a role to the shop (Admin only)")
    .addRoleOption((opt) =>
      opt.setName("role").setDescription("The role to add").setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt.setName("price").setDescription("Coin price").setRequired(true).setMinValue(1)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  new SlashCommandBuilder()
    .setName("removerole")
    .setDescription("Remove a role from the shop (Admin only)")
    .addRoleOption((opt) =>
      opt.setName("role").setDescription("The role to remove from the shop").setRequired(true)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  new SlashCommandBuilder()
    .setName("buyrole")
    .setDescription("Buy a role from the shop")
    .addRoleOption((opt) =>
      opt.setName("role").setDescription("The role to buy").setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName("give")
    .setDescription("Gift coins to a member (Admin only)")
    .addUserOption((opt) =>
      opt.setName("user").setDescription("The member to give coins to").setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt.setName("amount").setDescription("Number of coins to give").setRequired(true).setMinValue(1)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
].map((cmd) => cmd.toJSON());

export async function registerCommands(clientId: string): Promise<void> {
  const rest = new REST({ version: "10" }).setToken(TOKEN);
  await rest.put(Routes.applicationGuildCommands(clientId, GUILD_ID), { body: commands });
  logger.info({ count: commands.length }, "Slash commands registered");
}

async function getOrCreateUser(userId: string, guildId: string) {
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

async function handleMove(interaction: ChatInputCommandInteraction): Promise<void> {
  const channel = interaction.options.getChannel("channel", true);
  await moveToChannel(channel.id);
  await interaction.reply({ content: `\u2705 Moving to <#${channel.id}>`, ephemeral: true });
}

async function handleBalance(interaction: ChatInputCommandInteraction): Promise<void> {
  const user = await getOrCreateUser(interaction.user.id, interaction.guildId!);
  const hours = Math.floor(user.totalVcMinutes / 60);
  const mins = user.totalVcMinutes % 60;
  const timeStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

  const embed = new EmbedBuilder()
    .setTitle("\ud83d\udcb0 Your Balance")
    .setColor(0xf1c40f)
    .addFields(
      { name: "Coins", value: `\ud83e\ude99 **${user.coins}**`, inline: true },
      { name: "Total VC Time", value: `\ud83c\udf99\ufe0f **${timeStr}**`, inline: true },
      { name: "Daily Streak", value: `\ud83d\udd25 **${user.dailyStreak}** day${user.dailyStreak !== 1 ? "s" : ""}`, inline: true },
    )
    .setFooter({ text: "Earn 10 coins/hr in VC \u00b7 /daily for a bonus every 24h" });

  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleDaily(interaction: ChatInputCommandInteraction): Promise<void> {
  const userId = interaction.user.id;
  const guildId = interaction.guildId!;
  const user = await getOrCreateUser(userId, guildId);

  const now = new Date();
  const lastDaily = user.lastDaily;

  if (lastDaily) {
    const msElapsed = now.getTime() - lastDaily.getTime();
    const hoursElapsed = msElapsed / (1000 * 60 * 60);

    if (hoursElapsed < 24) {
      const msUntilNext = 24 * 60 * 60 * 1000 - msElapsed;
      const hLeft = Math.floor(msUntilNext / (1000 * 60 * 60));
      const mLeft = Math.floor((msUntilNext % (1000 * 60 * 60)) / (1000 * 60));
      await interaction.reply({
        content: `\u23f3 You already claimed your daily reward! Come back in **${hLeft}h ${mLeft}m**.`,
        ephemeral: true,
      });
      return;
    }
  }

  let newStreak = 1;
  if (lastDaily) {
    const hoursElapsed = (now.getTime() - lastDaily.getTime()) / (1000 * 60 * 60);
    newStreak = hoursElapsed < 48 ? user.dailyStreak + 1 : 1;
  }

  const streakCapped = Math.min(newStreak, DAILY_STREAK_MAX);
  const reward = DAILY_BASE + (streakCapped - 1) * DAILY_STREAK_BONUS;

  await db
    .update(usersTable)
    .set({
      coins: user.coins + reward,
      dailyStreak: newStreak,
      lastDaily: now,
    })
    .where(and(eq(usersTable.userId, userId), eq(usersTable.guildId, guildId)));

  const streakLine =
    newStreak > 1
      ? `\ud83d\udd25 **${newStreak}-day streak!** (+${(streakCapped - 1) * DAILY_STREAK_BONUS} bonus)`
      : `Start a streak by claiming again tomorrow for bonus coins!`;

  const embed = new EmbedBuilder()
    .setTitle("\ud83d\udcc5 Daily Reward Claimed!")
    .setColor(0xe67e22)
    .setDescription(`You received \ud83e\ude99 **${reward} coins**\n${streakLine}`)
    .addFields(
      { name: "New Balance", value: `\ud83e\ude99 **${user.coins + reward}**`, inline: true },
      { name: "Streak", value: `\ud83d\udd25 **${newStreak}** day${newStreak !== 1 ? "s" : ""}`, inline: true },
    )
    .setFooter({ text: `Max streak bonus at day ${DAILY_STREAK_MAX} (+${(DAILY_STREAK_MAX - 1) * DAILY_STREAK_BONUS} coins)` });

  await interaction.reply({ embeds: [embed] });
}

async function handleGamble(interaction: ChatInputCommandInteraction): Promise<void> {
  const amount = interaction.options.getInteger("amount", true);
  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const user = await getOrCreateUser(userId, guildId);

  if (user.coins < amount) {
    await interaction.reply({
      content: `\u274c You only have **${user.coins}** coins. You can't bet **${amount}**.`,
      ephemeral: true,
    });
    return;
  }

  const won = Math.random() < 0.5;
  const delta = won ? amount : -amount;

  await db
    .update(usersTable)
    .set({ coins: user.coins + delta })
    .where(and(eq(usersTable.userId, userId), eq(usersTable.guildId, guildId)));

  const embed = new EmbedBuilder()
    .setTitle(won ? "\ud83c\udf89 You won!" : "\ud83d\udc80 You lost!")
    .setColor(won ? 0x2ecc71 : 0xe74c3c)
    .setDescription(
      won
        ? `The coin landed **heads**! You won **${amount}** coins.`
        : `The coin landed **tails**. You lost **${amount}** coins.`
    )
    .addFields({ name: "New Balance", value: `\ud83e\ude99 **${user.coins + delta}** coins`, inline: true });

  await interaction.reply({ embeds: [embed] });
}

const MEDALS = ["\ud83e\udd47", "\ud83e\udd48", "\ud83e\udd49"];

async function handleLeaderboard(interaction: ChatInputCommandInteraction): Promise<void> {
  const guildId = interaction.guildId!;
  const top = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.guildId, guildId))
    .orderBy(desc(usersTable.coins))
    .limit(10);

  if (top.length === 0) {
    await interaction.reply({ content: "Nobody has earned any coins yet. Hang out in VC!", ephemeral: true });
    return;
  }

  await interaction.deferReply();
  const lines: string[] = [];
  for (let i = 0; i < top.length; i++) {
    const entry = top[i]!;
    const medal = MEDALS[i] ?? `**${i + 1}.**`;
    const hours = Math.floor(entry.totalVcMinutes / 60);
    const mins = entry.totalVcMinutes % 60;
    const timeStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

    let name: string;
    try {
      const member = await interaction.guild!.members.fetch(entry.userId);
      name = member.displayName;
    } catch {
      name = `<@${entry.userId}>`;
    }

    lines.push(`${medal} **${name}** \u2014 \ud83e\ude99 ${entry.coins} coins \u00b7 \ud83c\udf99\ufe0f ${timeStr}`);
  }

  const embed = new EmbedBuilder()
    .setTitle("\ud83c\udfc6 Coin Leaderboard")
    .setColor(0xf39c12)
    .setDescription(lines.join("\n"))
    .setFooter({ text: "Earn coins by spending time in voice chat" });

  await interaction.editReply({ embeds: [embed] });
}

async function handleShop(interaction: ChatInputCommandInteraction): Promise<void> {
  const guildId = interaction.guildId!;
  const roles = await db.select().from(shopRolesTable).where(eq(shopRolesTable.guildId, guildId));

  if (roles.length === 0) {
    await interaction.reply({
      content: "\ud83d\uded2 The shop is empty. Admins can add roles with `/addrole`.",
      ephemeral: true,
    });
    return;
  }

  const user = await getOrCreateUser(interaction.user.id, guildId);

  const embed = new EmbedBuilder()
    .setTitle("\ud83d\uded2 Role Shop")
    .setColor(0x9b59b6)
    .setDescription(`Your balance: \ud83e\ude99 **${user.coins}** coins\nUse \`/buyrole\` to purchase.`)
    .addFields(roles.map((r) => ({ name: `@${r.roleName}`, value: `\ud83e\ude99 **${r.price}** coins`, inline: true })));

  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleAddRole(interaction: ChatInputCommandInteraction): Promise<void> {
  const role = interaction.options.getRole("role", true);
  const price = interaction.options.getInteger("price", true);
  const guildId = interaction.guildId!;

  const existing = await db
    .select()
    .from(shopRolesTable)
    .where(and(eq(shopRolesTable.guildId, guildId), eq(shopRolesTable.roleId, role.id)))
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(shopRolesTable)
      .set({ price, roleName: role.name })
      .where(and(eq(shopRolesTable.guildId, guildId), eq(shopRolesTable.roleId, role.id)));
    await interaction.reply({
      content: `\u2705 Updated **@${role.name}** \u2014 now costs \ud83e\ude99 **${price}** coins.`,
      ephemeral: true,
    });
  } else {
    await db.insert(shopRolesTable).values({ guildId, roleId: role.id, roleName: role.name, price });
    await interaction.reply({
      content: `\u2705 Added **@${role.name}** to the shop for \ud83e\ude99 **${price}** coins.`,
      ephemeral: true,
    });
  }
}

async function handleRemoveRole(interaction: ChatInputCommandInteraction): Promise<void> {
  const role = interaction.options.getRole("role", true);
  const guildId = interaction.guildId!;

  const existing = await db
    .select()
    .from(shopRolesTable)
    .where(and(eq(shopRolesTable.guildId, guildId), eq(shopRolesTable.roleId, role.id)))
    .limit(1);

  if (existing.length === 0) {
    await interaction.reply({
      content: `\u274c **@${role.name}** isn't in the shop.`,
      ephemeral: true,
    });
    return;
  }

  await db
    .delete(shopRolesTable)
    .where(and(eq(shopRolesTable.guildId, guildId), eq(shopRolesTable.roleId, role.id)));

  await interaction.reply({
    content: `\ud83d\uddd1\ufe0f Removed **@${role.name}** from the shop.`,
    ephemeral: true,
  });
}

async function handleGive(interaction: ChatInputCommandInteraction): Promise<void> {
  const target = interaction.options.getUser("user", true);
  const amount = interaction.options.getInteger("amount", true);
  const guildId = interaction.guildId!;

  if (target.bot) {
    await interaction.reply({ content: "\u274c You can't give coins to a bot.", ephemeral: true });
    return;
  }

  const recipient = await getOrCreateUser(target.id, guildId);

  await db
    .update(usersTable)
    .set({ coins: recipient.coins + amount })
    .where(and(eq(usersTable.userId, target.id), eq(usersTable.guildId, guildId)));

  const embed = new EmbedBuilder()
    .setTitle("\ud83c\udf81 Coins Given!")
    .setColor(0x2ecc71)
    .setDescription(`<@${interaction.user.id}> gave \ud83e\ude99 **${amount}** coins to <@${target.id}>`)
    .addFields({ name: "Their New Balance", value: `\ud83e\ude99 **${recipient.coins + amount}**`, inline: true });

  await interaction.reply({ embeds: [embed] });
}

async function handleBuyRole(interaction: ChatInputCommandInteraction): Promise<void> {
  const role = interaction.options.getRole("role", true);
  const guildId = interaction.guildId!;
  const userId = interaction.user.id;

  const shopRole = await db
    .select()
    .from(shopRolesTable)
    .where(and(eq(shopRolesTable.guildId, guildId), eq(shopRolesTable.roleId, role.id)))
    .limit(1);

  if (shopRole.length === 0) {
    await interaction.reply({ content: `\u274c **@${role.name}** is not in the shop.`, ephemeral: true });
    return;
  }

  const { price } = shopRole[0]!;
  const user = await getOrCreateUser(userId, guildId);

  if (user.coins < price) {
    await interaction.reply({
      content: `\u274c You need \ud83e\ude99 **${price}** coins but only have **${user.coins}**.`,
      ephemeral: true,
    });
    return;
  }

  try {
    const member = await interaction.guild!.members.fetch(userId);
    if (member.roles.cache.has(role.id)) {
      await interaction.reply({ content: `You already have the **@${role.name}** role.`, ephemeral: true });
      return;
    }
    await member.roles.add(role.id);
  } catch (err) {
    logger.error({ err }, "Failed to assign role");
    await interaction.reply({
      content: "\u274c Failed to assign the role. Make sure the bot has **Manage Roles** permission and its role is above this role in the server settings.",
      ephemeral: true,
    });
    return;
  }

  await db
    .update(usersTable)
    .set({ coins: user.coins - price })
    .where(and(eq(usersTable.userId, userId), eq(usersTable.guildId, guildId)));

  await interaction.reply({
    content: `\u2705 You bought **@${role.name}** for \ud83e\ude99 **${price}** coins! You have **${user.coins - price}** left.`,
  });
}

export function registerInteractionHandler(): void {
  client.on("interactionCreate", async (interaction: Interaction) => {
    if (!interaction.isChatInputCommand()) return;

    try {
      switch (interaction.commandName) {
        case "move":        await handleMove(interaction);        break;
        case "balance":     await handleBalance(interaction);     break;
        case "daily":       await handleDaily(interaction);       break;
        case "gamble":      await handleGamble(interaction);      break;
        case "leaderboard": await handleLeaderboard(interaction); break;
        case "shop":        await handleShop(interaction);        break;
        case "addrole":     await handleAddRole(interaction);     break;
        case "removerole":  await handleRemoveRole(interaction);  break;
        case "buyrole":     await handleBuyRole(interaction);     break;
        case "give":        await handleGive(interaction);        break;
      }
    } catch (err) {
      logger.error({ err, command: interaction.commandName }, "Command handler failed");
      const msg = { content: "\u274c Something went wrong. Try again.", ephemeral: true };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(msg);
      } else {
        await interaction.reply(msg);
      }
    }
  });
}

import { client } from "./client";
