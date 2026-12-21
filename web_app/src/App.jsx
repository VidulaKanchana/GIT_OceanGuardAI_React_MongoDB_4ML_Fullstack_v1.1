import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Compass, Fish, Fuel, LogOut, Menu, Settings, Ship, Store, User, X } from "lucide-react";
import SeaSafetyScreen from "@c1/SeaSafetyScreen";
import FishingMapScreen from "@c2/FishingMapScreen";
import MarketValueScreen from "@c3/MarketValueScreen";
import FuelCalcScreen from "@c4/FuelCalcScreen";
import AuthScreen from "./components/AuthScreen";
import OceanGuardLogo from "./components/OceanGuardLogo";
import ProfileModal from "./components/ProfileModal";
import { translations } from "./i18n/translations";
import {
  fetchC1Meta,
  fetchFishingZones,
  fetchMe,
  fetchPfzField,
  fetchSafetyHistory,
  fetchSeaField,
  fetchTodayPrices,
  getCachedC1,
  predictFuel,
  saveFuelLog,
  fetchFuelLogs,
  deleteFuelLog,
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
  // Quick menu under the profile icon: language + boat type (instant), settings, logout
  const [showQuick, setShowQuick] = useState(false);
  // Mobile slide-in drawer for each page's sidebar (safety / fishing / market)
  const [drawerOpen, setDrawerOpen] = useState(false);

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

  const hasSidebar = ["c1", "c2", "c3", "c4"].includes(activeTab);
  const closeDrawer = () => setDrawerOpen(false);

  // Close the drawer on page change and with the Escape key
  useEffect(() => {
    setDrawerOpen(false);
    setShowQuick(false);
  }, [path]);
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (e) => e.key === "Escape" && setDrawerOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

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
        <div className="topbar-brand">
          {hasSidebar && (
            <button
              type="button"
              className="topbar-menu-btn"
              aria-label={lang === "si" ? "මෙනුව" : "Menu"}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((o) => !o)}
            >
              {drawerOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          )}
          <span className="topbar-logo">
            <OceanGuardLogo size={38} />
          </span>
          <div>
            <div className="topbar-title">{t.appName}</div>
            <div className="topbar-sub">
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
        <div className="topbar-actions">
          {/* Global Boat Type Dropdown (Top-Right across all pages) */}
          <select
            className="topbar-boat-select"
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
            className="topbar-profile-btn"
            aria-label={t.profile}
            aria-expanded={showQuick}
            onClick={() => setShowQuick((v) => !v)}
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

      {/* Profile quick menu */}
      {showQuick && (
        <>
          <div className="quick-menu-backdrop" onClick={() => setShowQuick(false)} aria-hidden="true" />
          <motion.div
            className="quick-menu"
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.16 }}
            role="menu"
          >
            <div className="quick-menu-user">
              <div style={{ fontWeight: 800, fontSize: 14 }}>{user.name}</div>
              <div style={{ fontSize: 11.5, color: "#52637a" }}>{user.homeHarbour.replace(" Fisheries Harbour", "")}</div>
            </div>

            <div className="quick-menu-label">{t.language}</div>
            <div className="quick-menu-seg">
              <button type="button" className={lang === "si" ? "active" : ""} onClick={() => updateLang("si")}>
                සිංහල
              </button>
              <button type="button" className={lang === "en" ? "active" : ""} onClick={() => updateLang("en")}>
                English
              </button>
            </div>

            <div className="quick-menu-label">
              <Ship size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
              {t.selectBoat}
            </div>
            <div className="quick-menu-seg quick-menu-boats">
              {["IMUL", "DAY-B", "OFRP", "MTRB"].map((code) => (
                <button
                  key={code}
                  type="button"
                  className={user.boatType === code ? "active" : ""}
                  onClick={() => setUser((prev) => ({ ...prev, boatType: code }))}
                >
                  {code}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="quick-menu-item"
              onClick={() => {
                setShowQuick(false);
                setShowProfile(true);
              }}
            >
              <Settings size={16} /> {t.profile}
            </button>
            <button type="button" className="quick-menu-item danger" onClick={handleLogout}>
              <LogOut size={16} /> {t.logout}
            </button>
          </motion.div>
        </>
      )}

      {/* Mobile drawer backdrop */}
      {hasSidebar && drawerOpen && <div className="drawer-backdrop" onClick={closeDrawer} aria-hidden="true" />}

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
              fetchSeaField={fetchSeaField}
              getCachedC1={getCachedC1}
              sidebarOpen={drawerOpen}
              onSidebarClose={closeDrawer}
            />
          )}
          {activeTab === "c2" && (
            <FishingMapScreen
              key="c2"
              user={user}
              lang={lang}
              t={t}
              fetchFishingZones={fetchFishingZones}
              fetchPfzField={fetchPfzField}
              sidebarOpen={drawerOpen}
              onSidebarClose={closeDrawer}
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
              sidebarOpen={drawerOpen}
              onSidebarClose={closeDrawer}
            />
          )}
          {activeTab === "c4" && (
            <FuelCalcScreen
              key="c4"
              user={user}
              lang={lang}
              t={t}
              predictFuel={predictFuel}
              fetchFishingZones={fetchFishingZones}
              fuelLogApi={{ save: saveFuelLog, list: fetchFuelLogs, remove: deleteFuelLog }}
              sidebarOpen={drawerOpen}
              onSidebarClose={closeDrawer}
            />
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
