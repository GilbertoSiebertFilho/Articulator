/**
 * Cinematica do articulador semiajustavel (tipo arcon).
 *
 * ===========================  SISTEMA DE COORDENADAS  =======================
 * Todo o app trabalha no "referencial do articulador" (RA), em milimetros:
 *
 *   origem  = ponto medio do eixo intercondilar (eixo de charneira)
 *   +X      = DIREITA do paciente
 *   +Y      = ANTERIOR
 *   +Z      = SUPERIOR
 *   plano Z = 0  ->  plano horizontal de referencia (eixo-orbitario / Frankfurt)
 *
 * A maxila fica FIXA e a mandibula se move — que e o que o clinico enxerga,
 * e o que torna o mapa de contatos direto de calcular.
 *
 * =============================  MODELO CINEMATICO  ==========================
 * A mandibula e um corpo rigido com 6 graus de liberdade. Cinco deles saem das
 * posicoes-alvo dos dois condilos (2 pontos definem posicao + rotacao em torno
 * da reta que os une); o sexto — a rotacao em torno do proprio eixo
 * intercondilar, ou seja a abertura — vem da guia incisal ou e definido
 * diretamente pelo usuario.
 *
 * Cada condilo recebe um deslocamento que e a superposicao de duas parcelas:
 *
 *   protrusiva   p * ( cos(ICS) y^  -  sen(ICS) z^ )
 *   lateral      depende do papel do condilo no movimento:
 *                - orbitante (nao-trabalho): avanca, desce e desvia MEDIALMENTE
 *                  pelo angulo de Bennett;
 *                - de trabalho (rotante): sofre o desvio lateral de Bennett —
 *                  imediato (ISS) + progressivo — podendo ter componentes
 *                  supero-inferior e antero-posterior.
 *
 * A superposicao linear das parcelas e exatamente o comportamento de um
 * articulador semiajustavel real, cujas guias sao superficies planas.
 */

import {
  type Mat4,
  type Vec3,
  applyMat4,
  applyR,
  composeRT,
  cross,
  deg,
  dot,
  invertRigid,
  mat4Multiply,
  matMul3,
  midpoint,
  norm,
  normalize,
  rad,
  rotationAngleDeg,
  rotationAxis,
  rotationAroundAxis,
  shortestArcRotation,
  sub,
} from './linalg'

// ---------------------------------------------------------------------------
// Parametros do articulador
// ---------------------------------------------------------------------------

export interface CondylarSideParams {
  /** Inclinacao da trajetoria condilar sagital (ICS / guia condilar), graus. */
  sagittalInclination: number
  /** Angulo de Bennett — desvio medial do condilo orbitante, graus. */
  bennettAngle: number
  /** Deslocamento lateral imediato (ISS / Immediate Side Shift), mm. */
  immediateSideShift: number
  /** Componente progressiva do desvio lateral do condilo de trabalho, graus. */
  progressiveSideShift: number
  /**
   * Angulo de Fischer: quanto a trajetoria latero-protrusiva do condilo
   * orbitante e mais inclinada que a puramente protrusiva, graus.
   */
  fischerAngle: number
  /**
   * Trajetoria do condilo de TRABALHO fora do plano horizontal:
   * positivo = laterossurtrusao (sobe), negativo = laterodetrusao (desce).
   */
  workingVerticalAngle: number
  /**
   * Trajetoria do condilo de TRABALHO no plano horizontal:
   * positivo = lateroprotrusao (avanca), negativo = lateroretrusao (recua).
   */
  workingSagittalAngle: number
}

export interface IncisalGuidanceParams {
  /** Se falso, a abertura passa a ser controlada manualmente. */
  enabled: boolean
  /** Guia incisal sagital — inclinacao do trajeto protrusivo, graus. */
  sagittalAngle: number
  /** Guia incisal lateral (asas da mesa incisal), graus. */
  lateralAngle: number
}

export interface ArticulatorParams {
  /** Distancia intercondilar, mm (pequeno 96 / medio 110 / grande 124). */
  intercondylarDistance: number
  right: CondylarSideParams
  left: CondylarSideParams
  incisal: IncisalGuidanceParams
}

/** Estado do movimento comandado pelo usuario. */
export interface MovementState {
  /** Protrusao: percurso condilar antero-inferior, mm (negativo = retrusao). */
  protrusion: number
  /**
   * Lateralidade, mm de percurso do condilo orbitante.
   * positivo = para a DIREITA do paciente (lado direito e o de trabalho).
   */
  laterotrusion: number
  /** Abertura: rotacao em torno do eixo de charneira, graus. */
  opening: number
}

export const DEFAULT_PARAMS: ArticulatorParams = {
  intercondylarDistance: 110,
  right: makeSide(),
  left: makeSide(),
  incisal: { enabled: true, sagittalAngle: 45, lateralAngle: 40 },
}

function makeSide(): CondylarSideParams {
  return {
    sagittalInclination: 30,
    // Formula de Hanau: L = H/8 + 12  ->  30/8 + 12 = 15.75
    bennettAngle: 15.75,
    immediateSideShift: 0,
    progressiveSideShift: 0,
    fischerAngle: 0,
    workingVerticalAngle: 0,
    workingSagittalAngle: 0,
  }
}

export const REST_MOVEMENT: MovementState = { protrusion: 0, laterotrusion: 0, opening: 0 }

/** Percurso (em mm) a partir do qual o ISS ja se completou. */
const ISS_TRAVEL = 0.5

// ---------------------------------------------------------------------------
// Geometria do caso: onde estao os condilos e o ponto incisal
// ---------------------------------------------------------------------------

export interface CaseGeometry {
  /**
   * Ponto incisal mandibular em posicao de repouso, no RA. E o ponto que a
   * guia incisal controla e cujo trajeto desenha o envelope de Posselt.
   */
  incisalPoint: Vec3
}

export function condyleRestPositions(p: ArticulatorParams): { right: Vec3; left: Vec3 } {
  const half = p.intercondylarDistance / 2
  return { right: [half, 0, 0], left: [-half, 0, 0] }
}

// ---------------------------------------------------------------------------
// Trajetorias condilares
// ---------------------------------------------------------------------------

type Side = 'right' | 'left'

/** Deslocamento de um condilo, no RA, para um dado estado de movimento. */
export function condyleDisplacement(
  side: Side,
  params: ArticulatorParams,
  move: MovementState,
): Vec3 {
  const sp = params[side]
  const p = move.protrusion
  const lat = move.laterotrusion
  const latAmount = Math.abs(lat)

  // Parcela protrusiva: avanca e desce pela inclinacao condilar sagital.
  const ics = rad(sp.sagittalInclination)
  const d: Vec3 = [0, p * Math.cos(ics), -p * Math.sin(ics)]

  if (latAmount < 1e-9) return d

  // Lado de trabalho = lado para o qual a mandibula se desloca.
  const workingSide: Side = lat > 0 ? 'right' : 'left'
  const isWorking = side === workingSide

  if (isWorking) {
    // ---- Condilo de TRABALHO (rotante): movimento de Bennett -------------
    // Desvio lateral = imediato (ISS, consumido nos primeiros ISS_TRAVEL mm)
    // + progressivo (proporcional ao percurso).
    const shift =
      sp.immediateSideShift * Math.min(1, latAmount / ISS_TRAVEL) +
      latAmount * Math.tan(rad(sp.progressiveSideShift))

    // Direcao: para fora, no sentido do lado de trabalho, inclinada pelos
    // angulos vertical e sagital do percurso de trabalho.
    const outward = side === 'right' ? 1 : -1
    const av = rad(sp.workingVerticalAngle)
    const as = rad(sp.workingSagittalAngle)
    d[0] += shift * outward * Math.cos(av) * Math.cos(as)
    d[1] += shift * Math.cos(av) * Math.sin(as)
    d[2] += shift * Math.sin(av)
  } else {
    // ---- Condilo ORBITANTE (nao-trabalho) --------------------------------
    // Avanca, desce (ICS + angulo de Fischer) e desvia medialmente pelo
    // angulo de Bennett.
    const incl = rad(sp.sagittalInclination + sp.fischerAngle)
    const bennett = rad(sp.bennettAngle)
    const medial = side === 'right' ? -1 : 1 // sentido do plano sagital medio
    const horiz = latAmount * Math.cos(incl)
    d[0] += horiz * Math.sin(bennett) * medial
    d[1] += horiz * Math.cos(bennett)
    d[2] += -latAmount * Math.sin(incl)
  }
  return d
}

export function condylePositions(
  params: ArticulatorParams,
  move: MovementState,
): { right: Vec3; left: Vec3 } {
  const rest = condyleRestPositions(params)
  const dr = condyleDisplacement('right', params, move)
  const dl = condyleDisplacement('left', params, move)
  return {
    right: [rest.right[0] + dr[0], rest.right[1] + dr[1], rest.right[2] + dr[2]],
    left: [rest.left[0] + dl[0], rest.left[1] + dl[1], rest.left[2] + dl[2]],
  }
}

// ---------------------------------------------------------------------------
// Montagem da transformacao rigida da mandibula
// ---------------------------------------------------------------------------

/**
 * Transformacao rigida da mandibula, dado o estado de movimento e um angulo de
 * abertura ja resolvido. Opera no RA e e aplicada por cima da matriz de
 * montagem da mandibula.
 */
function mandibleTransformWithOpening(
  params: ArticulatorParams,
  move: MovementState,
  openingDeg: number,
): Mat4 {
  const rest = condyleRestPositions(params)
  const now = condylePositions(params, move)

  // Rotacao que leva o eixo intercondilar de repouso ao eixo atual.
  const axis0 = normalize(sub(rest.left, rest.right)) // = (-1, 0, 0)
  const axis1 = normalize(sub(now.left, now.right))
  const rAlign = shortestArcRotation(axis0, axis1)

  // Rotacao de abertura em torno do eixo de charneira ATUAL. Com o eixo
  // apontando do condilo direito para o esquerdo, angulo positivo leva o ponto
  // incisal para baixo e para tras — ou seja, abre.
  const rOpen = rotationAroundAxis(axis1, rad(openingDeg))
  const r = matMul3(rOpen, rAlign)

  // Translacao pelo ponto medio dos condilos (distribui qualquer residuo de
  // variacao da distancia intercondilar entre os dois lados).
  const mid0 = midpoint(rest.right, rest.left)
  const mid1 = midpoint(now.right, now.left)
  const rMid0 = applyR(r, mid0)
  return composeRT(r, [mid1[0] - rMid0[0], mid1[1] - rMid0[1], mid1[2] - rMid0[2]])
}

/**
 * Altura da superficie de guia incisal, medida no referencial da maxila (que
 * esta fixa), num ponto (x, y).
 *
 * A superficie passa pelo ponto incisal de repouso e DESCE anteriormente pelo
 * angulo de guia sagital, e desce lateralmente pelo angulo das asas.
 *
 * O sentido importa e nao e obvio. Com trespasse vertical normal, a borda
 * incisal inferior repousa contra a face palatina do incisivo superior, ACIMA
 * da borda incisal superior. Ao protruir, ela desliza para frente ate a
 * posicao de topo a topo — ou seja, ate a altura da borda incisal superior, que
 * e mais BAIXA. Logo, o ponto incisal mandibular desce durante a protrusiva.
 *
 * E dai que sai o criterio classico: para haver desoclusao posterior, a guia
 * anterior precisa ser MAIS INCLINADA que a condilar. Se o ponto incisal desce
 * mais rapido que os condilos, a mandibula gira no sentido da abertura e os
 * posteriores se separam; se desce mais devagar, a mandibula gira no sentido do
 * fechamento e os posteriores tendem a interferir.
 */
function incisalGuideHeight(
  x: number,
  y: number,
  incisalRest: Vec3,
  g: IncisalGuidanceParams,
): number {
  return (
    incisalRest[2] -
    (y - incisalRest[1]) * Math.tan(rad(g.sagittalAngle)) -
    Math.abs(x - incisalRest[0]) * Math.tan(rad(g.lateralAngle))
  )
}

/**
 * Resolve o angulo de abertura que mantem o ponto incisal sobre a mesa de guia.
 *
 * Abrir baixa o ponto incisal e ao mesmo tempo o leva para tras, onde a mesa e
 * mais alta: as duas parcelas do residuo tem o mesmo sinal, entao ele e
 * estritamente decrescente e a bisseccao converge sempre.
 *
 * O laco interno evita remontar a transformacao completa a cada avaliacao: com
 * o movimento fixo, o alinhamento do eixo intercondilar e a translacao tambem
 * ficam fixos, e so a rotacao de abertura varia. Como o ponto medio dos
 * condilos em repouso e a propria origem do RA, basta rotacionar o ponto
 * incisal ja alinhado e somar a translacao.
 */
function solveOpeningFromIncisalGuidance(
  params: ArticulatorParams,
  move: MovementState,
  geom: CaseGeometry,
): number {
  const rest = condyleRestPositions(params)
  const now = condylePositions(params, move)
  const axis0 = normalize(sub(rest.left, rest.right))
  const axis1 = normalize(sub(now.left, now.right))
  const aligned = applyR(shortestArcRotation(axis0, axis1), geom.incisalPoint)
  const mid1 = midpoint(now.right, now.left)

  const residual = (theta: number): number => {
    const p = applyR(rotationAroundAxis(axis1, rad(theta)), aligned)
    const x = p[0] + mid1[0]
    const y = p[1] + mid1[1]
    const z = p[2] + mid1[2]
    return z - incisalGuideHeight(x, y, geom.incisalPoint, params.incisal)
  }

  let lo = -45, hi = 60
  let flo = residual(lo)
  const fhi = residual(hi)
  if (flo * fhi > 0) {
    // Nao deveria acontecer com guias validas; se acontecer, fica no extremo de
    // menor residuo em vez de devolver um angulo arbitrario.
    return Math.abs(flo) < Math.abs(fhi) ? lo : hi
  }
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    const fm = residual(mid)
    if (flo * fm <= 0) hi = mid
    else { lo = mid; flo = fm }
  }
  return (lo + hi) / 2
}

export interface Pose {
  /** Transformacao rigida da mandibula no RA. */
  matrix: Mat4
  /** Angulo de abertura efetivamente aplicado, graus. */
  openingDeg: number
  /** Posicoes-ALVO dos condilos, dadas pelas trajetorias condilares. */
  condyles: { right: Vec3; left: Vec3 }
  /** Ponto incisal na posicao atual. */
  incisalPoint: Vec3
  /** Deslocamento vertical do ponto incisal em relacao ao repouso, mm. */
  incisalSeparation: number
  /**
   * Quanto os alvos condilares alteraram a distancia intercondilar, mm.
   *
   * A mandibula e rigida, entao os dois condilos nao podem simultaneamente
   * atingir alvos que estejam a uma distancia diferente da original: o desvio e
   * repartido igualmente entre os lados. Isso e inerente ao articulador
   * semiajustavel — o desvio lateral de Bennett e um deslocamento corporeo — e
   * so fica relevante com ISS grande. Acima de ~0,5 mm vale conferir os ajustes.
   */
  intercondylarError: number
}

/** Resolve a pose completa da mandibula para um estado de movimento. */
export function solvePose(
  params: ArticulatorParams,
  move: MovementState,
  geom: CaseGeometry,
): Pose {
  const openingDeg = params.incisal.enabled
    ? solveOpeningFromIncisalGuidance(params, move, geom) + move.opening
    : move.opening

  const matrix = mandibleTransformWithOpening(params, move, openingDeg)
  const incisalPoint = applyMat4(matrix, geom.incisalPoint)
  const condyles = condylePositions(params, move)

  return {
    matrix,
    openingDeg,
    condyles,
    incisalPoint,
    incisalSeparation: incisalPoint[2] - geom.incisalPoint[2],
    intercondylarError:
      norm(sub(condyles.left, condyles.right)) - params.intercondylarDistance,
  }
}

// ---------------------------------------------------------------------------
// Movimentos-borda e envelope de Posselt
// ---------------------------------------------------------------------------

export type BorderMovement =
  | 'protrusive'
  | 'retrusive'
  | 'rightLateral'
  | 'leftLateral'
  | 'opening'

/** Amplitudes maximas usadas nos movimentos-borda. */
export interface MovementLimits {
  maxProtrusion: number
  maxRetrusion: number
  maxLaterotrusion: number
  maxOpening: number
}

export const DEFAULT_LIMITS: MovementLimits = {
  maxProtrusion: 10,
  maxRetrusion: 1,
  maxLaterotrusion: 10,
  maxOpening: 25,
}

export function movementAt(
  kind: BorderMovement,
  t: number,
  limits: MovementLimits,
): MovementState {
  switch (kind) {
    case 'protrusive': return { protrusion: t * limits.maxProtrusion, laterotrusion: 0, opening: 0 }
    case 'retrusive': return { protrusion: -t * limits.maxRetrusion, laterotrusion: 0, opening: 0 }
    case 'rightLateral': return { protrusion: 0, laterotrusion: t * limits.maxLaterotrusion, opening: 0 }
    case 'leftLateral': return { protrusion: 0, laterotrusion: -t * limits.maxLaterotrusion, opening: 0 }
    case 'opening': return { protrusion: 0, laterotrusion: 0, opening: t * limits.maxOpening }
  }
}

/**
 * Trajeto do ponto incisal ao longo de um movimento-borda. E a base do
 * diagrama de Posselt e das visualizacoes de trajetoria.
 */
export function traceIncisalPath(
  kind: BorderMovement,
  params: ArticulatorParams,
  geom: CaseGeometry,
  limits: MovementLimits = DEFAULT_LIMITS,
  steps = 48,
): Vec3[] {
  const path: Vec3[] = []
  // Na abertura pura a guia incisal nao atua: os dentes ja se separaram.
  const p =
    kind === 'opening'
      ? { ...params, incisal: { ...params.incisal, enabled: false } }
      : params
  for (let i = 0; i <= steps; i++) {
    path.push(solvePose(p, movementAt(kind, i / steps, limits), geom).incisalPoint)
  }
  return path
}

/** Trajeto tridimensional de um condilo ao longo de um movimento-borda. */
export function traceCondylePath(
  side: Side,
  kind: BorderMovement,
  params: ArticulatorParams,
  limits: MovementLimits = DEFAULT_LIMITS,
  steps = 48,
): Vec3[] {
  const path: Vec3[] = []
  for (let i = 0; i <= steps; i++) {
    path.push(condylePositions(params, movementAt(kind, i / steps, limits))[side])
  }
  return path
}

// ---------------------------------------------------------------------------
// Engenharia reversa: extrair os parametros do paciente dos registros de mordida
// ---------------------------------------------------------------------------

export interface DerivedCondylarParams {
  side: Side
  role: 'working' | 'orbiting' | 'protrusive'
  /** Deslocamento do centro do condilo, mm. */
  displacement: Vec3
  /** Modulo do deslocamento, mm. */
  travel: number
  /**
   * Inclinacao da trajetoria abaixo do plano horizontal de referencia, graus.
   * Equivale a ICS medida no paciente.
   */
  sagittalInclinationDeg: number
  /**
   * Desvio da projecao horizontal em relacao ao plano sagital medio, graus.
   * No condilo orbitante equivale ao angulo de Bennett do paciente.
   */
  bennettAngleDeg: number
  /** Componente latero-medial pura, mm (positivo = para fora). */
  lateralShift: number
  /**
   * Verdadeiro quando o condilo RECUA em vez de avancar.
   *
   * A inclinacao e o angulo de Bennett saem de `atan2` sobre magnitudes, que
   * apagam o sinal: um condilo que anda para tras produz exatamente os mesmos
   * angulos de um que anda para frente. Mas um condilo orbitante nao recua —
   * fisiologicamente ele desliza pela vertente da eminencia, para frente e para
   * baixo. Recuo e a assinatura de montagem ou registro errado, e precisa ser
   * visto como tal em vez de virar uma ICS de aparencia normal.
   */
  retruding: boolean
}

export interface BiteRecordAnalysis {
  /** Rotacao total entre o registro e a posicao de referencia, graus. */
  rotationDeg: number
  /** Eixo helicoidal instantaneo do movimento, no RA. */
  screwAxis: Vec3
  /** Translacao ao longo do eixo helicoidal, mm. */
  screwTranslation: number
  right: DerivedCondylarParams
  left: DerivedCondylarParams
  /** Deslocamento do ponto incisal, mm. */
  incisalDisplacement: Vec3
  /** Classificacao do movimento registrado. */
  classification: string
}

/**
 * Converte a transformacao de um registro de mordida do espaco LOCAL do modelo
 * mandibular para o referencial do articulador.
 *
 *   T_RA = M ∘ T_local ∘ M⁻¹
 *
 * `M` e a matriz de montagem VIGENTE da mandibula. Guardar o resultado desta
 * conta em vez de refaze-la a cada montagem congelaria o registro no
 * referencial cru do STL — e todos os angulos condilares derivados dele
 * deixariam de responder a montagem.
 */
export function biteRecordToArticulatorFrame(transformLocal: Mat4, mandibleMatrix: Mat4): Mat4 {
  return mat4Multiply(
    mat4Multiply(mandibleMatrix, transformLocal),
    invertRigid(mandibleMatrix),
  )
}

/**
 * Le a transformacao de um registro de mordida excursivo (ja no RA, relativa a
 * posicao de referencia) e devolve os parametros condilares que ela implica.
 *
 * Isto e o que permite ajustar o articulador com os valores DO PACIENTE em vez
 * dos valores medios de tabela: cada registro extra de mordida (lateralidade
 * direita, esquerda, protrusiva) da uma leitura direta da trajetoria condilar.
 */
export function analyzeBiteRecord(
  transform: Mat4,
  params: ArticulatorParams,
  geom: CaseGeometry,
): BiteRecordAnalysis {
  const rest = condyleRestPositions(params)
  const r: number[][] = [
    [transform[0], transform[4], transform[8]],
    [transform[1], transform[5], transform[9]],
    [transform[2], transform[6], transform[10]],
  ]
  const rotationDeg = rotationAngleDeg(r)
  const screwAxis = rotationAxis(r)
  const t: Vec3 = [transform[12], transform[13], transform[14]]
  const screwTranslation = dot(t, screwAxis)

  const describe = (side: Side): DerivedCondylarParams => {
    const from = rest[side]
    const to = applyMat4(transform, from)
    const d = sub(to, from)
    const horizontal = Math.hypot(d[0], d[1])
    const outward = side === 'right' ? 1 : -1
    return {
      side,
      role: 'protrusive',
      displacement: d,
      travel: norm(d),
      sagittalInclinationDeg: horizontal > 1e-6 ? deg(Math.atan2(-d[2], horizontal)) : 0,
      bennettAngleDeg: horizontal > 1e-6 ? deg(Math.atan2(Math.abs(d[0]), Math.abs(d[1]))) : 0,
      lateralShift: d[0] * outward,
      retruding: d[1] < -0.2,
    }
  }

  const right = describe('right')
  const left = describe('left')

  // Classificacao do movimento. Dois sinais independentes, porque nenhum dos
  // dois basta sozinho:
  //
  //  · SIMETRIA DOS PERCURSOS — numa protrusiva os dois condilos percorrem
  //    distancias parecidas; numa lateralidade o orbitante percorre muito mais
  //    que o de trabalho. Sozinho, este sinal confunde uma protrusiva com ICS
  //    assimetrica (percursos desiguais, movimento ainda protrusivo).
  //
  //  · DESVIO LATERAL MEDIO — numa lateralidade os dois condilos deslocam-se
  //    para o mesmo lado (o orbitante medialmente, o de trabalho lateralmente,
  //    ambos no sentido do lado de trabalho); numa protrusiva nao ha componente
  //    latero-lateral. Sozinho, este sinal perde a lateralidade por rotacao
  //    pura em torno do condilo de trabalho, em que o desvio medial do
  //    orbitante e de segunda ordem e quase se anula.
  //
  // So e protrusiva quando os DOIS sinais concordam.
  const maxTravel = Math.max(right.travel, left.travel)
  const travelRatio = maxTravel > 1e-9 ? Math.min(right.travel, left.travel) / maxTravel : 1
  const lateralBias = (right.displacement[0] + left.displacement[0]) / 2

  let classification: string
  if (maxTravel < 0.3) {
    classification = 'Sem deslocamento significativo (posicao de referencia)'
  } else if (travelRatio > 0.7 && Math.abs(lateralBias) < 0.2 * maxTravel) {
    right.role = left.role = 'protrusive'
    const forward = (right.displacement[1] + left.displacement[1]) / 2
    classification =
      forward >= 0
        ? 'Protrusiva (condilos avancam simetricamente)'
        : 'Retrusiva (condilos recuam simetricamente)'
  } else if (right.travel > left.travel) {
    // O condilo que percorre mais e o orbitante; o lado de trabalho e o oposto.
    right.role = 'orbiting'; left.role = 'working'
    classification = 'Lateralidade ESQUERDA (condilo direito orbitante)'
  } else {
    left.role = 'orbiting'; right.role = 'working'
    classification = 'Lateralidade DIREITA (condilo esquerdo orbitante)'
  }

  return {
    rotationDeg,
    screwAxis,
    screwTranslation,
    right,
    left,
    incisalDisplacement: sub(applyMat4(transform, geom.incisalPoint), geom.incisalPoint),
    classification,
  }
}

/**
 * Faixas anatomicamente possiveis. Servem de filtro de sanidade: uma leitura
 * fora daqui nao e um paciente incomum, e sinal de montagem errada.
 */
const PLAUSIBLE = {
  sagittalInclination: [0, 70] as const,
  bennettAngle: [0, 30] as const,
  immediateSideShift: [0, 3] as const,
}

const inRange = (v: number, [lo, hi]: readonly [number, number]) => v >= lo && v <= hi

export interface SuggestionResult {
  params: ArticulatorParams
  /** Leituras aceitas e aplicadas. */
  notes: string[]
  /** Leituras recusadas por caírem fora do fisiologicamente possivel. */
  rejected: string[]
  /**
   * Verdadeiro quando o padrao das recusas aponta erro de montagem, e nao um
   * paciente atipico.
   */
  suspectMounting: boolean
}

/**
 * Sugere os parametros do articulador a partir de um conjunto de registros.
 *
 * Usa a leitura do condilo ORBITANTE de cada lateralidade (que e onde ICS e
 * Bennett sao efetivamente mensuraveis) e a media dos dois lados na protrusiva.
 *
 * Toda leitura passa por um filtro de plausibilidade antes de ser aplicada.
 * Isso importa porque os parametros derivados dependem inteiramente de ONDE
 * estao os condilos, o que vem da montagem: com o modelo mal montado, os
 * numeros saem sem sentido — Bennett de 50°, desvio lateral de 6 mm — e
 * escreve-los calados na caixa condilar seria pior do que nao derivar nada.
 */
export function suggestParamsFromRecords(
  analyses: BiteRecordAnalysis[],
  base: ArticulatorParams,
): SuggestionResult {
  const params: ArticulatorParams = {
    ...base,
    right: { ...base.right },
    left: { ...base.left },
    incisal: { ...base.incisal },
  }
  const notes: string[] = []
  const rejected: string[] = []
  const sideName = (s: Side) => (s === 'right' ? 'direito' : 'esquerdo')

  /** Aplica um valor apenas se ele for anatomicamente possivel. */
  const apply = (
    side: Side,
    key: keyof typeof PLAUSIBLE,
    value: number,
    label: string,
    context: string,
  ): boolean => {
    const range = PLAUSIBLE[key]
    if (!inRange(value, range)) {
      rejected.push(
        `Condilo ${sideName(side)}: ${label} de ${value.toFixed(1)} esta fora da faixa ` +
          `possivel (${range[0]} a ${range[1]}) — ${context}. Valor NAO aplicado.`,
      )
      return false
    }
    ;(params[side] as unknown as Record<string, number>)[key] = round1(value)
    return true
  }

  const protrusive = analyses.filter((a) => a.right.role === 'protrusive' && a.right.travel > 0.3)
  if (protrusive.length) {
    const avg = (sel: (a: BiteRecordAnalysis) => number) =>
      protrusive.reduce((s, a) => s + sel(a), 0) / protrusive.length
    const ics =
      (avg((a) => a.right.sagittalInclinationDeg) + avg((a) => a.left.sagittalInclinationDeg)) / 2
    const okR = apply('right', 'sagittalInclination', ics, 'ICS', 'registro protrusivo')
    const okL = apply('left', 'sagittalInclination', ics, 'ICS', 'registro protrusivo')
    if (okR && okL) {
      notes.push(`ICS ${ics.toFixed(1)}° obtida do registro protrusivo (media dos dois lados).`)
    }
  }

  for (const a of analyses) {
    for (const side of ['right', 'left'] as const) {
      const d = a[side]
      if (d.role === 'orbiting' && d.travel >= 0.5) {
        // Condilo orbitante que RECUA nao existe: ele desliza pela vertente da
        // eminencia, para frente e para baixo. Os angulos calculados a partir
        // de um percurso retrusivo tem aparencia normal mas nao significam
        // nada, entao sao recusados na origem.
        if (d.retruding) {
          rejected.push(
            `Condilo ${sideName(side)}: o condilo dito orbitante RECUA ` +
              `${(-d.displacement[1]).toFixed(2)} mm em vez de avancar. Isso nao acontece em ` +
              `boca — indica montagem ou registro errado. Nenhum valor foi aplicado deste lado.`,
          )
          continue
        }
        const ctx = `percurso de ${d.travel.toFixed(2)} mm no condilo orbitante`
        if (apply(side, 'sagittalInclination', d.sagittalInclinationDeg, 'ICS', ctx)) {
          notes.push(
            `Condilo ${sideName(side)}: ICS ${d.sagittalInclinationDeg.toFixed(1)}° ` +
              `(percurso ${d.travel.toFixed(2)} mm).`,
          )
        }
        if (apply(side, 'bennettAngle', d.bennettAngleDeg, 'angulo de Bennett', ctx)) {
          notes.push(
            `Condilo ${sideName(side)}: Bennett ${d.bennettAngleDeg.toFixed(1)}°.`,
          )
        }
      }
      if (d.role === 'working' && d.travel >= 0.1) {
        const ctx = 'desvio lateral do condilo de trabalho'
        if (apply(side, 'immediateSideShift', Math.max(0, d.lateralShift), 'ISS', ctx)) {
          notes.push(
            `Condilo ${sideName(side)} em trabalho: desvio lateral de Bennett ` +
              `${d.lateralShift.toFixed(2)} mm.`,
          )
        }
      }
    }
  }

  if (!notes.length && !rejected.length) {
    notes.push('Nenhum registro com deslocamento suficiente para derivar parametros.')
  }

  // Uma recusa isolada pode ser um paciente atipico; varias, ou mais recusas do
  // que aceitacoes, indicam que os condilos nao estao onde a montagem diz.
  const suspectMounting = rejected.length >= 2 || (rejected.length > 0 && rejected.length >= notes.length)

  return { params, notes, rejected, suspectMounting }
}

const round1 = (v: number) => Math.round(v * 10) / 10

/** Formula de Hanau: angulo de Bennett a partir da inclinacao condilar. */
export const hanauBennett = (sagittalInclination: number) => sagittalInclination / 8 + 12

// ---------------------------------------------------------------------------
// Utilitarios geometricos expostos a UI
// ---------------------------------------------------------------------------

/** Base ortonormal de um plano, com `normal` como terceiro eixo. */
export function planeBasis(normal: Vec3): { u: Vec3; v: Vec3; n: Vec3 } {
  const n = normalize(normal)
  const seed: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  const u = normalize(cross(seed, n))
  return { u, v: cross(n, u), n }
}
