import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

/**
 * Dois alvos de build:
 *
 *   npm run build         saida normal, multiplos arquivos
 *   npm run build:single   um unico HTML autocontido (SINGLE_FILE=1)
 *
 * O alvo de arquivo unico existe para publicar o app onde nao ha servidor: o
 * HTML carrega direto do disco ou de uma pagina com CSP restritiva. O worker de
 * geometria ja e importado com `?worker&inline`, entao vai embutido; quando o
 * ambiente bloqueia `blob:`, o cliente cai para o motor na thread principal.
 */
const singleFile = process.env.SINGLE_FILE === '1'

export default defineConfig({
  plugins: [react(), ...(singleFile ? [viteSingleFile()] : [])],
  server: { host: true, port: 5173 },
  worker: { format: 'es' },
  test: { testTimeout: 120_000, hookTimeout: 120_000 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 3000,
    outDir: singleFile ? 'dist-single' : 'dist',
    assetsInlineLimit: singleFile ? 100_000_000 : 4096,
  },
})
