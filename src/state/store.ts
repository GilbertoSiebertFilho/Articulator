/**
 * Estado central do aplicativo.
 *
 * CADEIA DE TRANSFORMACOES — vale a pena ter isto claro na cabeca:
 *
 *   STL local  --(matrix)-->  referencial do articulador (RA)  --(pose)-->  cena
 *
 *   maxila.matrix    = montagem por arco facial / valores medios
 *   mandibula.matrix = maxila.matrix ∘ registroDeMordida
 *                      (registroDeMordida: mandibula local -> maxila local)
 *
 * A maxila fica parada; so a mandibula recebe a `pose` do articulador.
 * Landmarks sao guardados em espaco LOCAL do modelo, para sobreviverem a
 * qualquer remontagem.
 */

import { create } from 'zustand'
import {
  type Mat4,
  type Vec3,
  IDENTITY4,
  applyMat4,
  invertRigid,
  mat4Multiply,
} from '../core/linalg'
import { parseSTL, boundingBox } from '../core/stl'
import {
  type ArticulatorParams,
  type BiteRecordAnalysis,
  type CaseGeometry,
  type MovementState,
  type Pose,
  DEFAULT_PARAMS,
  REST_MOVEMENT,
  analyzeBiteRecord,
  solvePose,
  suggestParamsFromRecords,
} from '../core/articulator'
import { type MountingParams, DEFAULT_MOUNTING, mountMaxilla } from '../core/mounting'
import { type ContactThresholds, type OcclusalReport, DEFAULT_THRESHOLDS, analyzeOcclusion } from '../core/occlusion'
import { geomWorker } from './worker-client'

export type ModelRole = 'maxilla' | 'mandible' | 'bite' | 'unassigned'

export interface ModelEntry {
  id: string
  name: string
  role: ModelRole
  positions: Float32Array
  triangleCount: number
  scanner: string | null
  header: string
  format: 'binary' | 'ascii'
  bbox: ReturnType<typeof boundingBox>
  /** Espaco local do STL -> RA. */
  matrix: Mat4
  visible: boolean
  opacity: number
  color: string
  /** Distancias por vertice ate a arcada antagonista (mapa de contatos). */
  distances: Float32Array | null
}

export interface BiteRecord {
  id: string
  modelId: string
  name: string
  /** Transformacao no RA, da posicao de referencia para a do registro. */
  transformRA: Mat4
  method: 'correspondencia' | 'icp' | 'pontos'
  rmsd: number
  analysis: BiteRecordAnalysis | null
}

export interface LandmarkSet {
  maxillaryIncisal: Vec3 | null
  maxillaryMolarRight: Vec3 | null
  maxillaryMolarLeft: Vec3 | null
  mandibularIncisal: Vec3 | null
  /** Pontos livres para curva de Spee (no modelo mandibular). */
  spee: Vec3[]
  /** Pontos livres para curva de Wilson (no modelo mandibular). */
  wilson: Vec3[]
  /** Pontos livres para ajuste do plano oclusal (no modelo mandibular). */
  occlusalPlane: Vec3[]
}

/**
 * Vec3 e uma tupla, ou seja, tambem e um array — `Array.isArray` nao distingue
 * um ponto de uma lista de pontos. Por isso as chaves sao separadas por tipo no
 * nivel de tipos, e nao por checagem em tempo de execucao.
 */
export type SinglePointKey =
  | 'maxillaryIncisal'
  | 'maxillaryMolarRight'
  | 'maxillaryMolarLeft'
  | 'mandibularIncisal'
export type MultiPointKey = 'spee' | 'wilson' | 'occlusalPlane'

export const MULTI_POINT_KEYS: readonly MultiPointKey[] = ['spee', 'wilson', 'occlusalPlane']

export const isMultiPointKey = (k: keyof LandmarkSet): k is MultiPointKey =>
  (MULTI_POINT_KEYS as readonly string[]).includes(k)

export type PickTarget = keyof LandmarkSet | null

const EMPTY_LANDMARKS: LandmarkSet = {
  maxillaryIncisal: null,
  maxillaryMolarRight: null,
  maxillaryMolarLeft: null,
  mandibularIncisal: null,
  spee: [],
  wilson: [],
  occlusalPlane: [],
}

export interface LogEntry {
  time: number
  level: 'info' | 'ok' | 'warn' | 'error'
  message: string
}

export type ViewMode = 'normal' | 'contatos'

interface AppState {
  models: ModelEntry[]
  maxillaId: string | null
  mandibleId: string | null
  biteRecords: BiteRecord[]
  landmarks: LandmarkSet
  pickTarget: PickTarget

  mounting: MountingParams
  mounted: boolean
  articulator: ArticulatorParams
  movement: MovementState
  thresholds: ContactThresholds
  viewMode: ViewMode

  occlusalReport: OcclusalReport | null
  busy: { label: string; progress: number } | null
  log: LogEntry[]

  showArticulatorRig: boolean
  showCondylarPaths: boolean
  showIncisalPath: boolean
  showLandmarks: boolean

  // --- acoes ---
  addFiles: (files: File[]) => Promise<void>
  removeModel: (id: string) => void
  updateModel: (id: string, patch: Partial<ModelEntry>) => void
  setRole: (id: string, role: ModelRole) => void
  setLandmark: (target: PickTarget, point: Vec3) => void
  clearLandmark: (target: keyof LandmarkSet) => void
  setPickTarget: (t: PickTarget) => void
  setMounting: (patch: Partial<MountingParams>) => void
  applyMounting: () => void
  setArticulator: (patch: DeepPartial<ArticulatorParams>) => void
  setMovement: (patch: Partial<MovementState>) => void
  setThresholds: (patch: Partial<ContactThresholds>) => void
  setViewMode: (m: ViewMode) => void
  toggle: (key: 'showArticulatorRig' | 'showCondylarPaths' | 'showIncisalPath' | 'showLandmarks') => void
  registerBite: (modelId: string) => Promise<void>
  registerByIcp: (sourceId: string, targetId: string) => Promise<void>
  seatModels: () => Promise<void>
  computeContacts: () => Promise<void>
  applyDerivedParams: () => void
  autoDetectBites: () => Promise<void>
  refreshBiteAnalyses: () => void
  pushLog: (level: LogEntry['level'], message: string) => void
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

const PALETTE = ['#e8dcc8', '#cfe3f2', '#f2dfe3', '#d8f0dc', '#efe6f7']

let idCounter = 0
const nextId = () => `m${++idCounter}`

export const useStore = create<AppState>((set, get) => ({
  models: [],
  maxillaId: null,
  mandibleId: null,
  biteRecords: [],
  landmarks: { ...EMPTY_LANDMARKS },
  pickTarget: null,

  mounting: { ...DEFAULT_MOUNTING },
  mounted: false,
  articulator: structuredClone(DEFAULT_PARAMS),
  movement: { ...REST_MOVEMENT },
  thresholds: { ...DEFAULT_THRESHOLDS },
  viewMode: 'normal',

  occlusalReport: null,
  busy: null,
  log: [],

  showArticulatorRig: true,
  showCondylarPaths: true,
  showIncisalPath: true,
  showLandmarks: true,

  pushLog: (level, message) =>
    set((s) => ({ log: [{ time: Date.now(), level, message }, ...s.log].slice(0, 200) })),

  addFiles: async (files) => {
    const { pushLog } = get()
    for (const file of files) {
      try {
        set({ busy: { label: `Lendo ${file.name}`, progress: 0 } })
        const buf = await file.arrayBuffer()
        const parsed = parseSTL(buf)
        const bbox = boundingBox(parsed.positions)

        const id = nextId()
        const name = file.name.replace(/\.stl$/i, '')
        const role = guessRole(name, get().models)

        const entry: ModelEntry = {
          id,
          name,
          role,
          positions: parsed.positions,
          triangleCount: parsed.triangleCount,
          scanner: parsed.scanner,
          header: parsed.header,
          format: parsed.format,
          bbox,
          matrix: IDENTITY4(),
          visible: true,
          opacity: 1,
          color: PALETTE[get().models.length % PALETTE.length],
          distances: null,
        }

        set((s) => {
          const models = [...s.models, entry]
          return {
            models,
            maxillaId: role === 'maxilla' && !s.maxillaId ? id : s.maxillaId,
            mandibleId: role === 'mandible' && !s.mandibleId ? id : s.mandibleId,
          }
        })

        await geomWorker.register(id, parsed.positions)

        const dims = bbox.size.map((v) => v.toFixed(1)).join(' x ')
        pushLog(
          'ok',
          `${name}: ${parsed.triangleCount.toLocaleString('pt-BR')} triangulos, ` +
            `${dims} mm${parsed.scanner ? `, ${parsed.scanner}` : ''}.`,
        )
        if (Math.max(...bbox.size) > 300) {
          pushLog(
            'warn',
            `${name} mede ${Math.max(...bbox.size).toFixed(0)} mm no maior eixo — ` +
              `grande demais para uma arcada. O arquivo pode estar em outra unidade.`,
          )
        }
      } catch (err) {
        pushLog('error', `${file.name}: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        set({ busy: null })
      }
    }
    await get().autoDetectBites()
  },

  removeModel: (id) => {
    void geomWorker.release(id)
    set((s) => ({
      models: s.models.filter((m) => m.id !== id),
      maxillaId: s.maxillaId === id ? null : s.maxillaId,
      mandibleId: s.mandibleId === id ? null : s.mandibleId,
      biteRecords: s.biteRecords.filter((b) => b.modelId !== id),
    }))
  },

  updateModel: (id, patch) =>
    set((s) => ({ models: s.models.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),

  setRole: (id, role) =>
    set((s) => ({
      models: s.models.map((m) => (m.id === id ? { ...m, role } : m)),
      maxillaId: role === 'maxilla' ? id : s.maxillaId === id ? null : s.maxillaId,
      mandibleId: role === 'mandible' ? id : s.mandibleId === id ? null : s.mandibleId,
    })),

  setLandmark: (target, point) => {
    if (!target) return
    set((s) => {
      const l = { ...s.landmarks }
      if (isMultiPointKey(target)) l[target] = [...l[target], point]
      else l[target] = point
      return { landmarks: l }
    })
  },

  clearLandmark: (target) =>
    set((s) => ({
      landmarks: { ...s.landmarks, [target]: isMultiPointKey(target) ? [] : null },
    })),

  setPickTarget: (t) => set({ pickTarget: t }),

  setMounting: (patch) => set((s) => ({ mounting: { ...s.mounting, ...patch } })),

  applyMounting: () => {
    const s = get()
    const { maxillaId, mandibleId, landmarks, mounting, articulator } = s
    if (!maxillaId) return s.pushLog('error', 'Defina qual modelo e a MAXILA antes de montar.')
    const { maxillaryIncisal, maxillaryMolarRight, maxillaryMolarLeft } = landmarks
    if (!maxillaryIncisal || !maxillaryMolarRight || !maxillaryMolarLeft) {
      return s.pushLog(
        'error',
        'Marque os 3 pontos de referencia na maxila: ponto incisal, molar direito e molar esquerdo.',
      )
    }

    const maxilla = s.models.find((m) => m.id === maxillaId)!
    try {
      const result = mountMaxilla(
        {
          incisal: maxillaryIncisal,
          molarRight: maxillaryMolarRight,
          molarLeft: maxillaryMolarLeft,
        },
        articulator.intercondylarDistance,
        mounting,
        maxilla.bbox.center,
      )
      for (const w of result.warnings) s.pushLog('warn', w)

      // A mandibula acompanha a maxila pelo registro de mordida ja embutido na
      // sua matriz atual (relacao mandibula-local -> maxila-local).
      const previousMaxilla = maxilla.matrix
      const delta = mat4Multiply(result.matrix, invertRigid(previousMaxilla))

      set((st) => ({
        mounted: true,
        models: st.models.map((m) => {
          if (m.id === maxillaId) return { ...m, matrix: result.matrix }
          // Todo o resto (mandibula e registros) segue rigidamente a maxila,
          // preservando as relacoes intermaxilares ja estabelecidas.
          return { ...m, matrix: mat4Multiply(delta, m.matrix) }
        }),
      }))

      s.pushLog(
        'ok',
        `Maxila montada: ponto incisal em (${result.incisalPoint.map((v) => v.toFixed(1)).join(', ')}) mm, ` +
          `Bonwill ${mounting.bonwillDistance} mm, plano oclusal ${mounting.occlusalPlaneAngle}°.`,
      )
      if (!mandibleId) s.pushLog('warn', 'Nenhum modelo definido como MANDIBULA.')
      get().refreshBiteAnalyses()
    } catch (err) {
      s.pushLog('error', err instanceof Error ? err.message : String(err))
    }
  },

  setArticulator: (patch) =>
    set((s) => ({
      articulator: {
        ...s.articulator,
        ...patch,
        right: { ...s.articulator.right, ...(patch.right ?? {}) },
        left: { ...s.articulator.left, ...(patch.left ?? {}) },
        incisal: { ...s.articulator.incisal, ...(patch.incisal ?? {}) },
      } as ArticulatorParams,
    })),

  setMovement: (patch) => set((s) => ({ movement: { ...s.movement, ...patch } })),
  setThresholds: (patch) => set((s) => ({ thresholds: { ...s.thresholds, ...patch } })),
  setViewMode: (viewMode) => set({ viewMode }),
  toggle: (key) => set((s) => ({ [key]: !s[key] }) as any),

  /**
   * Registro por correspondencia exata de vertices contra o modelo mandibular
   * de referencia. E o caminho ideal para os "extra bites" do scanner.
   */
  registerBite: async (modelId) => {
    const s = get()
    const { mandibleId } = s
    if (!mandibleId) return s.pushLog('error', 'Defina o modelo MANDIBULAR de referencia primeiro.')
    if (modelId === mandibleId) return s.pushLog('warn', 'Esse ja e o modelo de referencia.')

    const model = s.models.find((m) => m.id === modelId)
    const reference = s.models.find((m) => m.id === mandibleId)
    if (!model || !reference) return

    set({ busy: { label: 'Procurando correspondencia de vertices', progress: 0 } })
    try {
      const r = await geomWorker.correspondence(mandibleId, modelId)
      if (!r.found || !r.matrix) {
        s.pushLog('warn', `${model.name}: ${r.reason}`)
        return
      }

      // r.matrix leva a referencia (local) para o registro (local). Expressa no
      // RA: T_RA = M ∘ T_local ∘ M⁻¹.
      const M = reference.matrix
      const transformRA = mat4Multiply(mat4Multiply(M, r.matrix as Mat4), invertRigid(M))

      const record: BiteRecord = {
        id: `b${modelId}`,
        modelId,
        name: model.name,
        transformRA,
        method: 'correspondencia',
        rmsd: r.rmsd,
        analysis: null,
      }
      set((st) => ({
        biteRecords: [...st.biteRecords.filter((b) => b.modelId !== modelId), record],
        models: st.models.map((m) =>
          m.id === modelId
            ? { ...m, role: 'bite' as ModelRole, matrix: mat4Multiply(transformRA, M) }
            : m,
        ),
      }))
      s.pushLog('ok', `${model.name}: ${r.reason}`)
      get().refreshBiteAnalyses()
    } catch (err) {
      s.pushLog('error', err instanceof Error ? err.message : String(err))
    } finally {
      set({ busy: null })
    }
  },

  /** Refinamento por ICP de um modelo contra outro. */
  registerByIcp: async (sourceId, targetId) => {
    const s = get()
    const source = s.models.find((m) => m.id === sourceId)
    const target = s.models.find((m) => m.id === targetId)
    if (!source || !target) return

    set({ busy: { label: 'Refinando alinhamento (ICP)', progress: 0 } })
    try {
      // O ICP roda no espaco LOCAL do alvo (onde vive a BVH).
      const initial = mat4Multiply(invertRigid(target.matrix), source.matrix)
      const r = await geomWorker.icp(sourceId, targetId, initial)
      const matrix = mat4Multiply(target.matrix, r.matrix as Mat4)
      set((st) => ({
        models: st.models.map((m) => (m.id === sourceId ? { ...m, matrix } : m)),
      }))
      s.pushLog(
        r.converged ? 'ok' : 'warn',
        `ICP ${source.name} -> ${target.name}: RMS ${r.rmsd.toFixed(3)} mm em ` +
          `${r.iterations} iteracoes (${r.pairs} pares)` +
          `${r.converged ? '.' : ' — nao convergiu; verifique a posicao inicial.'}`,
      )
      get().refreshBiteAnalyses()
    } catch (err) {
      s.pushLog('error', err instanceof Error ? err.message : String(err))
    } finally {
      set({ busy: null })
    }
  },

  /**
   * "Assenta" a mandibula contra a maxila: aproxima ao longo da vertical do
   * articulador ate o primeiro contato, sem penetrar.
   *
   * E o equivalente digital de fechar o articulador ate os modelos tocarem —
   * util quando os STLs vieram sem registro de mordida do scanner.
   */
  seatModels: async () => {
    const s = get()
    const { maxillaId, mandibleId } = s
    if (!maxillaId || !mandibleId) {
      return s.pushLog('error', 'Defina maxila e mandibula antes de assentar.')
    }
    const maxilla = s.models.find((m) => m.id === maxillaId)!
    const mandible = s.models.find((m) => m.id === mandibleId)!

    set({ busy: { label: 'Assentando modelos', progress: 0.3 } })
    try {
      const { offset, samples, hits } = await geomWorker.seatOffset(
        mandibleId,
        maxillaId,
        mandible.matrix,
        maxilla.matrix,
      )

      if (hits < samples * 0.02) {
        s.pushLog(
          'error',
          `Apenas ${hits} de ${samples} pontos amostrados encontram a maxila na vertical: as ` +
            `arcadas nao estao sobrepostas. Estabeleca a relacao intermaxilar primeiro ` +
            `(registro de mordida, pontos homologos ou ICP).`,
        )
        return
      }
      if (Math.abs(offset) < 0.01) {
        s.pushLog('warn', 'Os modelos ja estao em contato. Nada a assentar.')
        return
      }

      const shift = IDENTITY4()
      shift[14] = offset
      const matrix = mat4Multiply(shift, mandible.matrix)
      set((st) => ({
        models: st.models.map((m) => (m.id === mandibleId ? { ...m, matrix } : m)),
      }))
      s.pushLog(
        'ok',
        `Modelos assentados: mandibula deslocada ${offset >= 0 ? '+' : ''}${offset.toFixed(2)} mm ` +
          `na vertical ate o primeiro contato (${hits} de ${samples} pontos amostrados).`,
      )
    } catch (err) {
      s.pushLog('error', err instanceof Error ? err.message : String(err))
    } finally {
      set({ busy: null })
    }
  },

  /** Calcula o mapa de contatos na posicao atual do articulador. */
  computeContacts: async () => {
    const s = get()
    const { maxillaId, mandibleId } = s
    if (!maxillaId || !mandibleId) {
      return s.pushLog('error', 'Defina maxila e mandibula para calcular contatos.')
    }
    const maxilla = s.models.find((m) => m.id === maxillaId)!
    const mandible = s.models.find((m) => m.id === mandibleId)!
    const pose = selectPose(s)

    set({ busy: { label: 'Calculando mapa de contatos', progress: 0 } })
    try {
      const sourceMatrix = pose ? mat4Multiply(pose.matrix, mandible.matrix) : mandible.matrix
      const distances = await geomWorker.contactMap(
        mandibleId,
        maxillaId,
        sourceMatrix,
        maxilla.matrix,
        s.thresholds.proximity + 3,
        (done, total) =>
          set({ busy: { label: 'Calculando mapa de contatos', progress: done / total } }),
      )

      // O relatorio usa as posicoes JA no RA, para os centros dos contatos
      // sairem em coordenadas do articulador.
      const world = new Float32Array(mandible.positions.length)
      for (let i = 0; i < mandible.positions.length; i += 3) {
        const p = applyMat4(sourceMatrix, [
          mandible.positions[i],
          mandible.positions[i + 1],
          mandible.positions[i + 2],
        ])
        world[i] = p[0]; world[i + 1] = p[1]; world[i + 2] = p[2]
      }
      const report = analyzeOcclusion(world, distances, s.thresholds)

      set((st) => ({
        occlusalReport: report,
        viewMode: 'contatos',
        models: st.models.map((m) => (m.id === mandibleId ? { ...m, distances } : m)),
      }))

      s.pushLog(
        report.totalInterferenceArea > 0 ? 'warn' : 'ok',
        `${report.spots.length} pontos de contato, area total ${report.totalContactArea.toFixed(1)} mm² ` +
          `(D ${report.balance.right.toFixed(0)}% / E ${report.balance.left.toFixed(0)}%)` +
          (report.maxPenetration > 0
            ? `; penetracao maxima ${report.maxPenetration.toFixed(3)} mm em ` +
              `${report.totalInterferenceArea.toFixed(1)} mm².`
            : '.'),
      )

      // Interferencia generalizada nao e achado clinico: e sinal de que as
      // arcadas nao estao na relacao correta uma com a outra.
      const interferenceShare =
        report.totalContactArea > 0
          ? report.totalInterferenceArea / report.totalContactArea
          : 0
      if (interferenceShare > 0.5 && report.maxPenetration > 0.5) {
        s.pushLog(
          'error',
          `${(interferenceShare * 100).toFixed(0)}% da area em contato esta penetrando, com ate ` +
            `${report.maxPenetration.toFixed(2)} mm de sobreposicao. Isso nao e interferencia ` +
            `oclusal, e falta de registro: as arcadas ainda nao estao na relacao intermaxilar ` +
            `correta. Estabeleca a mordida antes de interpretar os contatos.`,
        )
      }
    } catch (err) {
      s.pushLog('error', err instanceof Error ? err.message : String(err))
    } finally {
      set({ busy: null })
    }
  },

  applyDerivedParams: () => {
    const s = get()
    const analyses = s.biteRecords.map((b) => b.analysis).filter(Boolean) as BiteRecordAnalysis[]
    if (!analyses.length) {
      return s.pushLog('warn', 'Nenhum registro de mordida analisado. Monte o caso e registre as mordidas primeiro.')
    }
    const { params, notes, rejected, suspectMounting } = suggestParamsFromRecords(
      analyses,
      s.articulator,
    )
    set({ articulator: params })
    for (const n of notes) get().pushLog('ok', n)
    for (const r of rejected) get().pushLog('warn', r)
    if (suspectMounting) {
      get().pushLog(
        'error',
        'Varias leituras cairam fora do fisiologicamente possivel. Os parametros derivados ' +
          'dependem de onde estao os condilos, e isso vem da montagem: revise os pontos de ' +
          'referencia maxilares e a transferencia antes de confiar nestes numeros.',
      )
    }
    get().refreshBiteAnalyses()
  },

  /**
   * Registra automaticamente qualquer modelo que seja a mesma malha do
   * mandibular de referencia — que e exatamente como os scanners exportam os
   * registros de mordida adicionais.
   */
  autoDetectBites: async () => {
    const { mandibleId, models, biteRecords } = get()
    if (!mandibleId) return
    const reference = models.find((m) => m.id === mandibleId)
    if (!reference) return

    const candidates = models.filter(
      (m) =>
        m.id !== mandibleId &&
        m.role !== 'maxilla' &&
        m.positions.length === reference.positions.length &&
        !biteRecords.some((b) => b.modelId === m.id),
    )
    for (const c of candidates) await get().registerBite(c.id)
  },

  refreshBiteAnalyses: () => {
    const s = get()
    const geom = selectCaseGeometry(s)
    if (!geom) return
    set({
      biteRecords: s.biteRecords.map((b) => ({
        ...b,
        analysis: analyzeBiteRecord(b.transformRA, s.articulator, geom),
      })),
    })
  },
}))

// ---------------------------------------------------------------------------
// Seletores
// ---------------------------------------------------------------------------

/** Geometria do caso (ponto incisal mandibular no RA), se ja disponivel. */
export function selectCaseGeometry(s: AppState): CaseGeometry | null {
  const { mandibleId, landmarks, models } = s
  if (!mandibleId || !landmarks.mandibularIncisal) return null
  const mandible = models.find((m) => m.id === mandibleId)
  if (!mandible) return null
  return { incisalPoint: applyMat4(mandible.matrix, landmarks.mandibularIncisal) }
}

/** Pose atual da mandibula, ou null se o caso ainda nao esta montado. */
export function selectPose(s: AppState): Pose | null {
  const geom = selectCaseGeometry(s)
  if (!geom) return null
  return solvePose(s.articulator, s.movement, geom)
}

export const selectMaxilla = (s: AppState) => s.models.find((m) => m.id === s.maxillaId) ?? null
export const selectMandible = (s: AppState) => s.models.find((m) => m.id === s.mandibleId) ?? null

// ---------------------------------------------------------------------------

// Se o ambiente nao permitir criar o Web Worker, o motor de geometria cai para
// a thread principal. Continua funcionando; so fica mais lento e a interface
// engasga durante os calculos longos. O usuario merece saber por que.
geomWorker.onFallback = (reason) => {
  useStore
    .getState()
    .pushLog(
      'warn',
      `Web Worker indisponivel (${reason}). Os calculos de geometria vao rodar na thread ` +
        `principal: tudo funciona, mas o mapa de contatos fica mais lento e a interface ` +
        `pode engasgar enquanto ele roda.`,
    )
}

function guessRole(name: string, existing: ModelEntry[]): ModelRole {
  const n = name.toLowerCase()
  const hasMaxilla = existing.some((m) => m.role === 'maxilla')
  const hasMandible = existing.some((m) => m.role === 'mandible')

  if (/upper|maxill|superior|sup\b|max\b/.test(n) && !hasMaxilla) return 'maxilla'
  if (/lower|mandib|inferior|inf\b|mand\b/.test(n)) {
    // Registros extras de mordida sao mandibulares, mas so o primeiro vira a
    // referencia; os demais entram como registros.
    if (/extra|bite\s*[12]|mordida\s*[12]/.test(n) && hasMandible) return 'bite'
    if (!hasMandible) return 'mandible'
    return 'bite'
  }
  if (/bite|mordida|registro/.test(n)) return hasMandible ? 'bite' : 'mandible'
  return 'unassigned'
}
