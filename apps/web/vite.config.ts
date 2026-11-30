import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  // the battle engine bundled for the browser by scripts/bundle-showdown.mjs (npm predev/prebuild)
  resolve: {
    alias: {
      "pokemon-showdown": fileURLToPath(new URL("./src/vendor/showdown.js", import.meta.url)),
    },
  },
  // relative asset URLs so the build also works when hosted under a sub-path
  base: "./",
  worker: { format: "es" },
  server: { fs: { allow: ["../.."] } },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
