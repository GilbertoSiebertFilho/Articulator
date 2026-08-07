/**
 * Montagem dos modelos no articulador — o equivalente digital de gessar o
 * modelo superior com arco facial e o inferior com o registro de mordida.
 *
 * A maxila e posicionada em relacao ao eixo intercondilar; a mandibula herda
 * essa posicao atraves do registro de mordida. Assim, um unico dado clinico
 * (arco facial OU valores medios) mais os registros de mordida determinam toda
 * a montagem.
 */

import {
  type Mat4,
  type Vec3,
  add,
  applyMat4,
  cross,
  dot,
  kabsch,
  mat4Multiply,
  normalize,
  rad,
  scale,
  sub,
  type RigidFit,
} from './linalg'

/** Pontos de referencia marcados pelo usuario no modelo SUPERIOR. */
export interface MaxillaryLandmarks {
  /** Ponto incisal — meio das bordas incisais dos incisivos centrais. */
  incisal: Vec3
  /** Referencia posterior direita (ex.: cuspide mesiovestibular do 16). */
  molarRight: Vec3
  /** Referencia posterior esquerda (ex.: cuspide mesiovestibular do 26). */
  molarLeft: Vec3
}

export interface MountingParams {
  /**
   * Triangulo de Bonwill: distancia do centro de cada condilo ao ponto
   * incisal, mm. Media classica 110 mm (4 polegadas).
   */
  bonwillDistance: number
  /**
   * Inclinacao, abaixo do plano horizontal de referencia, do plano que contem
   * o eixo intercondilar e o ponto incisal, graus. ~24° em valores medios
   * (ponto incisal ~100 mm anterior e ~45 mm inferior ao eixo).
   */
  bonwillAngle: number
  /**
   * Inclinacao do plano oclusal abaixo do horizontal de referencia, graus.
   * Positivo = o plano DESCE anteriormente, que e o normal.
   */
  occlusalPlaneAngle: number
  /**
   * Deslocamento lateral do ponto incisal em relacao ao plano sagital medio,
   * mm. Diferente de zero em assimetrias registradas pelo arco facial.
   */
  midlineOffset: number
}

export const DEFAULT_MOUNTING: MountingParams = {
  bonwillDistance: 110,
  bonwillAngle: 24,
  occlusalPlaneAngle: 10,
  midlineOffset: 0,
}

/**
 * Angulo de Balkwill implicito: entre o plano de Bonwill (eixo intercondilar +
 * ponto incisal) e o plano oclusal. Media de referencia: 26°.
 */
export const balkwillAngle = (p: MountingParams) => p.bonwillAngle - p.occlusalPlaneAngle

export interface MountingResult {
  /** Matriz que leva o modelo superior do espaco do STL para o RA. */
  matrix: Mat4
  fit: RigidFit
  /** Posicao final do ponto incisal no RA. */
  incisalPoint: Vec3
  /** Normal do plano oclusal no RA (deve apontar para cima). */
  occlusalNormal: Vec3
  warnings: string[]
}

/**
 * Monta o modelo superior no articulador.
 *
 * Constroi as posicoes-ALVO dos tres pontos de referencia no RA e resolve a
 * transformacao rigida por Kabsch. As distancias medidas no modelo do paciente
 * sao preservadas — so a orientacao e a posicao mudam —, entao a anatomia do
 * caso nunca e distorcida para caber em valores de tabela.
 */
export function mountMaxilla(
  landmarks: MaxillaryLandmarks,
  intercondylarDistance: number,
  params: MountingParams = DEFAULT_MOUNTING,
  /** Um ponto qualquer no corpo da maxila, usado so para orientar a normal. */
  maxillaryBodyHint?: Vec3,
): MountingResult {
  const warnings: string[] = []
  const { incisal: I, molarRight: MR, molarLeft: ML } = landmarks

  // ---- referencial local do modelo, definido pelo plano oclusal ------------
  let n = normalize(cross(sub(MR, I), sub(ML, I)))
  if (dot(n, n) < 0.5) {
    throw new Error(
      'Os tres pontos de referencia sao colineares — nao definem um plano oclusal.',
    )
  }
  // A normal deve apontar para o corpo da maxila (para cima, no modelo).
  if (maxillaryBodyHint && dot(n, sub(maxillaryBodyHint, I)) < 0) n = scale(n, -1)

  // Direcao posterior no plano oclusal: do ponto incisal ao meio dos molares.
  const molarMid = scale(add(MR, ML), 0.5)
  let post = sub(molarMid, I)
  post = normalize(sub(post, scale(n, dot(post, n)))) // projeta no plano
  const lateral = normalize(cross(post, n)) // aponta para um dos lados

  // Componentes medidas no paciente (preservadas na montagem).
  const comp = (p: Vec3) => {
    const d = sub(p, I)
    return { post: dot(d, post), lat: dot(d, lateral), up: dot(d, n) }
  }
  const cR = comp(MR)
  const cL = comp(ML)

  // `lateral` pode ter saido apontando para a esquerda do paciente; o molar
  // DIREITO define o sentido correto.
  const lateralSign = cR.lat >= cL.lat ? 1 : -1

  // ---- referencial alvo no articulador ------------------------------------
  const theta = rad(params.occlusalPlaneAngle)
  // Plano oclusal descendo anteriormente: z = -y * tan(theta).
  const nT: Vec3 = [0, Math.sin(theta), Math.cos(theta)]
  const postT: Vec3 = [0, -Math.cos(theta), Math.sin(theta)]
  const lateralT: Vec3 = [lateralSign, 0, 0]

  // Ponto incisal alvo, pelo triangulo de Bonwill.
  const half = intercondylarDistance / 2
  const radial2 = params.bonwillDistance ** 2 - half ** 2
  if (radial2 <= 0) {
    throw new Error(
      `Distancia de Bonwill (${params.bonwillDistance} mm) menor que a metade da ` +
        `distancia intercondilar (${half} mm): o triangulo nao fecha.`,
    )
  }
  const radial = Math.sqrt(radial2)
  const gamma = rad(params.bonwillAngle)
  const IT: Vec3 = [
    params.midlineOffset,
    radial * Math.cos(gamma),
    -radial * Math.sin(gamma),
  ]

  const target = (c: { post: number; lat: number; up: number }): Vec3 =>
    add(
      IT,
      add(
        add(scale(postT, c.post), scale(lateralT, c.lat * lateralSign)),
        scale(nT, c.up),
      ),
    )

  const fit = kabsch(
    Float64Array.from([...I, ...MR, ...ML]),
    Float64Array.from([...IT, ...target(cR), ...target(cL)]),
  )

  if (fit.rmsd > 0.01) {
    warnings.push(
      `Residuo de ${fit.rmsd.toFixed(3)} mm na montagem — esperado ~0. ` +
        `Verifique se os pontos de referencia nao estao quase colineares.`,
    )
  }
  const arcSpan = Math.hypot(cR.lat - cL.lat, cR.post - cL.post)
  if (arcSpan < 20) {
    warnings.push(
      `As referencias posteriores estao a apenas ${arcSpan.toFixed(1)} mm uma da ` +
        `outra: a orientacao do plano oclusal fica sensivel a erro de marcacao. ` +
        `Prefira cuspides de molares opostos.`,
    )
  }

  return {
    matrix: fit.matrix,
    fit,
    incisalPoint: applyMat4(fit.matrix, I),
    occlusalNormal: normalize([
      fit.rotation[0][0] * n[0] + fit.rotation[0][1] * n[1] + fit.rotation[0][2] * n[2],
      fit.rotation[1][0] * n[0] + fit.rotation[1][1] * n[1] + fit.rotation[1][2] * n[2],
      fit.rotation[2][0] * n[0] + fit.rotation[2][1] * n[1] + fit.rotation[2][2] * n[2],
    ]),
    warnings,
  }
}

/**
 * Monta a mandibula a partir da montagem da maxila e do registro de mordida.
 *
 * `biteToMaxilla` leva a mandibula do seu espaco de STL para o espaco de STL da
 * maxila (e o que sai do registro por ICP, pontos homologos ou correspondencia
 * exata). Compondo com a montagem da maxila, a mandibula chega ao RA ja na
 * relacao intermaxilar correta.
 */
export function mountMandible(maxillaMounting: Mat4, biteToMaxilla: Mat4): Mat4 {
  return mat4Multiply(maxillaMounting, biteToMaxilla)
}

/**
 * Ponto incisal MANDIBULAR no RA — e ele, nao o maxilar, que a guia incisal
 * controla e que desenha o envelope de Posselt.
 */
export function mandibularIncisalPoint(
  mandibleMounting: Mat4,
  incisalLandmarkLocal: Vec3,
): Vec3 {
  return applyMat4(mandibleMounting, incisalLandmarkLocal)
}
