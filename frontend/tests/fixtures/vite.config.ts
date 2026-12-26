import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Separate build root: this fixture is never an entry in the shipped application.
export default defineConfig({
  root: resolve(import.meta.dirname),
  plugins: [react(), tailwindcss()],
  publicDir: false,
  resolve: { alias: { "@": resolve(import.meta.dirname, "../../src") } },
  build: {
    outDir: resolve(
      import.meta.dirname,
      "../../node_modules/.cache/timeline-fixture",
    ),
    emptyOutDir: true,
  },
});
