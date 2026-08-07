/**
 * Teste de integracao com STLs reais de scanner intraoral.
 *
 * Os arquivos NAO vao para o repositorio (sao dados de paciente — ver
 * .gitignore). Coloque-os em `samples/` com os nomes abaixo para o teste rodar;
 * sem eles, o bloco e pulado em vez de falhar.
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSTL, boundingBox } from './stl'
import { detectExactCorrespondence } from './registration'
import { DEFAULT_PARAMS, analyzeBiteRecord, suggestParamsFromRecords } from './articulator'
import { DEFAULT_MOUNTING, mountMaxilla } from './mounting'
import { invertRigid, mat4Multiply, type Mat4, type Vec3 } from './linalg'

const DIR = resolve(process.cwd(), 'samples')
const FILES = {
  upperA: 'caseA-upper.stl',
  lowerA: 'caseA-lower.stl',
  biteNormal: 'caseB-bite-normal.stl',
  bite1: 'caseB-bite-1.stl',
  bite2: 'caseB-bite-2.stl',
}

const available = Object.values(FILES).every((f) => existsSync(resolve(DIR, f)))
const load = (name: string) => {
  const buf = readFileSync(resolve(DIR, name))
  return parseSTL(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
}

describe.skipIf(!available)('STLs reais de scanner intraoral', () => {
  it('le os modelos do caso A (3Shape) com dimensoes plausiveis de arcada', () => {
    for (const name of [FILES.upperA, FILES.lowerA]) {
      const m = load(name)
      expect(m.format).toBe('binary')
      expect(m.scanner).toBe('3Shape (TRIOS)')
      expect(m.triangleCount).toBeGreaterThan(100_000)

      const b = boundingBox(m.positions)
      // Arcada humana: 40 a 90 mm no sentido latero-lateral e antero-posterior.
      expect(b.size[0]).toBeGreaterThan(40)
      expect(b.size[0]).toBeLessThan(95)
      expect(b.size[1]).toBeGreaterThan(40)
      expect(b.size[1]).toBeLessThan(95)
    }
  })

  it('le os registros do caso B (Carestream CS 3600)', () => {
    const m = load(FILES.biteNormal)
    expect(m.scanner).toBe('Carestream Dental (CS 3xxx)')
    expect(m.triangleCount).toBeGreaterThan(100_000)
  })

  it('reconhece que os tres registros sao a MESMA malha em posicoes diferentes', () => {
    const ref = load(FILES.biteNormal).positions
    for (const name of [FILES.bite1, FILES.bite2]) {
      const other = load(name).positions
      const r = detectExactCorrespondence(ref, other)

      expect(r.found).toBe(true)
      // Correspondencia exata: o residuo tem de ficar no nivel do
      // arredondamento de float32, nao no de um ajuste aproximado.
      expect(r.fit!.rmsd).toBeLessThan(0.02)
      expect(r.fit!.maxError).toBeLessThan(0.05)
      // E tem de ser um deslocamento real, nao a identidade.
      expect(r.fit!.angleDeg).toBeGreaterThan(1)
    }
  })

  it('nao inventa correspondencia entre malhas diferentes', () => {
    const r = detectExactCorrespondence(
      load(FILES.upperA).positions,
      load(FILES.lowerA).positions,
    )
    expect(r.found).toBe(false)
    expect(r.reason).toMatch(/contagens de vertices diferentes/)
  })

  it('a auto-correspondencia e a identidade', () => {
    const p = load(FILES.biteNormal).positions
    const r = detectExactCorrespondence(p, p)
    expect(r.found).toBe(true)
    expect(r.fit!.rmsd).toBeCloseTo(0, 6)
    expect(r.fit!.angleDeg).toBeCloseTo(0, 6)
  })

  it('recusa parametros implausiveis quando a montagem e um chute', () => {
    // Este teste exercita a cadeia completa — montagem -> registro -> derivacao
    // — com uma montagem deliberadamente grosseira: os pontos de referencia sao
    // tirados da caixa envolvente, nao marcados na anatomia.
    //
    // O ponto do teste e o filtro de sanidade. Os parametros condilares saem de
    // ONDE estao os condilos, e isso vem inteiramente da montagem; com uma
    // montagem ruim, as leituras sao lixo. O que nao pode acontecer e esse lixo
    // entrar calado nas caixas condilares.
    const ref = load(FILES.biteNormal)
    const b = boundingBox(ref.positions)
    const landmarks = {
      // Anterior = maior Y; posteriores = extremos em X, mais para tras.
      incisal: [b.center[0], b.max[1], b.center[2]] as Vec3,
      molarRight: [b.max[0], b.min[1] + 8, b.center[2]] as Vec3,
      molarLeft: [b.min[0], b.min[1] + 8, b.center[2]] as Vec3,
    }
    const mounting = mountMaxilla(
      landmarks,
      DEFAULT_PARAMS.intercondylarDistance,
      DEFAULT_MOUNTING,
      b.center,
    )
    expect(mounting.fit.rmsd).toBeLessThan(0.01)

    const analyses = []
    for (const name of [FILES.bite1, FILES.bite2]) {
      const r = detectExactCorrespondence(ref.positions, load(name).positions)
      expect(r.found).toBe(true)
      // Leva a transformacao do espaco local do STL para o referencial do
      // articulador: T_RA = M ∘ T_local ∘ M⁻¹.
      const M = mounting.matrix
      const transformRA = mat4Multiply(
        mat4Multiply(M, r.fit!.matrix as Mat4),
        invertRigid(M),
      )
      const a = analyzeBiteRecord(transformRA, DEFAULT_PARAMS, {
        incisalPoint: mounting.incisalPoint,
      })
      analyses.push(a)

      // Cada registro tem de mover pelo menos um condilo de forma mensuravel.
      expect(Math.max(a.right.travel, a.left.travel)).toBeGreaterThan(1)
      expect(a.classification).not.toMatch(/Sem deslocamento/)
    }

    // Os dois registros extras sao excursoes OPOSTAS: sao reconhecidos como
    // lateralidades para lados diferentes.
    for (const a of analyses) expect(a.classification).toMatch(/Lateralidade/)
    const orbiting = analyses.map((a) => (a.right.role === 'orbiting' ? 'right' : 'left'))
    expect(new Set(orbiting).size).toBe(2)

    const out = suggestParamsFromRecords(analyses, DEFAULT_PARAMS)

    // Com a montagem grosseira, as leituras caem fora do fisiologico e o filtro
    // tem de barra-las e apontar a montagem como suspeita.
    expect(out.rejected.length).toBeGreaterThan(0)
    expect(out.suspectMounting).toBe(true)

    // E, acima de tudo: nada implausivel pode ter chegado aos parametros.
    for (const side of ['right', 'left'] as const) {
      expect(out.params[side].sagittalInclination).toBeGreaterThanOrEqual(0)
      expect(out.params[side].sagittalInclination).toBeLessThanOrEqual(70)
      expect(out.params[side].bennettAngle).toBeGreaterThanOrEqual(0)
      expect(out.params[side].bennettAngle).toBeLessThanOrEqual(30)
      expect(out.params[side].immediateSideShift).toBeGreaterThanOrEqual(0)
      expect(out.params[side].immediateSideShift).toBeLessThanOrEqual(3)
    }
  })

  it('o caso A vem com as arcadas em bases independentes, ainda nao articuladas', () => {
    const upper = boundingBox(load(FILES.upperA).positions)
    const lower = boundingBox(load(FILES.lowerA).positions)
    // Cada modelo apoiado no proprio plano Z = 0: as caixas se sobrepoem em Z,
    // o que seria impossivel em arcadas realmente articuladas.
    expect(upper.min[2]).toBeCloseTo(0, 1)
    expect(lower.min[2]).toBeCloseTo(0, 1)
    const overlap =
      Math.min(upper.max[2], lower.max[2]) - Math.max(upper.min[2], lower.min[2])
    expect(overlap).toBeGreaterThan(10)
  })
})

describe.skipIf(available)('STLs de exemplo ausentes', () => {
  it('avisa onde colocar os arquivos', () => {
    expect(available).toBe(false)
  })
})
