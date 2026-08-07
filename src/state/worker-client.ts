/**
 * Cliente do worker de geometria: converte o protocolo de mensagens numa API
 * de promessas, com relato de progresso para as operacoes longas.
 */

import type { WorkerRequest, WorkerResponse } from '../workers/geom.worker'
import type { Mat4 } from '../core/linalg'
import type { IcpOptions } from '../core/registration'

type Pending = {
  resolve: (v: any) => void
  reject: (e: Error) => void
  onProgress?: (done: number, total: number) => void
}

/**
 * `Omit` nao distribui sobre uniao: `Omit<A | B, 'id'>` colapsa nas chaves
 * comuns e derruba todo o resto. Esta versao distribui membro a membro.
 */
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never

class GeomWorkerClient {
  private worker: Worker | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1
  private registered = new Set<string>()

  private ensure(): Worker {
    if (this.worker) return this.worker
    const w = new Worker(new URL('../workers/geom.worker.ts', import.meta.url), {
      type: 'module',
    })
    w.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data
      const entry = this.pending.get(msg.id)
      if (!entry) return
      if (!msg.ok) {
        this.pending.delete(msg.id)
        entry.reject(new Error(msg.error))
        return
      }
      if (msg.type === 'progress') {
        entry.onProgress?.(msg.done, msg.total)
        return
      }
      this.pending.delete(msg.id)
      entry.resolve(msg)
    }
    w.onerror = (e) => {
      const err = new Error(`Falha no worker de geometria: ${e.message}`)
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
    }
    this.worker = w
    return w
  }

  private send<T>(
    req: DistributiveOmit<WorkerRequest, 'id'>,
    transfer: Transferable[] = [],
    onProgress?: (done: number, total: number) => void,
  ): Promise<T> {
    const w = this.ensure()
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress })
      w.postMessage({ ...req, id } as WorkerRequest, transfer)
    })
  }

  /**
   * Registra a malha no worker (constroi a BVH). Envia uma COPIA das posicoes:
   * transferir destacaria o buffer que o three.js usa para renderizar.
   */
  async register(meshId: string, positions: Float32Array): Promise<void> {
    const copy = positions.slice()
    await this.send({ type: 'register', meshId, positions: copy }, [copy.buffer])
    this.registered.add(meshId)
  }

  isRegistered(meshId: string) {
    return this.registered.has(meshId)
  }

  async release(meshId: string): Promise<void> {
    if (!this.registered.has(meshId)) return
    await this.send({ type: 'release', meshId })
    this.registered.delete(meshId)
  }

  async contactMap(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    maxDistance: number,
    onProgress?: (done: number, total: number) => void,
  ): Promise<Float32Array> {
    const r = await this.send<{ distances: Float32Array }>(
      {
        type: 'contactMap',
        sourceId,
        targetId,
        sourceMatrix,
        targetMatrix,
        maxDistance,
      },
      [],
      onProgress,
    )
    return r.distances
  }

  async icp(
    sourceId: string,
    targetId: string,
    initial: Mat4,
    options?: Partial<IcpOptions>,
  ) {
    return this.send<{
      matrix: Float64Array
      iterations: number
      rmsd: number
      pairs: number
      converged: boolean
    }>({ type: 'icp', sourceId, targetId, initial, options })
  }

  /** Deslocamento vertical que leva a fonte ao primeiro contato com o alvo. */
  async seatOffset(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    sampleSize = 6000,
    maxTravel = 20,
  ) {
    return this.send<{ offset: number; samples: number; hits: number }>({
      type: 'seatOffset',
      sourceId,
      targetId,
      sourceMatrix,
      targetMatrix,
      sampleSize,
      maxTravel,
    })
  }

  async correspondence(aId: string, bId: string, tolerance?: number) {
    return this.send<{
      found: boolean
      matrix: Float64Array | null
      rmsd: number
      maxError: number
      angleDeg: number
      translation: [number, number, number]
      sampled: number
      reason: string
    }>({ type: 'correspondence', aId, bId, tolerance })
  }
}

export const geomWorker = new GeomWorkerClient()
