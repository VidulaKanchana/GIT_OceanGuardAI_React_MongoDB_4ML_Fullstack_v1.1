import dns from "node:dns";
import axios from "axios";
import bcrypt from "bcryptjs";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import mongoose from "mongoose";

// Workaround for Windows/ISP DNS resolvers refusing MongoDB Atlas SRV lookups
dns.setServers(["8.8.8.8", "1.1.1.1"]);

import { authRequired, signToken } from "./middleware/auth.js";
import FuelLog from "./models/FuelLog.js";
import SafetyLog from "./models/SafetyLog.js";
import User from "./models/User.js";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 5000);
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/oceanguard_ai";
const ML_SERVICE_URL = process.env.ML_SERVICE_URL || "http://127.0.0.1:8001";

app.use(cors());
app.use(express.json());

function sanitizeUser(u) {
  return {
    id: u._id,
    name: u.name,
    phone: u.phone,
    language: u.language,
    boatType: u.boatType,
    homeHarbour: u.homeHarbour,
    createdAt: u.createdAt,
  };
}

// Health check
app.get("/api/health", async (_req, res) => {
  let mlStatus = "offline";
  try {
    const r = await axios.get(`${ML_SERVICE_URL}/health`, { timeout: 2500 });
    mlStatus = r.data?.status === "ok" ? "ok" : "error";
  } catch {
    mlStatus = "offline";
  }
  res.json({
    status: "ok",
    mongo: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    mlService: mlStatus,
  });
});

// Register (2-step mobile onboarding sends all fields together)
app.post("/api/auth/register", async (req, res) => {
  try {
    const { name, phone, password, language, boatType, homeHarbour } = req.body;
    if (!name || !phone || !password || !boatType || !homeHarbour) {
      return res.status(400).json({ error: "All fields are required" });
    }
    const existing = await User.findOne({ phone: String(phone).trim() });
    if (existing) {
      return res.status(409).json({ error: "Phone number already registered" });
    }
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      name: String(name).trim(),
      phone: String(phone).trim(),
      passwordHash,
      language: language === "en" ? "en" : "si",
      boatType: String(boatType).toUpperCase(),
      homeHarbour: String(homeHarbour).trim(),
    });
    const token = signToken(user._id);
    res.status(201).json({ token, user: sanitizeUser(user) });
  } catch (err) {
    console.error("Register error:", err);
    res.status(500).json({ error: "Registration failed" });
  }
});

// Login
app.post("/api/auth/login", async (req, res) => {
  try {
    const { phone, password } = req.body;
    if (!phone || !password) {
      return res.status(400).json({ error: "Phone and password are required" });
    }
    const user = await User.findOne({ phone: String(phone).trim() });
    if (!user) {
      return res.status(401).json({ error: "Invalid phone number or password" });
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: "Invalid phone number or password" });
    }
    const token = signToken(user._id);
    res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "Login failed" });
  }
});

// Current User Profile
app.get("/api/auth/me", authRequired, async (req, res) => {
  const user = await User.findById(req.userId);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json({ user: sanitizeUser(user) });
});

// Update Language / Boat Type / Home Harbour
app.patch("/api/user/profile", authRequired, async (req, res) => {
  try {
    const { name, language, boatType, homeHarbour } = req.body;
    const updates = {};
    if (name) updates.name = String(name).trim();
    if (language === "en" || language === "si") updates.language = language;
    if (["IMUL", "DAY-B", "OFRP", "MTRB"].includes(String(boatType || "").toUpperCase())) {
      updates.boatType = String(boatType).toUpperCase();
    }
    if (homeHarbour) updates.homeHarbour = String(homeHarbour).trim();

    const user = await User.findByIdAndUpdate(req.userId, updates, { new: true });
    if (!user) return res.status(404).json({ error: "User not found" });
    res.json({ user: sanitizeUser(user) });
  } catch (err) {
    console.error("Profile update error:", err);
    res.status(500).json({ error: "Profile update failed" });
  }
});

// Component 1 Metadata (boat types & 16 harbours)
app.get("/api/c1/meta", async (_req, res) => {
  try {
    const r = await axios.get(`${ML_SERVICE_URL}/meta/c1`, { timeout: 5000 });
    res.json(r.data);
  } catch (err) {
    console.error("C1 meta error:", err.message);
    res.status(503).json({ error: "ML service unavailable" });
  }
});

// Component 1 Sea Safety Prediction (proxies to Python FastAPI + saves log in MongoDB)
app.post("/api/c1/safety", authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    const payload = {
      boat_type: req.body.boatType || user.boatType,
      lat: req.body.lat ?? null,
      lon: req.body.lon ?? null,
      harbour_name: req.body.harbourName || user.homeHarbour,
      timestamp: req.body.timestamp || new Date().toISOString(),
      use_live: req.body.useLive !== false,
      force_refresh: req.body.forceRefresh === true,
    };

    // Live weather fetch (Open-Meteo) can take a few seconds on a cold cache
    const mlRes = await axios.post(`${ML_SERVICE_URL}/predict/c1`, payload, { timeout: 25000 });
    const data = mlRes.data;

    // Save prediction history in MongoDB (non-blocking error safety)
    try {
      await SafetyLog.create({
        userId: user._id,
        boatType: data.boat_type,
        riskLevel: data.risk_level,
        confidencePct: data.confidence_pct,
        lat: data.location.input_lat,
        lon: data.location.input_lon,
        nearestHarbour: data.location.nearest_harbour,
        windGustKmh: data.weather.wind_gust_kmh,
        swhEstM: data.weather.swh_est_m,
        monsoonSeason: data.weather.monsoon_season,
        predictedAt: data.timestamp,
      });
    } catch (logErr) {
      console.warn("Could not save safety log:", logErr.message);
    }

    res.json(data);
  } catch (err) {
    console.error("C1 safety error:", err.response?.data || err.message);
    res.status(err.response?.status || 500).json({
      error: err.response?.data?.detail || "Sea safety prediction failed",
    });
  }
});

// Component 1 live wind & wave field for the Map View tab
app.get("/api/c1/field", authRequired, async (req, res) => {
  try {
    const r = await axios.get(`${ML_SERVICE_URL}/field/c1`, {
      params: { force_refresh: req.query.refresh === "1" },
      timeout: 45000,
    });
    res.json(r.data);
  } catch (err) {
    res.status(err.response?.status || 503).json({
      error: err.response?.data?.detail || "Live sea map data unavailable",
    });
  }
});

// Component 1 History (latest 10 checks for logged-in user)
app.get("/api/c1/history", authRequired, async (req, res) => {
  const logs = await SafetyLog.find({ userId: req.userId })
    .sort({ createdAt: -1 })
    .limit(10);
  res.json({ logs });
});

// Component 2 Fishing Grounds / PFZ Zones (proxies to Python FastAPI)
app.post("/api/c2/zones", authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    const payload = {
      boat_type: req.body.boatType || user.boatType,
      lat: req.body.lat ?? null,
      lon: req.body.lon ?? null,
      harbour_name: req.body.harbourName || user.homeHarbour,
      date: req.body.date || new Date().toISOString().slice(0, 10),
      top_k: req.body.topK || 12,
      day_index: Number.isInteger(req.body.dayIndex) ? req.body.dayIndex : null,
      force_refresh: req.body.forceRefresh === true,
    };

    // First live ocean fetch can take ~20 s
    const mlRes = await axios.post(`${ML_SERVICE_URL}/predict/c2`, payload, { timeout: 60000 });
    res.json(mlRes.data);
  } catch (err) {
    console.error("C2 zones error:", err.response?.data || err.message);
    res.status(err.response?.status || 500).json({
      error: err.response?.data?.detail || "PFZ zone prediction failed",
    });
  }
});

// Component 2 PFZ field (all ocean cells, 3 days) for the PFZ map
app.get("/api/c2/field", authRequired, async (req, res) => {
  try {
    const mlRes = await axios.get(`${ML_SERVICE_URL}/field/c2`, {
      params: { force_refresh: req.query.refresh === "1" },
      timeout: 60000,
    });
    res.json(mlRes.data);
  } catch (err) {
    console.error("C2 field error:", err.response?.data || err.message);
    res.status(err.response?.status || 500).json({
      error: err.response?.data?.detail || "PFZ map data unavailable",
    });
  }
});

// Component 3 Metadata (species & storage modes)
app.get("/api/c3/meta", async (_req, res) => {
  try {
    const r = await axios.get(`${ML_SERVICE_URL}/meta/c3`, { timeout: 5000 });
    res.json(r.data);
  } catch (err) {
    console.error("C3 meta error:", err.message);
    res.status(503).json({ error: "ML service unavailable" });
  }
});

// Component 3 Today's Wholesale Market Prices (all 12 species x 5 markets)
app.get("/api/c3/prices", authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    const harbourName = req.query.harbourName || user?.homeHarbour || "";
    const r = await axios.get(`${ML_SERVICE_URL}/prices/c3`, {
      params: { harbour_name: harbourName },
      timeout: 90000,
    });
    res.json(r.data);
  } catch (err) {
    console.error("C3 prices error:", err.message);
    res.status(503).json({ error: "Could not load today's market prices" });
  }
});

// Component 3 Market Value & Perishability Prediction
app.post("/api/c3/market", authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    const payload = {
      species: req.body.species || "Kelawalla",
      catch_weight_kg: Number(req.body.catchWeightKg || 100),
      storage_mode: req.body.storageMode || "Proper_Crushed_Ice_0C",
      hours_since_landing: Number(req.body.hoursSinceLanding ?? 6),
      harbour_name: req.body.harbourName || user.homeHarbour,
    };

    // First call after a restart may need to download the HARTI weekly bulletins
    const mlRes = await axios.post(`${ML_SERVICE_URL}/predict/c3`, payload, { timeout: 90000 });
    res.json(mlRes.data);
  } catch (err) {
    console.error("C3 market error:", err.response?.data || err.message);
    res.status(err.response?.status || 500).json({
      error: err.response?.data?.detail || "Market value prediction failed",
    });
  }
});

// Component 4 Fuel Log helpers: real logged trips -> per boat-type calibration
const FUEL_LOG_RATIO_BOUNDS = [0.2, 5]; // ignore obviously wrong entries

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

async function fuelLogStats(boatType) {
  const logs = await FuelLog.find({
    boatType,
    ratio: { $gte: FUEL_LOG_RATIO_BOUNDS[0], $lte: FUEL_LOG_RATIO_BOUNDS[1] },
  })
    .sort({ createdAt: -1 })
    .limit(500)
    .select("ratio predictedLiters actualLiters");
  const ratios = logs.map((l) => l.ratio);
  const ape = logs.map((l) => Math.abs(l.predictedLiters - l.actualLiters) / l.actualLiters);
  return {
    boatType,
    n: logs.length,
    medianRatio: median(ratios),
    mapePct: ape.length ? Math.round((ape.reduce((a, b) => a + b, 0) / ape.length) * 1000) / 10 : null,
  };
}

// Component 4 Journey Fuel Consumption Prediction (live route conditions + CEYPETCO price)
app.post("/api/c4/fuel", authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ error: "User not found" });

    const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
    const payload = {
      boat_type: req.body.boatType || user.boatType,
      distance_km: num(req.body.distanceKm),
      heading_deg: Number(req.body.headingDeg ?? 180),
      round_trip: req.body.roundTrip !== false,
      planned_speed_kmh: num(req.body.plannedSpeedKmh),
      harbour_name: req.body.harbourName || user.homeHarbour,
      destination_mode: req.body.destinationMode || "manual",
      dest_lat: num(req.body.destLat),
      dest_lon: num(req.body.destLon),
      fishing_hours: num(req.body.fishingHours),
      departure_offset_h: Number(req.body.departureOffsetH || 0),
      force_refresh: req.body.forceRefresh === true,
    };
    try {
      const stats = await fuelLogStats(payload.boat_type);
      if (stats.n > 0 && stats.medianRatio) {
        payload.fuel_log_ratio = stats.medianRatio;
        payload.fuel_log_n = stats.n;
      }
    } catch (e) {
      console.error("Fuel log stats error:", e.message);
    }

    // First call may need the live sea grids (~20-30 s)
    const mlRes = await axios.post(`${ML_SERVICE_URL}/predict/c4`, payload, { timeout: 60000 });
    res.json(mlRes.data);
  } catch (err) {
    console.error("C4 fuel error:", err.response?.data || err.message);
    res.status(err.response?.status || 500).json({
      error: err.response?.data?.detail || "Fuel prediction failed",
    });
  }
});

// Component 4 Fuel Log: save the real litres used on a trip
app.post("/api/c4/logs", authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ error: "User not found" });
    const num = (v) => (v === undefined || v === null || v === "" ? undefined : Number(v));
    const predicted = num(req.body.predictedLiters);
    const actual = num(req.body.actualLiters);
    if (!(predicted > 0) || !(actual > 0) || actual > 20000) {
      return res.status(400).json({ error: "predictedLiters and actualLiters (0-20000) are required" });
    }
    const log = await FuelLog.create({
      userId: user._id,
      boatType: req.body.boatType || user.boatType,
      harbour: req.body.harbour || user.homeHarbour,
      tripDate: req.body.tripDate ? new Date(req.body.tripDate) : new Date(),
      oneWayKm: num(req.body.oneWayKm),
      roundTrip: req.body.roundTrip !== false,
      fishingHours: num(req.body.fishingHours),
      fuelType: req.body.fuelType,
      predictedLiters: predicted,
      actualLiters: actual,
      ratio: actual / predicted,
      avgGustKmh: num(req.body.avgGustKmh),
      avgWaveM: num(req.body.avgWaveM),
      destLat: num(req.body.destLat),
      destLon: num(req.body.destLon),
      notes: typeof req.body.notes === "string" ? req.body.notes.slice(0, 300) : undefined,
    });
    res.status(201).json({ log, stats: await fuelLogStats(log.boatType) });
  } catch (err) {
    console.error("C4 fuel log error:", err.message);
    res.status(500).json({ error: "Could not save the fuel log" });
  }
});

// Component 4 Fuel Log: my latest trips + pooled stats per boat type
app.get("/api/c4/logs", authRequired, async (req, res) => {
  try {
    const logs = await FuelLog.find({ userId: req.userId }).sort({ tripDate: -1 }).limit(20);
    const boats = ["IMUL", "DAY-B", "OFRP", "MTRB"];
    const stats = await Promise.all(boats.map((b) => fuelLogStats(b)));
    res.json({ logs, stats });
  } catch (err) {
    console.error("C4 fuel log list error:", err.message);
    res.status(500).json({ error: "Could not load fuel logs" });
  }
});

// Component 4 Fuel Log: delete one of my entries
app.delete("/api/c4/logs/:id", authRequired, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Bad id" });
    const r = await FuelLog.deleteOne({ _id: req.params.id, userId: req.userId });
    if (!r.deletedCount) return res.status(404).json({ error: "Log not found" });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Could not delete the fuel log" });
  }
});

// Component 4 model report (training metrics + physics curves)
app.get("/api/c4/model", authRequired, async (req, res) => {
  try {
    const mlRes = await axios.get(`${ML_SERVICE_URL}/meta/c4`, {
      params: { boat_type: req.query.boatType || "DAY-B" },
      timeout: 15000,
    });
    res.json(mlRes.data);
  } catch (err) {
    console.error("C4 model report error:", err.response?.data || err.message);
    res.status(err.response?.status || 500).json({ error: err.response?.data?.detail || "Model report unavailable" });
  }
});

async function start() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log(`[API Server] Connected to MongoDB: ${MONGO_URI}`);
  } catch (err) {
    console.error(`[API Server] MongoDB connection error:`, err.message);
  }
  app.listen(PORT, () => {
    console.log(`[API Server] Running on http://localhost:${PORT}`);
  });
}

start();
