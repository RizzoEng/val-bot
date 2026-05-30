import { pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const vcSessionsTable = pgTable("vc_sessions", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull(),
  guildId: text("guild_id").notNull(),
  joinedAt: timestamp("joined_at").notNull().defaultNow(),
});

export const insertVcSessionSchema = createInsertSchema(vcSessionsTable).omit({ id: true });
export type InsertVcSession = z.infer<typeof insertVcSessionSchema>;
export type VcSession = typeof vcSessionsTable.$inferSelect;
