import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    // En dev, les requêtes /api partent vers le Worker local (npm run dev:api).
    proxy: {
      // changeOrigin: false garde l'en-tête Host d'origine (localhost:5173).
      '/api': { target: 'http://localhost:8000', changeOrigin: false },
    },
  },
})
