import { resolve } from "node:path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// Build the React SplitText widget as a self-contained IIFE for Django staticfiles
export default defineConfig({
  plugins: [react()],
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    outDir: resolve(import.meta.dirname, "../static/frontend"),
    emptyOutDir: true,
    lib: {
      entry: resolve(import.meta.dirname, "./src/widget.tsx"),
      name: "SkillVerseSplitTextWidget",
      formats: ["iife"],
      fileName: () => "split-text-widget.js",
    },
  },
})
