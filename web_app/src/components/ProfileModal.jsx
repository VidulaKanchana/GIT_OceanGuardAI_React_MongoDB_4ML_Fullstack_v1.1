import React, { useState } from "react";
import { motion } from "framer-motion";
import { LogOut, Ship, X } from "lucide-react";
import { BOAT_CARDS } from "../i18n/translations";
import { updateProfile } from "../services/api";

export default function ProfileModal({ user, lang, setLang, t, harbours, onClose, onUserUpdated, onLogout }) {
  const [boatType, setBoatType] = useState(user.boatType);
  const [homeHarbour, setHomeHarbour] = useState(user.homeHarbour);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const data = await updateProfile({ language: lang, boatType, homeHarbour });
      onUserUpdated(data.user);
      setSavedMsg(true);
      setTimeout(() => setSavedMsg(false), 1600);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <motion.div
        className="modal-sheet"
        initial={{ y: 260, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 260, opacity: 0 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
          <h3 style={{ fontSize: 18, fontWeight: 800 }}>{t.profile}</h3>
          <button onClick={onClose} style={{ border: "none", background: "#eef4f9", borderRadius: 99, width: 34, height: 34, cursor: "pointer" }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>{user.name}</div>
          <div style={{ fontSize: 13, color: "#52637a" }}>{user.phone}</div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label className="field-label">{t.language}</label>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn-secondary"
              style={{ flex: 1, justifyContent: "center", borderColor: lang === "si" ? "#1c7ed6" : "#d8e3ee", background: lang === "si" ? "#e7f3ff" : "#fff" }}
              onClick={() => setLang("si")}
            >
              සිංහල
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={{ flex: 1, justifyContent: "center", borderColor: lang === "en" ? "#1c7ed6" : "#d8e3ee", background: lang === "en" ? "#e7f3ff" : "#fff" }}
              onClick={() => setLang("en")}
            >
              English
            </button>
          </div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label className="field-label">{t.selectBoat}</label>
          <div className="boat-grid">
            {BOAT_CARDS.map((b) => (
              <button
                type="button"
                key={b.code}
                onClick={() => setBoatType(b.code)}
                className={`boat-card ${boatType === b.code ? "selected" : ""}`}
              >
                <Ship size={18} color={boatType === b.code ? "#1c7ed6" : "#52637a"} style={{ margin: "0 auto 2px" }} />
                <div style={{ fontSize: 14, fontWeight: 800 }}>{b.code}</div>
                <div style={{ fontSize: 11, color: "#52637a" }}>{lang === "si" ? b.si : b.en}</div>
              </button>
            ))}
          </div>
        </div>

        <div style={{ marginBottom: 16 }}>
          <label className="field-label">{t.homeHarbour}</label>
          <select className="input" value={homeHarbour} onChange={(e) => setHomeHarbour(e.target.value)}>
            {(harbours?.length ? harbours : [{ name: user.homeHarbour }]).map((h) => (
              <option key={h.name} value={h.name}>{h.name}</option>
            ))}
          </select>
        </div>

        <button className="btn-primary" onClick={handleSave} disabled={saving} style={{ marginBottom: 10 }}>
          {savedMsg ? t.saved : saving ? "..." : t.save}
        </button>

        <button
          className="btn-secondary"
          onClick={onLogout}
          style={{ width: "100%", justifyContent: "center", color: "#dc2626", borderColor: "#fecaca" }}
        >
          <LogOut size={16} />
          {t.logout}
        </button>
      </motion.div>
    </div>
  );
}
