import mongoose from "mongoose";

const safetyLogSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    boatType: { type: String, required: true },
    riskLevel: { type: String, enum: ["Safe", "Caution", "Dangerous"], required: true },
    confidencePct: { type: Number, required: true },
    lat: { type: Number, required: true },
    lon: { type: Number, required: true },
    nearestHarbour: { type: String, required: true },
    windGustKmh: { type: Number, required: true },
    swhEstM: { type: Number, required: true },
    monsoonSeason: { type: String },
    predictedAt: { type: String },
  },
  { timestamps: true }
);

export default mongoose.model("SafetyLog", safetyLogSchema);
