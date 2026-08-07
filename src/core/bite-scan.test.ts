/**
 * Registro pela varredura de mordida, validado contra uma oclusao CONHECIDA.
 *
 * A varredura de mordida sintetica e montada aqui a partir dos dois modelos do
 * caso A: uma faixa vestibular da maxila mais uma faixa vestibular da mandibula
 * numa posicao ocluida escolhida por nos, tudo levado para um referencial
 * proprio e arbitrario e com ruido de varredura. E o mesmo formato de uma
 * mordida vestibular real — uma unica malha que cobre parte das DUAS arcadas.
 *
 * O teste entao pergunta: partindo so dos tres STLs, o registro global recupera
 * a transformacao que usamos para montar a cena? Como a resposta certa e
 * conhecida, o erro e mensuravel em milimetros e em graus.
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSTL } from './stl'
import { GeomEngine } from './geom-engine'
import {
  type Mat4,
  type Vec3,
  IDENTITY4,
  applyMat4,
  composeRT,
  invertRigid,
  kabsch,
  mat4Multiply,
  matMul3,
  rotationAroundAxis,
} from './linalg'
import { judgeBiteFit } from './articulation'

const DIR = resolve(process.cwd(), 'samples')
const FILES = { upper: 'caseA-upper.stl', lower: 'caseA-lower.stl' }
const available = Object.values(FILES).every((f) => existsSync(resolve(DIR, f)))

function load(name: string): Float32Array {
  const b = readFileSync(resolve(DIR, name))
  return parseSTL(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
    .positions
}

/** Aplica uma transformacao a um array de posicoes intercaladas. */
function transformPositions(p: Float32Array, m: Mat4): Float32Array {
  const out = new Float32Array(p.length)
  for (let i = 0; i < p.length; i += 3) {
    const q = applyMat4(m, [p[i], p[i + 1], p[i + 2]])
    out[i] = q[0]; out[i + 1] = q[1]; out[i + 2] = q[2]
  }
  return out
}

/**
 * Faixa vestibular: triangulos da regiao das coroas cuja normal aponta para
 * fora do arco. E o que uma varredura de mordida efetivamente enxerga — a
 * bochecha impede de capturar as faces oclusal e lingual.
 */
function buccalBand(p: Float32Array, topFraction = 0.45): Float32Array {
  const nTris = p.length / 9
  // Spread com centenas de milhares de argumentos estoura a pilha de chamada.
  const cz = new Float64Array(nTris)
  let zMin = Infinity, zMax = -Infinity
  for (let t = 0; t < nTris; t++) {
    const z = (p[t * 9 + 2] + p[t * 9 + 5] + p[t * 9 + 8]) / 3
    cz[t] = z
    if (z < zMin) zMin = z
    if (z > zMax) zMax = z
  }
  const zCut = zMin + (zMax - zMin) * (1 - topFraction)

  // Centro do arco na faixa, para saber o que e "para fora".
  let sx = 0, sy = 0, n = 0
  for (let t = 0; t < nTris; t++) {
    if (cz[t] < zCut) continue
    sx += (p[t * 9] + p[t * 9 + 3] + p[t * 9 + 6]) / 3
    sy += (p[t * 9 + 1] + p[t * 9 + 4] + p[t * 9 + 7]) / 3
    n++
  }
  const cxArch = sx / n, cyArch = sy / n

  const keep: number[] = []
  for (let t = 0; t < nTris; t++) {
    if (cz[t] < zCut) continue
    const k = t * 9
    const ax = p[k], ay = p[k + 1], az = p[k + 2]
    const ux = p[k + 3] - ax, uy = p[k + 4] - ay, uz = p[k + 5] - az
    const vx = p[k + 6] - ax, vy = p[k + 7] - ay, vz = p[k + 8] - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len

    const cx = (p[k] + p[k + 3] + p[k + 6]) / 3 - cxArch
    const cy = (p[k + 1] + p[k + 4] + p[k + 7]) / 3 - cyArch
    const r = Math.hypot(cx, cy) || 1
    if ((nx * cx + ny * cy) / r > 0.45) keep.push(t)
  }

  const out = new Float32Array(keep.length * 9)
  keep.forEach((t, i) => out.set(p.subarray(t * 9, t * 9 + 9), i * 9))
  return out
}

/** Gerador determinista, para o teste nao oscilar entre execucoes. */
function makeRng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

function bbox(p: Float32Array) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k]
      if (p[i + k] > max[k]) max[k] = p[i + k]
    }
  }
  return { min, max, center: min.map((v, k) => (v + max[k]) / 2) as Vec3 }
}

describe.skipIf(!available)('registro pela varredura de mordida', () => {
  // --- monta a cena com oclusao conhecida ---------------------------------
  const upper = load(FILES.upper)
  const lower = load(FILES.lower)

  // Verdade de referencia: leva a mandibula do seu espaco ao espaco da maxila.
  // Os dois modelos saem "face oclusal para cima", entao ocluir exige inverter
  // a mandibula e leva-la para cima da maxila.
  const R = matMul3(rotationAroundAxis([1, 0, 0], Math.PI), rotationAroundAxis([0, 0, 1], 0.12))
  const bu = bbox(upper)
  const rotated = transformPositions(lower, composeRT(R, [0, 0, 0]))
  const br = bbox(rotated)
  const G: Mat4 = composeRT(R, [
    bu.center[0] - br.center[0],
    bu.center[1] - br.center[1],
    bu.max[2] - br.min[2] - 1.5, // encosta as coroas, com leve sobreposicao
  ])

  // Varredura de mordida: faixa vestibular das duas arcadas na posicao ocluida,
  // levada a um referencial proprio e com ruido de scanner.
  const F: Mat4 = composeRT(rotationAroundAxis([0.3, -0.8, 0.5], 2.39), [-64, 91, -23])
  const rng = makeRng(20211012)
  const biteScan = (() => {
    const a = buccalBand(upper)
    const b = buccalBand(transformPositions(lower, G))
    const merged = new Float32Array(a.length + b.length)
    merged.set(a, 0)
    merged.set(b, a.length)
    const moved = transformPositions(merged, F)
    // Ruido gaussiano aproximado (soma de uniformes), 15 micrometros de desvio.
    for (let i = 0; i < moved.length; i++) {
      moved[i] += ((rng() + rng() + rng() - 1.5) / 1.5) * 0.015
    }
    return moved
  })()

  const engine = new GeomEngine()
  engine.register('upper', upper)
  engine.register('lower', lower)
  engine.register('bite', biteScan)

  it('a varredura sintetica tem a composicao de uma mordida vestibular real', () => {
    const tris = biteScan.length / 9
    // Faixa vestibular das duas arcadas: dezenas de milhares de triangulos, e
    // uma fracao pequena do total das duas malhas somadas.
    expect(tris).toBeGreaterThan(20_000)
    expect(tris).toBeLessThan((upper.length + lower.length) / 9 / 2)
  })

  it('a busca automatica NAO da conta de sobreposicao parcial', async () => {
    // Comportamento medido, nao suposto — e o motivo de o caminho por pontos
    // homologos existir.
    //
    // A resposta certa e conhecida: F⁻¹ leva a mordida ao espaco da maxila, e
    // pontua 0,68 (a fracao maxilar da varredura). A busca automatica, partindo
    // da identidade, fica muito abaixo disso. O ICP tem bacia de atracao
    // pequena quando as malhas se cobrem so em parte: mesmo com a rotacao
    // certa, um erro de translacao de 10 mm ja o faz assentar num minimo local.
    const auto = await engine.globalRegister('bite', 'upper', IDENTITY4())
    const truth = engine.scoreFit('bite', 'upper', invertRigid(F), 0.6)

    expect(truth.inlierFraction).toBeGreaterThan(0.6) // a resposta certa existe
    expect(auto.inlierFraction).toBeLessThan(truth.inlierFraction * 0.6)

    // O que salva o usuario: a fracao de sobreposicao denuncia o encaixe ruim,
    // e o app se RECUSA a aplicar um alinhamento nesse nivel.
    expect(judgeBiteFit('Maxila', auto.inlierFraction, auto.rmsd).nivel).not.toBe('bom')
  })

  it('recupera a oclusao conhecida a partir de pontos homologos', async () => {
    // Simula a marcacao humana: tres pontos por arcada, com erro de ±0,5 mm.
    const jitter = makeRng(4242)
    const markPairs = (
      band: Float32Array,
      biteOffset: number,
      toArch: Mat4,
      count = 4,
    ): { scan: Vec3[]; arch: Vec3[] } => {
      const scan: Vec3[] = []
      const arch: Vec3[] = []
      const nPts = band.length / 3
      for (let k = 0; k < count; k++) {
        const i = Math.floor((nPts * (k + 0.5)) / count)
        const q: Vec3 = [
          biteScan[(biteOffset + i) * 3],
          biteScan[(biteOffset + i) * 3 + 1],
          biteScan[(biteOffset + i) * 3 + 2],
        ]
        const t = applyMat4(toArch, q)
        scan.push(q)
        arch.push([
          t[0] + (jitter() - 0.5) * 1.0,
          t[1] + (jitter() - 0.5) * 1.0,
          t[2] + (jitter() - 0.5) * 1.0,
        ])
      }
      return { scan, arch }
    }

    const upperBand = buccalBand(upper)
    const nUpperPts = upperBand.length / 3
    const pMax = markPairs(upperBand, 0, invertRigid(F))
    // A porcao mandibular comeca depois da maxilar dentro da varredura.
    const lowerBand = buccalBand(transformPositions(lower, G))
    const pMan = markPairs(lowerBand, nUpperPts, mat4Multiply(invertRigid(G), invertRigid(F)))

    const seedMax = kabsch(Float64Array.from(pMax.scan.flat()), Float64Array.from(pMax.arch.flat()))
    const seedMan = kabsch(Float64Array.from(pMan.scan.flat()), Float64Array.from(pMan.arch.flat()))

    const toMaxilla = await engine.refineRegistration('bite', 'upper', seedMax.matrix)
    const toMandible = await engine.refineRegistration('bite', 'lower', seedMan.matrix)

    // Uma mordida vestibular cobre so uma faixa de cada arcada, entao
    // sobreposicao total nunca acontece — mas precisa ser substancial.
    expect(toMaxilla.inlierFraction).toBeGreaterThan(0.5)
    expect(toMandible.inlierFraction).toBeGreaterThan(0.2)
    expect(judgeBiteFit('Maxila', toMaxilla.inlierFraction, toMaxilla.rmsd).aceitavel).toBe(true)

    // mandibula-local -> mordida-local -> maxila-local
    const recovered = mat4Multiply(toMaxilla.matrix, invertRigid(toMandible.matrix))

    // O que realmente importa clinicamente: onde os pontos da mandibula param.
    // Um erro angular pequeno com braco de alavanca longo ainda desloca cuspide.
    let maxPointError = 0
    for (let i = 0; i < lower.length; i += 3 * 997) {
      const p: Vec3 = [lower[i], lower[i + 1], lower[i + 2]]
      const a = applyMat4(recovered, p)
      const b = applyMat4(G, p)
      maxPointError = Math.max(maxPointError, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))
    }
    expect(maxPointError).toBeLessThan(2)
  })

  it('a fracao de sobreposicao separa encaixe bom de encaixe ruim', async () => {
    // A mandibula nao e a maxila: registrar uma na outra tem de pontuar
    // claramente pior do que a mordida verdadeira contra a sua propria arcada.
    const wrong = await engine.globalRegister('lower', 'upper', IDENTITY4())
    const truth = engine.scoreFit('bite', 'upper', invertRigid(F), 0.6)
    expect(wrong.inlierFraction).toBeLessThan(truth.inlierFraction)
  })
})
