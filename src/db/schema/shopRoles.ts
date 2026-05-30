import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const shopRolesTable = pgTable("shop_roles", {
  id: serial("id").primaryKey(),
  guildId: text("guild_id").notNull(),
  roleId: text("role_id").notNull(),
  roleName: text("role_name").notNull(),
  price: integer("price").notNull(),
  addedAt: timestamp("added_at").notNull().defaultNow(),
});

export const insertShopRoleSchema = createInsertSchema(shopRolesTable).omit({ id: true, addedAt: true });
export type InsertShopRole = z.infer<typeof insertShopRoleSchema>;
export type ShopRole = typeof shopRolesTable.$inferSelect;
