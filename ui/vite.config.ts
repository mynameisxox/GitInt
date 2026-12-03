import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// The build ships inside the Python package: end users never need Node.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../src/gitint/web/static",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1000,
  },
  server: {
    // `npm run dev` talks to a running GitInt: GITINT_PORT=7878 npm run dev
    proxy: { "/api": `http://127.0.0.1:${process.env.GITINT_PORT ?? 7878}` },
  },
})
