/**
 * Cliente do motor de geometria.
 *
 * Prefere o Web Worker — e o que mantem a interface fluida com malhas de 300
 * mil triangulos. Mas nem todo ambiente permite cria-lo: uma pagina publicada
 * sob CSP que bloqueie `blob:`, ou um HTML aberto direto do disco via
 * `file://`, derrubam o worker. Nesses casos cai para o MESMO motor rodando na
 * thread principal, em blocos que devolvem o controle ao event loop.
 *
 * A escolha e feita uma unica vez, por sondagem: cria o worker e espera um
 * `ping`. Falha de CSP costuma aparecer como evento de erro assincrono, nao
 * como excecao no construtor — por isso a sondagem, e nao so um try/catch.
 */

import GeomWorker from '../workers/geom.worker?worker&inline'
import type { WorkerRequest, WorkerResponse } from '../workers/geom.worker'
import type { Mat4 } from '../core/linalg'
import type { IcpOptions } from '../core/registration'
import {
  GeomEngine,
  type GlobalRegisterOptions,
  type GlobalRegisterResult,
  type RelationshipStats,
} from '../core/geom-engine'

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

export type Backend = 'worker' | 'local'

const PROBE_TIMEOUT_MS = 6000

class GeomClient {
  private worker: Worker | null = null
  private engine: GeomEngine | null = null
  private backend: Backend | null = null
  private probing: Promise<Backend> | null = null

  private pending = new Map<number, Pending>()
  private nextId = 1
  private registered = new Set<string>()

  /** Avisado uma unica vez quando o worker nao esta disponivel. */
  onFallback: ((reason: string) => void) | null = null

  // -------------------------------------------------------------------------
  // Escolha do backend
  // -------------------------------------------------------------------------

  private async resolveBackend(): Promise<Backend> {
    if (this.backend) return this.backend
    if (this.probing) return this.probing

    this.probing = (async (): Promise<Backend> => {
      let reason = ''
      try {
        const w = new GeomWorker()
        this.attach(w)
        await this.probe(w)
        this.worker = w
        this.backend = 'worker'
        return 'worker'
      } catch (err) {
        reason = err instanceof Error ? err.message : String(err)
      }

      // Sondagem falhou: descarta o worker e segue na thread principal.
      try {
        this.worker?.terminate()
      } catch {
        /* ja morto */
      }
      this.worker = null
      for (const p of this.pending.values()) p.reject(new Error(reason))
      this.pending.clear()

      this.engine = new GeomEngine()
      this.backend = 'local'
      this.onFallback?.(reason)
      return 'local'
    })()

    return this.probing
  }

  private probe(w: Worker): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('o worker de geometria nao respondeu a tempo'))
      }, PROBE_TIMEOUT_MS)

      this.pending.set(id, {
        resolve: () => { clearTimeout(timer); resolve() },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      try {
        w.postMessage({ id, type: 'ping' } satisfies WorkerRequest)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private attach(w: Worker) {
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
      const err = new Error(
        `worker de geometria indisponivel${e.message ? `: ${e.message}` : ''}`,
      )
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
    }
    w.onmessageerror = () => {
      const err = new Error('mensagem do worker de geometria nao pode ser decodificada')
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
    }
  }

  private send<T>(
    req: DistributiveOmit<WorkerRequest, 'id'>,
    transfer: Transferable[] = [],
    onProgress?: (done: number, total: number) => void,
  ): Promise<T> {
    const w = this.worker
    if (!w) return Promise.reject(new Error('worker de geometria nao inicializado'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress })
      w.postMessage({ ...req, id } as WorkerRequest, transfer)
    })
  }

  /** Cede o controle ao event loop, para a interface respirar entre blocos. */
  private static yieldToUi(): Promise<void> {
    return new Promise((r) => setTimeout(r, 0))
  }

  // -------------------------------------------------------------------------
  // Operacoes
  // -------------------------------------------------------------------------

  /**
   * Registra a malha (constroi a BVH). No caminho do worker envia uma COPIA das
   * posicoes: transferir destacaria o buffer que o three.js usa para renderizar.
   */
  async register(meshId: string, positions: Float32Array): Promise<void> {
    if ((await this.resolveBackend()) === 'worker') {
      const copy = positions.slice()
      await this.send({ type: 'register', meshId, positions: copy }, [copy.buffer])
    } else {
      this.engine!.register(meshId, positions)
      await GeomClient.yieldToUi()
    }
    this.registered.add(meshId)
  }

  isRegistered(meshId: string) {
    return this.registered.has(meshId)
  }

  async release(meshId: string): Promise<void> {
    if (!this.registered.has(meshId)) return
    if ((await this.resolveBackend()) === 'worker') await this.send({ type: 'release', meshId })
    else this.engine!.release(meshId)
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
    if ((await this.resolveBackend()) === 'worker') {
      const r = await this.send<{ distances: Float32Array }>(
        { type: 'contactMap', sourceId, targetId, sourceMatrix, targetMatrix, maxDistance },
        [],
        onProgress,
      )
      return r.distances
    }
    return this.engine!.contactMap(
      sourceId,
      targetId,
      sourceMatrix,
      targetMatrix,
      maxDistance,
      async (done, total) => {
        onProgress?.(done, total)
        await GeomClient.yieldToUi()
      },
    )
  }

  async icp(sourceId: string, targetId: string, initial: Mat4, options?: Partial<IcpOptions>) {
    if ((await this.resolveBackend()) === 'worker') {
      return this.send<{
        matrix: Float64Array
        iterations: number
        rmsd: number
        pairs: number
        converged: boolean
      }>({ type: 'icp', sourceId, targetId, initial, options })
    }
    await GeomClient.yieldToUi()
    return this.engine!.icp(sourceId, targetId, initial, options)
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
    if ((await this.resolveBackend()) === 'worker') {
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
    await GeomClient.yieldToUi()
    return this.engine!.seatOffset(
      sourceId,
      targetId,
      sourceMatrix,
      targetMatrix,
      sampleSize,
      maxTravel,
    )
  }

  /** Estatisticas da relacao espacial entre duas malhas. */
  async relationship(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    sampleSize = 4000,
    maxDistance = 15,
  ): Promise<RelationshipStats> {
    if ((await this.resolveBackend()) === 'worker') {
      return this.send<RelationshipStats>({
        type: 'relationship',
        sourceId,
        targetId,
        sourceMatrix,
        targetMatrix,
        sampleSize,
        maxDistance,
      })
    }
    await GeomClient.yieldToUi()
    return this.engine!.relationship(
      sourceId,
      targetId,
      sourceMatrix,
      targetMatrix,
      sampleSize,
      maxDistance,
    )
  }

  /** Refino a partir de uma pose ja proxima (tipicamente de pontos homologos). */
  async refineRegistration(
    sourceId: string,
    targetId: string,
    initial: Mat4,
    inlierDistance?: number,
  ): Promise<GlobalRegisterResult> {
    if ((await this.resolveBackend()) === 'worker') {
      return this.send<GlobalRegisterResult>({
        type: 'refineRegistration',
        sourceId,
        targetId,
        initial,
        inlierDistance,
      })
    }
    await GeomClient.yieldToUi()
    return this.engine!.refineRegistration(sourceId, targetId, initial, inlierDistance)
  }

  /** Registro global multi-hipotese: nao depende de alinhamento inicial bom. */
  async globalRegister(
    sourceId: string,
    targetId: string,
    initial: Mat4,
    options?: GlobalRegisterOptions,
  ): Promise<GlobalRegisterResult> {
    if ((await this.resolveBackend()) === 'worker') {
      return this.send<GlobalRegisterResult>({
        type: 'globalRegister',
        sourceId,
        targetId,
        initial,
        options,
      })
    }
    await GeomClient.yieldToUi()
    return this.engine!.globalRegister(sourceId, targetId, initial, options)
  }

  async correspondence(aId: string, bId: string, tolerance?: number) {
    if ((await this.resolveBackend()) === 'worker') {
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
    await GeomClient.yieldToUi()
    return this.engine!.correspondence(aId, bId, tolerance)
  }
}

export const geomWorker = new GeomClient()
