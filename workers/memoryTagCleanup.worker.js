import { Worker } from "bullmq";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Memory } from "../models/memories.models.js";

dotenv.config();

const redisUrl = new URL(process.env.REDIS_URL || "redis://127.0.0.1:6379");

const connection = {
  host: redisUrl.hostname,
  port: Number(redisUrl.port) || 6379,
  username: redisUrl.username || undefined,
  password: redisUrl.password || undefined,
  ...(redisUrl.protocol === "rediss:" ? { tls: {} } : {}),
};

const normalizeTags = (tags) => {
  if (!Array.isArray(tags)) {
    return [];
  }
  const seen = new Set();
  const normalized = [];
  for (const tag of tags) {
    if (typeof tag !== "string") {
      continue;
    }
    const value = tag.trim().toLowerCase();
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    normalized.push(value);
  }
  return normalized;
};

const tagsChanged = (current, next) => {
  if (!Array.isArray(current) || current.length !== next.length) {
    return true;
  }
  return next.some((tag, index) => tag !== current[index]);
};

const start = async () => {
  await mongoose.connect(process.env.MONGODB_URI);

  const worker = new Worker(
    "memory-tag-cleanup",
    async (job) => {
      if (!job.data.memoryId || !job.data.ownerId) {
        throw new Error("tag cleanup job is missing a memory or owner");
      }
      const memory = await Memory.findOne({
        _id: job.data.memoryId,
        ownerId: job.data.ownerId,
      });
      if (!memory) {
        return { updated: false };
      }
      const tags = normalizeTags(memory.tags);
      if (!tagsChanged(memory.tags, tags)) {
        return { updated: false };
      }
      memory.tags = tags;
      await memory.save();
      return { updated: true };
    },
    { connection },
  );

  worker.on("completed", (job) => {
    console.log(`memory tag cleanup ${job.id} completed`);
  });
  worker.on("failed", (job, error) => {
    console.error(`memory tag cleanup ${job?.id} failed`, error);
  });
};

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
