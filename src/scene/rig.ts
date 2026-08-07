/**
 * Geometria do articulador virtual: o "ferro" que o clinico reconhece —
 * caixas condilares, eixo de charneira, pino e mesa incisal, ramos e plano
 * horizontal de referencia.
 *
 * Tudo e desenhado no referencial do articulador (Z para cima), na mesma
 * escala dos modelos (mm), para as relacoes espaciais serem literais.
 */

import * as THREE from 'three'
import type { ArticulatorParams, Pose } from '../core/articulator'
import { condyleRestPositions } from '../core/articulator'
import { rad } from '../core/linalg'

const FRAME_COLOR = 0x8d99ae
const ACCENT_COLOR = 0x4c8bf5
const GUIDE_COLOR = 0xf5a623

export class ArticulatorRig {
  readonly group = new THREE.Group()

  private upperFrame = new THREE.Group()
  private lowerFrame = new THREE.Group()
  private condyleR = new THREE.Mesh()
  private condyleL = new THREE.Mesh()
  private hingeAxis = new THREE.Line()
  private incisalPin = new THREE.Mesh()
  private incisalTable = new THREE.Mesh()
  private referencePlane = new THREE.Mesh()
  private disposables: Array<{ dispose(): void }> = []

  constructor() {
    this.group.name = 'articulador'
    this.build()
  }

  private track<T extends { dispose(): void }>(x: T): T {
    this.disposables.push(x)
    return x
  }

  private build() {
    const frameMat = this.track(
      new THREE.MeshStandardMaterial({
        color: FRAME_COLOR,
        metalness: 0.75,
        roughness: 0.35,
      }),
    )
    const accentMat = this.track(
      new THREE.MeshStandardMaterial({
        color: ACCENT_COLOR,
        metalness: 0.5,
        roughness: 0.3,
        transparent: true,
        opacity: 0.85,
      }),
    )
    const guideMat = this.track(
      new THREE.MeshStandardMaterial({
        color: GUIDE_COLOR,
        metalness: 0.2,
        roughness: 0.6,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
      }),
    )

    // --- esferas condilares (elemento do ramo INFERIOR, tipo arcon) --------
    const sphere = this.track(new THREE.SphereGeometry(5, 24, 16))
    this.condyleR = new THREE.Mesh(sphere, accentMat)
    this.condyleL = new THREE.Mesh(sphere, accentMat)
    this.lowerFrame.add(this.condyleR, this.condyleL)

    // --- eixo de charneira ------------------------------------------------
    const axisGeo = this.track(new THREE.BufferGeometry())
    axisGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    this.hingeAxis = new THREE.Line(
      axisGeo,
      this.track(new THREE.LineBasicMaterial({ color: ACCENT_COLOR })),
    )
    this.lowerFrame.add(this.hingeAxis)

    // --- plano horizontal de referencia -----------------------------------
    // O plano eixo-orbitario passa na altura do eixo de charneira, ou seja BEM
    // ACIMA das arcadas. Numa vista obliqua ele cobre os modelos na tela, entao
    // e desenhado apenas como uma malha tenue, sem preenchimento e sem escrever
    // no z-buffer: serve de referencia espacial sem competir com a anatomia.
    const planeGeo = this.track(new THREE.PlaneGeometry(150, 150))
    this.referencePlane = new THREE.Mesh(
      planeGeo,
      this.track(
        new THREE.MeshBasicMaterial({
          color: 0x4c8bf5,
          transparent: true,
          opacity: 0.035,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      ),
    )
    // PlaneGeometry nasce no plano XY, que ja e o horizontal do RA (Z = cima).
    this.referencePlane.position.set(0, 35, 0)
    this.referencePlane.renderOrder = -1
    this.upperFrame.add(this.referencePlane)

    const grid = new THREE.GridHelper(150, 10, 0x4a5570, 0x2b3345)
    grid.rotation.x = Math.PI / 2 // GridHelper nasce em XZ; leva para XY
    grid.position.set(0, 35, -0.05)
    grid.renderOrder = -1
    const gridMat = grid.material as THREE.Material
    gridMat.transparent = true
    gridMat.opacity = 0.3
    gridMat.depthWrite = false
    this.upperFrame.add(grid)
    this.track(grid.geometry)

    // --- pino incisal (ramo SUPERIOR, fixo com a maxila) ------------------
    const pinGeo = this.track(new THREE.CylinderGeometry(1.6, 1.6, 40, 16))
    this.incisalPin = new THREE.Mesh(pinGeo, frameMat)
    this.incisalPin.rotation.x = Math.PI / 2 // eixo do cilindro Y -> Z
    this.upperFrame.add(this.incisalPin)

    // --- mesa incisal (ramo INFERIOR, acompanha a mandibula) --------------
    const tableGeo = this.track(new THREE.PlaneGeometry(34, 26))
    this.incisalTable = new THREE.Mesh(tableGeo, guideMat)
    this.lowerFrame.add(this.incisalTable)

    // --- ramos verticais ---------------------------------------------------
    const columnGeo = this.track(new THREE.CylinderGeometry(3, 3, 90, 12))
    for (const sign of [-1, 1]) {
      const col = new THREE.Mesh(columnGeo, frameMat)
      col.rotation.x = Math.PI / 2
      col.position.set(sign * 55, -12, -45)
      this.upperFrame.add(col)
    }

    this.group.add(this.upperFrame, this.lowerFrame)
  }

  /** Reposiciona as pecas segundo os parametros e a pose atuais. */
  update(params: ArticulatorParams, pose: Pose | null, incisalRest: THREE.Vector3 | null) {
    const rest = condyleRestPositions(params)
    const c = pose ? pose.condyles : rest

    this.condyleR.position.set(c.right[0], c.right[1], c.right[2])
    this.condyleL.position.set(c.left[0], c.left[1], c.left[2])

    const pos = this.hingeAxis.geometry.getAttribute('position') as THREE.BufferAttribute
    pos.setXYZ(0, c.right[0], c.right[1], c.right[2])
    pos.setXYZ(1, c.left[0], c.left[1], c.left[2])
    pos.needsUpdate = true
    this.hingeAxis.geometry.computeBoundingSphere()

    if (incisalRest) {
      // Pino: fixo a maxila, tocando o ponto incisal de repouso.
      this.incisalPin.position.set(incisalRest.x, incisalRest.y + 6, incisalRest.z + 20)

      // Mesa: acompanha a mandibula e tem a inclinacao das guias incisais.
      // Sinal negativo porque a superficie de guia DESCE anteriormente no
      // referencial da maxila (ver `incisalGuideHeight`).
      const p = pose ? pose.incisalPoint : [incisalRest.x, incisalRest.y, incisalRest.z]
      this.incisalTable.position.set(p[0], p[1] - 4, p[2] - 1)
      this.incisalTable.rotation.set(-rad(params.incisal.sagittalAngle), 0, 0)
      this.incisalTable.visible = params.incisal.enabled
    } else {
      this.incisalPin.visible = false
      this.incisalTable.visible = false
    }
  }

  dispose() {
    for (const d of this.disposables) d.dispose()
    this.disposables = []
  }
}

/** Linha 3D a partir de uma lista de pontos, para trajetorias. */
export function makePathLine(color: number, dashed = false): THREE.Line {
  const geometry = new THREE.BufferGeometry()
  const material = dashed
    ? new THREE.LineDashedMaterial({ color, dashSize: 1.2, gapSize: 0.8 })
    : new THREE.LineBasicMaterial({ color })
  return new THREE.Line(geometry, material)
}

export function setPathPoints(line: THREE.Line, points: Array<[number, number, number]>) {
  const arr = new Float32Array(points.length * 3)
  for (let i = 0; i < points.length; i++) {
    arr[i * 3] = points[i][0]
    arr[i * 3 + 1] = points[i][1]
    arr[i * 3 + 2] = points[i][2]
  }
  line.geometry.setAttribute('position', new THREE.BufferAttribute(arr, 3))
  line.geometry.computeBoundingSphere()
  if (line.material instanceof THREE.LineDashedMaterial) line.computeLineDistances()
}
