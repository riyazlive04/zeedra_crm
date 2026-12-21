import { PrismaClient } from "../generated/prisma";

const g = globalThis as unknown as { wasiDb?: PrismaClient };
export const db = g.wasiDb ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") g.wasiDb = db;
