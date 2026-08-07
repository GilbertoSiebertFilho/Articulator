import { describe, expect, it } from 'vitest'
import { boundingBox, parseSTL, writeBinarySTL } from './stl'
import { applyMat4, composeRT, kabsch, rad, rotationAroundAxis, type Vec3 } from './linalg'
import { computeSmoothNormals } from './mesh'

/** Tetraedro simples, com normais por face coerentes. */
function tetra(): Float32Array {
  const v: Vec3[] = [
    [0, 0, 0],
    [10, 0, 0],
    [0, 10, 0],
    [0, 0, 10],
  ]
  const faces = [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ]
  const out: number[] = []
  for (const f of faces) for (const i of f) out.push(...v[i])
  return new Float32Array(out)
}

describe('STL binario', () => {
  it('faz ida e volta preservando os vertices', () => {
    const positions = tetra()
    const parsed = parseSTL(writeBinarySTL(positions))
    expect(parsed.format).toBe('binary')
    expect(parsed.triangleCount).toBe(4)
    for (let i = 0; i < positions.length; i++) {
      expect(parsed.positions[i]).toBeCloseTo(positions[i], 5)
    }
  })

  it('aplica a transformacao na exportacao', () => {
    const positions = tetra()
    const m = composeRT(rotationAroundAxis([0, 0, 1], rad(90)), [5, -3, 2])
    const parsed = parseSTL(writeBinarySTL(positions, m))
    for (let i = 0; i < positions.length; i += 3) {
      const expected = applyMat4(m, [positions[i], positions[i + 1], positions[i + 2]])
      for (let k = 0; k < 3; k++) expect(parsed.positions[i + k]).toBeCloseTo(expected[k], 4)
    }
  })

  it('recalcula as normais depois de transformar', () => {
    const m = composeRT(rotationAroundAxis([1, 0, 0], rad(90)), [0, 0, 0])
    const parsed = parseSTL(writeBinarySTL(tetra(), m))
    for (let i = 0; i < parsed.triangleCount; i++) {
      const n = parsed.normals.slice(i * 9, i * 9 + 3)
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 4)
    }
  })

  it('reconhece o fabricante pelo header', () => {
    const parsed = parseSTL(writeBinarySTL(tetra(), undefined, 'www.3shape.com'))
    expect(parsed.scanner).toBe('3Shape (TRIOS)')
  })

  it('rejeita arquivo binario truncado em vez de ler lixo', () => {
    const full = writeBinarySTL(tetra())
    expect(() => parseSTL(full.slice(0, full.byteLength - 30))).toThrow(/truncado/)
  })
})

describe('STL ASCII', () => {
  const ascii = `solid teste
facet normal 0 0 1
  outer loop
    vertex 0 0 0
    vertex 1 0 0
    vertex 0 1 0
  endloop
endfacet
facet normal 0 0 -1
  outer loop
    vertex 0 0 0
    vertex 0 1 0
    vertex 1 0 0
  endloop
endfacet
endsolid teste
`

  it('le triangulos e nome', () => {
    const parsed = parseSTL(new TextEncoder().encode(ascii).buffer as ArrayBuffer)
    expect(parsed.format).toBe('ascii')
    expect(parsed.triangleCount).toBe(2)
    expect(parsed.header).toBe('teste')
    expect(Array.from(parsed.positions.slice(3, 6))).toEqual([1, 0, 0])
  })

  it('nao confunde binario que comeca com "solid" com ASCII', () => {
    // Varios exportadores escrevem "solid" nos 80 bytes de header do binario.
    const parsed = parseSTL(writeBinarySTL(tetra(), undefined, 'solid exportado por um binario'))
    expect(parsed.format).toBe('binary')
    expect(parsed.triangleCount).toBe(4)
  })
})

describe('caixa envolvente', () => {
  it('mede corretamente', () => {
    const b = boundingBox(tetra())
    expect(b.min).toEqual([0, 0, 0])
    expect(b.max).toEqual([10, 10, 10])
    expect(b.size).toEqual([10, 10, 10])
    expect(b.center).toEqual([5, 5, 5])
  })
})

describe('normais suavizadas', () => {
  it('produz vetores unitarios e solda vertices coincidentes', () => {
    const positions = tetra()
    const normals = computeSmoothNormals(positions)
    expect(normals.length).toBe(positions.length)
    for (let i = 0; i < normals.length; i += 3) {
      expect(Math.hypot(normals[i], normals[i + 1], normals[i + 2])).toBeCloseTo(1, 5)
    }
    // O vertice (0,0,0) aparece em 3 faces: soldado, as 3 copias tem a MESMA
    // normal media — que e o que produz o sombreamento suave.
    const occurrences: number[] = []
    for (let i = 0; i < positions.length / 3; i++) {
      if (positions[i * 3] === 0 && positions[i * 3 + 1] === 0 && positions[i * 3 + 2] === 0) {
        occurrences.push(i)
      }
    }
    expect(occurrences.length).toBe(3)
    for (const i of occurrences.slice(1)) {
      for (let k = 0; k < 3; k++) {
        expect(normals[i * 3 + k]).toBeCloseTo(normals[occurrences[0] * 3 + k], 6)
      }
    }
  })
})

describe('Kabsch', () => {
  it('recupera exatamente uma transformacao rigida conhecida', () => {
    const src = tetra()
    const m = composeRT(rotationAroundAxis([0.3, -0.7, 0.5], rad(37)), [12, -8, 4.5])
    const dst = new Float64Array(src.length)
    for (let i = 0; i < src.length; i += 3) {
      const p = applyMat4(m, [src[i], src[i + 1], src[i + 2]])
      dst[i] = p[0]; dst[i + 1] = p[1]; dst[i + 2] = p[2]
    }
    const fit = kabsch(Float64Array.from(src), dst)
    expect(fit.rmsd).toBeLessThan(1e-9)
    expect(fit.angleDeg).toBeCloseTo(37, 6)
    for (let i = 0; i < 16; i++) expect(fit.matrix[i]).toBeCloseTo(m[i], 8)
  })

  it('nunca produz reflexao, mesmo com pontos quase coplanares', () => {
    // Configuracao degenerada: SVD "cru" pode devolver det = -1 aqui.
    const a = Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 1e-7])
    const b = Float64Array.from([0, 0, 0, -1, 0, 0, 0, 1, 0, -1, 1, 1e-7])
    const fit = kabsch(a, b)
    const r = fit.rotation
    const det =
      r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1]) -
      r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0]) +
      r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0])
    expect(det).toBeCloseTo(1, 8)
  })

  it('exige ao menos 3 pares de pontos', () => {
    expect(() => kabsch(Float64Array.from([0, 0, 0, 1, 1, 1]), Float64Array.from([0, 0, 0, 1, 1, 1])))
      .toThrow(/3 pares/)
  })
})

describe('rejeicao de arquivos invalidos', () => {
  it('recusa STL com coordenada NaN em vez de apagar a cena', () => {
    const p = tetra()
    p[7] = NaN
    // O arquivo e estruturalmente valido; so o VALOR e que e invalido.
    expect(() => parseSTL(writeBinarySTL(p))).toThrow(/Coordenada invalida/)
  })

  it('recusa STL com coordenada infinita', () => {
    const p = tetra()
    p[4] = Infinity
    expect(() => parseSTL(writeBinarySTL(p))).toThrow(/Coordenada invalida/)
  })

  it('recusa STL sem nenhum triangulo', () => {
    expect(() => parseSTL(writeBinarySTL(new Float32Array(0)))).toThrow(/nenhum triangulo/)
  })

  it('aponta qual triangulo esta corrompido', () => {
    const p = tetra()
    p[3 * 9 + 2] = NaN // primeiro vertice do 4o triangulo
    expect(() => parseSTL(writeBinarySTL(p))).toThrow(/triangulo 4 de 4/)
  })
})
