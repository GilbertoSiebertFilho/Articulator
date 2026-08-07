/**
 * Leitura e escrita de STL (binario e ASCII), sem dependencia do three.js.
 *
 * Scanners intraorais exportam STL binario com um header de 80 bytes que
 * costuma trazer a assinatura do fabricante — usamos isso para identificar a
 * origem do arquivo e avisar o usuario sobre as unidades (todos os scanners
 * relevantes exportam em milimetros).
 */

export interface ParsedSTL {
  /** Vertices intercalados [x,y,z, ...], 3 por triangulo, sem indexacao. */
  positions: Float32Array
  /** Normais por face replicadas por vertice, quando presentes no arquivo. */
  normals: Float32Array
  triangleCount: number
  format: 'binary' | 'ascii'
  /** Header cru do STL binario (80 bytes), como texto imprimivel. */
  header: string
  /** Fabricante deduzido do header, quando reconhecido. */
  scanner: string | null
}

const SCANNER_SIGNATURES: Array<[RegExp, string]> = [
  [/3shape/i, '3Shape (TRIOS)'],
  [/carestream|CS 3\d{3}/i, 'Carestream Dental (CS 3xxx)'],
  [/medit/i, 'Medit'],
  [/exocad/i, 'exocad'],
  [/dental ?wings|dwos/i, 'Dental Wings'],
  [/itero|align/i, 'iTero / Align'],
  [/planmeca|romexis/i, 'Planmeca'],
  [/shining|aoralscan/i, 'Shining 3D'],
  [/meshmixer|autodesk/i, 'Autodesk Meshmixer'],
  [/blender/i, 'Blender'],
]

function detectScanner(header: string): string | null {
  for (const [re, name] of SCANNER_SIGNATURES) if (re.test(header)) return name
  return null
}

function printableHeader(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += b >= 32 && b < 127 ? String.fromCharCode(b) : ' '
  return s.trim()
}

/**
 * Decide entre binario e ASCII. A heuristica "comeca com 'solid'" e furada:
 * varios exportadores binarios escrevem 'solid' no header. O teste confiavel e
 * comparar o tamanho do arquivo com 84 + 50 * numeroDeTriangulos.
 */
function isBinarySTL(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 84) return false
  const view = new DataView(buf)
  const n = view.getUint32(80, true)
  if (84 + n * 50 === buf.byteLength) return true

  // Nao bate o tamanho: so pode ser ASCII se o inicio for 'solid' seguido de
  // texto plausivel.
  const head = new Uint8Array(buf, 0, Math.min(512, buf.byteLength))
  const text = printableHeader(head).toLowerCase()
  return !(text.startsWith('solid') && text.includes('facet'))
}

export function parseSTL(buf: ArrayBuffer): ParsedSTL {
  const parsed = isBinarySTL(buf) ? parseBinarySTL(buf) : parseAsciiSTL(buf)
  validate(parsed)
  return parsed
}

/**
 * Recusa malhas que quebrariam tudo a jusante.
 *
 * Uma unica coordenada NaN ou infinita contamina a caixa envolvente, a esfera
 * envolvente do three.js e a BVH — e o efeito visivel nao e um modelo torto, e
 * a CENA INTEIRA sumindo, inclusive os modelos bons ja carregados. Melhor
 * rejeitar o arquivo na porta, com uma mensagem que diga o que ha de errado.
 */
function validate(parsed: ParsedSTL): void {
  if (parsed.triangleCount === 0) {
    throw new Error('O arquivo nao contem nenhum triangulo.')
  }
  const p = parsed.positions
  for (let i = 0; i < p.length; i++) {
    if (!Number.isFinite(p[i])) {
      const tri = Math.floor(i / 9)
      throw new Error(
        `Coordenada invalida (${p[i]}) no triangulo ${tri + 1} de ${parsed.triangleCount}. ` +
          `O arquivo esta corrompido — carrega-lo apagaria a cena inteira.`,
      )
    }
  }
}

function parseBinarySTL(buf: ArrayBuffer): ParsedSTL {
  const view = new DataView(buf)
  const triangleCount = view.getUint32(80, true)
  const expected = 84 + triangleCount * 50
  if (expected > buf.byteLength) {
    throw new Error(
      `STL binario truncado: o header declara ${triangleCount} triangulos ` +
        `(${expected} bytes), mas o arquivo tem ${buf.byteLength} bytes.`,
    )
  }

  const header = printableHeader(new Uint8Array(buf, 0, 80))
  const positions = new Float32Array(triangleCount * 9)
  const normals = new Float32Array(triangleCount * 9)

  let o = 84
  for (let i = 0; i < triangleCount; i++) {
    const nx = view.getFloat32(o, true)
    const ny = view.getFloat32(o + 4, true)
    const nz = view.getFloat32(o + 8, true)
    o += 12
    for (let v = 0; v < 3; v++) {
      const k = i * 9 + v * 3
      positions[k] = view.getFloat32(o, true)
      positions[k + 1] = view.getFloat32(o + 4, true)
      positions[k + 2] = view.getFloat32(o + 8, true)
      normals[k] = nx; normals[k + 1] = ny; normals[k + 2] = nz
      o += 12
    }
    o += 2 // attribute byte count
  }

  return {
    positions,
    normals,
    triangleCount,
    format: 'binary',
    header,
    scanner: detectScanner(header),
  }
}

function parseAsciiSTL(buf: ArrayBuffer): ParsedSTL {
  const text = new TextDecoder().decode(buf)
  const pos: number[] = []
  const nor: number[] = []

  // Um unico regex por facet e mais rapido e mais tolerante a espacamento
  // variavel do que fatiar linha a linha.
  const facetRe =
    /facet\s+normal\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)[\s\S]*?outer\s+loop([\s\S]*?)endloop/g
  const vertexRe = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g

  let m: RegExpExecArray | null
  while ((m = facetRe.exec(text)) !== null) {
    const nx = parseFloat(m[1]), ny = parseFloat(m[2]), nz = parseFloat(m[3])
    vertexRe.lastIndex = 0
    let vm: RegExpExecArray | null
    let count = 0
    while ((vm = vertexRe.exec(m[4])) !== null && count < 3) {
      pos.push(parseFloat(vm[1]), parseFloat(vm[2]), parseFloat(vm[3]))
      nor.push(nx, ny, nz)
      count++
    }
    if (count !== 3) throw new Error('STL ASCII malformado: facet sem 3 vertices.')
  }

  if (pos.length === 0) throw new Error('Nenhum triangulo encontrado no STL.')
  const nameMatch = /^\s*solid\s+(.*)$/m.exec(text)
  const header = nameMatch ? nameMatch[1].trim() : ''

  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(nor),
    triangleCount: pos.length / 9,
    format: 'ascii',
    header,
    scanner: detectScanner(header),
  }
}

/** Caixa envolvente de um array de posicoes intercaladas. */
export function boundingBox(positions: ArrayLike<number>) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k]
      if (v < min[k]) min[k] = v
      if (v > max[k]) max[k] = v
    }
  }
  return {
    min: min as [number, number, number],
    max: max as [number, number, number],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number],
    center: [
      (min[0] + max[0]) / 2,
      (min[1] + max[1]) / 2,
      (min[2] + max[2]) / 2,
    ] as [number, number, number],
  }
}

/**
 * Escreve STL binario. `transform` (column-major 4x4) e aplicado aos vertices,
 * o que permite exportar o modelo ja montado/posicionado no articulador.
 */
export function writeBinarySTL(
  positions: ArrayLike<number>,
  transform?: ArrayLike<number>,
  header = 'Articulador Digital',
): ArrayBuffer {
  const triangleCount = Math.floor(positions.length / 9)
  const buf = new ArrayBuffer(84 + triangleCount * 50)
  const view = new DataView(buf)
  const bytes = new Uint8Array(buf)

  for (let i = 0; i < Math.min(header.length, 79); i++) bytes[i] = header.charCodeAt(i) & 0x7f
  view.setUint32(80, triangleCount, true)

  const m = transform
  const tx = (x: number, y: number, z: number): [number, number, number] =>
    m
      ? [
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14],
        ]
      : [x, y, z]

  let o = 84
  for (let i = 0; i < triangleCount; i++) {
    const k = i * 9
    const a = tx(positions[k], positions[k + 1], positions[k + 2])
    const b = tx(positions[k + 3], positions[k + 4], positions[k + 5])
    const c = tx(positions[k + 6], positions[k + 7], positions[k + 8])

    // Normal recalculada apos a transformacao (evita normais invalidas).
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len

    view.setFloat32(o, nx, true); view.setFloat32(o + 4, ny, true); view.setFloat32(o + 8, nz, true)
    o += 12
    for (const p of [a, b, c]) {
      view.setFloat32(o, p[0], true)
      view.setFloat32(o + 4, p[1], true)
      view.setFloat32(o + 8, p[2], true)
      o += 12
    }
    view.setUint16(o, 0, true)
    o += 2
  }
  return buf
}
