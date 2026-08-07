/**
 * Converte o build de arquivo unico (`dist-single/index.html`) no fragmento que
 * a plataforma de Artifacts espera.
 *
 * O Artifact envolve o conteudo num esqueleto `<!doctype html><head>…</head>
 * <body>` proprio, entao o arquivo publicado nao pode trazer `<html>`, `<head>`
 * nem `<body>`. Este script extrai os blocos `<style>` e `<script>` do build e
 * remonta apenas o miolo, mais o `<title>` e um ajuste de altura para a pagina
 * ocupar a janela dentro do visualizador.
 *
 *   node scripts/make-artifact.mjs [saida.html]
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const SOURCE = resolve(process.cwd(), 'dist-single/index.html')
const OUT = resolve(process.cwd(), process.argv[2] ?? 'dist-single/artifact.html')

const html = readFileSync(SOURCE, 'utf8')

/** Coleta todas as ocorrencias de uma tag, com atributos e conteudo. */
function collect(tag) {
  const re = new RegExp(`<${tag}([^>]*)>([\\s\\S]*?)</${tag}>`, 'gi')
  const out = []
  let m
  while ((m = re.exec(html)) !== null) out.push({ attrs: m[1].trim(), body: m[2] })
  return out
}

const styles = collect('style')
const scripts = collect('script')

if (!scripts.length) {
  throw new Error(
    'Nenhum <script> embutido encontrado. Rode `npm run build:single` antes — sem o ' +
      'plugin de arquivo unico o build gera assets separados, que a pagina publicada ' +
      'nao consegue buscar.',
  )
}

// Nada pode apontar para fora: a CSP do Artifact bloqueia qualquer host externo.
const external = [...styles, ...scripts]
  .flatMap((b) => [...b.body.matchAll(/https?:\/\/[^\s"')]+/g)].map((m) => m[0]))
  .filter((url) => !url.startsWith('http://www.w3.org/')) // namespaces de SVG/XML
if (external.length) {
  console.warn(`aviso: ${external.length} URL(s) externa(s) no bundle, ex.: ${external[0]}`)
}
if (/<link[^>]+rel=["']?stylesheet/i.test(html)) {
  throw new Error('Sobrou um <link rel="stylesheet"> — o CSS nao foi embutido.')
}
if (/<script[^>]+\bsrc=/i.test(html)) {
  throw new Error('Sobrou um <script src> — o JS nao foi embutido.')
}

const fragment = `<title>Articulador Digital</title>

<style>
/* O visualizador do Artifact hospeda a pagina num contenedor proprio: fixar a
   altura em 100dvh garante que o app ocupe a janela toda, e o esquema de cores
   declarado evita que o navegador pinte controles nativos claros sobre a
   interface escura. */
:root { color-scheme: dark; }
html, body { height: 100%; margin: 0; background: #0d1017; }
#root { height: 100dvh; }
</style>

${styles.map((s) => `<style${s.attrs ? ' ' + s.attrs : ''}>${s.body}</style>`).join('\n')}

<div id="root"></div>

${scripts.map((s) => `<script${s.attrs ? ' ' + s.attrs : ''}>${s.body}</script>`).join('\n')}
`

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, fragment)

const kb = (n) => `${(n / 1024).toFixed(0)} KB`
console.log(`fragmento gerado: ${OUT}`)
console.log(`  ${styles.length} bloco(s) de estilo, ${scripts.length} de script`)
console.log(`  tamanho: ${kb(Buffer.byteLength(fragment))} (limite do Artifact: 16 MB)`)
