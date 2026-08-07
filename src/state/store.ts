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
  kabsch,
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
  biteRecordToArticulatorFrame,
  solvePose,
  suggestParamsFromRecords,
} from '../core/articulator'
import { type MountingParams, DEFAULT_MOUNTING, mountMaxilla } from '../core/mounting'
import { type ContactThresholds, type OcclusalReport, DEFAULT_THRESHOLDS, analyzeOcclusion } from '../core/occlusion'
import {
  type ArticulationDiagnosis,
  diagnoseArticulation,
  judgeBiteFit,
} from '../core/articulation'
import { geomWorker } from './worker-client'

/**
 * Os scanners chamam de "mordida" duas coisas diferentes, e elas pedem
 * tratamentos opostos:
 *
 *  · `biteScan`  varredura vestibular com o paciente ocluido, capturando as
 *                DUAS arcadas de uma vez. E uma malha propria, diferente das
 *                arcadas, e serve para ARTICULAR maxila e mandibula.
 *  · `bite`      a mesma malha mandibular exportada numa posicao excursiva.
 *                Serve para LER a trajetoria condilar do paciente.
 */
export type ModelRole = 'maxilla' | 'mandible' | 'biteScan' | 'bite' | 'unassigned'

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
  /**
   * Transformacao no espaco LOCAL do modelo mandibular, da posicao de
   * referencia para a do registro.
   *
   * Guardada em espaco local DE PROPOSITO. A leitura dos parametros condilares
   * precisa dela no referencial do articulador — T_RA = M ∘ T_local ∘ M⁻¹, com
   * M sendo a matriz da mandibula —, mas M muda a cada montagem. Guardar o
   * resultado ja convertido congelaria o registro na montagem que existia no
   * instante em que ele foi detectado (tipicamente a identidade, porque a
   * deteccao roda ao carregar os arquivos), e todos os angulos condilares
   * ficariam presos ao referencial cru do STL, alheios a montagem.
   */
  transformLocal: Mat4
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

  // --- pares homologos para alinhar as arcadas a varredura de mordida ------
  // Casados por ORDEM: o 1o de `...Arch` corresponde ao 1o de `...Scan`.
  /** Pontos marcados na MAXILA. */
  biteMaxillaArch: Vec3[]
  /** Os mesmos pontos, marcados na varredura de mordida. */
  biteMaxillaScan: Vec3[]
  /** Pontos marcados na MANDIBULA. */
  biteMandibleArch: Vec3[]
  /** Os mesmos pontos, marcados na varredura de mordida. */
  biteMandibleScan: Vec3[]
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
export type MultiPointKey =
  | 'spee'
  | 'wilson'
  | 'occlusalPlane'
  | 'biteMaxillaArch'
  | 'biteMaxillaScan'
  | 'biteMandibleArch'
  | 'biteMandibleScan'

export const MULTI_POINT_KEYS: readonly MultiPointKey[] = [
  'spee',
  'wilson',
  'occlusalPlane',
  'biteMaxillaArch',
  'biteMaxillaScan',
  'biteMandibleArch',
  'biteMandibleScan',
]

/**
 * Em qual modelo cada ponto e marcado.
 *
 * Sem isso, clicar para marcar um ponto da maxila sobre a mandibula registraria
 * a coordenada errada em silencio — e o erro so apareceria muito depois, como
 * uma montagem torta.
 */
export function pickModelIdFor(key: keyof LandmarkSet, s: AppState): string | null {
  if (key === 'biteMaxillaScan' || key === 'biteMandibleScan') {
    return s.models.find((m) => m.role === 'biteScan')?.id ?? null
  }
  if (key === 'biteMaxillaArch' || key.startsWith('maxillary')) return s.maxillaId
  return s.mandibleId
}

export const isMultiPointKey = (k: keyof LandmarkSet): k is MultiPointKey =>
  (MULTI_POINT_KEYS as readonly string[]).includes(k)

export type PickTarget = keyof LandmarkSet | null

/**
 * Em qual modelo cada ponto foi efetivamente marcado.
 *
 * Sem esse vinculo, os pontos sao coordenadas soltas: trocar o papel de um
 * modelo, ou apaga-lo, deixa as marcacoes antigas validas aos olhos do app, que
 * entao monta o modelo NOVO usando coordenadas do ANTIGO — dezenas de
 * milimetros fora do lugar, com log verde de sucesso.
 */
export type LandmarkOwners = Partial<Record<keyof LandmarkSet, string>>

const EMPTY_LANDMARKS: LandmarkSet = {
  maxillaryIncisal: null,
  maxillaryMolarRight: null,
  maxillaryMolarLeft: null,
  mandibularIncisal: null,
  spee: [],
  wilson: [],
  occlusalPlane: [],
  biteMaxillaArch: [],
  biteMaxillaScan: [],
  biteMandibleArch: [],
  biteMandibleScan: [],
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
  landmarkOwners: LandmarkOwners
  pickTarget: PickTarget

  mounting: MountingParams
  mounted: boolean
  articulator: ArticulatorParams
  movement: MovementState
  thresholds: ContactThresholds
  viewMode: ViewMode

  occlusalReport: OcclusalReport | null
  articulation: ArticulationDiagnosis | null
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
  articulateWithBiteScan: (biteScanId?: string) => Promise<void>
  alignBiteByLandmarks: () => Promise<void>
  checkArticulation: () => Promise<void>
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
  landmarkOwners: {},
  pickTarget: null,

  mounting: { ...DEFAULT_MOUNTING },
  mounted: false,
  articulator: structuredClone(DEFAULT_PARAMS),
  movement: { ...REST_MOVEMENT },
  thresholds: { ...DEFAULT_THRESHOLDS },
  viewMode: 'normal',

  occlusalReport: null,
  articulation: null,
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
        const role = guessRole(name, parsed.positions.length, get().models)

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
    await get().checkArticulation()
  },

  removeModel: (id) => {
    void geomWorker.release(id)
    set((s) => {
      const eraArcada = s.maxillaId === id || s.mandibleId === id
      return {
        models: s.models.filter((m) => m.id !== id),
        maxillaId: s.maxillaId === id ? null : s.maxillaId,
        mandibleId: s.mandibleId === id ? null : s.mandibleId,
        biteRecords: s.biteRecords.filter((b) => b.modelId !== id),
        // Tudo o que foi medido SOBRE este modelo morre com ele: manter o laudo
        // oclusal de uma arcada que nao existe mais e pior que nao ter laudo.
        ...dropLandmarksOf(s, id),
        ...(eraArcada
          ? { mounted: false, occlusalReport: null, articulation: null, viewMode: 'normal' as ViewMode }
          : {}),
      }
    })
    if (!get().mandibleId || !get().maxillaId) {
      get().pushLog(
        'warn',
        'Modelo removido: a montagem e o laudo oclusal foram descartados, porque eram ' +
          'medidos sobre ele.',
      )
    }
  },

  updateModel: (id, patch) =>
    set((s) => ({ models: s.models.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),

  setRole: (id, role) =>
    set((s) => {
      const next = {
        models: s.models.map((m) => (m.id === id ? { ...m, role } : m)),
        maxillaId: role === 'maxilla' ? id : s.maxillaId === id ? null : s.maxillaId,
        mandibleId: role === 'mandible' ? id : s.mandibleId === id ? null : s.mandibleId,
      }
      // Os pontos marcados valem para o modelo em que foram marcados. Se o papel
      // mudou, eles deixam de descrever o que o app acha que descrevem.
      const invalidados: Partial<Record<keyof LandmarkSet, true>> = {}
      for (const [key, owner] of Object.entries(s.landmarkOwners)) {
        const k = key as keyof LandmarkSet
        const esperado = pickModelIdFor(k, { ...s, ...next } as AppState)
        if (owner !== esperado) invalidados[k] = true
      }
      if (!Object.keys(invalidados).length) return next

      const landmarks = { ...s.landmarks }
      const owners = { ...s.landmarkOwners }
      for (const key of Object.keys(invalidados) as Array<keyof LandmarkSet>) {
        ;(landmarks as Record<string, unknown>)[key] = isMultiPointKey(key) ? [] : null
        delete owners[key]
      }
      return { ...next, landmarks, landmarkOwners: owners, mounted: false }
    }),

  setLandmark: (target, point) => {
    if (!target) return
    set((s) => {
      const l = { ...s.landmarks }
      if (isMultiPointKey(target)) l[target] = [...l[target], point]
      else l[target] = point
      const owner = pickModelIdFor(target, s)
      return {
        landmarks: l,
        landmarkOwners: owner
          ? { ...s.landmarkOwners, [target]: owner }
          : s.landmarkOwners,
      }
    })
  },

  clearLandmark: (target) =>
    set((s) => {
      const owners = { ...s.landmarkOwners }
      delete owners[target]
      return {
        landmarks: { ...s.landmarks, [target]: isMultiPointKey(target) ? [] : null },
        landmarkOwners: owners,
      }
    }),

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

      // r.matrix leva a referencia (local) para o registro (local). Fica assim,
      // em espaco local: a conversao para o referencial do articulador e feita
      // na hora de analisar, com a matriz de montagem VIGENTE.
      const transformLocal = r.matrix as Mat4

      const record: BiteRecord = {
        id: `b${modelId}`,
        modelId,
        name: model.name,
        transformLocal,
        method: 'correspondencia',
        rmsd: r.rmsd,
        analysis: null,
      }
      set((st) => ({
        biteRecords: [...st.biteRecords.filter((b) => b.modelId !== modelId), record],
        models: st.models.map((m) =>
          m.id === modelId
            ? {
                ...m,
                role: 'bite' as ModelRole,
                matrix: mat4Multiply(reference.matrix, transformLocal),
              }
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

  /**
   * Mede a relacao atual entre as arcadas e guarda o diagnostico.
   *
   * Roda sozinho depois de carregar modelos, montar ou articular — e o que
   * impede o caso de seguir calado para a analise oclusal com duas arcadas que
   * nunca foram postas em relacao uma com a outra.
   */
  checkArticulation: async () => {
    const s = get()
    const maxilla = s.models.find((m) => m.id === s.maxillaId)
    const mandible = s.models.find((m) => m.id === s.mandibleId)
    if (!maxilla || !mandible) {
      set({ articulation: null })
      return
    }
    try {
      const stats = await geomWorker.relationship(
        mandible.id,
        maxilla.id,
        mandible.matrix,
        maxilla.matrix,
      )
      set({ articulation: diagnoseArticulation(stats) })
    } catch (err) {
      s.pushLog('error', err instanceof Error ? err.message : String(err))
    }
  },

  /**
   * Articula maxila e mandibula usando a varredura de mordida.
   *
   * Cada arcada e registrada contra a mordida por registro global — busca
   * multi-hipotese, entao nao exige que os STLs cheguem numa posicao inicial
   * parecida. A composicao das duas poses da a relacao intermaxilar:
   *
   *   mandibula -> mordida -> maxila
   *
   * A maxila NAO se mexe: ela e a referencia. Quem se move e a mandibula (e a
   * propria mordida, que passa a acompanhar a maxila).
   */
  articulateWithBiteScan: async (biteScanId) => {
    const s = get()
    const maxilla = s.models.find((m) => m.id === s.maxillaId)
    const mandible = s.models.find((m) => m.id === s.mandibleId)
    if (!maxilla || !mandible) {
      return s.pushLog('error', 'Defina qual modelo e a MAXILA e qual e a MANDIBULA primeiro.')
    }

    const scan =
      s.models.find((m) => m.id === biteScanId) ??
      s.models.find((m) => m.role === 'biteScan')
    if (!scan) {
      return s.pushLog(
        'error',
        'Nenhuma varredura de mordida carregada. Carregue o STL da mordida e marque o papel ' +
          'dele como "Varredura de mordida" na aba Modelos.',
      )
    }
    if (scan.id === maxilla.id || scan.id === mandible.id) {
      return s.pushLog('error', 'A varredura de mordida precisa ser um terceiro modelo.')
    }

    set({ busy: { label: 'Registrando a maxila na mordida', progress: 0.05 } })
    try {
      const toMaxilla = await fitScanToArch(scan.id, maxilla.id, (p, label) =>
        set({ busy: { label, progress: p * 0.5 } }),
      )
      const toMandible = await fitScanToArch(scan.id, mandible.id, (p, label) =>
        set({ busy: { label, progress: 0.5 + p * 0.5 } }),
      )
      const metodo =
        toMaxilla.viaBusca || toMandible.viaBusca
          ? 'busca automatica'
          : 'refino a partir do referencial do scanner'
      await applyBiteAlignment(get, set, scan, maxilla, mandible, toMaxilla, toMandible, metodo)
    } catch (err) {
      s.pushLog('error', err instanceof Error ? err.message : String(err))
    } finally {
      set({ busy: null })
    }
  },

  /**
   * Articula as arcadas a partir de pares de pontos homologos marcados na
   * varredura de mordida e em cada arcada.
   *
   * E o caminho confiavel, e o que os CADs odontologicos usam. A busca
   * automatica falha quando as malhas se cobrem apenas em parte: o ICP tem
   * bacia de atracao pequena nessa situacao e assenta num minimo local — medido,
   * nao suposto (ver `bite-scan.test.ts`). Tres pontos marcados dao a pose
   * inicial de que o refino precisa.
   */
  alignBiteByLandmarks: async () => {
    const s = get()
    const maxilla = s.models.find((m) => m.id === s.maxillaId)
    const mandible = s.models.find((m) => m.id === s.mandibleId)
    const scan = s.models.find((m) => m.role === 'biteScan')
    if (!maxilla || !mandible || !scan) {
      return s.pushLog(
        'error',
        'Sao necessarios tres modelos: maxila, mandibula e varredura de mordida.',
      )
    }

    const L = s.landmarks
    const pairs: Array<[string, Vec3[], Vec3[]]> = [
      ['Maxila', L.biteMaxillaScan, L.biteMaxillaArch],
      ['Mandibula', L.biteMandibleScan, L.biteMandibleArch],
    ]
    for (const [nome, a, b] of pairs) {
      if (a.length < 3 || b.length < 3) {
        return s.pushLog(
          'error',
          `${nome}: marque ao menos 3 pontos na arcada e os 3 correspondentes na mordida ` +
            `(estao ${b.length} e ${a.length}).`,
        )
      }
      if (a.length !== b.length) {
        return s.pushLog(
          'error',
          `${nome}: o numero de pontos precisa ser igual nos dois lados ` +
            `(${b.length} na arcada, ${a.length} na mordida).`,
        )
      }
    }

    set({ busy: { label: 'Alinhando a maxila pelos pontos', progress: 0.05 } })
    try {
      const seed = (scanPts: Vec3[], archPts: Vec3[]) =>
        kabsch(Float64Array.from(scanPts.flat()), Float64Array.from(archPts.flat()))

      const seedMax = seed(L.biteMaxillaScan, L.biteMaxillaArch)
      const seedMan = seed(L.biteMandibleScan, L.biteMandibleArch)
      s.pushLog(
        'info',
        `Pontos homologos: residuo de ${seedMax.rmsd.toFixed(2)} mm na maxila e ` +
          `${seedMan.rmsd.toFixed(2)} mm na mandibula. Acima de ~1,5 mm, remarque — a marcacao ` +
          `imprecisa limita a precisao final.`,
      )

      const toMaxilla = await geomWorker.refineRegistration(scan.id, maxilla.id, seedMax.matrix)
      set({ busy: { label: 'Alinhando a mandibula pelos pontos', progress: 0.55 } })
      const toMandible = await geomWorker.refineRegistration(scan.id, mandible.id, seedMan.matrix)
      await applyBiteAlignment(get, set, scan, maxilla, mandible, toMaxilla, toMandible, 'pontos homologos')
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

  /**
   * Reconverte cada registro para o referencial do articulador com a montagem
   * VIGENTE e reanalisa. Precisa rodar sempre que a matriz da mandibula muda —
   * montagem, remontagem, articulacao pela mordida —, senao os angulos
   * condilares ficam presos a uma montagem antiga.
   */
  refreshBiteAnalyses: () => {
    const s = get()
    const geom = selectCaseGeometry(s)
    const mandible = s.models.find((m) => m.id === s.mandibleId)
    if (!geom || !mandible) return

    const M = mandible.matrix
    set({
      biteRecords: s.biteRecords.map((b) => ({
        ...b,
        analysis: analyzeBiteRecord(
          biteRecordToArticulatorFrame(b.transformLocal, M),
          s.articulator,
          geom,
        ),
      })),
    })
  },
}))

// ---------------------------------------------------------------------------
// Seletores
// ---------------------------------------------------------------------------

/** Geometria do caso (ponto incisal mandibular no RA), se ja disponivel. */
export function selectCaseGeometry(s: AppState): CaseGeometry | null {
  const { mandibleId, landmarks, models, mounted } = s
  if (!mounted || !mandibleId || !landmarks.mandibularIncisal) return null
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

/**
 * Encaixa a varredura de mordida numa arcada, tentando o caminho barato antes
 * do caro.
 *
 * A ordem importa e vem da pratica: a maioria dos scanners exporta as duas
 * arcadas e a mordida NUM REFERENCIAL COMUM. Nesses casos a posicao em que os
 * arquivos chegaram ja e quase a resposta, e um refino local resolve em
 * decimos de milimetro. Sair direto para a busca global e pior que inutil —
 * ela varre dezenas de poses e pode assentar numa inversao de 180 graus que
 * pontua abaixo do proprio ponto de partida.
 *
 * A busca global so entra quando o refino local nao chega a um encaixe
 * aceitavel, e mesmo assim so vence se pontuar melhor.
 */
async function fitScanToArch(
  scanId: string,
  archId: string,
  onProgress: (fracao: number, label: string) => void,
): Promise<{ matrix: Mat4; inlierFraction: number; rmsd: number; viaBusca: boolean }> {
  onProgress(0.1, 'Refinando o encaixe na mordida')
  const refino = await geomWorker.refineRegistration(scanId, archId, IDENTITY4())
  if (judgeBiteFit('', refino.inlierFraction, refino.rmsd).nivel === 'bom') {
    return { ...refino, viaBusca: false }
  }

  onProgress(0.5, 'Encaixe fraco: procurando a arcada na mordida')
  const busca = await geomWorker.globalRegister(scanId, archId, IDENTITY4())
  const buscaVence =
    busca.inlierFraction > refino.inlierFraction + 1e-6 ||
    (Math.abs(busca.inlierFraction - refino.inlierFraction) <= 1e-6 && busca.rmsd < refino.rmsd)
  return buscaVence ? { ...busca, viaBusca: true } : { ...refino, viaBusca: false }
}

/**
 * Aplica o resultado de um alinhamento pela mordida — comum aos dois caminhos,
 * o automatico e o por pontos homologos.
 *
 * A maxila NAO se move: ela e a referencia da montagem. Quem vai ao lugar e a
 * mandibula, pela composicao das duas poses:
 *
 *   mandibula-local -> mordida-local -> maxila-local
 *
 * Nada e aplicado se o encaixe nao passar no criterio de qualidade: melhor
 * deixar o caso como estava do que move-lo para uma posicao errada com ar de
 * certa.
 */
async function applyBiteAlignment(
  get: () => AppState,
  set: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  scan: ModelEntry,
  maxilla: ModelEntry,
  mandible: ModelEntry,
  toMaxilla: { matrix: Mat4; inlierFraction: number; rmsd: number },
  toMandible: { matrix: Mat4; inlierFraction: number; rmsd: number },
  metodo: string,
): Promise<void> {
  const { pushLog } = get()
  const qMax = judgeBiteFit('Maxila', toMaxilla.inlierFraction, toMaxilla.rmsd)
  const qMan = judgeBiteFit('Mandibula', toMandible.inlierFraction, toMandible.rmsd)
  pushLog(qMax.nivel === 'bom' ? 'ok' : 'warn', qMax.mensagem)
  pushLog(qMan.nivel === 'bom' ? 'ok' : 'warn', qMan.mensagem)

  if (!qMax.aceitavel || !qMan.aceitavel) {
    pushLog(
      'error',
      `Articulacao NAO aplicada (${metodo}): o encaixe contra a mordida ficou fraco demais para ` +
        `ser confiavel. Nada foi movido. Tente o alinhamento por pontos homologos, marcando ` +
        `pontos bem espalhados e faceis de reconhecer nas duas malhas.`,
    )
    return
  }

  const mandibleToMaxilla = mat4Multiply(toMaxilla.matrix, invertRigid(toMandible.matrix))

  set((st) => ({
    models: st.models.map((m) => {
      if (m.id === mandible.id) {
        return { ...m, matrix: mat4Multiply(maxilla.matrix, mandibleToMaxilla), distances: null }
      }
      if (m.id === scan.id) {
        // A mordida acompanha a maxila e sai de cena: ela cobre as faces
        // vestibulares e atrapalha a leitura da oclusao.
        return { ...m, matrix: mat4Multiply(maxilla.matrix, toMaxilla.matrix), visible: false }
      }
      return m
    }),
    occlusalReport: null,
  }))

  pushLog(
    'ok',
    `Arcadas articuladas por ${metodo}, usando "${scan.name}". A varredura foi ocultada — ` +
      `reative-a na aba Modelos para conferir o encaixe visualmente.`,
  )
  await get().checkArticulation()
  // A mandibula mudou de lugar: os registros excursivos precisam ser
  // reconvertidos para o referencial do articulador com a matriz nova.
  get().refreshBiteAnalyses()
  const diag = get().articulation
  if (diag) pushLog(diag.utilizavel ? 'ok' : 'warn', `${diag.titulo}. ${diag.detalhe}`)
}

/** Apaga os pontos que foram marcados no modelo `id`. */
function dropLandmarksOf(s: AppState, id: string): Partial<AppState> {
  const atingidos = (Object.keys(s.landmarkOwners) as Array<keyof LandmarkSet>).filter(
    (k) => s.landmarkOwners[k] === id,
  )
  if (!atingidos.length) return {}
  const landmarks = { ...s.landmarks }
  const owners = { ...s.landmarkOwners }
  for (const k of atingidos) {
    ;(landmarks as Record<string, unknown>)[k] = isMultiPointKey(k) ? [] : null
    delete owners[k]
  }
  return { landmarks, landmarkOwners: owners }
}

function guessRole(name: string, positionCount: number, existing: ModelEntry[]): ModelRole {
  const n = name.toLowerCase()
  const maxilla = existing.find((m) => m.role === 'maxilla')
  const mandible = existing.find((m) => m.role === 'mandible')

  const looksLikeBite = /bite|mordida|oclus|occlus|buccal|vestibular|registr/.test(n)
  // Mesma contagem de vertices que a mandibula de referencia: e a MESMA malha
  // noutra posicao, ou seja, um registro excursivo — nao uma varredura nova.
  const sameMeshAsMandible = !!mandible && mandible.positions.length === positionCount

  // Ingles e portugues: o arquivo chega com o nome que o scanner deu ou com o
  // que o usuario escolheu. "maxil" cobre maxillary e maxila; "mandib" cobre
  // mandibular e mandibula.
  if (/upper|maxil|superior|\bsup\b|\bmax\b/.test(n) && !maxilla) return 'maxilla'

  if (/lower|mandib|inferior|\binf\b|\bmand\b/.test(n)) {
    if (!mandible) return 'mandible'
    return sameMeshAsMandible ? 'bite' : 'biteScan'
  }

  if (looksLikeBite) return sameMeshAsMandible ? 'bite' : 'biteScan'
  return 'unassigned'
}
