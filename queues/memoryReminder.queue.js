import "dotenv/config";
import { Queue } from "bullmq";

const redisUrl = new URL(process.env.REDIS_URL || "redis://127.0.0.1:6379");

export const memoryReminderQueue = new Queue("memory-reminders", {
  connection: {
    host: redisUrl.hostname,
    port: Number(redisUrl.port) || 6379,
    username: redisUrl.username || undefined,
    password: redisUrl.password || undefined,
    ...(redisUrl.protocol === "rediss:" ? { tls: {} } : {}),
  },
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 1000,
    },
    removeOnComplete: {
      age: 24 * 60 * 60,
      count: 100,
    },
    removeOnFail: { age: 604800, count: 100 },
  },
});
