/**
 * Visualizador 3D: cena, modelos, articulador virtual, trajetorias e marcacao
 * de pontos de referencia.
 *
 * O three.js e conduzido de forma imperativa, fora do ciclo de render do React
 * — o React so publica o estado, e este componente reconcilia a cena. Com
 * malhas de 300 mil triangulos, recriar objetos a cada render seria inviavel.
 */

import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  useStore,
  selectPose,
  isMultiPointKey,
  pickModelIdFor,
  type ModelEntry,
  type LandmarkSet,
} from '../state/store'
import { ArticulatorRig, makePathLine, setPathPoints } from './rig'
import { computeSmoothNormals } from '../core/mesh'
import { buildColorAttribute } from '../core/occlusion'
import { traceCondylePath, traceIncisalPath } from '../core/articulator'
import { applyMat4, type Mat4, type Vec3 } from '../core/linalg'

export type CameraPreset = 'frontal' | 'direita' | 'esquerda' | 'oclusal' | 'posterior' | 'obliqua'

/**
 * Direcoes de visada, em coordenadas do RA. A distancia nao entra aqui: e
 * calculada a partir do que esta em cena, para o enquadramento funcionar tanto
 * com o caso ja montado no articulador quanto com STLs ainda nas coordenadas
 * cruas do scanner.
 */
const PRESET_DIRECTIONS: Record<CameraPreset, [number, number, number]> = {
  frontal: [0, 1, 0.05],
  direita: [1, 0.15, 0.05],
  esquerda: [-1, 0.15, 0.05],
  oclusal: [0, 0.2, 1],
  posterior: [0, -1, 0.05],
  obliqua: [0.6, 0.65, 0.45],
}

interface MeshRecord {
  mesh: THREE.Mesh
  material: THREE.MeshStandardMaterial
  positionsRef: Float32Array
  colorAttached: boolean
}

export function Viewer({ preset }: { preset: { value: CameraPreset; nonce: number } }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const apiRef = useRef<SceneApi | null>(null)

  // --- montagem unica da cena ---------------------------------------------
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const api = new SceneApi(host)
    apiRef.current = api

    const unsubscribe = useStore.subscribe((state) => api.sync(state))
    api.sync(useStore.getState())

    return () => {
      unsubscribe()
      api.dispose()
      apiRef.current = null
    }
  }, [])

  // --- presets de camera ---------------------------------------------------
  useEffect(() => {
    apiRef.current?.setPreset(preset.value)
  }, [preset.nonce, preset.value])

  return <div ref={hostRef} className="viewer" />
}

// ---------------------------------------------------------------------------

type StoreState = ReturnType<typeof useStore.getState>

class SceneApi {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private raycaster = new THREE.Raycaster()
  private rig = new ArticulatorRig()

  private meshes = new Map<string, MeshRecord>()
  private landmarkGroup = new THREE.Group()
  private pathGroup = new THREE.Group()
  private paths: Record<string, THREE.Line> = {}

  private frame = 0
  private resizeObserver: ResizeObserver
  private lastState: StoreState | null = null
  private lastPreset: CameraPreset = 'obliqua'
  private disposed = false

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    // `updateStyle = false`: o tamanho de EXIBICAO do canvas fica por conta do
    // CSS (100% do container). Se o three.js escrevesse largura e altura no
    // style inline, o canvas passaria a ditar o tamanho minimo da celula do
    // grid e a barra lateral seria empurrada para baixo do rodape.
    this.renderer.setSize(host.clientWidth || 800, host.clientHeight || 600, false)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    host.appendChild(this.renderer.domElement)

    this.scene.background = new THREE.Color(0x11151f)

    this.camera = new THREE.PerspectiveCamera(
      35,
      (host.clientWidth || 800) / (host.clientHeight || 600),
      1,
      2000,
    )
    // O RA tem Z para cima; alinhar a camera evita conversao em todo o resto.
    this.camera.up.set(0, 0, 1)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.12
    this.setPreset('obliqua')

    this.setupLights()
    this.scene.add(this.rig.group, this.landmarkGroup, this.pathGroup)
    this.buildPaths()

    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp)
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(host)

    this.animate()
  }

  private setupLights() {
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.55))
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(80, 160, 140)
    const fill = new THREE.DirectionalLight(0xa8c4ff, 0.7)
    fill.position.set(-120, -60, 60)
    const rim = new THREE.DirectionalLight(0xffe0b0, 0.5)
    rim.position.set(0, -140, -90)
    this.scene.add(key, fill, rim)
  }

  private buildPaths() {
    this.paths.condyleRight = makePathLine(0x4c8bf5)
    this.paths.condyleLeft = makePathLine(0x4c8bf5)
    this.paths.condyleRightLat = makePathLine(0x50d0a0, true)
    this.paths.condyleLeftLat = makePathLine(0x50d0a0, true)
    this.paths.incisalProtrusive = makePathLine(0xf5a623)
    this.paths.incisalRight = makePathLine(0xe86a92)
    this.paths.incisalLeft = makePathLine(0xe86a92)
    this.paths.incisalOpening = makePathLine(0x9d7bf5, true)
    for (const line of Object.values(this.paths)) this.pathGroup.add(line)
  }

  // -------------------------------------------------------------------------

  /**
   * Aponta a camera na direcao pedida e enquadra o que estiver em cena.
   *
   * O enquadramento e calculado, nao fixo: antes da montagem os STLs estao nas
   * coordenadas cruas do scanner (que podem estar em qualquer lugar), e depois
   * dela passam ao referencial do articulador. Uma posicao de camera fixa
   * mostraria uma tela vazia em metade dos casos.
   */
  setPreset(p: CameraPreset) {
    this.lastPreset = p
    const dir = new THREE.Vector3(...PRESET_DIRECTIONS[p]).normalize()
    const { center, radius } = this.contentBounds()
    // Distancia que faz a esfera do conteudo caber no menor angulo de visao.
    const vFov = (this.camera.fov * Math.PI) / 180
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect)
    const distance = (radius * 1.25) / Math.sin(Math.min(vFov, hFov) / 2)

    this.controls.target.copy(center)
    this.camera.position.copy(center).addScaledVector(dir, distance)
    this.camera.near = Math.max(0.5, distance - radius * 3)
    this.camera.far = distance + radius * 6
    this.camera.updateProjectionMatrix()
    this.controls.update()
  }

  /** Esfera envolvente do conteudo visivel, com um fallback util a cena vazia. */
  private contentBounds(): { center: THREE.Vector3; radius: number } {
    const box = new THREE.Box3()
    let any = false
    for (const rec of this.meshes.values()) {
      if (!rec.mesh.visible) continue
      rec.mesh.updateMatrixWorld(true)
      const b = new THREE.Box3().setFromObject(rec.mesh)
      if (b.isEmpty()) continue
      box.union(b)
      any = true
    }
    if (!any) {
      // Cena vazia: enquadra o proprio articulador, que sempre esta la.
      return { center: new THREE.Vector3(0, 45, -30), radius: 90 }
    }
    const center = box.getCenter(new THREE.Vector3())
    return { center, radius: Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5) }
  }

  private resize() {
    const w = this.host.clientWidth
    const h = this.host.clientHeight
    if (!w || !h) return
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  private animate = () => {
    if (this.disposed) return
    this.frame = requestAnimationFrame(this.animate)
    this.controls.update()
    this.renderer.render(this.scene, this.camera)
  }

  // -------------------------------------------------------------------------
  // Reconciliacao com o estado
  // -------------------------------------------------------------------------

  sync(state: StoreState) {
    const prev = this.lastState
    this.lastState = state

    const added = this.syncMeshes(state, prev)
    this.syncTransforms(state)
    this.syncLandmarks(state)
    this.syncPaths(state)

    // Reenquadra quando a cena muda de forma: modelo novo (que chega nas
    // coordenadas cruas do scanner) ou montagem aplicada (que leva tudo para o
    // referencial do articulador). Sem isso, o usuario abre um STL e ve preto.
    if (added || state.mounted !== (prev?.mounted ?? false)) {
      this.setPreset(this.lastPreset)
    }

    const pose = selectPose(state)
    const mandible = state.models.find((m) => m.id === state.mandibleId)
    const incisalRest =
      mandible && state.landmarks.mandibularIncisal
        ? toVector3(applyMat4(mandible.matrix, state.landmarks.mandibularIncisal))
        : null
    this.rig.group.visible = state.showArticulatorRig
    this.rig.update(state.articulator, pose, incisalRest)

    this.renderer.domElement.style.cursor = state.pickTarget ? 'crosshair' : 'grab'
  }

  /** Devolve true se alguma malha nova entrou na cena. */
  private syncMeshes(state: StoreState, prev: StoreState | null): boolean {
    let added = false
    // remove os que sumiram
    for (const [id, rec] of this.meshes) {
      if (!state.models.some((m) => m.id === id)) {
        this.scene.remove(rec.mesh)
        rec.mesh.geometry.dispose()
        rec.material.dispose()
        this.meshes.delete(id)
      }
    }

    for (const model of state.models) {
      let rec = this.meshes.get(model.id)
      if (!rec) {
        rec = this.createMesh(model)
        this.meshes.set(model.id, rec)
        this.scene.add(rec.mesh)
        added = true
      }

      const prevModel = prev?.models.find((m) => m.id === model.id)
      rec.mesh.visible = model.visible
      rec.material.opacity = model.opacity
      rec.material.transparent = model.opacity < 1
      rec.material.depthWrite = model.opacity >= 1

      const showContacts = state.viewMode === 'contatos' && !!model.distances
      if (showContacts) {
        const thresholdsChanged =
          prev?.thresholds.contact !== state.thresholds.contact ||
          prev?.thresholds.proximity !== state.thresholds.proximity
        if (!rec.colorAttached || prevModel?.distances !== model.distances || thresholdsChanged) {
          const colors = buildColorAttribute(model.distances!, state.thresholds)
          rec.mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
          rec.colorAttached = true
        }
        rec.material.vertexColors = true
        rec.material.color.set(0xffffff)
      } else if (rec.material.vertexColors) {
        rec.material.vertexColors = false
        rec.material.color.set(model.color)
      } else {
        rec.material.color.set(model.color)
      }
      rec.material.needsUpdate = true
    }
    return added
  }

  private createMesh(model: ModelEntry): MeshRecord {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(model.positions, 3))
    geometry.setAttribute(
      'normal',
      new THREE.BufferAttribute(computeSmoothNormals(model.positions), 3),
    )
    geometry.computeBoundingSphere()

    const material = new THREE.MeshStandardMaterial({
      color: model.color,
      roughness: 0.55,
      metalness: 0.02,
      side: THREE.DoubleSide,
      flatShading: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = model.id
    mesh.matrixAutoUpdate = false
    return { mesh, material, positionsRef: model.positions, colorAttached: false }
  }

  /**
   * Posiciona cada modelo. A maxila fica na sua matriz de montagem; a
   * mandibula e os registros recebem a pose do articulador por cima.
   */
  private syncTransforms(state: StoreState) {
    const pose = selectPose(state)
    for (const model of state.models) {
      const rec = this.meshes.get(model.id)
      if (!rec) continue
      const moving = model.id === state.mandibleId
      const m = new THREE.Matrix4().fromArray(model.matrix as unknown as number[])
      if (moving && pose) {
        m.premultiply(new THREE.Matrix4().fromArray(pose.matrix as unknown as number[]))
      }
      rec.mesh.matrix.copy(m)
      rec.mesh.matrixWorldNeedsUpdate = true
      rec.mesh.updateMatrixWorld(true)
    }
  }

  private syncLandmarks(state: StoreState) {
    this.landmarkGroup.clear()
    this.landmarkGroup.visible = state.showLandmarks
    if (!state.showLandmarks) return

    const maxilla = state.models.find((m) => m.id === state.maxillaId)
    const mandible = state.models.find((m) => m.id === state.mandibleId)
    const mandibleWorld = mandible ? this.meshes.get(mandible.id)?.mesh.matrix : null

    const add = (p: Vec3, matrix: Mat4 | THREE.Matrix4 | null, color: number, size = 1.1) => {
      const v = new THREE.Vector3(p[0], p[1], p[2])
      if (matrix instanceof THREE.Matrix4) v.applyMatrix4(matrix)
      else if (matrix) v.fromArray(applyMat4(matrix, p))
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(size, 12, 10),
        new THREE.MeshBasicMaterial({ color, depthTest: false }),
      )
      dot.position.copy(v)
      dot.renderOrder = 10
      this.landmarkGroup.add(dot)
    }

    const L: LandmarkSet = state.landmarks
    if (maxilla) {
      if (L.maxillaryIncisal) add(L.maxillaryIncisal, maxilla.matrix, 0xff5c7a, 1.3)
      if (L.maxillaryMolarRight) add(L.maxillaryMolarRight, maxilla.matrix, 0x5ce1ff)
      if (L.maxillaryMolarLeft) add(L.maxillaryMolarLeft, maxilla.matrix, 0x5cffa8)
    }
    if (mandible) {
      if (L.mandibularIncisal) add(L.mandibularIncisal, mandibleWorld ?? mandible.matrix, 0xffd166, 1.3)
      for (const p of L.spee) add(p, mandibleWorld ?? mandible.matrix, 0xf5a623, 0.7)
      for (const p of L.wilson) add(p, mandibleWorld ?? mandible.matrix, 0x9d7bf5, 0.7)
      for (const p of L.occlusalPlane) add(p, mandibleWorld ?? mandible.matrix, 0x4c8bf5, 0.7)
      for (const p of L.biteMandibleArch) add(p, mandibleWorld ?? mandible.matrix, 0x00e5c0, 1.0)
    }
    if (maxilla) for (const p of L.biteMaxillaArch) add(p, maxilla.matrix, 0x00e5c0, 1.0)
    const scan = state.models.find((m) => m.role === 'biteScan')
    if (scan) {
      for (const p of L.biteMaxillaScan) add(p, scan.matrix, 0xffa53d, 1.0)
      for (const p of L.biteMandibleScan) add(p, scan.matrix, 0xffa53d, 1.0)
    }

    // Pontos de contato do ultimo calculo.
    if (state.viewMode === 'contatos' && state.occlusalReport) {
      for (const spot of state.occlusalReport.spots.slice(0, 60)) {
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(Math.min(2, 0.4 + Math.sqrt(spot.area) * 0.35), 10, 8),
          new THREE.MeshBasicMaterial({
            color: spot.isInterference ? 0xff2d55 : 0x28d17c,
            transparent: true,
            opacity: 0.55,
            depthTest: false,
          }),
        )
        marker.position.set(...spot.center)
        marker.renderOrder = 9
        this.landmarkGroup.add(marker)
      }
    }
  }

  private syncPaths(state: StoreState) {
    const geom = state.landmarks.mandibularIncisal && state.mandibleId
      ? (() => {
          const mand = state.models.find((m) => m.id === state.mandibleId)
          return mand
            ? { incisalPoint: applyMat4(mand.matrix, state.landmarks.mandibularIncisal!) }
            : null
        })()
      : null

    this.pathGroup.visible = state.showCondylarPaths || state.showIncisalPath

    const setLine = (key: string, pts: Vec3[] | null, visible: boolean) => {
      const line = this.paths[key]
      line.visible = visible && !!pts
      if (pts) setPathPoints(line, pts as Array<[number, number, number]>)
    }

    const p = state.articulator
    setLine('condyleRight', traceCondylePath('right', 'protrusive', p), state.showCondylarPaths)
    setLine('condyleLeft', traceCondylePath('left', 'protrusive', p), state.showCondylarPaths)
    setLine('condyleRightLat', traceCondylePath('right', 'leftLateral', p), state.showCondylarPaths)
    setLine('condyleLeftLat', traceCondylePath('left', 'rightLateral', p), state.showCondylarPaths)

    if (geom && state.showIncisalPath) {
      setLine('incisalProtrusive', traceIncisalPath('protrusive', p, geom), true)
      setLine('incisalRight', traceIncisalPath('rightLateral', p, geom), true)
      setLine('incisalLeft', traceIncisalPath('leftLateral', p, geom), true)
      setLine('incisalOpening', traceIncisalPath('opening', p, geom), true)
    } else {
      for (const k of ['incisalProtrusive', 'incisalRight', 'incisalLeft', 'incisalOpening']) {
        this.paths[k].visible = false
      }
    }
  }

  // -------------------------------------------------------------------------
  // Marcacao de pontos
  // -------------------------------------------------------------------------

  /**
   * A marcacao acontece no pointerUP, e so se o ponteiro praticamente nao andou.
   *
   * Marcar no pointerdown fazia com que QUALQUER arrasto para girar a camera
   * plantasse um ponto no pixel onde o arrasto comecou — em silencio, porque a
   * cena girando e a faixa de instrucao sumindo escondem o que aconteceu.
   */
  private pressAt: { x: number; y: number } | null = null

  private onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    this.pressAt = { x: event.clientX, y: event.clientY }
  }

  private onPointerUp = (event: PointerEvent) => {
    const start = this.pressAt
    this.pressAt = null
    const state = this.lastState
    if (!start || !state?.pickTarget || event.button !== 0) return
    // Limiar de arrasto: acima disso o gesto foi orbita de camera, nao clique.
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return

    const rect = this.renderer.domElement.getBoundingClientRect()
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(ndc, this.camera)

    // So aceita o modelo que faz sentido para o alvo de marcacao: marcar o
    // ponto incisal maxilar na mandibula seria um erro silencioso.
    const target = state.pickTarget
    const wantedId = pickModelIdFor(target, state)
    const rec = wantedId ? this.meshes.get(wantedId) : null
    if (!rec || !rec.mesh.visible) return

    const hits = this.raycaster.intersectObject(rec.mesh, false)
    if (!hits.length) return

    // Converte para o espaco LOCAL do modelo: assim o ponto acompanha qualquer
    // remontagem ou movimento posterior do articulador.
    const local = rec.mesh.worldToLocal(hits[0].point.clone())
    useStore.getState().setLandmark(target, [local.x, local.y, local.z])

    // Alvos de ponto unico se desarmam sozinhos; listas continuam armadas para
    // marcar varios pontos em sequencia.
    if (!isMultiPointKey(target)) useStore.getState().setPickTarget(null)
  }

  // -------------------------------------------------------------------------

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.frame)
    this.resizeObserver.disconnect()
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown)
    this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp)
    this.controls.dispose()
    for (const rec of this.meshes.values()) {
      rec.mesh.geometry.dispose()
      rec.material.dispose()
    }
    this.meshes.clear()
    this.rig.dispose()
    for (const line of Object.values(this.paths)) {
      line.geometry.dispose()
      ;(line.material as THREE.Material).dispose()
    }
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}

const toVector3 = (v: Vec3) => new THREE.Vector3(v[0], v[1], v[2])
