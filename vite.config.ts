import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
export default defineConfig({
  plugins: [
    react(),
    {
      name: "version-sw",
      closeBundle() {
        const path = "dist/sw.js";
        writeFileSync(
          path,
          readFileSync(path, "utf8")
            .replace("__BUILD_ID__", Date.now().toString())
            .replace(
              "__ASSETS__",
              JSON.stringify(
                readdirSync("dist/assets").map((n) => "/assets/" + n),
              ),
            ),
        );
      },
    },
  ],
  server: { proxy: { "/api": "http://127.0.0.1:8787" } },
  build: { chunkSizeWarningLimit: 900 },
});
