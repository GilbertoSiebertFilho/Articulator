/**
 * Algebra linear de apoio, independente do three.js para poder rodar em worker
 * e ser testada isoladamente.
 *
 * Convencoes de matriz: arrays column-major de 16 elementos, identicos ao
 * `THREE.Matrix4.elements`, para poder ir e vir sem conversao.
 */

export type Vec3 = [number, number, number]
/** Matriz 4x4 column-major (mesmo layout de THREE.Matrix4.elements). */
export type Mat4 = Float64Array

export const IDENTITY4 = (): Mat4 =>
  Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

/** Constroi 4x4 a partir de rotacao 3x3 (row-major r[i][j]) e translacao. */
export function composeRT(r: number[][], t: Vec3): Mat4 {
  const m = new Float64Array(16)
  // column-major: m[col*4 + row]
  for (let c = 0; c < 3; c++) for (let row = 0; row < 3; row++) m[c * 4 + row] = r[row][c]
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1
  return m
}

export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const o = new Float64Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]
      o[c * 4 + r] = s
    }
  }
  return o
}

export function applyMat4(m: Mat4, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
  ]
}

/** Aplica apenas a parte rotacional (para normais / direcoes). */
export function applyMat4Dir(m: Mat4, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
  ]
}

/** Inversa de uma transformacao rigida (rotacao + translacao). */
export function invertRigid(m: Mat4): Mat4 {
  const o = new Float64Array(16)
  // R^T
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 4 + r] = m[r * 4 + c]
  const t: Vec3 = [m[12], m[13], m[14]]
  o[12] = -(o[0] * t[0] + o[4] * t[1] + o[8] * t[2])
  o[13] = -(o[1] * t[0] + o[5] * t[1] + o[9] * t[2])
  o[14] = -(o[2] * t[0] + o[6] * t[1] + o[10] * t[2])
  o[15] = 1
  return o
}

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2])
export function normalize(a: Vec3): Vec3 {
  const n = norm(a)
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0]
}
export const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
export const midpoint = (a: Vec3, b: Vec3): Vec3 => lerp3(a, b, 0.5)

/** Rotacao em torno de um eixo unitario, angulo em radianos (Rodrigues). */
export function rotationAroundAxis(axis: Vec3, angle: number): number[][] {
  const [x, y, z] = normalize(axis)
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ]
}

/** Rotacao de menor arco que leva `from` em `to` (ambos unitarios). */
export function shortestArcRotation(from: Vec3, to: Vec3): number[][] {
  const a = normalize(from), b = normalize(to)
  const d = Math.max(-1, Math.min(1, dot(a, b)))
  if (d > 1 - 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  if (d < -1 + 1e-12) {
    // 180 graus: qualquer eixo perpendicular serve
    let ortho: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    return rotationAroundAxis(normalize(cross(a, ortho)), Math.PI)
  }
  return rotationAroundAxis(cross(a, b), Math.acos(d))
}

export function matMul3(a: number[][], b: number[][]): number[][] {
  const o = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let s = 0
    for (let k = 0; k < 3; k++) s += a[i][k] * b[k][j]
    o[i][j] = s
  }
  return o
}

export function applyR(r: number[][], v: Vec3): Vec3 {
  return [
    r[0][0] * v[0] + r[0][1] * v[1] + r[0][2] * v[2],
    r[1][0] * v[0] + r[1][1] * v[1] + r[1][2] * v[2],
    r[2][0] * v[0] + r[2][1] * v[1] + r[2][2] * v[2],
  ]
}

/** Angulo total de uma rotacao 3x3, em graus. */
export function rotationAngleDeg(r: number[][]): number {
  const tr = r[0][0] + r[1][1] + r[2][2]
  return (Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * 180) / Math.PI
}

/** Eixo de uma rotacao 3x3 (normalizado). */
export function rotationAxis(r: number[][]): Vec3 {
  const v: Vec3 = [r[2][1] - r[1][2], r[0][2] - r[2][0], r[1][0] - r[0][1]]
  if (norm(v) < 1e-9) {
    // rotacao de 0 ou 180 graus: extrai do maior elemento diagonal de (R+I)/2
    const m = [
      [(r[0][0] + 1) / 2, (r[0][1]) / 2, (r[0][2]) / 2],
      [(r[1][0]) / 2, (r[1][1] + 1) / 2, (r[1][2]) / 2],
      [(r[2][0]) / 2, (r[2][1]) / 2, (r[2][2] + 1) / 2],
    ]
    let best = 0
    for (let i = 1; i < 3; i++) if (m[i][i] > m[best][best]) best = i
    if (m[best][best] <= 1e-12) return [0, 0, 1]
    const s = Math.sqrt(m[best][best])
    return normalize([m[0][best] / s, m[1][best] / s, m[2][best] / s])
  }
  return normalize(v)
}

// ---------------------------------------------------------------------------
// Jacobi: autovalores/autovetores de matriz simetrica NxN (N pequeno).
// Retorna { values (decrescente), vectors (colunas alinhadas a values) }.
// ---------------------------------------------------------------------------
export function jacobiEigen(
  input: number[][],
  maxSweeps = 60,
): { values: number[]; vectors: number[][] } {
  const n = input.length
  const a = input.map((row) => row.slice())
  const v: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  )

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let off = 0
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] * a[p][q]
    if (off < 1e-30) break

    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-30) continue
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
        const t =
          Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < n; k++) {
          const akp = a[k][p], akq = a[k][q]
          a[k][p] = c * akp - s * akq
          a[k][q] = s * akp + c * akq
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k], aqk = a[q][k]
          a[p][k] = c * apk - s * aqk
          a[q][k] = s * apk + c * aqk
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p], vkq = v[k][q]
          v[k][p] = c * vkp - s * vkq
          v[k][q] = s * vkp + c * vkq
        }
      }
    }
  }

  const idx = Array.from({ length: n }, (_, i) => i).sort((i, j) => a[j][j] - a[i][i])
  return {
    values: idx.map((i) => a[i][i]),
    vectors: idx.map((i) => v.map((row) => row[i])), // vectors[k] = k-esimo autovetor
  }
}

// ---------------------------------------------------------------------------
// Kabsch / Horn: melhor transformacao rigida que leva A em B.
// ---------------------------------------------------------------------------

export interface RigidFit {
  matrix: Mat4
  rotation: number[][]
  translation: Vec3
  /** Erro RMS apos o alinhamento, em mm. */
  rmsd: number
  /** Maior residuo individual, em mm. */
  maxError: number
  /** Angulo total da rotacao, em graus. */
  angleDeg: number
}

/**
 * Alinhamento rigido por quaternions (metodo de Horn). Sempre produz uma
 * rotacao propria (det = +1), sem risco de reflexao — diferente do SVD "cru".
 *
 * `a` e `b` sao arrays intercalados [x,y,z, x,y,z, ...] com o mesmo comprimento;
 * o i-esimo ponto de `a` corresponde ao i-esimo de `b`.
 * `weights` e opcional (um peso por ponto).
 */
export function kabsch(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  weights?: ArrayLike<number>,
): RigidFit {
  const n = Math.min(a.length, b.length) / 3
  if (n < 3) throw new Error('Kabsch exige ao menos 3 pares de pontos')

  let wsum = 0
  const ca: Vec3 = [0, 0, 0], cb: Vec3 = [0, 0, 0]
  for (let i = 0; i < n; i++) {
    const w = weights ? weights[i] : 1
    wsum += w
    ca[0] += w * a[i * 3]; ca[1] += w * a[i * 3 + 1]; ca[2] += w * a[i * 3 + 2]
    cb[0] += w * b[i * 3]; cb[1] += w * b[i * 3 + 1]; cb[2] += w * b[i * 3 + 2]
  }
  if (wsum <= 0) throw new Error('Soma dos pesos e zero')
  for (let k = 0; k < 3; k++) { ca[k] /= wsum; cb[k] /= wsum }

  // Covariancia H = sum w * (a-ca) (b-cb)^T
  const H = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let i = 0; i < n; i++) {
    const w = weights ? weights[i] : 1
    const ax = a[i * 3] - ca[0], ay = a[i * 3 + 1] - ca[1], az = a[i * 3 + 2] - ca[2]
    const bx = b[i * 3] - cb[0], by = b[i * 3 + 1] - cb[1], bz = b[i * 3 + 2] - cb[2]
    H[0][0] += w * ax * bx; H[0][1] += w * ax * by; H[0][2] += w * ax * bz
    H[1][0] += w * ay * bx; H[1][1] += w * ay * by; H[1][2] += w * ay * bz
    H[2][0] += w * az * bx; H[2][1] += w * az * by; H[2][2] += w * az * bz
  }

  // Matriz N 4x4 de Horn; autovetor do maior autovalor = quaternion otimo.
  const [[Sxx, Sxy, Sxz], [Syx, Syy, Syz], [Szx, Szy, Szz]] = H
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ]
  const { vectors } = jacobiEigen(N)
  let [qw, qx, qy, qz] = vectors[0]
  const qn = Math.hypot(qw, qx, qy, qz) || 1
  qw /= qn; qx /= qn; qy /= qn; qz /= qn

  const r = [
    [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy)],
    [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)],
    [2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)],
  ]
  const rca = applyR(r, ca)
  const t: Vec3 = [cb[0] - rca[0], cb[1] - rca[1], cb[2] - rca[2]]

  let sse = 0, maxError = 0
  for (let i = 0; i < n; i++) {
    const p = applyR(r, [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]])
    const dx = p[0] + t[0] - b[i * 3]
    const dy = p[1] + t[1] - b[i * 3 + 1]
    const dz = p[2] + t[2] - b[i * 3 + 2]
    const e2 = dx * dx + dy * dy + dz * dz
    sse += e2
    if (e2 > maxError) maxError = e2
  }

  return {
    matrix: composeRT(r, t),
    rotation: r,
    translation: t,
    rmsd: Math.sqrt(sse / n),
    maxError: Math.sqrt(maxError),
    angleDeg: rotationAngleDeg(r),
  }
}

// ---------------------------------------------------------------------------
// Ajustes geometricos usados na analise oclusal
// ---------------------------------------------------------------------------

export interface PlaneFit {
  /** Ponto no plano (centroide dos pontos). */
  point: Vec3
  /** Normal unitaria. */
  normal: Vec3
  /** Desvio RMS dos pontos ao plano, em mm. */
  rmsd: number
}

/** Plano de melhor ajuste (PCA) para pontos intercalados [x,y,z,...]. */
export function fitPlane(pts: ArrayLike<number>): PlaneFit {
  const n = pts.length / 3
  if (n < 3) throw new Error('Ajuste de plano exige ao menos 3 pontos')
  const c: Vec3 = [0, 0, 0]
  for (let i = 0; i < n; i++) { c[0] += pts[i * 3]; c[1] += pts[i * 3 + 1]; c[2] += pts[i * 3 + 2] }
  c[0] /= n; c[1] /= n; c[2] /= n

  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let i = 0; i < n; i++) {
    const d: Vec3 = [pts[i * 3] - c[0], pts[i * 3 + 1] - c[1], pts[i * 3 + 2] - c[2]]
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) C[r][k] += d[r] * d[k]
  }
  const { vectors } = jacobiEigen(C)
  const normal = normalize(vectors[2] as Vec3) // menor variancia

  let sse = 0
  for (let i = 0; i < n; i++) {
    const d = dot(sub([pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]], c), normal)
    sse += d * d
  }
  return { point: c, normal, rmsd: Math.sqrt(sse / n) }
}

export interface CircleFit {
  cx: number
  cy: number
  radius: number
  rmsd: number
}

/**
 * Ajuste algebrico de circunferencia 2D (Kasa) — usado para as curvas de Spee
 * e de Wilson, projetadas nos planos sagital e frontal respectivamente.
 */
export function fitCircle2D(xs: number[], ys: number[]): CircleFit {
  const n = xs.length
  if (n < 3) throw new Error('Ajuste de circunferencia exige ao menos 3 pontos')
  const mx = xs.reduce((s, v) => s + v, 0) / n
  const my = ys.reduce((s, v) => s + v, 0) / n

  let Suu = 0, Suv = 0, Svv = 0, Suuu = 0, Svvv = 0, Suvv = 0, Svuu = 0
  for (let i = 0; i < n; i++) {
    const u = xs[i] - mx, v = ys[i] - my
    Suu += u * u; Suv += u * v; Svv += v * v
    Suuu += u * u * u; Svvv += v * v * v
    Suvv += u * v * v; Svuu += v * u * u
  }
  const det = Suu * Svv - Suv * Suv
  if (Math.abs(det) < 1e-12) return { cx: NaN, cy: NaN, radius: Infinity, rmsd: NaN }
  const b1 = (Suuu + Suvv) / 2
  const b2 = (Svvv + Svuu) / 2
  const uc = (b1 * Svv - b2 * Suv) / det
  const vc = (b2 * Suu - b1 * Suv) / det
  const radius = Math.sqrt(uc * uc + vc * vc + (Suu + Svv) / n)

  const cx = uc + mx, cy = vc + my
  let sse = 0
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(xs[i] - cx, ys[i] - cy) - radius
    sse += d * d
  }
  return { cx, cy, radius, rmsd: Math.sqrt(sse / n) }
}

export const deg = (rad: number) => (rad * 180) / Math.PI
export const rad = (d: number) => (d * Math.PI) / 180
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
