import mongoose from "mongoose";

const memoriesSchema = new mongoose.Schema({
  ownerId: {
    type: String,
    required: true,
    index: true,
  },
  title: {
    type: String,
    required: true,
    trim: true,
  },
  type: {
    type: String,
    required: true,
    enum: ["link", "note"],
    default: "note",
  },
  content: {
    type: String,
    required: true,
  },
  tags: {
    type: [String],
  },
  date: {
    type: Date,
    default: Date.now,
  },
  remindedAt: {
    type: Date,
    default: null,
  },
});

memoriesSchema.index({ date: 1, remindedAt: 1 });

export const Memory = mongoose.model("Memory", memoriesSchema);
