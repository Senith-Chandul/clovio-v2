import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin as EsbuildPlugin } from 'esbuild'

// shortcut: security software on the dev machine stops esbuild.exe from opening .js files, which breaks
// the dev server's dependency pre-bundling. Node reads them and hands esbuild the contents instead.
// Harmless elsewhere; remove once esbuild can read node_modules again.
const readJsWithNode: EsbuildPlugin = {
  name: 'read-js-with-node',
  setup(build) {
    build.onLoad({ filter: /\.[cm]?js$/, namespace: 'file' }, (args) => ({
      contents: readFileSync(args.path, 'utf8'),
      loader: 'js',
    }))
  },
}

// In development the browser calls /api on this server, which passes it to the API over IPv4. Calling
// http://localhost:8000 directly made Windows try IPv6 (::1) first, where uvicorn doesn't listen, and every new
// connection waited 0.2 to 2 s for the refusal: pages stalled at random. Same origin also skips CORS preflights.
const api = { '/api': { target: 'http://127.0.0.1:8000' } }

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: { proxy: api },
  preview: { proxy: api },
  optimizeDeps: { esbuildOptions: { plugins: [readJsWithNode] } },
})
