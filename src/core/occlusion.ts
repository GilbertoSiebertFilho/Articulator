/**
 * Analise oclusal: transforma o campo de distancias entre as duas arcadas em
 * mapa de cores, pontos de contato e interferencias.
 *
 * O campo de distancias em si e calculado no worker (com BVH); aqui fica tudo
 * o que e interpretacao — e que precisa ser rapido e testavel.
 *
 * Convencao de sinal: distancia NEGATIVA significa que o vertice mandibular
 * penetrou a superficie maxilar, ou seja, interferencia.
 */

export interface ContactThresholds {
  /** Ate esta distancia conta como contato oclusal, mm. */
  contact: number
  /** Ate esta distancia entra no mapa como "proximo", mm. */
  proximity: number
}

export const DEFAULT_THRESHOLDS: ContactThresholds = { contact: 0.05, proximity: 0.6 }

/**
 * Rampa de cores do mapa oclusal (padrao usado nos CADs odontologicos):
 *
 *   penetracao      vermelho -> magenta (quanto mais fundo, mais saturado)
 *   contato         verde
 *   proximidade     amarelo -> laranja
 *   fora de contato azul -> cinza
 */
export function contactColor(d: number, th: ContactThresholds): [number, number, number] {
  if (d < 0) {
    const t = Math.min(1, -d / 0.5)
    return [1, 0.15 * (1 - t), 0.15 + 0.6 * t] // vermelho -> magenta
  }
  if (d <= th.contact) return [0.1, 0.85, 0.25] // verde: contato
  if (d <= th.proximity) {
    const t = (d - th.contact) / Math.max(1e-6, th.proximity - th.contact)
    return [0.55 + 0.45 * t, 0.85 - 0.25 * t, 0.1] // amarelo -> laranja
  }
  const t = Math.min(1, (d - th.proximity) / 2.5)
  return [0.32 + 0.28 * t, 0.42 + 0.24 * t, 0.72 - 0.16 * t] // azul -> cinza
}

/** Preenche um atributo de cor por vertice a partir do campo de distancias. */
export function buildColorAttribute(
  distances: Float32Array,
  th: ContactThresholds,
  out?: Float32Array,
): Float32Array {
  const colors = out && out.length === distances.length * 3
    ? out
    : new Float32Array(distances.length * 3)
  for (let i = 0; i < distances.length; i++) {
    const [r, g, b] = contactColor(distances[i], th)
    colors[i * 3] = r; colors[i * 3 + 1] = g; colors[i * 3 + 2] = b
  }
  return colors
}

// ---------------------------------------------------------------------------
// Agrupamento dos contatos em "pontos" clinicos
// ---------------------------------------------------------------------------

export interface ContactSpot {
  /** Centro geometrico do ponto de contato, no RA. */
  center: [number, number, number]
  /** Area de superficie do contato, mm². */
  area: number
  /** Menor distancia dentro do agrupamento (negativa = interferencia), mm. */
  minDistance: number
  /** Numero de vertices agrupados. */
  vertexCount: number
  /** Verdadeiro se qualquer vertice do agrupamento penetra a maxila. */
  isInterference: boolean
  /** Lado do arco: 'right' | 'left' pelo sinal de X. */
  side: 'right' | 'left'
}

export interface OcclusalReport {
  spots: ContactSpot[]
  /** Area total em contato, mm². */
  totalContactArea: number
  /** Area total em interferencia (penetracao), mm². */
  totalInterferenceArea: number
  /** Penetracao maxima, mm (0 se nao ha). */
  maxPenetration: number
  /** Menor folga fora das areas de contato, mm. */
  minClearance: number
  /** Numero de vertices dentro do limiar de contato. */
  contactVertices: number
  /** Distribuicao esquerda/direita da area de contato, em percentual. */
  balance: { right: number; left: number }
}

/**
 * Agrupa os vertices em contato usando uma grade espacial + union-find.
 *
 * Sem conectividade de malha (STL e sopa de triangulos), a grade e a forma
 * barata e estavel de descobrir quais vertices formam o MESMO ponto de contato.
 */
export function analyzeOcclusion(
  positions: Float32Array,
  distances: Float32Array,
  th: ContactThresholds = DEFAULT_THRESHOLDS,
  cellSize = 0.6,
): OcclusalReport {
  const nVerts = distances.length
  const inContact: number[] = []
  let maxPenetration = 0
  let minClearance = Infinity

  for (let i = 0; i < nVerts; i++) {
    const d = distances[i]
    if (!Number.isFinite(d)) continue
    if (d <= th.contact) {
      inContact.push(i)
      if (d < 0 && -d > maxPenetration) maxPenetration = -d
    } else if (d < minClearance) {
      minClearance = d
    }
  }

  // --- area por triangulo: um triangulo conta se os 3 vertices estao no limiar
  const triArea = (i: number): number => {
    const k = i * 9
    const ax = positions[k], ay = positions[k + 1], az = positions[k + 2]
    const bx = positions[k + 3], by = positions[k + 4], bz = positions[k + 5]
    const cx = positions[k + 6], cy = positions[k + 7], cz = positions[k + 8]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    return (
      0.5 *
      Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    )
  }

  let totalContactArea = 0
  let totalInterferenceArea = 0
  const nTris = Math.floor(nVerts / 3)
  // Area atribuida a cada vertice, para depois somar por agrupamento.
  const vertexArea = new Float32Array(nVerts)
  for (let t = 0; t < nTris; t++) {
    const d0 = distances[t * 3], d1 = distances[t * 3 + 1], d2 = distances[t * 3 + 2]
    if (d0 > th.contact || d1 > th.contact || d2 > th.contact) continue
    const a = triArea(t)
    totalContactArea += a
    if (d0 < 0 || d1 < 0 || d2 < 0) totalInterferenceArea += a
    const third = a / 3
    vertexArea[t * 3] += third
    vertexArea[t * 3 + 1] += third
    vertexArea[t * 3 + 2] += third
  }

  // --- union-find sobre a grade -------------------------------------------
  const parent = new Map<number, number>()
  const find = (x: number): number => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    while (parent.get(x) !== root) { const nx = parent.get(x)!; parent.set(x, root); x = nx }
    return root
  }
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }

  const cellOf = (i: number) => {
    const x = Math.floor(positions[i * 3] / cellSize)
    const y = Math.floor(positions[i * 3 + 1] / cellSize)
    const z = Math.floor(positions[i * 3 + 2] / cellSize)
    return { x, y, z, key: cellKey(x, y, z) }
  }

  const cellMembers = new Map<number, number[]>()
  for (const i of inContact) {
    const c = cellOf(i)
    if (!parent.has(c.key)) parent.set(c.key, c.key)
    let list = cellMembers.get(c.key)
    if (!list) { list = []; cellMembers.set(c.key, list) }
    list.push(i)
  }

  // Une celulas vizinhas (26-vizinhanca).
  for (const key of cellMembers.keys()) {
    const { x, y, z } = unpackCellKey(key)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dy && !dz) continue
          const nk = cellKey(x + dx, y + dy, z + dz)
          if (cellMembers.has(nk)) union(key, nk)
        }
  }

  // --- consolida agrupamentos ---------------------------------------------
  interface Acc {
    sx: number; sy: number; sz: number
    area: number; min: number; count: number
  }
  const clusters = new Map<number, Acc>()
  for (const [key, members] of cellMembers) {
    const root = find(key)
    let acc = clusters.get(root)
    if (!acc) { acc = { sx: 0, sy: 0, sz: 0, area: 0, min: Infinity, count: 0 }; clusters.set(root, acc) }
    for (const i of members) {
      acc.sx += positions[i * 3]
      acc.sy += positions[i * 3 + 1]
      acc.sz += positions[i * 3 + 2]
      acc.area += vertexArea[i]
      acc.count++
      if (distances[i] < acc.min) acc.min = distances[i]
    }
  }

  const spots: ContactSpot[] = []
  for (const acc of clusters.values()) {
    // Descarta ruido: agrupamentos com area desprezivel sao artefato de malha,
    // nao contato clinico.
    if (acc.area < 0.02) continue
    const cx = acc.sx / acc.count
    spots.push({
      center: [cx, acc.sy / acc.count, acc.sz / acc.count],
      area: acc.area,
      minDistance: acc.min,
      vertexCount: acc.count,
      isInterference: acc.min < 0,
      side: cx >= 0 ? 'right' : 'left',
    })
  }
  spots.sort((a, b) => b.area - a.area)

  const rightArea = spots.filter((s) => s.side === 'right').reduce((s, v) => s + v.area, 0)
  const leftArea = spots.filter((s) => s.side === 'left').reduce((s, v) => s + v.area, 0)
  const sum = rightArea + leftArea

  return {
    spots,
    totalContactArea,
    totalInterferenceArea,
    maxPenetration,
    minClearance: Number.isFinite(minClearance) ? minClearance : 0,
    contactVertices: inContact.length,
    balance: sum > 0
      ? { right: (rightArea / sum) * 100, left: (leftArea / sum) * 100 }
      : { right: 0, left: 0 },
  }
}

// Empacota coordenadas de celula (faixa +-1023) num unico inteiro.
const cellKey = (x: number, y: number, z: number) =>
  ((x + 1024) << 22) | ((y + 1024) << 11) | (z + 1024)

const unpackCellKey = (k: number) => ({
  x: ((k >> 22) & 0x7ff) - 1024,
  y: ((k >> 11) & 0x7ff) - 1024,
  z: (k & 0x7ff) - 1024,
})
