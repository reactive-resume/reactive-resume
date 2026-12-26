import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrateDatabase } from "./src/migrate.ts";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required to run migrations.");

const db = drizzle(process.env.DATABASE_URL);
try {
	await migrateDatabase(db, fileURLToPath(new URL("../../migrations/", import.meta.url)));
} finally {
	await db.$client.end();
}
