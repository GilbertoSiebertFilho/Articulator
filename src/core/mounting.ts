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
  norm,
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

  // ==== referencial local do modelo ========================================
  //
  // As duas bases — a do modelo e a do articulador — precisam ter a MESMA
  // QUIRALIDADE. Se uma for destra e a outra canhota, a correspondencia pedida
  // ao Kabsch e uma reflexao; e como o Kabsch por quaternions so devolve
  // rotacao propria, ele absorve a reflexao como um giro de 180 graus. O modelo
  // sai montado de cabeca para baixo e com direita e esquerda trocadas, com
  // residuo praticamente zero — ou seja, sem nenhum sinal de que deu errado.
  //
  // Por isso a base local e construida na ordem (post, lateral, n) com
  // n = post x lateral, que e destra por construcao.

  const planeNormal = cross(sub(MR, I), sub(ML, I))
  if (norm(planeNormal) < 1e-9) {
    throw new Error(
      'Os tres pontos de referencia sao colineares — nao definem um plano oclusal.',
    )
  }
  const planeUnit = normalize(planeNormal)

  // Posterior: do ponto incisal ao meio dos molares, projetado no plano oclusal.
  const molarMid = scale(add(MR, ML), 0.5)
  let post = sub(molarMid, I)
  post = normalize(sub(post, scale(planeUnit, dot(post, planeUnit))))

  // Lateral DIREITA: vem dos rotulos que o usuario marcou, nao de um chute.
  // Ortogonalizada contra `post` e contra a normal do plano.
  let lateral = sub(MR, ML)
  lateral = sub(lateral, scale(planeUnit, dot(lateral, planeUnit)))
  lateral = sub(lateral, scale(post, dot(lateral, post)))
  if (norm(lateral) < 1e-9) {
    throw new Error(
      'As duas referencias posteriores estao alinhadas com o ponto incisal — nao definem ' +
        'os lados direito e esquerdo.',
    )
  }
  lateral = normalize(lateral)

  // Superior: fecha a base destra. Sai dos rotulos direita/esquerda, o que
  // resolve uma ambiguidade que a geometria sozinha nao resolve — de fora, uma
  // arcada vista por baixo e indistinguivel da mesma arcada espelhada.
  const n = cross(post, lateral)

  // Conferencia contra o corpo do modelo: se o volume da maxila ficou do lado
  // INFERIOR do plano oclusal, os rotulos dos molares provavelmente estao
  // trocados.
  if (maxillaryBodyHint && dot(n, sub(maxillaryBodyHint, I)) < 0) {
    warnings.push(
      'O corpo do modelo ficou abaixo do plano oclusal, o que sugere que as referencias ' +
        'posteriores DIREITA e ESQUERDA estao trocadas. Confira: a marcacao direita deve ' +
        'ficar do lado do condilo direito depois de montar.',
    )
  }

  // Componentes medidas no paciente (preservadas na montagem).
  const comp = (p: Vec3) => {
    const d = sub(p, I)
    return { post: dot(d, post), lat: dot(d, lateral), up: dot(d, n) }
  }
  const cR = comp(MR)
  const cL = comp(ML)

  // ==== referencial alvo no articulador ====================================
  // Tambem destro, e na mesma ordem: (postT, lateralT, nT) com
  // nT = postT x lateralT. +X e a direita do paciente.
  const theta = rad(params.occlusalPlaneAngle)
  // Plano oclusal descendo anteriormente: z = -y * tan(theta).
  const nT: Vec3 = [0, Math.sin(theta), Math.cos(theta)]
  const postT: Vec3 = [0, -Math.cos(theta), Math.sin(theta)]
  const lateralT: Vec3 = [1, 0, 0]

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
      add(add(scale(postT, c.post), scale(lateralT, c.lat)), scale(nT, c.up)),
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
