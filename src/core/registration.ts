/**
 * Registro (alinhamento) entre malhas: e o passo que transforma dois STLs
 * soltos numa relacao maxilo-mandibular utilizavel.
 *
 * Tres caminhos, do mais preciso ao mais generico:
 *
 *  1. CORRESPONDENCIA EXATA — quando o scanner exporta a mesma malha em varias
 *     posicoes de mordida (caso tipico dos "extra bites" do CS 3600), os
 *     vertices sao os mesmos na mesma ordem. Da para recuperar a transformacao
 *     rigida exata, com residuo na casa do erro de float32.
 *  2. PONTOS HOMOLOGOS — o usuario marca 3+ pares de pontos; Kabsch resolve.
 *  3. ICP ponto-a-plano — refina qualquer alinhamento inicial ate a precisao
 *     da malha.
 */

import {
  type Mat4,
  type Vec3,
  applyMat4,
  IDENTITY4,
  kabsch,
  mat4Multiply,
  type RigidFit,
} from './linalg'

/**
 * Consulta de ponto mais proximo numa malha-alvo. Implementada com BVH no
 * worker; abstraida aqui para manter os algoritmos testaveis.
 */
export interface ClosestPointHit {
  point: Vec3
  normal: Vec3
  distance: number
}
export type ClosestPointFn = (p: Vec3, maxDistance: number) => ClosestPointHit | null

// ---------------------------------------------------------------------------
// 1. Correspondencia exata de vertices
// ---------------------------------------------------------------------------

export interface CorrespondenceResult {
  found: boolean
  fit: RigidFit | null
  /** Quantos vertices foram usados na verificacao. */
  sampled: number
  reason: string
}

/**
 * Testa se `a` e `b` sao a mesma malha em posicoes rigidas diferentes.
 *
 * Estrategia: se a contagem de vertices bate, faz Kabsch numa amostra
 * uniforme; se o residuo ficar abaixo de `tolerance`, confirma sobre uma
 * amostra maior. Malhas de scanner tem centenas de milhares de vertices, entao
 * a amostragem e o que mantem isso instantaneo.
 */
export function detectExactCorrespondence(
  a: Float32Array,
  b: Float32Array,
  tolerance = 0.05,
  sampleSize = 4000,
): CorrespondenceResult {
  if (a.length !== b.length) {
    return {
      found: false,
      fit: null,
      sampled: 0,
      reason: 'As malhas tem contagens de vertices diferentes.',
    }
  }
  const n = a.length / 3
  if (n < 3) {
    return { found: false, fit: null, sampled: 0, reason: 'Malha vazia.' }
  }

  const take = Math.min(sampleSize, n)
  const stride = Math.max(1, Math.floor(n / take))
  const sa = new Float64Array(take * 3)
  const sb = new Float64Array(take * 3)
  let m = 0
  for (let i = 0; i < n && m < take; i += stride, m++) {
    for (let k = 0; k < 3; k++) {
      sa[m * 3 + k] = a[i * 3 + k]
      sb[m * 3 + k] = b[i * 3 + k]
    }
  }

  const fit = kabsch(sa.subarray(0, m * 3), sb.subarray(0, m * 3))
  if (fit.rmsd > tolerance) {
    return {
      found: false,
      fit,
      sampled: m,
      reason:
        `Mesma contagem de vertices, mas o ajuste rigido deixou RMS de ` +
        `${fit.rmsd.toFixed(3)} mm — as malhas nao sao a mesma geometria.`,
    }
  }

  // Confirma sobre a malha inteira (barato: so aplica a matriz e mede).
  let sse = 0, maxE = 0
  for (let i = 0; i < n; i++) {
    const p = applyMat4(fit.matrix, [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]])
    const e2 =
      (p[0] - b[i * 3]) ** 2 + (p[1] - b[i * 3 + 1]) ** 2 + (p[2] - b[i * 3 + 2]) ** 2
    sse += e2
    if (e2 > maxE) maxE = e2
  }
  const rmsd = Math.sqrt(sse / n)
  const maxError = Math.sqrt(maxE)
  if (rmsd > tolerance) {
    return {
      found: false,
      fit,
      sampled: n,
      reason: `A amostra bateu, mas a malha completa deixou RMS de ${rmsd.toFixed(3)} mm.`,
    }
  }

  return {
    found: true,
    fit: { ...fit, rmsd, maxError },
    sampled: n,
    reason:
      `Mesma malha em posicoes diferentes: ${n.toLocaleString('pt-BR')} vertices ` +
      `correspondentes, RMS ${rmsd.toFixed(4)} mm, rotacao ${fit.angleDeg.toFixed(2)}°.`,
  }
}

// ---------------------------------------------------------------------------
// 2. Alinhamento por pontos homologos
// ---------------------------------------------------------------------------

export function alignByLandmarks(source: Vec3[], target: Vec3[]): RigidFit {
  if (source.length !== target.length) {
    throw new Error('E preciso o mesmo numero de pontos nas duas malhas.')
  }
  if (source.length < 3) {
    throw new Error('Marque ao menos 3 pontos homologos em cada malha.')
  }
  const flat = (v: Vec3[]) => Float64Array.from(v.flat())
  return kabsch(flat(source), flat(target))
}

// ---------------------------------------------------------------------------
// 3. ICP ponto-a-plano
// ---------------------------------------------------------------------------

export interface IcpOptions {
  maxIterations: number
  /** Descarta pares acima desta distancia, em mm. */
  maxCorrespondenceDistance: number
  /** Numero de pontos da malha-fonte amostrados por iteracao. */
  sampleSize: number
  /** Para quando a melhora de RMS entre iteracoes cai abaixo disto, em mm. */
  convergenceTolerance: number
  /**
   * Rejeicao de outliers: mantem apenas os pares cuja distancia esta abaixo
   * deste percentil (0..1). 0.8 e um bom valor para malhas com regioes que nao
   * se sobrepoem (ex.: modelos com bases de tamanhos diferentes).
   */
  trimRatio: number
}

export const DEFAULT_ICP: IcpOptions = {
  maxIterations: 40,
  maxCorrespondenceDistance: 3,
  sampleSize: 3000,
  convergenceTolerance: 1e-4,
  trimRatio: 0.8,
}

export interface IcpResult {
  /** Transformacao a aplicar POR CIMA da matriz inicial da fonte. */
  matrix: Mat4
  iterations: number
  rmsd: number
  /** Quantos pares sobreviveram ao corte na ultima iteracao. */
  pairs: number
  converged: boolean
}

/**
 * ICP ponto-a-plano com corte de outliers.
 *
 * `sourcePositions` esta no espaco local da fonte; `initial` e a matriz que a
 * leva ao espaco do alvo (onde `closest` opera). O resultado ja vem composto
 * com `initial`, pronto para substituir a matriz da malha.
 *
 * A minimizacao usa o erro ponto-a-plano — converge em bem menos iteracoes que
 * ponto-a-ponto em superficies suaves como as oclusais — mas resolvido via
 * Kabsch sobre as PROJECOES dos pontos no plano tangente do alvo. Isso mantem a
 * transformacao rigorosamente rigida (sem cisalhamento) e dispensa montar e
 * resolver o sistema linear 6x6 da linearizacao de pequenos angulos, que perde
 * validade quando o desalinhamento inicial e grande.
 */
export function icp(
  sourcePositions: Float32Array,
  closest: ClosestPointFn,
  initial: Mat4 = IDENTITY4(),
  options: Partial<IcpOptions> = {},
): IcpResult {
  const opt = { ...DEFAULT_ICP, ...options }
  const n = sourcePositions.length / 3
  const take = Math.min(opt.sampleSize, n)
  const stride = Math.max(1, Math.floor(n / take))

  // Amostra fixa da malha-fonte (no espaco local).
  const sample: Vec3[] = []
  for (let i = 0; i < n && sample.length < take; i += stride) {
    sample.push([sourcePositions[i * 3], sourcePositions[i * 3 + 1], sourcePositions[i * 3 + 2]])
  }

  let current = initial
  let rmsd = Infinity
  let pairs = 0
  let iterations = 0
  let converged = false

  const src = new Float64Array(sample.length * 3)
  const dst = new Float64Array(sample.length * 3)
  const dists = new Float64Array(sample.length)

  for (let iter = 0; iter < opt.maxIterations; iter++) {
    iterations = iter + 1

    // --- associacao ---
    interface Pair { s: Vec3; t: Vec3; nrm: Vec3; d: number }
    const found: Pair[] = []
    for (const p of sample) {
      const w = applyMat4(current, p)
      const hit = closest(w, opt.maxCorrespondenceDistance)
      if (hit) found.push({ s: p, t: hit.point, nrm: hit.normal, d: hit.distance })
    }
    if (found.length < 10) break

    // --- corte de outliers pelo percentil de distancia ---
    for (let i = 0; i < found.length; i++) dists[i] = found[i].d
    const sorted = Array.from(dists.subarray(0, found.length)).sort((x, y) => x - y)
    const cut = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * opt.trimRatio))]
    const kept = found.filter((f) => f.d <= cut)
    if (kept.length < 10) break
    pairs = kept.length

    // --- alvo ponto-a-plano ---
    // Em vez de mirar o ponto mais proximo, mira a PROJECAO do ponto atual da
    // fonte no plano tangente do alvo. Assim o deslizamento tangencial sobre a
    // superficie fica livre, que e a essencia do erro ponto-a-plano.
    let sse = 0
    for (let i = 0; i < kept.length; i++) {
      const { s, t, nrm } = kept[i]
      const w = applyMat4(current, s)
      const dz = (w[0] - t[0]) * nrm[0] + (w[1] - t[1]) * nrm[1] + (w[2] - t[2]) * nrm[2]
      src[i * 3] = w[0]; src[i * 3 + 1] = w[1]; src[i * 3 + 2] = w[2]
      dst[i * 3] = w[0] - dz * nrm[0]
      dst[i * 3 + 1] = w[1] - dz * nrm[1]
      dst[i * 3 + 2] = w[2] - dz * nrm[2]
      sse += dz * dz
    }
    const newRmsd = Math.sqrt(sse / kept.length)

    const step = kabsch(src.subarray(0, kept.length * 3), dst.subarray(0, kept.length * 3))
    current = mat4Multiply(step.matrix, current)

    const improvement = rmsd - newRmsd
    rmsd = newRmsd
    if (iter > 0 && Math.abs(improvement) < opt.convergenceTolerance) {
      converged = true
      break
    }
  }

  return { matrix: current, iterations, rmsd, pairs, converged }
}
