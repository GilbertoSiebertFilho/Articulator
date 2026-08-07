/**
 * Utilitarios de malha para renderizacao.
 */

/**
 * Normais suavizadas para uma malha NAO indexada (sopa de triangulos), como e
 * todo STL.
 *
 * Por que nao indexar a geometria: o mapa de contatos guarda uma distancia por
 * vertice do array de posicoes: indexar quebraria essa correspondencia 1:1.
 * Entao soldamos os vertices apenas para SOMAR as normais e escrevemos o
 * resultado de volta na malha nao indexada.
 *
 * A soldagem usa uma chave inteira exata: com quantizacao de 0,005 mm e
 * coordenadas dentro de ±160 mm, os tres indices cabem em 48 bits, que um
 * Float64 representa sem perda. Nada de chave em string — sao centenas de
 * milhares de vertices.
 */
export function computeSmoothNormals(positions: Float32Array, quantum = 0.005): Float32Array {
  const nVerts = positions.length / 3
  const normals = new Float32Array(positions.length)
  const OFFSET = 32768 // centraliza a faixa de 16 bits
  const inv = 1 / quantum

  const key = (i: number): number => {
    const qx = Math.round(positions[i * 3] * inv) + OFFSET
    const qy = Math.round(positions[i * 3 + 1] * inv) + OFFSET
    const qz = Math.round(positions[i * 3 + 2] * inv) + OFFSET
    // Fora da faixa representavel: cai num balde proprio por vertice, o que so
    // significa "nao soldar este" — degrada para sombreamento facetado local.
    if (qx < 0 || qx > 65535 || qy < 0 || qy > 65535 || qz < 0 || qz > 65535) return -i - 1
    return qx * 4294967296 + qy * 65536 + qz
  }

  // Acumula a normal de cada face (ponderada pela area, que e o comportamento
  // do produto vetorial nao normalizado) em todos os vertices coincidentes.
  const buckets = new Map<number, number[]>()
  for (let i = 0; i < nVerts; i++) {
    const k = key(i)
    const list = buckets.get(k)
    if (list) list.push(i)
    else buckets.set(k, [i])
  }

  const accum = new Float64Array(buckets.size * 3)
  const bucketIndex = new Int32Array(nVerts)
  let b = 0
  for (const list of buckets.values()) {
    for (const i of list) bucketIndex[i] = b
    b++
  }

  const nTris = nVerts / 3
  for (let t = 0; t < nTris; t++) {
    const k = t * 9
    const ax = positions[k], ay = positions[k + 1], az = positions[k + 2]
    const ux = positions[k + 3] - ax, uy = positions[k + 4] - ay, uz = positions[k + 5] - az
    const vx = positions[k + 6] - ax, vy = positions[k + 7] - ay, vz = positions[k + 8] - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (let v = 0; v < 3; v++) {
      const bi = bucketIndex[t * 3 + v] * 3
      accum[bi] += nx; accum[bi + 1] += ny; accum[bi + 2] += nz
    }
  }

  for (let i = 0; i < nVerts; i++) {
    const bi = bucketIndex[i] * 3
    const x = accum[bi], y = accum[bi + 1], z = accum[bi + 2]
    const len = Math.hypot(x, y, z) || 1
    normals[i * 3] = x / len
    normals[i * 3 + 1] = y / len
    normals[i * 3 + 2] = z / len
  }
  return normals
}
