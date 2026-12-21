import React, { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Anchor, ArrowLeft, ArrowRight, Ship } from "lucide-react";
import { BOAT_CARDS } from "../i18n/translations";
import { loginUser, registerUser } from "../services/api";
import OceanGuardLogo from "./OceanGuardLogo";

function FullOceanBackground() {
  return (
    <div className="ocean-bg-full" aria-hidden="true">
      <div className="ocean-photo-motion" />
      <div className="ocean-photo-overlay" />
    </div>
  );
}

function HeroSequence({ lang }) {
  const slides =
    lang === "si"
      ? [
          { l1: "ආරක්ෂිතව මුහුදු යන්න.", l2: "වැඩි අස්වැන්නක් ගන්න." },
          { l1: "හොඳම මිලට විකුණන්න.", l2: "ඉන්ධන වියදම ඉතිරි කරන්න." },
          { l1: "OceanGuard AI", l2: "ධීවර සහායක", isBrand: true },
        ]
      : [
          { l1: "Sail Safely.", l2: "Catch Smarter." },
          { l1: "Sell at the Best Price.", l2: "Save Fuel on Every Trip." },
          { l1: "OceanGuard AI", l2: "Fisherman Assistant", isBrand: true },
        ];

  const [idx, setIdx] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setIdx((prev) => (prev + 1) % slides.length);
    }, 3400);
    return () => clearInterval(timer);
  }, [slides.length]);

  const current = slides[idx];

  return (
    <div className="auth-left-caption" style={{ overflow: "hidden" }}>
      <AnimatePresence mode="wait">
        <motion.h1
          key={`${lang}-${idx}`}
          className="hero-headline-full"
          style={current.isBrand ? { letterSpacing: "-0.5px" } : undefined}
        >
          <motion.span
            style={{
              display: "block",
              fontSize: current.isBrand ? "1.18em" : undefined,
              color: current.isBrand ? "#e0f2fe" : "#ffffff",
            }}
            initial={{ opacity: 0, x: -32 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -48 }}
            transition={{ duration: 0.65, ease: "easeInOut" }}
          >
            {current.l1}
          </motion.span>
          <motion.span
            style={{
              display: "block",
              fontSize: current.isBrand ? "0.78em" : undefined,
              opacity: current.isBrand ? 0.92 : 1,
            }}
            initial={{ opacity: 0, x: 32 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 48 }}
            transition={{ duration: 0.65, ease: "easeInOut" }}
          >
            {current.l2}
          </motion.span>
        </motion.h1>
      </AnimatePresence>
    </div>
  );
}

export default function AuthScreen({
  mode,
  onModeChange,
  lang,
  setLang,
  t,
  harbours,
  onAuthSuccess,
}) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [boatType, setBoatType] = useState("DAY-B");
  const [homeHarbour, setHomeHarbour] = useState(
    harbours?.[0]?.name || "Galle Fisheries Harbour"
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleLogin = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const data = await loginUser({ phone, password });
      onAuthSuccess(data.token, data.user);
    } catch (err) {
      setError(err.response?.data?.error || "Login failed. Check phone & password.");
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const data = await registerUser({
        name,
        phone,
        password,
        language: lang,
        boatType,
        homeHarbour,
      });
      onAuthSuccess(data.token, data.user);
    } catch (err) {
      setError(err.response?.data?.error || "Registration failed. Try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={`auth-full-page ${lang === "si" ? "lang-si" : ""}`}>
      {/* Full-page Photorealistic Ocean Background */}
      <FullOceanBackground />

      {/* Top Bar over the ocean */}
      <div className="auth-full-topbar">
        <div className="brand-row">
          <div className="shield-logo-wrap">
            <OceanGuardLogo size={42} />
          </div>
          <div style={{ color: "#ffffff", minWidth: 0 }}>
            <div className="brand-title">OceanGuard AI</div>
            <div className="brand-sub">{t.tagline}</div>
          </div>
        </div>

        <div className="lang-toggle">
          <button type="button" className={lang === "si" ? "active" : ""} onClick={() => setLang("si")}>
            සිංහල
          </button>
          <button type="button" className={lang === "en" ? "active" : ""} onClick={() => setLang("en")}>
            EN
          </button>
        </div>
      </div>

      {/* Main Content: Left headline area (leaves fisherman visible!) + Right white card */}
      <div className="auth-full-content">
        <HeroSequence lang={lang} />

        <motion.div
          className="auth-floating-card"
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45 }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10 }}>
            <OceanGuardLogo size={44} />
            <div style={{ minWidth: 0 }}>
              <h2 className="auth-card-title">
                {mode === "login" ? t.login : step === 1 ? t.step1Title : t.step2Title}
              </h2>
              <p className="auth-card-sub">
                {mode === "login"
                  ? lang === "si"
                    ? "ඔබගේ ගිණුමට පිවිසෙන්න"
                    : "Sign in to your fisherman account"
                  : t.register}
              </p>
            </div>
          </div>

          {mode === "register" && (
            <div style={{ display: "flex", gap: 6, margin: "12px 0 14px" }}>
              <div style={{ flex: 1, height: 4, borderRadius: 4, background: "#0e6bb3" }} />
              <div style={{ flex: 1, height: 4, borderRadius: 4, background: step === 2 ? "#0e6bb3" : "#dce8f4" }} />
            </div>
          )}

          {error && <div className="error-box">{error}</div>}

          <AnimatePresence mode="wait">
            {mode === "login" ? (
              <motion.form
                key="login-form"
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 12 }}
                onSubmit={handleLogin}
                style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 14 }}
              >
                <div>
                  <label className="field-label">{t.phone}</label>
                  <input
                    className="input"
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={t.phonePlaceholder}
                  />
                </div>
                <div>
                  <label className="field-label">{t.password}</label>
                  <input
                    className="input"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t.passwordPlaceholder}
                  />
                </div>
                <button className="btn-primary" type="submit" disabled={loading}>
                  {loading ? "..." : t.login}
                  <ArrowRight size={18} />
                </button>
              </motion.form>
            ) : step === 1 ? (
              <motion.div
                key="reg-step1"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                style={{ display: "flex", flexDirection: "column", gap: 13 }}
              >
                <div>
                  <label className="field-label">{t.fullName}</label>
                  <input
                    className="input"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t.namePlaceholder}
                  />
                </div>
                <div>
                  <label className="field-label">{t.phone}</label>
                  <input
                    className="input"
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={t.phonePlaceholder}
                  />
                </div>
                <div>
                  <label className="field-label">{t.password}</label>
                  <input
                    className="input"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t.passwordPlaceholder}
                  />
                </div>
                <button
                  className="btn-primary"
                  type="button"
                  onClick={() => {
                    if (!name.trim() || !phone.trim() || password.length < 4) {
                      setError(
                        lang === "si"
                          ? "සියලු විස්තර නිවැරදිව පුරවන්න (මුරපදය අකුරු 4+)."
                          : "Fill all details (password min 4 chars)."
                      );
                      return;
                    }
                    setError("");
                    setStep(2);
                  }}
                >
                  {t.nextStep}
                  <ArrowRight size={18} />
                </button>
              </motion.div>
            ) : (
              <motion.form
                key="reg-step2"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                onSubmit={handleRegister}
                style={{ display: "flex", flexDirection: "column", gap: 14 }}
              >
                <div>
                  <label className="field-label">{t.selectBoat}</label>
                  <div className="boat-grid">
                    {BOAT_CARDS.map((b) => (
                      <button
                        type="button"
                        key={b.code}
                        onClick={() => setBoatType(b.code)}
                        className={`boat-card ${boatType === b.code ? "selected" : ""}`}
                      >
                        <Ship size={22} color={boatType === b.code ? "#0e6bb3" : "#52637a"} style={{ margin: "0 auto 4px" }} />
                        <div style={{ fontSize: 15, fontWeight: 800, color: "#07345e" }}>{b.code}</div>
                        <div style={{ fontSize: 11, color: "#52637a", marginTop: 2 }}>{lang === "si" ? b.si : b.en}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="field-label">
                    <Anchor size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                    {t.homeHarbour}
                  </label>
                  <select className="input" value={homeHarbour} onChange={(e) => setHomeHarbour(e.target.value)}>
                    {(harbours?.length ? harbours : [{ name: "Galle Fisheries Harbour" }]).map((h) => (
                      <option key={h.name} value={h.name}>
                        {h.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ display: "flex", gap: 10 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setStep(1)}
                    style={{ flex: 0.45, justifyContent: "center" }}
                  >
                    <ArrowLeft size={16} />
                    {t.back}
                  </button>
                  <button type="submit" className="btn-primary" disabled={loading} style={{ flex: 1 }}>
                    {loading ? "..." : t.createAccount}
                  </button>
                </div>
              </motion.form>
            )}
          </AnimatePresence>

          <button
            type="button"
            onClick={() => {
              setError("");
              setStep(1);
              onModeChange(mode === "login" ? "register" : "login");
            }}
            style={{
              width: "100%",
              marginTop: 18,
              border: "none",
              background: "transparent",
              color: "#0e6bb3",
              fontWeight: 700,
              fontSize: 14,
              cursor: "pointer",
              fontFamily: "inherit",
            }}
          >
            {mode === "login" ? t.noAccount : t.haveAccount}
          </button>
        </motion.div>
      </div>
    </div>
  );
}
