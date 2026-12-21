import axios from "axios";

const api = axios.create({
  baseURL: "/api",
  timeout: 12000,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("og_token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export async function fetchC1Meta() {
  const res = await api.get("/c1/meta");
  return res.data;
}

export async function registerUser(payload) {
  const res = await api.post("/auth/register", payload);
  return res.data;
}

export async function loginUser(payload) {
  const res = await api.post("/auth/login", payload);
  return res.data;
}

export async function fetchMe() {
  const res = await api.get("/auth/me");
  return res.data;
}

export async function updateProfile(payload) {
  const res = await api.patch("/user/profile", payload);
  return res.data;
}

export async function predictSeaSafety(payload) {
  const res = await api.post("/c1/safety", payload, { timeout: 30000 });
  localStorage.setItem("og_last_c1", JSON.stringify(res.data));
  return res.data;
}

export async function fetchSeaField(forceRefresh = false) {
  const res = await api.get("/c1/field", { params: forceRefresh ? { refresh: "1" } : {}, timeout: 50000 });
  return res.data;
}

export async function fetchSafetyHistory() {
  const res = await api.get("/c1/history");
  return res.data;
}

export function getCachedC1() {
  try {
    const raw = localStorage.getItem("og_last_c1");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function fetchFishingZones(payload) {
  const res = await api.post("/c2/zones", payload, { timeout: 65000 });
  return res.data;
}

export async function fetchPfzField(forceRefresh = false) {
  const res = await api.get("/c2/field", { params: forceRefresh ? { refresh: 1 } : {}, timeout: 65000 });
  return res.data;
}

export async function predictMarketValue(payload) {
  const res = await api.post("/c3/market", payload);
  return res.data;
}

export async function fetchTodayPrices(harbourName) {
  const res = await api.get("/c3/prices", { params: { harbourName } });
  return res.data;
}

export async function fetchFuelModel(boatType) {
  const res = await api.get("/c4/model", { params: { boatType } });
  return res.data;
}

export async function saveFuelLog(payload) {
  const res = await api.post("/c4/logs", payload);
  return res.data;
}

export async function fetchFuelLogs() {
  const res = await api.get("/c4/logs");
  return res.data;
}

export async function deleteFuelLog(id) {
  const res = await api.delete(`/c4/logs/${id}`);
  return res.data;
}

export async function predictFuel(payload) {
  const res = await api.post("/c4/fuel", payload, { timeout: 65000 });
  return res.data;
}

export default api;
