import path from "path"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "chime-offline-worker",
      apply: "build",
      generateBundle(_options, bundle) {
        const assets = Object.keys(bundle).filter((name) => /\.(js|css)$/.test(name)).sort()
        const worker = readFileSync(new URL("./offline-worker.js", import.meta.url), "utf8")
        const release = createHash("sha256").update(JSON.stringify(assets)).update(worker).digest("hex").slice(0, 16)
        this.emitFile({
          type: "asset",
          fileName: "chime-worker.js",
          source: `const release = ${JSON.stringify(release)};\nconst assets = ${JSON.stringify(assets)};\n${worker}`,
        })
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
