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
import { DEFAULT_MOUNTING, mountMaxilla } from './mounting'
import { DEFAULT_PARAMS, solvePose, type CaseGeometry } from './articulator'
import {
  IDENTITY4,
  applyMat4,
  invertRigid,
  mat4Multiply,
  rotationAngleDeg,
  type Mat4,
  type Vec3,
} from './linalg'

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

/**
 * Vertice mais alto (`max`) ou mais baixo (`min`) dentro de uma janela XY —
 * uma cuspide ou borda incisal, se a janela cair sobre um dente.
 */
function extremeIn(
  positions: Float32Array,
  xr: [number, number],
  yr: [number, number],
  modo: 'min' | 'max',
): Vec3 {
  let best: Vec3 | null = null
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]
    if (x < xr[0] || x > xr[1] || y < yr[0] || y > yr[1]) continue
    if (!best || (modo === 'min' ? z < best[2] : z > best[2])) best = [x, y, z]
  }
  if (!best) throw new Error('janela sem vertices — os STLs nao sao os esperados')
  return best
}

/** Indice do vertice exatamente igual a `alvo`, ou -1. */
function indexOfVertex(positions: Float32Array, alvo: Vec3): number {
  for (let i = 0; i < positions.length / 3; i++) {
    if (
      positions[i * 3] === alvo[0] &&
      positions[i * 3 + 1] === alvo[1] &&
      positions[i * 3 + 2] === alvo[2]
    )
      return i
  }
  return -1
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

  /**
   * O caso completo: articular pela mordida, montar no articulador e mexer a
   * mandibula. E o percurso que o usuario faz na tela, com os mesmos modulos
   * que a interface chama.
   *
   * Os pontos de referencia da maxila vem da propria malha (extremo anterior na
   * linha media e as cuspides posteriores dos dois lados), no frame do scanner:
   * -Y e anterior neste exportador, e a face oclusal da maxila aponta para -Z.
   */
  it('os movimentos mandibulares funcionam com a geometria real montada', async () => {
    preparar()
    const rMax = await engine.refineRegistration('mordida', 'maxila', IDENTITY4())
    const rMan = await engine.refineRegistration('mordida', 'mandibula', IDENTITY4())
    const relacao = mat4Multiply(rMax.matrix, invertRigid(rMan.matrix))

    const maxila = load(FILES.maxila)
    const mandibula = load(FILES.mandibula)
    // Lado DIREITO do paciente = -X aqui. Com o anterior em -Y e o superior em
    // +Z, a direita e `anterior x superior` = (-Y) x (+Z) = -X. Trocar os dois
    // faz a montagem virar a arcada de cabeca para baixo — e `mountMaxilla`
    // avisa exatamente isso, o que serve de confirmacao independente.
    const LM = {
      incisal: extremeIn(maxila, [-4, 4], [-26, -21], 'min'),
      molarRight: extremeIn(maxila, [-30, -18], [14, 24], 'min'),
      molarLeft: extremeIn(maxila, [18, 30], [14, 24], 'min'),
    }
    const incisalInferior = extremeIn(mandibula, [-4, 4], [-23, -18], 'max')

    const montagem = mountMaxilla(LM, DEFAULT_PARAMS.intercondylarDistance, DEFAULT_MOUNTING, [
      0, 0, 10,
    ])
    // A montagem tem que reproduzir os pontos marcados, nao aproxima-los: e uma
    // transformacao rigida ajustada a um triangulo rigido.
    expect(montagem.fit.rmsd).toBeLessThan(1e-6)
    // Com os rotulos certos nao sobra aviso nenhum.
    expect(montagem.warnings).toEqual([])

    // A mandibula acompanha a maxila pela relacao vinda da mordida, exatamente
    // como `applyMounting` faz na interface.
    const mandibulaRA = mat4Multiply(montagem.matrix, relacao)
    const geom: CaseGeometry = { incisalPoint: applyMat4(mandibulaRA, incisalInferior) }

    // Em repouso o ponto incisal inferior cai logo abaixo do superior, e os dois
    // ficam a ~100 mm a frente do eixo intercondilar (triangulo de Bonwill).
    expect(geom.incisalPoint[1]).toBeGreaterThan(80)
    expect(Math.abs(geom.incisalPoint[2] - montagem.incisalPoint[2])).toBeLessThan(6)

    const repouso = solvePose(DEFAULT_PARAMS, { protrusion: 0, laterotrusion: 0, opening: 0 }, geom)
    expect(Math.abs(repouso.incisalSeparation)).toBeLessThan(0.01)

    // ---- protrusiva -------------------------------------------------------
    const protrusiva = solvePose(
      DEFAULT_PARAMS,
      { protrusion: 5, laterotrusion: 0, opening: 0 },
      geom,
    )
    // O ponto incisal vai para a FRENTE e para BAIXO: e a guia anterior levando
    // a mandibula do topo da vertente palatina ate topo a topo.
    expect(protrusiva.incisalPoint[1]).toBeGreaterThan(repouso.incisalPoint[1] + 1)
    expect(protrusiva.incisalSeparation).toBeLessThan(0)
    // Os dois condilos descem juntos pela vertente articular.
    expect(protrusiva.condyles.right[2]).toBeLessThan(-0.5)
    expect(protrusiva.condyles.left[2]).toBeLessThan(-0.5)
    expect(protrusiva.intercondylarError).toBeLessThan(0.5)

    // Desclusao posterior: com guia anterior mais inclinada que a condilar, os
    // molares tem que se separar. Medido na malha, nao na teoria.
    //
    // A medida tem que ser SO na regiao posterior. O minimo da arcada inteira
    // nao serve: em protrusiva os incisivos ficam topo a topo, entao o minimo
    // global continua em zero enquanto os molares ja se separaram.
    //
    // E tem que ser em CUSPIDES, um punhado delas — nao na regiao posterior
    // inteira. A regiao inteira arrasta paredes vestibulares e linguais que
    // passam perto da tuberosidade e do palato, e numa superficie aberta o sinal
    // da distancia inverte por la; o campo cruza zero em algum lugar e o minimo
    // da 0.00 em qualquer posicao, inclusive de boca aberta.
    const cuspides: number[] = []
    for (const lado of [-1, 1] as const) {
      for (const y of [6, 11, 16, 21]) {
        const alvo = extremeIn(
          mandibula,
          lado < 0 ? [-30, -16] : [16, 30],
          [y - 2.5, y + 2.5],
          'max',
        )
        const i = indexOfVertex(mandibula, alvo)
        expect(i).toBeGreaterThanOrEqual(0)
        cuspides.push(i)
      }
    }

    const RAIO = 6
    const folgaPosterior = async (pose: { matrix: Mat4 }) => {
      const campo = await engine.contactMap(
        'mandibula',
        'maxila',
        mat4Multiply(pose.matrix, mandibulaRA),
        montagem.matrix,
        RAIO,
      )
      let min = Infinity
      for (const i of cuspides) if (Math.abs(campo[i]) < min) min = Math.abs(campo[i])
      return min
    }

    // Em intercuspidacao as cuspides posteriores encostam...
    const posteriorRepouso = await folgaPosterior(repouso)
    expect(posteriorRepouso).toBeLessThan(0.5)
    // ...e em protrusiva a guia anterior as afasta.
    const posteriorProtrusiva = await folgaPosterior(protrusiva)
    expect(posteriorProtrusiva).toBeGreaterThan(posteriorRepouso + 0.5)

    // ---- lateralidade -----------------------------------------------------
    const direita = solvePose(DEFAULT_PARAMS, { protrusion: 0, laterotrusion: 4, opening: 0 }, geom)
    // Trabalho a direita: o condilo ORBITANTE (esquerdo) e o que anda para a
    // frente, para baixo e para dentro; o de trabalho quase nao sai do lugar.
    expect(direita.condyles.left[1]).toBeGreaterThan(1)
    expect(direita.condyles.left[2]).toBeLessThan(-0.3)
    expect(Math.abs(direita.condyles.left[0])).toBeLessThan(
      DEFAULT_PARAMS.intercondylarDistance / 2,
    )
    expect(Math.abs(direita.condyles.right[1])).toBeLessThan(1)
    // E o ponto incisal desvia para o lado de trabalho (+X = direita).
    expect(direita.incisalPoint[0]).toBeGreaterThan(repouso.incisalPoint[0])
    expect(direita.intercondylarError).toBeLessThan(0.5)

    // A esquerda e o espelho.
    const esquerda = solvePose(
      DEFAULT_PARAMS,
      { protrusion: 0, laterotrusion: -4, opening: 0 },
      geom,
    )
    expect(esquerda.condyles.right[1]).toBeGreaterThan(1)
    expect(esquerda.incisalPoint[0]).toBeLessThan(repouso.incisalPoint[0])

    // A lateralidade tambem descluí a posterior, pela guia canina/anterior.
    expect(await folgaPosterior(direita)).toBeGreaterThan(posteriorRepouso + 0.3)

    // ---- abertura ---------------------------------------------------------
    const abertura = solvePose(
      DEFAULT_PARAMS,
      { protrusion: 0, laterotrusion: 0, opening: 20 },
      geom,
    )
    expect(abertura.incisalSeparation).toBeLessThan(-20)
    // Boca aberta: as cuspides posteriores saem inteiras do raio de busca.
    expect(await folgaPosterior(abertura)).toBeGreaterThanOrEqual(RAIO)
    const folgaAberta = await engine.relationship(
      'mandibula',
      'maxila',
      mat4Multiply(abertura.matrix, mandibulaRA),
      montagem.matrix,
      2000,
      15,
    )
    // E nada mais encosta em lugar nenhum. Sem nenhum par no raio de busca, a
    // medida devolve o proprio raio — nunca NaN, que iria parar na tela.
    expect(folgaAberta.matched).toBe(0)
    expect(folgaAberta.minUnsigned).toBe(15)
    expect(Number.isNaN(folgaAberta.median)).toBe(false)
  }, 300_000)
})
