import { Worker } from "bullmq";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Memory } from "../models/memories.models.js";
import { memoryReminderQueue } from "../queues/memoryReminder.queue.js";

dotenv.config();

const redisUrl = new URL(process.env.REDIS_URL || "redis://127.0.0.1:6379");
const reminderBatchSize = 500;

const connection = {
  host: redisUrl.hostname,
  port: Number(redisUrl.port) || 6379,
  username: redisUrl.username || undefined,
  password: redisUrl.password || undefined,
  ...(redisUrl.protocol === "rediss:" ? { tls: {} } : {}),
};

const markDueMemories = async () => {
  let marked = 0;

  while (true) {
    const due = await Memory.find({
      date: { $lte: new Date() },
      remindedAt: null,
    })
      .select("_id")
      .limit(reminderBatchSize);
    if (due.length === 0) {
      break;
    }

    const result = await Memory.updateMany(
      { _id: { $in: due.map((memory) => memory._id) }, remindedAt: null },
      { $set: { remindedAt: new Date() } },
    );
    marked += result.modifiedCount;
    if (due.length < reminderBatchSize) {
      break;
    }
  }

  return { marked };
};

const start = async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await memoryReminderQueue.upsertJobScheduler(
    "memory-reminder-scan",
    { every: 5 * 60 * 1000 },
    { name: "scan", data: {} },
  );

  const worker = new Worker(
    "memory-reminders",
    async (job) => {
      if (job.name !== "scan") {
        return;
      }
      return markDueMemories();
    },
    { connection },
  );

  worker.on("completed", (job) => {
    console.log(
      `memory reminder ${job.id} completed (${job.returnvalue?.marked ?? 0} marked)`,
    );
  });
  worker.on("failed", (job, error) => {
    console.error(`memory reminder ${job?.id} failed`, error);
  });
};

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
