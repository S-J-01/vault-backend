import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { memoryImportQueue } from "../queues/memoryImport.queue.js";
import { HttpError } from "../middleware/errorHandler.js";

const importDirectory = resolve("imports");

export const createMemoryImport = async (req, res) => {
  if (!Array.isArray(req.body)) {
    throw new HttpError(400, "import body must be an array");
  }

  const fileName = `import-${randomUUID()}.json`;
  const filePath = resolve(importDirectory, fileName);
  await mkdir(importDirectory, { recursive: true });
  await writeFile(filePath, JSON.stringify(req.body));

  try {
    const job = await memoryImportQueue.add("create", {
      ownerId: req.user.id,
      fileName,
    });
    res.status(202).json({
      jobId: job.id,
      statusUrl: `/api/v1/memories/imports/${job.id}`,
    });
  } catch (error) {
    await unlink(filePath).catch(() => {});
    throw error;
  }
};

export const getMemoryImport = async (req, res) => {
  const job = await memoryImportQueue.getJob(req.params.jobId);
  if (!job || job.data.ownerId !== req.user.id) {
    throw new HttpError(404, "import job not found");
  }

  const state = await job.getState();
  const response = { jobId: job.id, state, progress: job.progress };
  if (state === "completed") {
    response.count = job.returnvalue?.count ?? 0;
    response.skipped = job.returnvalue?.skipped ?? 0;
  }
  if (state === "failed") {
    response.error = job.failedReason;
  }
  res.status(200).json(response);
};
