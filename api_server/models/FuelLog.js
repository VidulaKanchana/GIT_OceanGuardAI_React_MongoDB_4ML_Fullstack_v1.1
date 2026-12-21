import mongoose from "mongoose";

// Component 4 — real fuel used on a trip, logged by the fisher after returning.
// predicted vs actual litres -> per boat-type calibration of the fuel model.
const fuelLogSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    boatType: { type: String, required: true, index: true },
    harbour: { type: String },
    tripDate: { type: Date, required: true },
    oneWayKm: { type: Number, min: 0, max: 1000 },
    roundTrip: { type: Boolean, default: true },
    fishingHours: { type: Number, min: 0, max: 1500 },
    fuelType: { type: String },
    predictedLiters: { type: Number, required: true, min: 0.1 },
    actualLiters: { type: Number, required: true, min: 0.1, max: 20000 },
    ratio: { type: Number, required: true }, // actual / predicted (raw model, before Fuel Log calibration)
    avgGustKmh: { type: Number },
    avgWaveM: { type: Number },
    destLat: { type: Number },
    destLon: { type: Number },
    notes: { type: String, maxlength: 300 },
  },
  { timestamps: true }
);

export default mongoose.model("FuelLog", fuelLogSchema);
