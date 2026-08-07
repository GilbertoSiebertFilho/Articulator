/**
 * Montagem no articulador, verificada por recuperacao de uma pose CONHECIDA.
 *
 * O metodo: constroi-se uma maxila sintetica JA na pose ideal do referencial do
 * articulador — plano oclusal na inclinacao pedida, molar direito do lado
 * direito, corpo do modelo acima do plano — e depois ela e reexportada em
 * varias poses rigidas arbitrarias, como sairia de qualquer scanner. Montar
 * qualquer uma dessas poses tem de devolver exatamente a original.
 *
 * Isto pega a classe de erro mais perigosa da montagem: a REFLEXAO. Se a base
 * do modelo e a do articulador tiverem quiralidades diferentes, a
 * correspondencia pedida ao Kabsch e uma reflexao — e como o Kabsch por
 * quaternions so devolve rotacao propria, ele a absorve como um giro de 180
 * graus. O modelo sai de cabeca para baixo e com direita e esquerda trocadas,
 * com residuo praticamente ZERO. Nenhuma verificacao de residuo pegaria isso.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_MOUNTING, mountMaxilla, type MaxillaryLandmarks } from './mounting'
import {
  type Mat4,
  type Vec3,
  applyMat4,
  composeRT,
  cross,
  dot,
  matMul3,
  normalize,
  rad,
  rotationAroundAxis,
  sub,
} from './linalg'

const ICD = 110
const P = { ...DEFAULT_MOUNTING }

/**
 * Pontos de referencia de uma maxila ja na pose ideal do articulador, mais um
 * ponto do corpo do modelo (acima do plano oclusal, como o palato).
 */
function idealCase() {
  const theta = rad(P.occlusalPlaneAngle)
  const nT: Vec3 = [0, Math.sin(theta), Math.cos(theta)]
  const postT: Vec3 = [0, -Math.cos(theta), Math.sin(theta)]
  const lateralT: Vec3 = [1, 0, 0]

  // Ponto incisal onde o triangulo de Bonwill o coloca.
  const half = ICD / 2
  const radial = Math.sqrt(P.bonwillDistance ** 2 - half ** 2)
  const gamma = rad(P.bonwillAngle)
  const I: Vec3 = [P.midlineOffset, radial * Math.cos(gamma), -radial * Math.sin(gamma)]

  const at = (post: number, lat: number, up: number): Vec3 => [
    I[0] + postT[0] * post + lateralT[0] * lat + nT[0] * up,
    I[1] + postT[1] * post + lateralT[1] * lat + nT[1] * up,
    I[2] + postT[2] * post + lateralT[2] * lat + nT[2] * up,
  ]

  return {
    landmarks: {
      incisal: I,
      molarRight: at(38, 25, 0), // 38 mm posterior, 25 mm a DIREITA
      molarLeft: at(38, -25, 0),
    } as MaxillaryLandmarks,
    // Corpo do modelo: 12 mm ACIMA do plano oclusal, como o palato.
    body: at(20, 0, 12),
    nT,
    lateralT,
  }
}

const POSES: Array<[string, Mat4]> = [
  ['identidade', composeRT([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 0, 0])],
  // Como um exportador de modelo entrega: face oclusal para cima, apoiado em Z=0.
  ['invertida 180° em X', composeRT(rotationAroundAxis([1, 0, 0], Math.PI), [0, 0, 0])],
  ['girada 90° em Z', composeRT(rotationAroundAxis([0, 0, 1], Math.PI / 2), [40, -15, 8])],
  [
    'rotacao arbitraria',
    composeRT(
      matMul3(rotationAroundAxis([0.3, -0.8, 0.5], 2.1), rotationAroundAxis([1, 0.2, 0], 0.7)),
      [-120, 63, 210],
    ),
  ],
]

describe('montagem da maxila', () => {
  for (const [nome, pose] of POSES) {
    it(`recupera a pose ideal a partir de: ${nome}`, () => {
      const ideal = idealCase()
      const moved: MaxillaryLandmarks = {
        incisal: applyMat4(pose, ideal.landmarks.incisal),
        molarRight: applyMat4(pose, ideal.landmarks.molarRight),
        molarLeft: applyMat4(pose, ideal.landmarks.molarLeft),
      }
      const bodyHint = applyMat4(pose, ideal.body)

      const r = mountMaxilla(moved, ICD, P, bodyHint)

      // Ajuste exato: os pontos alvo preservam a geometria medida no paciente.
      expect(r.fit.rmsd).toBeLessThan(1e-6)
      expect(r.warnings).toEqual([])

      // Cada ponto tem de voltar exatamente para onde estava na pose ideal.
      for (const key of ['incisal', 'molarRight', 'molarLeft'] as const) {
        const got = applyMat4(r.matrix, moved[key])
        const want = ideal.landmarks[key]
        for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(want[k], 6)
      }

      // NAO ESPELHOU: o molar marcado como direito fica do lado do condilo
      // direito, ou seja em X positivo.
      const right = applyMat4(r.matrix, moved.molarRight)
      const left = applyMat4(r.matrix, moved.molarLeft)
      expect(right[0]).toBeGreaterThan(20)
      expect(left[0]).toBeLessThan(-20)

      // NAO INVERTEU: a normal do plano oclusal aponta para cima, e o corpo do
      // modelo fica ACIMA do plano.
      expect(r.occlusalNormal[2]).toBeGreaterThan(0.9)
      for (let k = 0; k < 3; k++) expect(r.occlusalNormal[k]).toBeCloseTo(ideal.nT[k], 6)

      const body = applyMat4(r.matrix, bodyHint)
      expect(dot(sub(body, r.incisalPoint), ideal.nT)).toBeCloseTo(12, 5)
    })
  }

  it('a base local e destra, entao o Kabsch resolve rotacao e nao reflexao', () => {
    const ideal = idealCase()
    const pose = POSES[3][1]
    const moved: MaxillaryLandmarks = {
      incisal: applyMat4(pose, ideal.landmarks.incisal),
      molarRight: applyMat4(pose, ideal.landmarks.molarRight),
      molarLeft: applyMat4(pose, ideal.landmarks.molarLeft),
    }
    const r = mountMaxilla(moved, ICD, P, applyMat4(pose, ideal.body))

    // Determinante +1 nao basta como prova: o Kabsch de Horn SEMPRE devolve +1,
    // inclusive quando absorve uma reflexao como giro de 180 graus. A prova de
    // verdade e a orientacao do triedro depois de transformado.
    const t = (p: Vec3) => applyMat4(r.matrix, p)
    const i = t(moved.incisal), mr = t(moved.molarRight), ml = t(moved.molarLeft)
    const postAfter = normalize(sub([(mr[0] + ml[0]) / 2, (mr[1] + ml[1]) / 2, (mr[2] + ml[2]) / 2], i))
    const latAfter = normalize(sub(mr, ml))
    const upAfter = cross(postAfter, latAfter)
    expect(dot(upAfter, ideal.nT)).toBeGreaterThan(0.99)
  })

  it('avisa quando as referencias direita e esquerda estao trocadas', () => {
    const ideal = idealCase()
    const trocado: MaxillaryLandmarks = {
      incisal: ideal.landmarks.incisal,
      molarRight: ideal.landmarks.molarLeft, // trocados de proposito
      molarLeft: ideal.landmarks.molarRight,
    }
    const r = mountMaxilla(trocado, ICD, P, ideal.body)
    expect(r.warnings.some((w) => /trocad/i.test(w))).toBe(true)
  })

  it('rejeita pontos colineares em vez de montar torto', () => {
    const linha: MaxillaryLandmarks = {
      incisal: [0, 0, 0],
      molarRight: [10, 0, 0],
      molarLeft: [-10, 0, 0],
    }
    expect(() => mountMaxilla(linha, ICD, P)).toThrow(/colineares/)
  })

  it('rejeita um triangulo de Bonwill menor que a metade da distancia intercondilar', () => {
    const ideal = idealCase()
    expect(() =>
      mountMaxilla(ideal.landmarks, 140, { ...P, bonwillDistance: 60 }, ideal.body),
    ).toThrow(/nao fecha/)
  })
})
