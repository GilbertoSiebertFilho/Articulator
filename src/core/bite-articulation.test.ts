/**
 * Regressao com o caso C: STLs de um Carestream real (maxila, mandibula e
 * mordida) que chegam JA no mesmo referencial do scanner, precisando apenas de
 * um refino sub-milimetrico.
 *
 * Este caso pegou duas falhas que os dados sinteticos nao pegavam:
 *
 *  1. A busca global devolvia uma pose PIOR que a de entrada — um giro de
 *     177.6 graus que virava a mandibula de cabeca para baixo com residuo
 *     menor, porque a arcada e quase simetrica no sentido antero-posterior.
 *     Hoje a pose de entrada disputa a decisao final, entao o resultado nunca
 *     regride.
 *
 *  2. O diagnostico lia o SINAL da distancia numa malha de scanner, que e
 *     superficie aberta e nao solido. Longe da superficie o sinal inverte
 *     sozinho: um caso com 0.35 mm de folga aparecia como "21% penetrando a
 *     14.9 mm de profundidade". Hoje o criterio e a distancia sem sinal perto
 *     da superficie.
 *
 * Os arquivos NAO vao para o repositorio (dados de paciente — ver .gitignore).
 * Sem eles o bloco e pulado em vez de falhar.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSTL } from './stl'
import { GeomEngine } from './geom-engine'
import { diagnoseArticulation, judgeBiteFit } from './articulation'
import { IDENTITY4, invertRigid, mat4Multiply, rotationAngleDeg, type Mat4 } from './linalg'

const DIR = resolve(process.cwd(), 'samples')
const FILES = {
  maxila: 'MaxillaryAnatomy.stl',
  mandibula: 'MandibularAnatomy_Normal_Bite.stl',
  mordida: 'BiteAverage_Normal_Bite.stl',
}

const available = Object.values(FILES).every((f) => existsSync(resolve(DIR, f)))
const load = (name: string) => {
  const buf = readFileSync(resolve(DIR, name))
  return parseSTL(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
    .positions
}

/** Quanto uma matriz gira, em graus. */
const giroDeg = (m: Mat4) =>
  rotationAngleDeg([
    [m[0], m[4], m[8]],
    [m[1], m[5], m[9]],
    [m[2], m[6], m[10]],
  ])

describe.skipIf(!available)('caso C: arcadas que chegam no referencial do scanner', () => {
  const engine = new GeomEngine()
  let carregado = false
  const preparar = () => {
    if (carregado) return
    engine.register('maxila', load(FILES.maxila))
    engine.register('mandibula', load(FILES.mandibula))
    engine.register('mordida', load(FILES.mordida))
    carregado = true
  }

  it('a busca global nunca devolve uma pose pior que a de entrada', async () => {
    preparar()
    for (const arcada of ['maxila', 'mandibula'] as const) {
      const busca = await engine.globalRegister('mordida', arcada, IDENTITY4())

      // Comparacao na MESMA base em que a busca decide: 1500 pontos com passo
      // fixo e tolerancia de 0.6 mm, os padroes de `globalRegister`. Medir com
      // outra amostragem admitiria diferencas de decimos de ponto que sao ruido
      // de amostra, nao regressao de pose.
      const entrada = engine.scoreFit('mordida', arcada, IDENTITY4(), 0.6, 1500)
      expect(busca.inlierFraction).toBeGreaterThanOrEqual(entrada.inlierFraction - 1e-9)

      // E o que de fato estragava o caso: a hipotese invertida. Uma arcada e
      // quase simetrica no sentido antero-posterior, entao virar 178 graus da
      // residuo baixo com a mordida do lado errado.
      expect(giroDeg(busca.matrix)).toBeLessThan(30)
    }
  }, 180_000)

  it('o refino a partir da identidade so precisa de um ajuste sub-milimetrico', async () => {
    preparar()
    const refino = await engine.refineRegistration('mordida', 'mandibula', IDENTITY4())

    // O que caracteriza este caso: os arquivos ja vieram articulados. Qualquer
    // correcao grande aqui e sinal de que o alinhamento saiu do lugar.
    expect(Math.hypot(refino.matrix[12], refino.matrix[13], refino.matrix[14])).toBeLessThan(3)
    expect(giroDeg(refino.matrix)).toBeLessThan(5)

    // E o refino tem que MELHORAR o encaixe, nao so mexer pouco.
    const entrada = engine.scoreFit('mordida', 'mandibula', IDENTITY4(), 0.6, 4000)
    expect(refino.rmsd).toBeLessThan(entrada.rmsd)
    expect(judgeBiteFit('mandibula', refino.inlierFraction, refino.rmsd).aceitavel).toBe(true)
  }, 180_000)

  it('articular pela mordida aproxima as arcadas e o diagnostico acompanha', async () => {
    preparar()
    const rMax = await engine.refineRegistration('mordida', 'maxila', IDENTITY4())
    const rMan = await engine.refineRegistration('mordida', 'mandibula', IDENTITY4())
    // A mandibula vai para onde a mordida diz, vista do referencial da maxila.
    const relacao = mat4Multiply(rMax.matrix, invertRigid(rMan.matrix))

    const antes = await engine.relationship('mandibula', 'maxila', IDENTITY4(), IDENTITY4(), 4000, 15)
    const depois = await engine.relationship('mandibula', 'maxila', relacao, IDENTITY4(), 4000, 15)

    expect(depois.minUnsigned).toBeLessThanOrEqual(antes.minUnsigned)
    expect(depois.minUnsigned).toBeLessThan(0.2)
    expect(depois.nearFraction).toBeGreaterThan(antes.nearFraction)

    const dx = diagnoseArticulation(depois)
    expect(dx.status).toBe('articulado')
    expect(dx.utilizavel).toBe(true)
    // O sinal da distancia nao pode voltar a dominar o diagnostico: numa
    // relacao com folga de decimos de milimetro, quase nada penetra de fato.
    expect(depois.penetrating / depois.matched).toBeLessThan(0.15)
  }, 240_000)
})
