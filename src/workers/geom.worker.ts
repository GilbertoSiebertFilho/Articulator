/// <reference lib="webworker" />
/**
 * Worker de geometria pesada.
 *
 * Malhas de scanner intraoral tem 200 a 300 mil triangulos. Construir a BVH,
 * rodar ICP e calcular o campo de distancias no thread principal congelaria a
 * interface por segundos — entao tudo isso vive aqui.
 *
 * As malhas sao registradas uma unica vez (`register`) e ficam com a BVH em
 * cache; as operacoes seguintes so mandam matrizes.
 */

import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { icp as runIcp, detectExactCorrespondence, type ClosestPointHit } from '../core/registration'
import {
  type Mat4,
  type Vec3,
  applyMat4,
  applyMat4Dir,
  invertRigid,
  normalize,
} from '../core/linalg'
import type { IcpOptions } from '../core/registration'

interface Entry {
  positions: Float32Array
  geometry: BufferGeometry
  bvh: MeshBVH
}

const meshes = new Map<string, Entry>()

function register(id: string, positions: Float32Array) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  const bvh = new MeshBVH(geometry, { maxLeafTris: 12 })
  meshes.get(id)?.geometry.dispose()
  meshes.set(id, { positions, geometry, bvh })
}

function requireMesh(id: string): Entry {
  const e = meshes.get(id)
  if (!e) throw new Error(`Malha "${id}" nao registrada no worker.`)
  return e
}

/** Normal da face `faceIndex` de uma malha nao indexada (sopa de triangulos). */
function faceNormal(positions: Float32Array, faceIndex: number, out: Vec3): Vec3 {
  const k = faceIndex * 9
  const ax = positions[k], ay = positions[k + 1], az = positions[k + 2]
  const ux = positions[k + 3] - ax, uy = positions[k + 4] - ay, uz = positions[k + 5] - az
  const vx = positions[k + 6] - ax, vy = positions[k + 7] - ay, vz = positions[k + 8] - az
  let nx = uy * vz - uz * vy
  let ny = uz * vx - ux * vz
  let nz = ux * vy - uy * vx
  const len = Math.hypot(nx, ny, nz) || 1
  out[0] = nx / len; out[1] = ny / len; out[2] = nz / len
  return out
}

const _target = { point: new Vector3(), distance: 0, faceIndex: 0 }
const _query = new Vector3()

/**
 * Consulta de ponto mais proximo COM SINAL. O sinal vem da normal da face mais
 * proxima: se o ponto consultado esta atras dela, ele penetrou a superficie —
 * ou seja, ha interferencia oclusal.
 */
function closestSigned(entry: Entry, p: Vec3, maxDistance: number): (ClosestPointHit & { signed: number }) | null {
  _query.set(p[0], p[1], p[2])
  const hit = entry.bvh.closestPointToPoint(_query, _target, 0, maxDistance)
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

// ---------------------------------------------------------------------------
// Operacoes
// ---------------------------------------------------------------------------

/**
 * Campo de distancias com sinal de cada vertice da malha `sourceId` ate a
 * superficie da malha `targetId`.
 *
 * `sourceMatrix` e `targetMatrix` levam cada malha do seu espaco local ao RA.
 * Em vez de transformar a malha-alvo (cara: invalidaria a BVH), levamos os
 * pontos da fonte para o espaco LOCAL do alvo — a BVH e construida uma vez e
 * serve para qualquer posicao do articulador.
 */
function contactMap(
  sourceId: string,
  targetId: string,
  sourceMatrix: Mat4,
  targetMatrix: Mat4,
  maxDistance: number,
  onProgress: (done: number, total: number) => void,
): Float32Array {
  const source = requireMesh(sourceId)
  const target = requireMesh(targetId)
  const toTargetLocal = invertRigid(targetMatrix)

  const n = source.positions.length / 3
  const out = new Float32Array(n)
  const p: Vec3 = [0, 0, 0]
  const chunk = 20000

  for (let i = 0; i < n; i++) {
    p[0] = source.positions[i * 3]
    p[1] = source.positions[i * 3 + 1]
    p[2] = source.positions[i * 3 + 2]
    const world = applyMat4(sourceMatrix, p)
    const local = applyMat4(toTargetLocal, world)
    const hit = closestSigned(target, local, maxDistance)
    // Sem acerto dentro do raio de busca: marca como "longe", nao como invalido,
    // para a rampa de cores continuar contínua.
    out[i] = hit ? hit.signed : maxDistance
    if ((i & (chunk - 1)) === 0) onProgress(i, n)
  }
  onProgress(n, n)
  return out
}

/**
 * Deslocamento vertical que assenta a mandibula contra a maxila: o equivalente
 * digital de fechar o articulador ate os modelos tocarem.
 *
 * Calculo direto, sem busca: para cada vertice amostrado da mandibula,
 * lanca-se um raio na vertical do articulador contra a maxila. O menor
 * percurso livre entre todos e exatamente o quanto a mandibula pode subir antes
 * do primeiro contato. Vertices que ja estao DENTRO da maxila devolvem valor
 * negativo — o raio e lancado para baixo, medindo o quanto e preciso descer
 * para desvencilhar.
 *
 * Uma versao anterior fazia bisseccao sobre o mapa de contatos completo: dezenas
 * de varreduras de 650 mil vertices cada. Esta faz uma passada amostrada.
 */
function seatOffset(
  sourceId: string,
  targetId: string,
  sourceMatrix: Mat4,
  targetMatrix: Mat4,
  sampleSize: number,
  maxTravel: number,
): { offset: number; samples: number; hits: number } {
  const source = requireMesh(sourceId)
  const target = requireMesh(targetId)
  const toTargetLocal = invertRigid(targetMatrix)

  // Vertical do articulador, expressa no espaco local do alvo (onde vive a BVH).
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

    const near = closestSigned(target, local, maxTravel)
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

// ---------------------------------------------------------------------------
// Protocolo de mensagens
// ---------------------------------------------------------------------------

export type WorkerRequest =
  | { id: number; type: 'register'; meshId: string; positions: Float32Array }
  | { id: number; type: 'release'; meshId: string }
  | {
      id: number
      type: 'contactMap'
      sourceId: string
      targetId: string
      sourceMatrix: Float64Array
      targetMatrix: Float64Array
      maxDistance: number
    }
  | {
      id: number
      type: 'icp'
      sourceId: string
      targetId: string
      /** Matriz que leva a fonte ao espaco LOCAL do alvo. */
      initial: Float64Array
      options?: Partial<IcpOptions>
    }
  | { id: number; type: 'correspondence'; aId: string; bId: string; tolerance?: number }
  | {
      id: number
      type: 'seatOffset'
      sourceId: string
      targetId: string
      sourceMatrix: Float64Array
      targetMatrix: Float64Array
      sampleSize: number
      maxTravel: number
    }

export type WorkerResponse =
  | { id: number; ok: true; type: 'register' }
  | { id: number; ok: true; type: 'release' }
  | { id: number; ok: true; type: 'contactMap'; distances: Float32Array }
  | {
      id: number
      ok: true
      type: 'icp'
      matrix: Float64Array
      iterations: number
      rmsd: number
      pairs: number
      converged: boolean
    }
  | {
      id: number
      ok: true
      type: 'correspondence'
      found: boolean
      matrix: Float64Array | null
      rmsd: number
      maxError: number
      angleDeg: number
      translation: [number, number, number]
      sampled: number
      reason: string
    }
  | { id: number; ok: true; type: 'seatOffset'; offset: number; samples: number; hits: number }
  | { id: number; ok: false; error: string }
  | { id: number; ok: true; type: 'progress'; done: number; total: number }

const ctx = self as unknown as DedicatedWorkerGlobalScope

ctx.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  try {
    switch (req.type) {
      case 'register': {
        register(req.meshId, req.positions)
        ctx.postMessage({ id: req.id, ok: true, type: 'register' } satisfies WorkerResponse)
        break
      }
      case 'release': {
        meshes.get(req.meshId)?.geometry.dispose()
        meshes.delete(req.meshId)
        ctx.postMessage({ id: req.id, ok: true, type: 'release' } satisfies WorkerResponse)
        break
      }
      case 'contactMap': {
        let lastSent = 0
        const distances = contactMap(
          req.sourceId,
          req.targetId,
          req.sourceMatrix as Mat4,
          req.targetMatrix as Mat4,
          req.maxDistance,
          (done, total) => {
            // Limita a taxa de mensagens de progresso: elas competem com o
            // proprio calculo pelo event loop do worker.
            if (done - lastSent < total / 25 && done < total) return
            lastSent = done
            ctx.postMessage({ id: req.id, ok: true, type: 'progress', done, total } satisfies WorkerResponse)
          },
        )
        ctx.postMessage(
          { id: req.id, ok: true, type: 'contactMap', distances } satisfies WorkerResponse,
          [distances.buffer],
        )
        break
      }
      case 'icp': {
        const source = requireMesh(req.sourceId)
        const target = requireMesh(req.targetId)
        const result = runIcp(
          source.positions,
          (p, maxD) => closestSigned(target, p, maxD),
          req.initial as Mat4,
          req.options,
        )
        ctx.postMessage({
          id: req.id,
          ok: true,
          type: 'icp',
          matrix: result.matrix,
          iterations: result.iterations,
          rmsd: result.rmsd,
          pairs: result.pairs,
          converged: result.converged,
        } satisfies WorkerResponse)
        break
      }
      case 'seatOffset': {
        const r = seatOffset(
          req.sourceId,
          req.targetId,
          req.sourceMatrix as Mat4,
          req.targetMatrix as Mat4,
          req.sampleSize,
          req.maxTravel,
        )
        ctx.postMessage({ id: req.id, ok: true, type: 'seatOffset', ...r } satisfies WorkerResponse)
        break
      }
      case 'correspondence': {
        const a = requireMesh(req.aId)
        const b = requireMesh(req.bId)
        const r = detectExactCorrespondence(a.positions, b.positions, req.tolerance)
        ctx.postMessage({
          id: req.id,
          ok: true,
          type: 'correspondence',
          found: r.found,
          matrix: r.fit ? r.fit.matrix : null,
          rmsd: r.fit?.rmsd ?? NaN,
          maxError: r.fit?.maxError ?? NaN,
          angleDeg: r.fit?.angleDeg ?? NaN,
          translation: r.fit ? r.fit.translation : [0, 0, 0],
          sampled: r.sampled,
          reason: r.reason,
        } satisfies WorkerResponse)
        break
      }
    }
  } catch (err) {
    ctx.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies WorkerResponse)
  }
}
