import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The local proxy is the browser's trusted same-origin backend. Neon dev receives
// requests at :8787, so forward that origin consistently with its target host.
const apiProxy = {
  target: "http://localhost:8787",
  changeOrigin: true,
  headers: { Origin: "http://localhost:8787" },
};

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true, sourcemap: false },
  server: {
    host: "127.0.0.1",
    proxy: { "/api": apiProxy, "/v1": apiProxy },
  },
});
