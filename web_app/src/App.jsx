import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Compass, Fish, Fuel, Store, User } from "lucide-react";
import SeaSafetyScreen from "@c1/SeaSafetyScreen";
import FishingMapScreen from "@c2/FishingMapScreen";
import MarketValueScreen from "@c3/MarketValueScreen";
import AuthScreen from "./components/AuthScreen";
import OceanGuardLogo from "./components/OceanGuardLogo";
import ProfileModal from "./components/ProfileModal";
import { translations } from "./i18n/translations";
import {
  fetchC1Meta,
  fetchFishingZones,
  fetchMe,
  fetchSafetyHistory,
  fetchTodayPrices,
  getCachedC1,
  predictMarketValue,
  predictSeaSafety,
} from "./services/api";

function navigate(path, replace = false) {
  if (window.location.pathname !== path) {
    if (replace) {
      window.history.replaceState({}, "", path);
    } else {
      window.history.pushState({}, "", path);
    }
    window.dispatchEvent(new PopStateEvent("popstate"));
  }
}

export default function App() {
  const [lang, setLang] = useState(() => localStorage.getItem("og_lang") || "si");
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [harbours, setHarbours] = useState([]);
  const [path, setPath] = useState(() => window.location.pathname || "/login");
  const [showProfile, setShowProfile] = useState(false);

  const t = translations[lang] || translations.en;

  const updateLang = (next) => {
    setLang(next);
    localStorage.setItem("og_lang", next);
  };

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname || "/login");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    async function boot() {
      try {
        const meta = await fetchC1Meta();
        setHarbours(meta.harbours || []);
      } catch {
        setHarbours([{ name: "Galle Fisheries Harbour", lat: 6.0316, lon: 80.23 }]);
      }
      const token = localStorage.getItem("og_token");
      if (token) {
        try {
          const data = await fetchMe();
          setUser(data.user);
          if (data.user.language) updateLang(data.user.language);
          if (["/", "/login", "/register"].includes(window.location.pathname)) {
            navigate("/safety", true);
          }
        } catch {
          localStorage.removeItem("og_token");
          if (!["/login", "/register"].includes(window.location.pathname)) {
            navigate("/login", true);
          }
        }
      } else if (!["/login", "/register"].includes(window.location.pathname)) {
        navigate("/login", true);
      }
      setTimeout(() => setBooting(false), 1350);
    }
    boot();
  }, []);

  const handleAuthSuccess = (token, authedUser) => {
    localStorage.setItem("og_token", token);
    setUser(authedUser);
    if (authedUser.language) updateLang(authedUser.language);
    navigate("/safety", true);
  };

  const handleLogout = () => {
    localStorage.removeItem("og_token");
    setUser(null);
    setShowProfile(false);
    navigate("/login", true);
  };

  const activeTab =
    path === "/fishing" ? "c2" : path === "/market" ? "c3" : path === "/fuel" ? "c4" : "c1";

  const goTab = (key) => {
    const routeMap = { c1: "/safety", c2: "/fishing", c3: "/market", c4: "/fuel" };
    navigate(routeMap[key] || "/safety");
  };

  if (booting) {
    return (
      <div
        className={lang === "si" ? "lang-si" : ""}
        style={{
          minHeight: "100vh",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          background: "radial-gradient(circle at 50% 42%, #0e5da0 0%, #072f56 58%, #04192f 100%)",
          color: "#fff",
          overflow: "hidden",
          position: "relative",
        }}
      >
        {/* Expanding ocean ripple rings */}
        <motion.div
          animate={{ scale: [0.8, 2.3], opacity: [0.45, 0] }}
          transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
          style={{
            position: "absolute",
            width: 110,
            height: 110,
            borderRadius: "50%",
            border: "2px solid rgba(125, 211, 252, 0.55)",
          }}
        />
        <motion.div
          animate={{ scale: [0.8, 2.3], opacity: [0.4, 0] }}
          transition={{ duration: 1.8, delay: 0.6, repeat: Infinity, ease: "easeOut" }}
          style={{
            position: "absolute",
            width: 110,
            height: 110,
            borderRadius: "50%",
            border: "2px solid rgba(186, 230, 253, 0.45)",
          }}
        />
        <motion.div
          initial={{ scale: 0.72, opacity: 0, y: 12 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: "easeOut" }}
          style={{ position: "relative", zIndex: 2 }}
        >
          <OceanGuardLogo size={88} />
        </motion.div>
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.25 }}
          style={{ marginTop: 14, fontWeight: 800, fontSize: 24, letterSpacing: -0.3, zIndex: 2 }}
        >
          {t.appName}
        </motion.div>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 0.85 }}
          transition={{ duration: 0.5, delay: 0.45 }}
          style={{ marginTop: 4, fontSize: 13, zIndex: 2 }}
        >
          {t.tagline}
        </motion.div>
        <div
          style={{
            width: 140,
            height: 4,
            borderRadius: 99,
            background: "rgba(255,255,255,0.18)",
            marginTop: 22,
            overflow: "hidden",
            zIndex: 2,
          }}
        >
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: "0%" }}
            transition={{ duration: 1.25, ease: "easeInOut" }}
            style={{
              height: "100%",
              width: "100%",
              background: "linear-gradient(90deg, #38bdf8, #e0f2fe)",
              borderRadius: 99,
            }}
          />
        </div>
      </div>
    );
  }

  if (!user) {
    const authMode = path === "/register" ? "register" : "login";
    return (
      <AuthScreen
        mode={authMode}
        onModeChange={(nextMode) => navigate(nextMode === "register" ? "/register" : "/login")}
        lang={lang}
        setLang={updateLang}
        t={t}
        harbours={harbours}
        onAuthSuccess={handleAuthSuccess}
      />
    );
  }

  return (
    <div className={`mobile-shell ${lang === "si" ? "lang-si" : ""}`}>
      {/* Top App Bar */}
      <header className="topbar">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <OceanGuardLogo size={38} />
          <div>
            <div style={{ fontSize: 16, fontWeight: 800, letterSpacing: -0.2 }}>{t.appName}</div>
            <div style={{ fontSize: 11, opacity: 0.88 }}>
              {user.boatType} · {user.homeHarbour.replace(" Fisheries Harbour", "")}
            </div>
          </div>
        </div>

        {/* Desktop Top Navbar Links (hidden on mobile) */}
        <nav className="desktop-nav">
          <button className={`desktop-nav-item ${activeTab === "c1" ? "active" : ""}`} onClick={() => goTab("c1")}>
            <Compass size={17} />
            <span>{t.navSafety}</span>
          </button>
          <button className={`desktop-nav-item ${activeTab === "c2" ? "active" : ""}`} onClick={() => goTab("c2")}>
            <Fish size={17} />
            <span>{t.navFishing}</span>
          </button>
          <button className={`desktop-nav-item ${activeTab === "c3" ? "active" : ""}`} onClick={() => goTab("c3")}>
            <Store size={17} />
            <span>{t.navMarket}</span>
          </button>
          <button className={`desktop-nav-item ${activeTab === "c4" ? "active" : ""}`} onClick={() => goTab("c4")}>
            <Fuel size={17} />
            <span>{t.navFuel}</span>
          </button>
        </nav>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {/* Global Boat Type Dropdown (Top-Right across all pages) */}
          <select
            aria-label="Boat type"
            value={user.boatType}
            onChange={(e) => setUser((prev) => ({ ...prev, boatType: e.target.value }))}
            style={{
              background: "rgba(255,255,255,0.18)",
              color: "#ffffff",
              border: "1px solid rgba(255,255,255,0.35)",
              borderRadius: 10,
              padding: "5px 8px",
              fontSize: 12,
              fontWeight: 700,
              fontFamily: "inherit",
              cursor: "pointer",
              outline: "none",
            }}
          >
            {["IMUL", "DAY-B", "OFRP", "MTRB"].map((code) => (
              <option key={code} value={code} style={{ color: "#071e35", background: "#ffffff" }}>
                {code}
              </option>
            ))}
          </select>

          <div className="lang-toggle">
            <button type="button" className={lang === "si" ? "active" : ""} onClick={() => updateLang("si")}>
              සිං
            </button>
            <button type="button" className={lang === "en" ? "active" : ""} onClick={() => updateLang("en")}>
              EN
            </button>
          </div>
          <button
            onClick={() => setShowProfile(true)}
            style={{
              width: 36,
              height: 36,
              borderRadius: 99,
              border: "none",
              background: "rgba(255,255,255,0.2)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <User size={18} />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="page-content">
        <AnimatePresence mode="wait">
          {activeTab === "c1" && (
            <SeaSafetyScreen
              key="c1"
              user={user}
              lang={lang}
              t={t}
              predictSeaSafety={predictSeaSafety}
              fetchSafetyHistory={fetchSafetyHistory}
              getCachedC1={getCachedC1}
            />
          )}
          {activeTab === "c2" && (
            <FishingMapScreen
              key="c2"
              user={user}
              lang={lang}
              t={t}
              fetchFishingZones={fetchFishingZones}
            />
          )}
          {activeTab === "c3" && (
            <MarketValueScreen
              key="c3"
              user={user}
              lang={lang}
              t={t}
              predictMarketValue={predictMarketValue}
              fetchTodayPrices={fetchTodayPrices}
            />
          )}
          {activeTab === "c4" && (
            <motion.div key="c4" className="card" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
              <Fuel size={32} color="#d97706" />
              <h2 style={{ marginTop: 8, fontSize: 18, fontWeight: 800 }}>{t.navFuel} · {t.comingNext}</h2>
              <p style={{ marginTop: 6, fontSize: 14, color: "#52637a" }}>{t.c4Desc}</p>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Bottom Navigation */}
      <nav className="bottom-nav">
        <button className={`nav-item ${activeTab === "c1" ? "active" : ""}`} onClick={() => goTab("c1")}>
          <Compass size={20} />
          <span>{t.navSafety}</span>
        </button>
        <button className={`nav-item ${activeTab === "c2" ? "active" : ""}`} onClick={() => goTab("c2")}>
          <Fish size={20} />
          <span>{t.navFishing}</span>
        </button>
        <button className={`nav-item ${activeTab === "c3" ? "active" : ""}`} onClick={() => goTab("c3")}>
          <Store size={20} />
          <span>{t.navMarket}</span>
        </button>
        <button className={`nav-item ${activeTab === "c4" ? "active" : ""}`} onClick={() => goTab("c4")}>
          <Fuel size={20} />
          <span>{t.navFuel}</span>
        </button>
      </nav>

      {/* Profile Modal */}
      <AnimatePresence>
        {showProfile && (
          <ProfileModal
            user={user}
            lang={lang}
            setLang={updateLang}
            t={t}
            harbours={harbours}
            onClose={() => setShowProfile(false)}
            onUserUpdated={(updated) => setUser(updated)}
            onLogout={handleLogout}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
