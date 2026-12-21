import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@c1": path.resolve(__dirname, "../component_1_sea_safety/frontend"),
      "@c2": path.resolve(__dirname, "../component_2_fish_abundance/frontend"),
      "@c3": path.resolve(__dirname, "../component_3_market_value/frontend"),
      "@c4": path.resolve(__dirname, "../component_4_fuel_consumption/frontend"),
      react: path.resolve(__dirname, "./node_modules/react"),
      "react-dom": path.resolve(__dirname, "./node_modules/react-dom"),
      "framer-motion": path.resolve(__dirname, "./node_modules/framer-motion"),
      "lucide-react": path.resolve(__dirname, "./node_modules/lucide-react"),
      leaflet: path.resolve(__dirname, "./node_modules/leaflet"),
      three: path.resolve(__dirname, "./node_modules/three"),
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, "..")],
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:5000",
        changeOrigin: true,
      },
    },
  },
});
