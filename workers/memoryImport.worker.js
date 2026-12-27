import { readFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { Worker } from "bullmq";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Memory } from "../models/memories.models.js";
import { memoryImportQueue } from "../queues/memoryImport.queue.js";

dotenv.config();

const redisUrl = new URL(process.env.REDIS_URL || "redis://127.0.0.1:6379");
const importDirectory = resolve("imports");
const importBatchSize = 500;
const allowedTypes = new Set(["link", "note"]);

const importFilePath = (fileName) => {
  const filePath = resolve(importDirectory, fileName);
  if (!filePath.startsWith(`${importDirectory}/`)) {
    throw new Error("invalid import file");
  }
  return filePath;
};

const toMemory = (item, ownerId) => {
  if (!item || typeof item !== "object") {
    return null;
  }
  const title = typeof item.title === "string" ? item.title.trim() : "";
  const content = typeof item.content === "string" ? item.content : "";
  const type = item.type || "note";
  if (!title || !content || !allowedTypes.has(type)) {
    return null;
  }
  const parsedDate = item.date ? new Date(item.date) : new Date();
  const parsedRemindedAt = item.remindedAt ? new Date(item.remindedAt) : null;
  return {
    ownerId,
    title,
    type,
    content,
    tags: Array.isArray(item.tags)
      ? item.tags.filter((tag) => typeof tag === "string")
      : [],
    date: Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate,
    remindedAt:
      parsedRemindedAt && !Number.isNaN(parsedRemindedAt.getTime())
        ? parsedRemindedAt
        : null,
  };
};

const removeImportFile = async (fileName) => {
  if (!fileName) {
    return;
  }
  await unlink(importFilePath(fileName)).catch(() => {});
};

const start = async () => {
  await mongoose.connect(process.env.MONGODB_URI);

  const worker = new Worker(
    "memory-imports",
    async (job) => {
      if (!job.data.ownerId || !job.data.fileName) {
        throw new Error("import job is missing an owner or file");
      }

      await job.updateProgress(10);
      const file = await readFile(importFilePath(job.data.fileName), "utf8");
      const items = JSON.parse(file);
      if (!Array.isArray(items)) {
        throw new Error("import file must be a json array");
      }

      let offset = Number(job.data.offset) || 0;
      let inserted = Number(job.data.inserted) || 0;
      let skipped = Number(job.data.skipped) || 0;

      while (offset < items.length) {
        const slice = items.slice(offset, offset + importBatchSize);
        const docs = [];
        for (const item of slice) {
          const doc = toMemory(item, job.data.ownerId);
          if (!doc) {
            skipped += 1;
            continue;
          }
          docs.push(doc);
        }
        if (docs.length > 0) {
          await Memory.insertMany(docs);
          inserted += docs.length;
        }
        offset += slice.length;
        await job.updateData({
          ownerId: job.data.ownerId,
          fileName: job.data.fileName,
          offset,
          inserted,
          skipped,
        });
        await job.updateProgress(
          Math.min(95, 10 + Math.floor((offset / items.length) * 85)),
        );
      }

      await removeImportFile(job.data.fileName);
      await job.updateProgress(100);
      return { count: inserted, skipped };
    },
    {
      connection: {
        host: redisUrl.hostname,
        port: Number(redisUrl.port) || 6379,
        username: redisUrl.username || undefined,
        password: redisUrl.password || undefined,
        ...(redisUrl.protocol === "rediss:" ? { tls: {} } : {}),
      },
    },
  );

  worker.on("completed", (job) => {
    console.log(`memory import ${job.id} completed`);
  });
  worker.on("failed", (job, error) => {
    console.error(`memory import ${job?.id} failed`, error);
    const maxAttempts = job?.opts?.attempts ?? 1;
    if (job && job.attemptsMade >= maxAttempts) {
      removeImportFile(job.data?.fileName);
    }
  });
};

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
