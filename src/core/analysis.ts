/**
 * Analises geometricas do caso montado: plano oclusal, curva de Spee, curva de
 * Wilson e o envelope de movimentos (diagrama de Posselt).
 *
 * Tudo opera no referencial do articulador, entao os numeros saem diretamente
 * comparaveis com os valores clinicos de referencia.
 */

import {
  type Vec3,
  deg,
  dot,
  fitCircle2D,
  fitPlane,
  normalize,
  sub,
} from './linalg'
import {
  type ArticulatorParams,
  type CaseGeometry,
  type BorderMovement,
  DEFAULT_LIMITS,
  type MovementLimits,
  traceIncisalPath,
} from './articulator'

// ---------------------------------------------------------------------------
// Plano oclusal
// ---------------------------------------------------------------------------

export interface OcclusalPlaneReport {
  point: Vec3
  normal: Vec3
  /** Inclinacao abaixo do horizontal de referencia, graus (+ = desce a frente). */
  inclinationDeg: number
  /** Inclinacao lateral (canting), graus. Positivo = lado direito mais baixo. */
  cantingDeg: number
  /** Desvio RMS dos pontos usados ao plano ajustado, mm. */
  rmsd: number
}

/** Ajusta o plano oclusal a um conjunto de pontos marcados (cuspides/bordas). */
export function analyzeOcclusalPlane(points: Vec3[]): OcclusalPlaneReport {
  if (points.length < 3) throw new Error('Marque ao menos 3 pontos no plano oclusal.')
  const { point, normal, rmsd } = fitPlane(Float64Array.from(points.flat()))
  // Orienta a normal para cima.
  const n: Vec3 = normal[2] < 0 ? [-normal[0], -normal[1], -normal[2]] : normal

  // Plano descendo anteriormente tem normal inclinada para frente (+Y).
  const inclinationDeg = deg(Math.atan2(n[1], n[2]))
  const cantingDeg = deg(Math.atan2(n[0], n[2]))
  return { point, normal: n, inclinationDeg, cantingDeg, rmsd }
}

// ---------------------------------------------------------------------------
// Curvas de compensacao
// ---------------------------------------------------------------------------

export interface CurveReport {
  radius: number
  /** Centro da circunferencia ajustada, no plano de projecao. */
  center: [number, number]
  rmsd: number
  /** Profundidade maxima da curva em relacao a corda, mm. */
  depth: number
  /** Numero de pontos usados. */
  points: number
  interpretation: string
}

/**
 * Curva de Spee: circunferencia ajustada as cuspides vestibulares projetadas no
 * plano sagital (Y = antero-posterior, Z = vertical).
 *
 * Referencia: raio ~ 4 polegadas (102 mm) na esfera de Monson; profundidade
 * clinica normal de 1 a 3 mm.
 */
export function analyzeCurveOfSpee(points: Vec3[]): CurveReport {
  const c = fitCurve(points, (p) => [p[1], p[2]])
  const r = c.radius
  c.interpretation =
    !Number.isFinite(r) || r > 400
      ? 'Praticamente plana — curva de Spee ausente ou muito rasa.'
      : c.depth > 3
        ? `Curva acentuada (${c.depth.toFixed(1)} mm de profundidade); acima de 3 mm ` +
          `costuma exigir nivelamento antes de reabilitar.`
        : c.depth < 0.5
          ? `Curva rasa (${c.depth.toFixed(1)} mm).`
          : `Profundidade de ${c.depth.toFixed(1)} mm, dentro da faixa usual de 1 a 3 mm ` +
            `(raio ${r.toFixed(0)} mm; esfera de Monson: ~102 mm).`
  return c
}

/**
 * Curva de Wilson: circunferencia ajustada as cuspides de um par de molares
 * homologos, projetada no plano frontal (X = latero-lateral, Z = vertical).
 */
export function analyzeCurveOfWilson(points: Vec3[]): CurveReport {
  const c = fitCurve(points, (p) => [p[0], p[2]])
  c.interpretation =
    !Number.isFinite(c.radius) || c.radius > 400
      ? 'Plano no sentido transversal — curva de Wilson ausente.'
      : c.center[1] > 0
        ? `Concavidade para cima (raio ${c.radius.toFixed(0)} mm), padrao esperado.`
        : `Concavidade INVERTIDA (raio ${c.radius.toFixed(0)} mm) — curva de Wilson ` +
          `revertida, associada a mordida em tesoura e a interferencias em ` +
          `nao-trabalho.`
  return c
}

function fitCurve(points: Vec3[], project: (p: Vec3) => [number, number]): CurveReport {
  if (points.length < 3) throw new Error('Marque ao menos 3 pontos para ajustar a curva.')
  const proj = points.map(project)
  const xs = proj.map((p) => p[0])
  const ys = proj.map((p) => p[1])
  const { cx, cy, radius, rmsd } = fitCircle2D(xs, ys)

  // Profundidade: maior afastamento dos pontos em relacao a corda que une os
  // dois extremos — e o que o clinico mede com a regua sobre o modelo.
  const i0 = xs.indexOf(Math.min(...xs))
  const i1 = xs.indexOf(Math.max(...xs))
  const ax = xs[i0], ay = ys[i0], bx = xs[i1], by = ys[i1]
  const chord = Math.hypot(bx - ax, by - ay) || 1
  let depth = 0
  for (let i = 0; i < xs.length; i++) {
    const d = Math.abs((bx - ax) * (ay - ys[i]) - (ax - xs[i]) * (by - ay)) / chord
    if (d > depth) depth = d
  }

  return {
    radius,
    center: [cx, cy],
    rmsd,
    depth,
    points: points.length,
    interpretation: '',
  }
}

// ---------------------------------------------------------------------------
// Envelope de movimentos (diagrama de Posselt)
// ---------------------------------------------------------------------------

export interface PosseltDiagram {
  /** Trajetos no plano sagital: pares [y, z] do ponto incisal. */
  sagittal: Record<'protrusive' | 'retrusive' | 'opening', Array<[number, number]>>
  /** Trajetos no plano horizontal (arco gotico): pares [x, y]. */
  horizontal: Record<'protrusive' | 'rightLateral' | 'leftLateral', Array<[number, number]>>
  /** Amplitude maxima de abertura no ponto incisal, mm. */
  maxOpening: number
  /** Percurso protrusivo total do ponto incisal, mm. */
  protrusiveRange: number
  /** Angulo do arco gotico (entre as duas lateralidades), graus. */
  gothicArchAngleDeg: number
  paths: Record<BorderMovement, Vec3[]>
}

/**
 * Monta o diagrama de Posselt a partir da cinematica do articulador ajustado.
 *
 * O angulo do arco gotico (traçado de Gysi) sai da divergencia entre os dois
 * trajetos de lateralidade vistos de cima — normal entre 110° e 120°.
 */
export function buildPosseltDiagram(
  params: ArticulatorParams,
  geom: CaseGeometry,
  limits: MovementLimits = DEFAULT_LIMITS,
): PosseltDiagram {
  const kinds: BorderMovement[] = [
    'protrusive', 'retrusive', 'rightLateral', 'leftLateral', 'opening',
  ]
  const paths = Object.fromEntries(
    kinds.map((k) => [k, traceIncisalPath(k, params, geom, limits)]),
  ) as Record<BorderMovement, Vec3[]>

  const rel = (p: Vec3): Vec3 => sub(p, geom.incisalPoint)

  const sag = (k: BorderMovement) =>
    paths[k].map((p) => { const r = rel(p); return [r[1], r[2]] as [number, number] })
  const hor = (k: BorderMovement) =>
    paths[k].map((p) => { const r = rel(p); return [r[0], r[1]] as [number, number] })

  const endDir = (k: BorderMovement): Vec3 => {
    const p = paths[k]
    const d = rel(p[p.length - 1])
    return normalize([d[0], d[1], 0])
  }
  const dr = endDir('rightLateral')
  const dl = endDir('leftLateral')
  const cosA = Math.max(-1, Math.min(1, dot(dr, dl)))

  const openEnd = rel(paths.opening[paths.opening.length - 1])
  const protEnd = rel(paths.protrusive[paths.protrusive.length - 1])

  return {
    sagittal: {
      protrusive: sag('protrusive'),
      retrusive: sag('retrusive'),
      opening: sag('opening'),
    },
    horizontal: {
      protrusive: hor('protrusive'),
      rightLateral: hor('rightLateral'),
      leftLateral: hor('leftLateral'),
    },
    maxOpening: Math.hypot(openEnd[1], openEnd[2]),
    protrusiveRange: Math.hypot(protEnd[1], protEnd[2]),
    gothicArchAngleDeg: deg(Math.acos(cosA)),
    paths,
  }
}

// ---------------------------------------------------------------------------
// Sobremordida / sobressaliencia
// ---------------------------------------------------------------------------

export interface OverjetOverbite {
  /** Sobressaliencia horizontal (overjet), mm. */
  overjet: number
  /** Sobremordida vertical (overbite), mm. */
  overbite: number
  interpretation: string
}

/**
 * Overjet e overbite a partir das bordas incisais superior e inferior ja
 * montadas no RA. Overjet e medido no eixo antero-posterior e overbite no
 * vertical, ambos no referencial do articulador.
 */
export function measureOverjetOverbite(
  maxillaryIncisal: Vec3,
  mandibularIncisal: Vec3,
): OverjetOverbite {
  const overjet = maxillaryIncisal[1] - mandibularIncisal[1]
  const overbite = maxillaryIncisal[2] - mandibularIncisal[2]

  const parts: string[] = []
  if (overjet < 0) parts.push('mordida cruzada anterior (overjet negativo)')
  else if (overjet > 4) parts.push('sobressaliencia aumentada')
  if (overbite < 0) parts.push('mordida aberta anterior')
  else if (overbite > 4) parts.push('sobremordida profunda')

  return {
    overjet,
    overbite,
    interpretation: parts.length
      ? parts.join('; ')
      : 'Sobressaliencia e sobremordida dentro da faixa usual (0 a 4 mm).',
  }
}
