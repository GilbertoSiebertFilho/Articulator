/// <reference lib="webworker" />
/**
 * Worker de geometria: invólucro de mensagens sobre o `GeomEngine`.
 *
 * Toda a matematica vive em `core/geom-engine.ts`, porque as mesmas operacoes
 * precisam rodar tambem na thread principal quando o ambiente nao permite criar
 * o worker (CSP que bloqueia `blob:`, pagina aberta via `file://`).
 */

import {
  GeomEngine,
  type GlobalRegisterOptions,
  type GlobalRegisterResult,
  type RelationshipStats,
} from '../core/geom-engine'
import type { Mat4 } from '../core/linalg'
import type { IcpOptions } from '../core/registration'

const engine = new GeomEngine()

export type WorkerRequest =
  | { id: number; type: 'ping' }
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
      type: 'relationship'
      sourceId: string
      targetId: string
      sourceMatrix: Float64Array
      targetMatrix: Float64Array
      sampleSize: number
      maxDistance: number
    }
  | {
      id: number
      type: 'refineRegistration'
      sourceId: string
      targetId: string
      initial: Float64Array
      inlierDistance?: number
    }
  | {
      id: number
      type: 'globalRegister'
      sourceId: string
      targetId: string
      initial: Float64Array
      options?: GlobalRegisterOptions
    }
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
  | { id: number; ok: true; type: 'ping' }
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
  | ({ id: number; ok: true; type: 'relationship' } & RelationshipStats)
  | ({ id: number; ok: true; type: 'globalRegister' } & GlobalRegisterResult)
  | ({ id: number; ok: true; type: 'refineRegistration' } & GlobalRegisterResult)
  | { id: number; ok: true; type: 'progress'; done: number; total: number }
  | { id: number; ok: false; error: string }

const ctx = self as unknown as DedicatedWorkerGlobalScope
const post = (msg: WorkerResponse, transfer?: Transferable[]) =>
  transfer ? ctx.postMessage(msg, transfer) : ctx.postMessage(msg)

ctx.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  try {
    switch (req.type) {
      case 'ping':
        post({ id: req.id, ok: true, type: 'ping' })
        break

      case 'register':
        engine.register(req.meshId, req.positions)
        post({ id: req.id, ok: true, type: 'register' })
        break

      case 'release':
        engine.release(req.meshId)
        post({ id: req.id, ok: true, type: 'release' })
        break

      case 'contactMap': {
        // Limita a taxa de mensagens de progresso: elas competem com o proprio
        // calculo pelo event loop do worker.
        let lastSent = 0
        const distances = await engine.contactMap(
          req.sourceId,
          req.targetId,
          req.sourceMatrix as Mat4,
          req.targetMatrix as Mat4,
          req.maxDistance,
          (done, total) => {
            if (done - lastSent < total / 25 && done < total) return
            lastSent = done
            post({ id: req.id, ok: true, type: 'progress', done, total })
          },
        )
        post({ id: req.id, ok: true, type: 'contactMap', distances }, [distances.buffer])
        break
      }

      case 'icp': {
        const r = await engine.icp(req.sourceId, req.targetId, req.initial as Mat4, req.options)
        post({ id: req.id, ok: true, type: 'icp', ...r })
        break
      }

      case 'correspondence': {
        const r = engine.correspondence(req.aId, req.bId, req.tolerance)
        post({ id: req.id, ok: true, type: 'correspondence', ...r })
        break
      }

      case 'relationship': {
        const r = await engine.relationship(
          req.sourceId,
          req.targetId,
          req.sourceMatrix as Mat4,
          req.targetMatrix as Mat4,
          req.sampleSize,
          req.maxDistance,
        )
        post({ id: req.id, ok: true, type: 'relationship', ...r })
        break
      }

      case 'refineRegistration': {
        const r = await engine.refineRegistration(
          req.sourceId,
          req.targetId,
          req.initial as Mat4,
          req.inlierDistance,
        )
        post({ id: req.id, ok: true, type: 'refineRegistration', ...r })
        break
      }

      case 'globalRegister': {
        const r = await engine.globalRegister(
          req.sourceId,
          req.targetId,
          req.initial as Mat4,
          req.options,
        )
        post({ id: req.id, ok: true, type: 'globalRegister', ...r })
        break
      }

      case 'seatOffset': {
        const r = await engine.seatOffset(
          req.sourceId,
          req.targetId,
          req.sourceMatrix as Mat4,
          req.targetMatrix as Mat4,
          req.sampleSize,
          req.maxTravel,
        )
        post({ id: req.id, ok: true, type: 'seatOffset', ...r })
        break
      }
    }
  } catch (err) {
    post({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}
