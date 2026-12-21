import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, unique: true, trim: true },
    passwordHash: { type: String, required: true },
    language: { type: String, enum: ["en", "si"], default: "si" },
    boatType: {
      type: String,
      enum: ["IMUL", "DAY-B", "OFRP", "MTRB"],
      required: true,
    },
    homeHarbour: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

export default mongoose.model("User", userSchema);
