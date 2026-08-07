import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PARAMS,
  type CaseGeometry,
  analyzeBiteRecord,
  biteRecordToArticulatorFrame,
  condyleDisplacement,
  condylePositions,
  solvePose,
  suggestParamsFromRecords,
  traceIncisalPath,
} from './articulator'
import {
  applyMat4,
  composeRT,
  deg,
  IDENTITY4,
  kabsch,
  rad,
  rotationAroundAxis,
  type Vec3,
} from './linalg'

/** Ponto incisal tipico: ~100 mm anterior e ~45 mm inferior ao eixo. */
const GEOM: CaseGeometry = { incisalPoint: [0, 100, -45] }
const REST = { protrusion: 0, laterotrusion: 0, opening: 0 }

const clone = () => structuredClone(DEFAULT_PARAMS)

describe('trajetorias condilares', () => {
  it('na posicao de referencia os condilos estao no eixo intercondilar', () => {
    const p = clone()
    const c = condylePositions(p, REST)
    expect(c.right).toEqual([p.intercondylarDistance / 2, 0, 0])
    expect(c.left).toEqual([-p.intercondylarDistance / 2, 0, 0])
  })

  it('protrusiva leva os dois condilos para frente e para baixo, simetricamente', () => {
    const p = clone()
    const d = 6
    const c = condylePositions(p, { protrusion: d, laterotrusion: 0, opening: 0 })
    const ics = rad(p.right.sagittalInclination)

    expect(c.right[1]).toBeCloseTo(d * Math.cos(ics), 6)
    expect(c.right[2]).toBeCloseTo(-d * Math.sin(ics), 6)
    // Simetria: mesmo avanco e mesma descida dos dois lados.
    expect(c.left[1]).toBeCloseTo(c.right[1], 9)
    expect(c.left[2]).toBeCloseTo(c.right[2], 9)
    // Sem componente lateral numa protrusiva pura.
    expect(c.right[0]).toBeCloseTo(p.intercondylarDistance / 2, 9)
  })

  it('o percurso protrusivo tem exatamente o comprimento comandado', () => {
    const p = clone()
    const d = condyleDisplacement('right', p, { protrusion: 7.5, laterotrusion: 0, opening: 0 })
    expect(Math.hypot(...d)).toBeCloseTo(7.5, 9)
  })

  it('lateralidade direita: condilo esquerdo orbita, direito faz Bennett', () => {
    const p = clone()
    p.right.immediateSideShift = 0.8
    const travel = 5
    const c = condylePositions(p, { protrusion: 0, laterotrusion: travel, opening: 0 })

    // Orbitante (esquerdo): avanca, desce e vai para MEDIAL (+X, vindo de -X).
    expect(c.left[1]).toBeGreaterThan(0)
    expect(c.left[2]).toBeLessThan(0)
    expect(c.left[0]).toBeGreaterThan(-p.intercondylarDistance / 2)

    // De trabalho (direito): desloca-se para FORA (+X), sem avancar.
    expect(c.right[0]).toBeCloseTo(p.intercondylarDistance / 2 + 0.8, 6)
    expect(c.right[1]).toBeCloseTo(0, 9)
  })

  it('lateralidade esquerda e o espelho da direita', () => {
    const p = clone()
    p.right.immediateSideShift = 0.6
    p.left.immediateSideShift = 0.6
    const r = condylePositions(p, { protrusion: 0, laterotrusion: 4, opening: 0 })
    const l = condylePositions(p, { protrusion: 0, laterotrusion: -4, opening: 0 })

    expect(l.left[0]).toBeCloseTo(-r.right[0], 9)
    expect(l.left[1]).toBeCloseTo(r.right[1], 9)
    expect(l.right[0]).toBeCloseTo(-r.left[0], 9)
    expect(l.right[1]).toBeCloseTo(r.left[1], 9)
  })

  it('o angulo de Bennett aparece na projecao horizontal do condilo orbitante', () => {
    const p = clone()
    p.left.bennettAngle = 12
    p.left.fischerAngle = 0
    const d = condyleDisplacement('left', p, { protrusion: 0, laterotrusion: 5, opening: 0 })
    // Desvio medial medido a partir do plano sagital medio.
    expect(deg(Math.atan2(Math.abs(d[0]), d[1]))).toBeCloseTo(12, 4)
  })
})

describe('pose da mandibula', () => {
  it('na referencia a matriz e a identidade', () => {
    const pose = solvePose(clone(), REST, GEOM)
    expect(pose.openingDeg).toBeCloseTo(0, 6)
    for (const [i, v] of [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1].entries()) {
      expect(pose.matrix[i]).toBeCloseTo(v, 9)
    }
  })

  it('abertura pura roda em torno do eixo de charneira: o ponto incisal desce e recua', () => {
    const p = clone()
    p.incisal.enabled = false
    const pose = solvePose(p, { ...REST, opening: 10 }, GEOM)
    expect(pose.incisalPoint[2]).toBeLessThan(GEOM.incisalPoint[2])
    expect(pose.incisalPoint[1]).toBeLessThan(GEOM.incisalPoint[1])
    // Os condilos nao saem do lugar numa rotacao pura de charneira.
    expect(pose.condyles.right[1]).toBeCloseTo(0, 9)
    expect(pose.condyles.right[2]).toBeCloseTo(0, 9)
  })

  it('a abertura preserva a distancia do ponto incisal ao eixo de charneira', () => {
    const p = clone()
    p.incisal.enabled = false
    const r0 = Math.hypot(GEOM.incisalPoint[1], GEOM.incisalPoint[2])
    for (const opening of [5, 12, 20]) {
      const i = solvePose(p, { ...REST, opening }, GEOM).incisalPoint
      expect(Math.hypot(i[1], i[2])).toBeCloseTo(r0, 6)
      expect(i[0]).toBeCloseTo(0, 6)
    }
  })

  it('a transformacao e rigida: distancias entre pontos nao mudam', () => {
    const p = clone()
    const pose = solvePose(p, { protrusion: 5, laterotrusion: 3, opening: 4 }, GEOM)
    const a: Vec3 = [12, 80, -40]
    const b: Vec3 = [-25, 30, -10]
    const before = dist(a, b)
    const after = dist(applyMat4(pose.matrix, a), applyMat4(pose.matrix, b))
    expect(after).toBeCloseTo(before, 8)
  })

  it('sem desvio lateral, os condilos chegam exatamente as posicoes-alvo', () => {
    const p = clone()
    p.right.immediateSideShift = 0
    p.left.immediateSideShift = 0
    const pose = solvePose(p, { protrusion: 4, laterotrusion: 0, opening: 3 }, GEOM)
    const half = p.intercondylarDistance / 2

    for (const [local, target] of [
      [[half, 0, 0] as Vec3, pose.condyles.right],
      [[-half, 0, 0] as Vec3, pose.condyles.left],
    ] as const) {
      const mapped = applyMat4(pose.matrix, local)
      for (let k = 0; k < 3; k++) expect(mapped[k]).toBeCloseTo(target[k], 6)
    }
    expect(pose.intercondylarError).toBeCloseTo(0, 9)
  })

  it('com desvio de Bennett o erro intercondilar e repartido igualmente', () => {
    const p = clone()
    p.right.immediateSideShift = 0.7
    const pose = solvePose(p, { protrusion: 3, laterotrusion: 4, opening: 2 }, GEOM)
    const half = p.intercondylarDistance / 2

    // A mandibula e rigida: se os alvos mudam a distancia intercondilar, ela
    // nao pode atingir os dois. O modelo reparte o desvio meio a meio.
    const eR = dist(applyMat4(pose.matrix, [half, 0, 0]), pose.condyles.right)
    const eL = dist(applyMat4(pose.matrix, [-half, 0, 0]), pose.condyles.left)
    expect(eR).toBeCloseTo(eL, 9)
    expect(eR).toBeCloseTo(Math.abs(pose.intercondylarError) / 2, 6)
    // E o desvio precisa ser pequeno o bastante para nao ter relevancia clinica.
    expect(Math.abs(pose.intercondylarError)).toBeLessThan(0.5)
  })
})

describe('guia incisal', () => {
  /** Gap posterior: o quanto o molar inferior se afasta da maxila (fixa). */
  const posteriorGap = (p: ReturnType<typeof clone>, protrusion: number) => {
    const molar: Vec3 = [25, 45, -42]
    const pose = solvePose(p, { protrusion, laterotrusion: 0, opening: 0 }, GEOM)
    return { gap: molar[2] - applyMat4(pose.matrix, molar)[2], pose }
  }

  it('o ponto incisal DESCE durante a protrusiva', () => {
    const p = clone()
    p.incisal.sagittalAngle = 45
    const pose = solvePose(p, { protrusion: 5, laterotrusion: 0, opening: 0 }, GEOM)
    expect(pose.incisalPoint[1]).toBeGreaterThan(GEOM.incisalPoint[1]) // avanca
    expect(pose.incisalPoint[2]).toBeLessThan(GEOM.incisalPoint[2]) // e desce
  })

  it('guia anterior mais inclinada que a condilar gira a mandibula abrindo', () => {
    const p = clone()
    p.right.sagittalInclination = 30
    p.left.sagittalInclination = 30
    p.incisal.sagittalAngle = 50

    const { gap, pose } = posteriorGap(p, 5)
    expect(pose.openingDeg).toBeGreaterThan(0)
    expect(gap).toBeGreaterThan(0)
  })

  it('guia anterior mais rasa que a condilar gira a mandibula fechando', () => {
    const p = clone()
    p.right.sagittalInclination = 45
    p.left.sagittalInclination = 45
    p.incisal.sagittalAngle = 10

    // Rotacao no sentido do fechamento: e o que reduz a folga posterior e
    // predispoe a interferencia em protrusiva.
    expect(posteriorGap(p, 5).pose.openingDeg).toBeLessThan(0)
  })

  it('guia mais inclinada abre mais folga posterior, com a mesma condilar', () => {
    const base = clone()
    base.right.sagittalInclination = 30
    base.left.sagittalInclination = 30

    const shallow = { ...base, incisal: { ...base.incisal, sagittalAngle: 20 } }
    const steep = { ...base, incisal: { ...base.incisal, sagittalAngle: 55 } }
    expect(posteriorGap(steep, 5).gap).toBeGreaterThan(posteriorGap(shallow, 5).gap)
  })

  it('o ponto incisal permanece sobre a mesa de guia durante a protrusiva', () => {
    const p = clone()
    p.incisal.sagittalAngle = 45

    for (const protrusion of [1, 3, 6, 9]) {
      const i = solvePose(p, { protrusion, laterotrusion: 0, opening: 0 }, GEOM).incisalPoint
      const expectedZ =
        GEOM.incisalPoint[2] -
        (i[1] - GEOM.incisalPoint[1]) * Math.tan(rad(p.incisal.sagittalAngle)) -
        Math.abs(i[0] - GEOM.incisalPoint[0]) * Math.tan(rad(p.incisal.lateralAngle))
      expect(i[2]).toBeCloseTo(expectedZ, 4)
    }
  })

  it('a guia lateral controla a desoclusao nas lateralidades', () => {
    const base = clone()
    const shallow = { ...base, incisal: { ...base.incisal, lateralAngle: 15 } }
    const steep = { ...base, incisal: { ...base.incisal, lateralAngle: 55 } }
    const molar: Vec3 = [25, 45, -42]
    const gapAt = (p: typeof base) =>
      molar[2] -
      applyMat4(
        solvePose(p, { protrusion: 0, laterotrusion: 5, opening: 0 }, GEOM).matrix,
        molar,
      )[2]
    expect(gapAt(steep)).toBeGreaterThan(gapAt(shallow))
  })
})

describe('trajetos-borda', () => {
  it('o trajeto protrusivo comeca na posicao de referencia e avanca monotonicamente', () => {
    const path = traceIncisalPath('protrusive', clone(), GEOM)
    expect(path[0][1]).toBeCloseTo(GEOM.incisalPoint[1], 6)
    for (let i = 1; i < path.length; i++) expect(path[i][1]).toBeGreaterThan(path[i - 1][1])
  })

  it('lateralidades sao espelhadas quando os dois lados tem os mesmos ajustes', () => {
    const p = clone()
    const r = traceIncisalPath('rightLateral', p, GEOM)
    const l = traceIncisalPath('leftLateral', p, GEOM)
    const rEnd = r[r.length - 1]
    const lEnd = l[l.length - 1]
    expect(lEnd[0]).toBeCloseTo(-rEnd[0], 6)
    expect(lEnd[1]).toBeCloseTo(rEnd[1], 6)
    expect(lEnd[2]).toBeCloseTo(rEnd[2], 6)
  })
})

describe('leitura dos registros de mordida', () => {
  it('recupera a ICS de uma protrusiva sintetica', () => {
    const p = clone()
    const ics = 38
    const travel = 6
    // Translacao pura para frente e para baixo, na inclinacao escolhida.
    const t: Vec3 = [0, travel * Math.cos(rad(ics)), -travel * Math.sin(rad(ics))]
    const transform = composeRT([[1, 0, 0], [0, 1, 0], [0, 0, 1]], t)

    const a = analyzeBiteRecord(transform, p, GEOM)
    expect(a.classification).toContain('Protrusiva')
    expect(a.right.sagittalInclinationDeg).toBeCloseTo(ics, 4)
    expect(a.left.sagittalInclinationDeg).toBeCloseTo(ics, 4)
    expect(a.right.travel).toBeCloseTo(travel, 6)
  })

  it('identifica o lado de trabalho e o orbitante numa lateralidade sintetica', () => {
    const p = clone()
    // Rotacao em torno da vertical passando pelo condilo direito: o direito
    // fica parado (trabalho) e o esquerdo orbita.
    const half = p.intercondylarDistance / 2
    const r = rotationAroundAxis([0, 0, 1], rad(-6))
    const pivot: Vec3 = [half, 0, 0]
    const rp = [
      r[0][0] * pivot[0] + r[0][1] * pivot[1] + r[0][2] * pivot[2],
      r[1][0] * pivot[0] + r[1][1] * pivot[1] + r[1][2] * pivot[2],
      r[2][0] * pivot[0] + r[2][1] * pivot[1] + r[2][2] * pivot[2],
    ] as Vec3
    const transform = composeRT(r, [pivot[0] - rp[0], pivot[1] - rp[1], pivot[2] - rp[2]])

    const a = analyzeBiteRecord(transform, p, GEOM)
    expect(a.right.travel).toBeLessThan(0.001)
    expect(a.left.travel).toBeGreaterThan(5)
    expect(a.left.role).toBe('orbiting')
    expect(a.right.role).toBe('working')
    expect(a.classification).toContain('DIREITA')
    expect(a.rotationDeg).toBeCloseTo(6, 4)
  })
})

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

describe('filtro de plausibilidade dos parametros derivados', () => {
  const geom = GEOM
  const p = clone()

  /** Registro sintetico com deslocamento condilar arbitrario. */
  const record = (dRight: Vec3, dLeft: Vec3) => {
    const half = p.intercondylarDistance / 2
    // Ajuste rigido a partir dos alvos dos dois condilos + um terceiro ponto
    // fora do eixo, para fixar a rotacao restante.
    const a = Float64Array.from([half, 0, 0, -half, 0, 0, 0, 0, 50])
    const b = Float64Array.from([
      half + dRight[0], dRight[1], dRight[2],
      -half + dLeft[0], dLeft[1], dLeft[2],
      (dRight[0] + dLeft[0]) / 2, (dRight[1] + dLeft[1]) / 2, 50 + (dRight[2] + dLeft[2]) / 2,
    ])
    return analyzeBiteRecord(kabsch(a, b).matrix, p, geom)
  }

  it('aceita leituras dentro da faixa fisiologica', () => {
    // Lateralidade direita: esquerdo orbita (frente/baixo/medial), direito
    // desliza lateralmente.
    const r = record([0.8, 0, 0], [1.6, 5.5, -3.2])
    const out = suggestParamsFromRecords([r], clone())
    expect(out.rejected).toEqual([])
    expect(out.suspectMounting).toBe(false)
    expect(out.notes.length).toBeGreaterThan(0)
  })

  it('recusa Bennett e ISS impossiveis em vez de escreve-los nas caixas condilares', () => {
    const base = clone()
    // Desvio lateral gigante: e o que uma montagem errada produz.
    const r = record([6.3, 0, 0], [6, 3, -2])
    const out = suggestParamsFromRecords([r], base)

    expect(out.rejected.length).toBeGreaterThan(0)
    expect(out.suspectMounting).toBe(true)
    // Os valores originais tem de permanecer intactos.
    expect(out.params.right.immediateSideShift).toBe(base.right.immediateSideShift)
    expect(out.params.left.bennettAngle).toBeLessThanOrEqual(30)
  })
})

describe('classificacao dos registros pelo desvio lateral', () => {
  const p = clone()
  const half = p.intercondylarDistance / 2
  const build = (dR: Vec3, dL: Vec3) => {
    const a = Float64Array.from([half, 0, 0, -half, 0, 0, 0, 0, 50])
    const b = Float64Array.from([
      half + dR[0], dR[1], dR[2],
      -half + dL[0], dL[1], dL[2],
      (dR[0] + dL[0]) / 2, (dR[1] + dL[1]) / 2, 50 + (dR[2] + dL[2]) / 2,
    ])
    return analyzeBiteRecord(kabsch(a, b).matrix, p, GEOM)
  }

  it('percursos moderadamente desiguais sem desvio lateral ainda sao protrusiva', () => {
    // ICS assimetrica entre os lados produz percursos de comprimento diferente,
    // mas o movimento continua protrusivo: sem desvio latero-lateral, nao ha
    // lado de trabalho.
    const a = build([0, 6, -3], [0, 4.5, -3.9])
    expect(a.classification).toContain('Protrusiva')
    expect(a.right.role).toBe('protrusive')
  })

  it('lateralidade por rotacao pura e reconhecida mesmo sem desvio lateral', () => {
    // Rotacao em torno de um eixo vertical pelo condilo de trabalho: Bennett
    // zero, sem deslocamento corporeo. O desvio medial do orbitante e de
    // segunda ordem, entao so a assimetria dos percursos denuncia o movimento.
    const a = build([0, 0, 0], [0.6, 11.5, 0])
    expect(a.classification).toContain('DIREITA')
    expect(a.left.role).toBe('orbiting')
    expect(a.right.role).toBe('working')
  })

  it('desvio lateral para a direita identifica trabalho a direita', () => {
    const a = build([0.9, 0, 0], [2.0, 5, -3])
    expect(a.classification).toContain('DIREITA')
    expect(a.right.role).toBe('working')
    expect(a.left.role).toBe('orbiting')
  })

  it('desvio lateral para a esquerda identifica trabalho a esquerda', () => {
    const a = build([-2.0, 5, -3], [-0.9, 0, 0])
    expect(a.classification).toContain('ESQUERDA')
    expect(a.left.role).toBe('working')
    expect(a.right.role).toBe('orbiting')
  })

  it('reconhece retrusiva', () => {
    const a = build([0, -0.8, 0.1], [0, -0.8, 0.1])
    expect(a.classification).toContain('Retrusiva')
  })
})

describe('registro de mordida no referencial do articulador', () => {
  // O registro chega em espaco LOCAL do STL. Se ele nao for reconvertido com a
  // matriz de montagem VIGENTE, os angulos condilares ficam presos ao
  // referencial cru do scanner e a montagem deixa de ter qualquer efeito sobre
  // eles — sem que nada no app denuncie.
  const geom: CaseGeometry = { incisalPoint: [0, 100, -45] }
  const p = clone()

  /** Translacao pura ao longo do eixo Y LOCAL do modelo. */
  const localRecord = composeRT([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 6, 0])

  it('a mesma conta em espaco local e no RA sao a identidade quando nao ha montagem', () => {
    const ra = biteRecordToArticulatorFrame(localRecord, IDENTITY4())
    for (let i = 0; i < 16; i++) expect(ra[i]).toBeCloseTo(localRecord[i], 9)
  })

  it('a montagem MUDA as leituras condilares', () => {
    // Montagem que gira o modelo 90 graus: o que era avanco no eixo local
    // passa a ser deslocamento lateral no articulador.
    const montagem = composeRT(rotationAroundAxis([0, 0, 1], Math.PI / 2), [3, -7, 11])

    const semMontagem = analyzeBiteRecord(
      biteRecordToArticulatorFrame(localRecord, IDENTITY4()),
      p,
      geom,
    )
    const comMontagem = analyzeBiteRecord(
      biteRecordToArticulatorFrame(localRecord, montagem),
      p,
      geom,
    )

    // Sem montagem: os condilos avancam (protrusiva pura no eixo Y do RA).
    expect(semMontagem.classification).toContain('Protrusiva')
    expect(semMontagem.right.displacement[1]).toBeCloseTo(6, 6)

    // Com a montagem girada: o mesmo registro vira deslocamento lateral.
    expect(comMontagem.right.displacement[0]).toBeCloseTo(-6, 6)
    expect(comMontagem.right.displacement[1]).toBeCloseTo(0, 6)
    expect(comMontagem.classification).not.toEqual(semMontagem.classification)
  })

  it('a translacao da montagem nao afeta a leitura: so a rotacao importa', () => {
    // Conjugacao M ∘ T ∘ M⁻¹ com T de translacao pura: o resultado depende
    // apenas da parte rotacional de M. Uma montagem que so translada nao pode
    // mudar os angulos condilares.
    const soTranslacao = composeRT([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [42, -18, 7])
    const a = analyzeBiteRecord(biteRecordToArticulatorFrame(localRecord, IDENTITY4()), p, geom)
    const b = analyzeBiteRecord(biteRecordToArticulatorFrame(localRecord, soTranslacao), p, geom)
    expect(b.right.sagittalInclinationDeg).toBeCloseTo(a.right.sagittalInclinationDeg, 9)
    expect(b.right.travel).toBeCloseTo(a.right.travel, 9)
  })

  it('preserva o percurso condilar sob mudanca de referencial', () => {
    // Conjugacao por transformacao rigida preserva comprimentos: o percurso
    // medido nao pode depender de onde o caso foi montado.
    const montagem = composeRT(rotationAroundAxis([0.4, -0.7, 0.6], 1.9), [-30, 55, 12])
    const a = analyzeBiteRecord(biteRecordToArticulatorFrame(localRecord, IDENTITY4()), p, geom)
    const b = analyzeBiteRecord(biteRecordToArticulatorFrame(localRecord, montagem), p, geom)
    expect(b.right.travel).toBeCloseTo(a.right.travel, 6)

    // O angulo sai de um `acos` perto de 1, onde a derivada explode: um erro de
    // 1e-16 no traco vira ~1e-6 grau. O limite abaixo e milhoes de vezes menor
    // que qualquer coisa clinicamente perceptivel.
    expect(Math.abs(b.rotationDeg - a.rotationDeg)).toBeLessThan(1e-4)
  })
})
