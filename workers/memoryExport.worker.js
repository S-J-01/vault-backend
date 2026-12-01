import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, stat, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Worker } from "bullmq";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Memory } from "../models/memories.models.js";
import {
  memoryExportQueue,
  memoryExportRetentionMs,
} from "../queues/memoryExport.queue.js";

dotenv.config();

const redisUrl = new URL(process.env.REDIS_URL || "redis://127.0.0.1:6379");
const exportDirectory = resolve("exports");
const exportBatchSize = 500;

const cleanupExpiredExports = async () => {
  const cutoff = Date.now() - memoryExportRetentionMs;
  const files = await readdir(exportDirectory);
  let removedCount = 0;

  for (const fileName of files) {
    const match = /^memories-(.+)\.json(\.tmp)?$/.exec(fileName);
    if (!match) {
      continue;
    }

    const filePath = resolve(exportDirectory, fileName);
    const fileStats = await stat(filePath);
    if (fileStats.mtimeMs > cutoff) {
      continue;
    }

    const job = await memoryExportQueue.getJob(match[1]);
    const state = job ? await job.getState() : undefined;
    if (match[2]) {
      if (state === "active") {
        continue;
      }
    } else if (
      ["active", "waiting", "delayed", "waiting-children"].includes(state)
    ) {
      continue;
    } else if (state === "completed") {
      await job.remove();
    }
    await unlink(filePath);
    removedCount += 1;
  }

  console.log(`removed ${removedCount} expired memory exports`);
};

const start = async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await mkdir(exportDirectory, { recursive: true });
  await memoryExportQueue.upsertJobScheduler(
    "memory-export-file-cleanup",
    { every: 60 * 60 * 1000 },
    { name: "cleanup", data: {} },
  );

  const worker = new Worker(
    "memory-exports",
    async (job) => {
      if (job.name === "cleanup") {
        await cleanupExpiredExports();
        return;
      }
      if (!job.data.ownerId) {
        throw new Error("export job is missing an owner");
      }
      await job.updateProgress(10);
      const filter = { ownerId: job.data.ownerId };
      const total = await Memory.countDocuments(filter);
      const cursor = Memory.find(filter)
        .lean()
        .cursor({ batchSize: exportBatchSize });
      const temporaryFileName = `memories-${job.id}.json.tmp`;
      const fileName = `memories-${job.id}.json`;
      const temporaryFilePath = resolve(exportDirectory, temporaryFileName);
      const filePath = resolve(exportDirectory, fileName);
      let processed = 0;

      const serializeMemories = async function* () {
        yield "[";
        try {
          for await (const memory of cursor) {
            yield `${processed === 0 ? "" : ","}${JSON.stringify(memory)}`;
            processed += 1;
            if (processed % exportBatchSize === 0 || processed === total) {
              const progress = Math.min(
                90,
                10 + Math.floor((processed / Math.max(total, processed)) * 80),
              );
              await job.updateProgress(progress);
            }
          }
        } finally {
          await cursor.close();
        }
        yield "]";
      };

      try {
        await pipeline(
          Readable.from(serializeMemories()),
          createWriteStream(temporaryFilePath),
        );
        await job.updateProgress(90);
        await rename(temporaryFilePath, filePath);
      } catch (error) {
        await unlink(temporaryFilePath).catch(() => {});
        throw error;
      }
      await job.updateProgress(100);
      return { fileName, count: processed };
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
    console.log(`memory export ${job.id} completed`);
  });
  worker.on("failed", (job, error) => {
    console.error(`memory export ${job?.id} failed`, error);
  });
};

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
