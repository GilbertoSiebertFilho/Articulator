/**
 * Motor de geometria pesada: BVH, campo de distancias, assentamento, ICP e
 * correspondencia de vertices.
 *
 * Vive fora do worker de proposito. As mesmas operacoes precisam rodar em dois
 * lugares:
 *
 *   · dentro do Web Worker, que e o caminho normal e mantem a interface fluida;
 *   · na thread principal, quando o ambiente nao permite criar o worker — uma
 *     pagina publicada sob CSP restritiva que bloqueie `blob:`, ou um HTML
 *     aberto direto do disco via `file://`.
 *
 * Por isso as operacoes longas sao `async` e chamam `onChunk` a cada bloco de
 * vertices: no worker isso so relata progresso; na thread principal, tambem
 * devolve o controle ao event loop para a interface nao congelar.
 */

import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import {
  icp as runIcp,
  detectExactCorrespondence,
  type ClosestPointHit,
  type IcpOptions,
} from './registration'
import { type Mat4, type Vec3, applyMat4, applyMat4Dir, invertRigid, normalize } from './linalg'

interface Entry {
  positions: Float32Array
  geometry: BufferGeometry
  bvh: MeshBVH
}

/** Chamado a cada bloco processado; pode devolver o controle ao event loop. */
export type ChunkCallback = (done: number, total: number) => void | Promise<void>

const CHUNK = 16384

export interface SeatResult {
  offset: number
  samples: number
  hits: number
}

export interface IcpSummary {
  matrix: Float64Array
  iterations: number
  rmsd: number
  pairs: number
  converged: boolean
}

export interface CorrespondenceSummary {
  found: boolean
  matrix: Float64Array | null
  rmsd: number
  maxError: number
  angleDeg: number
  translation: [number, number, number]
  sampled: number
  reason: string
}

export class GeomEngine {
  private meshes = new Map<string, Entry>()
  private readonly target = { point: new Vector3(), distance: 0, faceIndex: 0 }
  private readonly query = new Vector3()

  register(id: string, positions: Float32Array): void {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    const bvh = new MeshBVH(geometry, { maxLeafTris: 12 })
    this.meshes.get(id)?.geometry.dispose()
    this.meshes.set(id, { positions, geometry, bvh })
  }

  release(id: string): void {
    this.meshes.get(id)?.geometry.dispose()
    this.meshes.delete(id)
  }

  private require(id: string): Entry {
    const e = this.meshes.get(id)
    if (!e) throw new Error(`Malha "${id}" nao registrada no motor de geometria.`)
    return e
  }

  /**
   * Consulta de ponto mais proximo COM SINAL. O sinal vem da normal da face
   * mais proxima: se o ponto consultado esta atras dela, ele penetrou a
   * superficie — ou seja, ha interferencia oclusal.
   */
  private closestSigned(
    entry: Entry,
    p: Vec3,
    maxDistance: number,
  ): (ClosestPointHit & { signed: number }) | null {
    this.query.set(p[0], p[1], p[2])
    const hit = entry.bvh.closestPointToPoint(this.query, this.target, 0, maxDistance)
    if (!hit) return null
    const n: Vec3 = [0, 0, 0]
    faceNormal(entry.positions, hit.faceIndex, n)
    const dx = p[0] - hit.point.x, dy = p[1] - hit.point.y, dz = p[2] - hit.point.z
    const side = dx * n[0] + dy * n[1] + dz * n[2]
    return {
      point: [hit.point.x, hit.point.y, hit.point.z],
      normal: n,
      distance: hit.distance,
      signed: side < 0 ? -hit.distance : hit.distance,
    }
  }

  /**
   * Campo de distancias com sinal de cada vertice de `sourceId` ate a
   * superficie de `targetId`.
   *
   * As matrizes levam cada malha do seu espaco local ao referencial do
   * articulador. Em vez de transformar a malha-alvo (caro: invalidaria a BVH),
   * os pontos da fonte sao levados ao espaco LOCAL do alvo — a BVH e construida
   * uma vez e serve para qualquer posicao do articulador.
   */
  async contactMap(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    maxDistance: number,
    onChunk?: ChunkCallback,
  ): Promise<Float32Array> {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const toTargetLocal = invertRigid(targetMatrix)

    const n = source.positions.length / 3
    const out = new Float32Array(n)
    const p: Vec3 = [0, 0, 0]

    for (let i = 0; i < n; i++) {
      p[0] = source.positions[i * 3]
      p[1] = source.positions[i * 3 + 1]
      p[2] = source.positions[i * 3 + 2]
      const local = applyMat4(toTargetLocal, applyMat4(sourceMatrix, p))
      const hit = this.closestSigned(target, local, maxDistance)
      // Sem acerto dentro do raio de busca: marca como "longe", nao como
      // invalido, para a rampa de cores continuar continua.
      out[i] = hit ? hit.signed : maxDistance
      if (onChunk && i > 0 && i % CHUNK === 0) await onChunk(i, n)
    }
    await onChunk?.(n, n)
    return out
  }

  /**
   * Deslocamento vertical que assenta a mandibula contra a maxila: o
   * equivalente digital de fechar o articulador ate os modelos tocarem.
   *
   * Calculo direto, sem busca: para cada vertice amostrado da mandibula,
   * lanca-se um raio na vertical do articulador contra a maxila. O menor
   * percurso livre entre todos e exatamente o quanto a mandibula pode subir
   * antes do primeiro contato. Vertices que ja estao DENTRO da maxila devolvem
   * valor negativo — o raio vai para baixo, medindo o quanto e preciso descer
   * para desvencilhar.
   */
  seatOffset(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    sampleSize: number,
    maxTravel: number,
  ): SeatResult {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const toTargetLocal = invertRigid(targetMatrix)

    // Vertical do articulador, no espaco local do alvo (onde vive a BVH).
    const up = normalize(applyMat4Dir(toTargetLocal, [0, 0, 1]))
    const down: Vec3 = [-up[0], -up[1], -up[2]]

    const n = source.positions.length / 3
    const stride = Math.max(1, Math.floor(n / Math.max(1, sampleSize)))
    const ray = new Ray()
    const p: Vec3 = [0, 0, 0]

    let offset = Infinity
    let samples = 0
    let hits = 0

    for (let i = 0; i < n; i += stride) {
      p[0] = source.positions[i * 3]
      p[1] = source.positions[i * 3 + 1]
      p[2] = source.positions[i * 3 + 2]
      const local = applyMat4(toTargetLocal, applyMat4(sourceMatrix, p))
      samples++

      const near = this.closestSigned(target, local, maxTravel)
      if (!near) continue

      const dir = near.signed < 0 ? down : up
      ray.origin.set(local[0], local[1], local[2])
      ray.direction.set(dir[0], dir[1], dir[2])
      const hit = target.bvh.raycastFirst(ray, DoubleSide)
      if (!hit || hit.distance > maxTravel) continue

      hits++
      const travel = near.signed < 0 ? -hit.distance : hit.distance
      if (travel < offset) offset = travel
    }

    return { offset: Number.isFinite(offset) ? offset : 0, samples, hits }
  }

  icp(
    sourceId: string,
    targetId: string,
    initial: Mat4,
    options?: Partial<IcpOptions>,
  ): IcpSummary {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const r = runIcp(
      source.positions,
      (p, maxD) => this.closestSigned(target, p, maxD),
      initial,
      options,
    )
    return {
      matrix: r.matrix,
      iterations: r.iterations,
      rmsd: r.rmsd,
      pairs: r.pairs,
      converged: r.converged,
    }
  }

  correspondence(aId: string, bId: string, tolerance?: number): CorrespondenceSummary {
    const a = this.require(aId)
    const b = this.require(bId)
    const r = detectExactCorrespondence(a.positions, b.positions, tolerance)
    return {
      found: r.found,
      matrix: r.fit ? r.fit.matrix : null,
      rmsd: r.fit?.rmsd ?? NaN,
      maxError: r.fit?.maxError ?? NaN,
      angleDeg: r.fit?.angleDeg ?? NaN,
      translation: r.fit ? r.fit.translation : [0, 0, 0],
      sampled: r.sampled,
      reason: r.reason,
    }
  }
}

/** Normal da face `faceIndex` de uma malha nao indexada (sopa de triangulos). */
function faceNormal(positions: Float32Array, faceIndex: number, out: Vec3): Vec3 {
  const k = faceIndex * 9
  const ax = positions[k], ay = positions[k + 1], az = positions[k + 2]
  const ux = positions[k + 3] - ax, uy = positions[k + 4] - ay, uz = positions[k + 5] - az
  const vx = positions[k + 6] - ax, vy = positions[k + 7] - ay, vz = positions[k + 8] - az
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const len = Math.hypot(nx, ny, nz) || 1
  out[0] = nx / len; out[1] = ny / len; out[2] = nz / len
  return out
}
