import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
export default defineConfig({
  main: { build: { lib: { entry: { main: 'electron/main.ts', 'computer-mcp': 'electron/computer-mcp.ts' } }, rollupOptions: { output: { entryFileNames: '[name].js' } } }, plugins: [externalizeDepsPlugin()] },
  preload: { build: { lib: { entry: 'electron/preload.ts' }, rollupOptions: { output: { entryFileNames: 'index.js' } } }, plugins: [externalizeDepsPlugin()] },
  renderer: { root: '.', build: { rollupOptions: { input: resolve(__dirname, 'index.html') } }, plugins: [react()] }
})
