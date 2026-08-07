/**
 * Motor de geometria pesada: BVH, campo de distancias, assentamento, ICP e
 * correspondencia de vertices.
 *
 * Vive fora do worker de proposito. As mesmas operacoes precisam rodar em dois
 * lugares:
 *
 *   · dentro do Web Worker, que e o caminho normal e mantem a interface fluida;
 *   · na thread principal, quando o ambiente nao permite criar o worker — uma
 *     pagina publicada sob CSP restritiva que bloqueie `blob:`, ou um HTML
 *     aberto direto do disco via `file://`.
 *
 * Por isso as operacoes longas sao `async` e chamam `onChunk` a cada bloco de
 * vertices: no worker isso so relata progresso; na thread principal, tambem
 * devolve o controle ao event loop para a interface nao congelar.
 */

import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import {
  icp as runIcp,
  detectExactCorrespondence,
  DEFAULT_ICP,
  type ClosestPointHit,
  type IcpOptions,
} from './registration'
import {
  type Mat4,
  type Vec3,
  applyMat4,
  applyMat4Dir,
  applyR,
  composeRT,
  invertRigid,
  jacobiEigen,
  matMul3,
  normalize,
  rotationAroundAxis,
} from './linalg'

interface Entry {
  positions: Float32Array
  geometry: BufferGeometry
  bvh: MeshBVH
}

/** Chamado a cada bloco processado; pode devolver o controle ao event loop. */
export type ChunkCallback = (done: number, total: number) => void | Promise<void>

const CHUNK = 16384

export interface SeatResult {
  offset: number
  samples: number
  hits: number
}

export interface IcpSummary {
  matrix: Float64Array
  iterations: number
  rmsd: number
  pairs: number
  converged: boolean
}

/**
 * Ate onde o SINAL da distancia pode ser levado a serio, em mm.
 *
 * Malhas de scanner intraoral sao superficies ABERTAS, nao solidos fechados. O
 * sinal vem da normal do triangulo mais proximo, e isso so quer dizer algo
 * quando o ponto esta perto da superficie. Longe dela, "atras da normal" nao
 * significa "dentro de coisa nenhuma" — num caso real de paciente esta medida
 * chegou a acusar 21% dos pontos penetrando ate 14,9 mm numa relacao cuja folga
 * real era de 0,35 mm.
 */
const SIGN_TRUST_MM = 1.5

export interface RelationshipStats {
  /** Pontos amostrados na fonte. */
  samples: number
  /** Quantos acharam superficie do alvo dentro do raio de busca. */
  matched: number
  /**
   * Quantos penetram o alvo DE VERDADE: sinal negativo e a menos de
   * `SIGN_TRUST_MM` da superficie, onde o sinal ainda e confiavel.
   */
  penetrating: number
  /** Quantos estao a 0,3 mm ou menos da superficie, de um lado ou do outro. */
  touching: number
  /**
   * Menor distancia com sinal dentro da faixa em que o sinal vale, mm. Quando
   * nada foi alcancado, vale `maxDistance` — as arcadas estao pelo menos a essa
   * distancia, que e o que se sabe.
   */
  min: number
  /** Menor distancia ABSOLUTA a superficie, mm. Nao depende de sinal nenhum. */
  minUnsigned: number
  /** Fracao dos pontos a menos de 1 mm da outra arcada. */
  nearFraction: number
  /** 5o percentil das distancias com sinal, mm. */
  p05: number
  /** Mediana das distancias com sinal, mm. */
  median: number
  /** Raio de busca usado. */
  maxDistance: number
}

export interface GlobalRegisterOptions {
  /** Ate esta distancia um ponto conta como sobreposto, mm. */
  inlierDistance?: number
  /** Quantas hipoteses da triagem seguem para o refino completo. */
  finalists?: number
  /** Passos da varredura de rotacao no plano. */
  yawSteps?: number
  /** Pontos amostrados para pontuar as hipoteses. */
  sampleSize?: number
  /** Fracao de pares mantida no ICP (o resto e descartado como outlier). */
  trimRatio?: number
}

export interface GlobalRegisterResult {
  matrix: Mat4
  /** Fracao dos pontos da fonte que encontrou superficie do alvo por perto. */
  inlierFraction: number
  /** Residuo entre os pontos sobrepostos, mm. */
  rmsd: number
  /** Indice da hipotese vencedora (-1 se nenhuma pontuou). */
  hypothesis: number
  hypothesesTried: number
  converged: boolean
}

export interface CorrespondenceSummary {
  found: boolean
  matrix: Float64Array | null
  rmsd: number
  maxError: number
  angleDeg: number
  translation: [number, number, number]
  sampled: number
  reason: string
}

export class GeomEngine {
  private meshes = new Map<string, Entry>()
  private readonly target = { point: new Vector3(), distance: 0, faceIndex: 0 }
  private readonly query = new Vector3()

  register(id: string, positions: Float32Array): void {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    const bvh = new MeshBVH(geometry, { maxLeafTris: 12 })
    this.meshes.get(id)?.geometry.dispose()
    this.meshes.set(id, { positions, geometry, bvh })
  }

  release(id: string): void {
    this.meshes.get(id)?.geometry.dispose()
    this.meshes.delete(id)
  }

  private require(id: string): Entry {
    const e = this.meshes.get(id)
    if (!e) throw new Error(`Malha "${id}" nao registrada no motor de geometria.`)
    return e
  }

  /**
   * Consulta de ponto mais proximo COM SINAL. O sinal vem da normal da face
   * mais proxima: se o ponto consultado esta atras dela, ele penetrou a
   * superficie — ou seja, ha interferencia oclusal.
   */
  private closestSigned(
    entry: Entry,
    p: Vec3,
    maxDistance: number,
  ): (ClosestPointHit & { signed: number }) | null {
    this.query.set(p[0], p[1], p[2])
    const hit = entry.bvh.closestPointToPoint(this.query, this.target, 0, maxDistance)
    if (!hit) return null
    const n: Vec3 = [0, 0, 0]
    faceNormal(entry.positions, hit.faceIndex, n)
    const dx = p[0] - hit.point.x, dy = p[1] - hit.point.y, dz = p[2] - hit.point.z
    const side = dx * n[0] + dy * n[1] + dz * n[2]
    return {
      point: [hit.point.x, hit.point.y, hit.point.z],
      normal: n,
      distance: hit.distance,
      signed: side < 0 ? -hit.distance : hit.distance,
    }
  }

  /**
   * Campo de distancias com sinal de cada vertice de `sourceId` ate a
   * superficie de `targetId`.
   *
   * As matrizes levam cada malha do seu espaco local ao referencial do
   * articulador. Em vez de transformar a malha-alvo (caro: invalidaria a BVH),
   * os pontos da fonte sao levados ao espaco LOCAL do alvo — a BVH e construida
   * uma vez e serve para qualquer posicao do articulador.
   */
  async contactMap(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    maxDistance: number,
    onChunk?: ChunkCallback,
  ): Promise<Float32Array> {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const toTargetLocal = invertRigid(targetMatrix)

    const n = source.positions.length / 3
    const out = new Float32Array(n)
    const p: Vec3 = [0, 0, 0]

    for (let i = 0; i < n; i++) {
      p[0] = source.positions[i * 3]
      p[1] = source.positions[i * 3 + 1]
      p[2] = source.positions[i * 3 + 2]
      const local = applyMat4(toTargetLocal, applyMat4(sourceMatrix, p))
      const hit = this.closestSigned(target, local, maxDistance)
      // Sem acerto dentro do raio de busca: marca como "longe", nao como
      // invalido, para a rampa de cores continuar continua.
      out[i] = hit ? hit.signed : maxDistance
      if (onChunk && i > 0 && i % CHUNK === 0) await onChunk(i, n)
    }
    await onChunk?.(n, n)
    return out
  }

  /**
   * Deslocamento vertical que assenta a mandibula contra a maxila: o
   * equivalente digital de fechar o articulador ate os modelos tocarem.
   *
   * Calculo direto, sem busca: para cada vertice amostrado da mandibula,
   * lanca-se um raio na vertical do articulador contra a maxila. O menor
   * percurso livre entre todos e exatamente o quanto a mandibula pode subir
   * antes do primeiro contato. Vertices que ja estao DENTRO da maxila devolvem
   * valor negativo — o raio vai para baixo, medindo o quanto e preciso descer
   * para desvencilhar.
   */
  async seatOffset(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    sampleSize: number,
    maxTravel: number,
    onChunk?: ChunkCallback,
  ): Promise<SeatResult> {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const toTargetLocal = invertRigid(targetMatrix)

    // Vertical do articulador, no espaco local do alvo (onde vive a BVH).
    const up = normalize(applyMat4Dir(toTargetLocal, [0, 0, 1]))
    const down: Vec3 = [-up[0], -up[1], -up[2]]

    const n = source.positions.length / 3
    const stride = Math.max(1, Math.floor(n / Math.max(1, sampleSize)))
    const ray = new Ray()
    const p: Vec3 = [0, 0, 0]

    let offset = Infinity
    let samples = 0
    let hits = 0

    for (let i = 0; i < n; i += stride) {
      p[0] = source.positions[i * 3]
      p[1] = source.positions[i * 3 + 1]
      p[2] = source.positions[i * 3 + 2]
      const local = applyMat4(toTargetLocal, applyMat4(sourceMatrix, p))
      samples++

      const near = this.closestSigned(target, local, maxTravel)
      if (!near) continue

      const dir = near.signed < 0 ? down : up
      ray.origin.set(local[0], local[1], local[2])
      ray.direction.set(dir[0], dir[1], dir[2])
      const hit = target.bvh.raycastFirst(ray, DoubleSide)
      if (!hit || hit.distance > maxTravel) continue

      hits++
      const travel = near.signed < 0 ? -hit.distance : hit.distance
      if (travel < offset) offset = travel
      if (onChunk && samples % 1000 === 0) await onChunk(samples, sampleSize)
    }

    return { offset: Number.isFinite(offset) ? offset : 0, samples, hits }
  }

  /**
   * Estatisticas da relacao espacial entre duas malhas, por amostragem.
   *
   * E o que permite dizer se duas arcadas estao numa relacao intermaxilar
   * plausivel ou se cada uma esta apenas deitada no proprio plano — situacao
   * comum, porque exportadores de modelo reapoiam cada arcada em Z = 0 com a
   * face oclusal para cima, para impressao 3D.
   */
  async relationship(
    sourceId: string,
    targetId: string,
    sourceMatrix: Mat4,
    targetMatrix: Mat4,
    sampleSize: number,
    maxDistance: number,
    onChunk?: ChunkCallback,
  ): Promise<RelationshipStats> {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const toTargetLocal = invertRigid(targetMatrix)

    const n = source.positions.length / 3
    const stride = Math.max(1, Math.floor(n / Math.max(1, sampleSize)))
    const p: Vec3 = [0, 0, 0]
    const signed: number[] = []

    let samples = 0
    let penetrating = 0
    for (let i = 0; i < n; i += stride) {
      p[0] = source.positions[i * 3]
      p[1] = source.positions[i * 3 + 1]
      p[2] = source.positions[i * 3 + 2]
      const local = applyMat4(toTargetLocal, applyMat4(sourceMatrix, p))
      samples++
      const hit = this.closestSigned(target, local, maxDistance)
      if (hit) {
        signed.push(hit.signed)
        // Só conta como penetracao onde o sinal ainda e confiavel.
        if (hit.signed < 0 && hit.distance <= SIGN_TRUST_MM) penetrating++
      }
      if (onChunk && samples % 1000 === 0) await onChunk(samples, sampleSize)
    }

    signed.sort((a, b) => a - b)
    // Sem nenhum par dentro do raio, a distancia nao e desconhecida: e MAIOR que
    // o raio de busca. Devolver NaN aqui imprimia "Folga minima NaN mm" na tela
    // toda vez que a boca ficava aberta o bastante para nada se alcancar.
    const at = (q: number) =>
      signed.length ? signed[Math.min(signed.length - 1, Math.floor(signed.length * q))] : maxDistance

    // Spread com dezenas de milhares de argumentos estoura a pilha; laco.
    const absolutos = signed.map(Math.abs)
    let minAbs = Infinity
    for (const d of absolutos) if (d < minAbs) minAbs = d

    return {
      samples,
      matched: signed.length,
      penetrating,
      // Encostando: 0,3 mm cobre a folga residual tipica de um registro de
      // mordida de scanner, que raramente fecha em zero absoluto.
      touching: absolutos.filter((d) => d <= 0.3).length,
      min: signed.length ? signed[0] : maxDistance,
      minUnsigned: absolutos.length ? minAbs : maxDistance,
      nearFraction: absolutos.length
        ? absolutos.filter((d) => d <= 1).length / absolutos.length
        : 0,
      p05: at(0.05),
      median: at(0.5),
      maxDistance,
    }
  }

  /**
   * Registro global: procura a pose que melhor encaixa a fonte no alvo sem
   * depender de um alinhamento inicial bom.
   *
   * O ICP sozinho e local — parte de onde esta e cai no minimo mais proximo.
   * Aqui varias hipoteses de partida sao geradas (alinhamento de centroides,
   * inversoes de 180 graus em torno dos eixos principais e uma varredura de
   * rotacao no plano), cada uma recebe um ICP curto, e a melhor por FRACAO DE
   * SOBREPOSICAO segue para um ICP longo.
   *
   * A pontuacao usa sobreposicao, nao residuo: com malhas que se cobrem
   * parcialmente — e uma mordida vestibular cobre so uma faixa de cada arcada —
   * um encaixe minusculo tem residuo minusculo e venceria por RMS.
   */
  async globalRegister(
    sourceId: string,
    targetId: string,
    initial: Mat4,
    options: GlobalRegisterOptions = {},
    onChunk?: ChunkCallback,
  ): Promise<GlobalRegisterResult> {
    const {
      inlierDistance = 0.6,
      yawSteps = 12,
      sampleSize = 1500,
      trimRatio = 0.55,
      finalists = 4,
    } = options

    const source = this.require(sourceId)
    const target = this.require(targetId)
    const closest = (p: Vec3, maxD: number) => this.closestSigned(target, p, maxD)

    // Escala do caso, usada para dimensionar os raios de busca. Uma arcada tem
    // 40 a 90 mm; fixar milimetros na mao quebraria com qualquer outra escala.
    const span = extent(target.positions)

    // Amostra fixa da fonte, usada para pontuar todas as hipoteses de forma
    // comparavel.
    const n = source.positions.length / 3
    const stride = Math.max(1, Math.floor(n / sampleSize))
    const probe: Vec3[] = []
    for (let i = 0; i < n; i += stride) {
      probe.push([
        source.positions[i * 3],
        source.positions[i * 3 + 1],
        source.positions[i * 3 + 2],
      ])
    }

    const score = (m: Mat4, tolerance: number): { inlierFraction: number; rmsd: number } => {
      let inliers = 0
      let sse = 0
      for (const q of probe) {
        const hit = closest(applyMat4(m, q), tolerance)
        if (!hit) continue
        inliers++
        sse += hit.distance * hit.distance
      }
      return {
        inlierFraction: inliers / probe.length,
        rmsd: inliers ? Math.sqrt(sse / inliers) : Infinity,
      }
    }

    const hypotheses = buildHypotheses(source.positions, target.positions, initial, yawSteps)

    // ---- triagem: ICP curto e LARGO em cada hipotese ----------------------
    //
    // O raio de correspondencia da triagem precisa ser da ordem do proprio
    // caso, nao de milimetros. Uma varredura de mordida cobre as duas arcadas,
    // entao o centroide dela nao coincide com o de nenhuma das duas: a hipotese
    // nasce dezenas de milimetros fora. Com raio apertado o ICP nao alcanca
    // par nenhum util e todas as hipoteses empatam num encaixe ruim.
    const triage: Array<{ index: number; matrix: Mat4; inlierFraction: number; rmsd: number }> = []
    for (let index = 0; index < hypotheses.length; index++) {
      const m = runIcp(source.positions, closest, hypotheses[index], {
        maxIterations: 8,
        sampleSize: 500,
        maxCorrespondenceDistance: span * 0.35,
        trimRatio,
      }).matrix
      triage.push({ index, matrix: m, ...score(m, span * 0.08) })
      await onChunk?.(index + 1, hypotheses.length)
    }
    triage.sort((a, b) => b.inlierFraction - a.inlierFraction || a.rmsd - b.rmsd)

    // ---- refino grosso-para-fino nos finalistas ---------------------------
    const schedule = refineSchedule(span)

    // A pose RECEBIDA e sempre finalista, mesmo que a triagem a classifique
    // mal. Quando o scanner ja exporta tudo num referencial comum — o caso mais
    // comum na pratica — ela e a resposta certa, e uma triagem grosseira pode
    // deixa-la de fora por causa de um ICP curto e largo demais.
    const semear = triage.slice(0, Math.max(1, finalists))
    if (!semear.some((c) => c.index === 0)) semear.unshift(triage.find((c) => c.index === 0)!)

    let best: GlobalRegisterResult | null = null
    const considerar = (m: Mat4, hypothesis: number, converged: boolean) => {
      const s = score(m, inlierDistance)
      if (
        !best ||
        s.inlierFraction > best.inlierFraction + 1e-6 ||
        (Math.abs(s.inlierFraction - best.inlierFraction) <= 1e-6 && s.rmsd < best.rmsd)
      ) {
        best = {
          matrix: m,
          inlierFraction: s.inlierFraction,
          rmsd: s.rmsd,
          hypothesis,
          hypothesesTried: hypotheses.length,
          converged,
        }
      }
    }

    for (const cand of semear) {
      let m = cand.matrix
      let converged = false
      for (const step of schedule) {
        const r = await this.runBatchedIcp(source.positions, closest, m, step, trimRatio, onChunk)
        m = r.matrix
        converged = r.converged
      }
      considerar(m, cand.index, converged)
    }

    // Rede de seguranca: a pose de entrada, SEM refino nenhum, tambem disputa.
    //
    // Sem isto a busca pode devolver um encaixe pior do que o que recebeu — foi
    // o que aconteceu com dados reais de paciente, em que uma hipotese invertida
    // de 178 graus venceu a triagem e o resultado ficou abaixo da propria
    // identidade. Uma busca que piora o estado e pior que busca nenhuma.
    considerar(initial, -1, false)

    return best!
  }

  /**
   * Refino grosso-para-fino a partir de uma pose inicial JA proxima — tipicamente
   * a que sai de pontos homologos marcados pelo usuario.
   *
   * Nao gera hipoteses: confia na pose recebida e so a apura. E o caminho
   * confiavel quando as malhas se cobrem parcialmente, situacao em que a busca
   * automatica nao da conta (ver `globalRegister`).
   */
  async refineRegistration(
    sourceId: string,
    targetId: string,
    initial: Mat4,
    inlierDistance = 0.6,
    onChunk?: ChunkCallback,
  ): Promise<GlobalRegisterResult> {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const closest = (p: Vec3, maxD: number) => this.closestSigned(target, p, maxD)
    const span = extent(target.positions)

    let m = initial
    let converged = false
    for (const step of refineSchedule(span)) {
      const r = await this.runBatchedIcp(source.positions, closest, m, step, 0.55, onChunk)
      m = r.matrix
      converged = r.converged
    }

    const { inlierFraction, rmsd } = this.scoreFit(sourceId, targetId, m, inlierDistance)
    return {
      matrix: m,
      inlierFraction,
      rmsd,
      hypothesis: -1,
      hypothesesTried: 0,
      converged,
    }
  }

  /** Fracao da fonte que encosta no alvo, e o residuo entre esses pontos. */
  scoreFit(
    sourceId: string,
    targetId: string,
    matrix: Mat4,
    tolerance: number,
    sampleSize = 2000,
  ): { inlierFraction: number; rmsd: number } {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const n = source.positions.length / 3
    const stride = Math.max(1, Math.floor(n / sampleSize))

    let inliers = 0
    let sse = 0
    let total = 0
    for (let i = 0; i < n; i += stride) {
      total++
      const hit = this.closestSigned(
        target,
        applyMat4(matrix, [
          source.positions[i * 3],
          source.positions[i * 3 + 1],
          source.positions[i * 3 + 2],
        ]),
        tolerance,
      )
      if (!hit) continue
      inliers++
      sse += hit.distance * hit.distance
    }
    return {
      inlierFraction: total ? inliers / total : 0,
      rmsd: inliers ? Math.sqrt(sse / inliers) : Infinity,
    }
  }

  async icp(
    sourceId: string,
    targetId: string,
    initial: Mat4,
    options?: Partial<IcpOptions>,
    onChunk?: ChunkCallback,
  ): Promise<IcpSummary> {
    const source = this.require(sourceId)
    const target = this.require(targetId)
    const closest = (p: Vec3, maxD: number) => this.closestSigned(target, p, maxD)
    const opt = { ...DEFAULT_ICP, ...options }

    const r = await this.runBatchedIcp(
      source.positions,
      closest,
      initial,
      {
        dist: opt.maxCorrespondenceDistance,
        iters: opt.maxIterations,
        samples: opt.sampleSize,
      },
      opt.trimRatio,
      onChunk,
    )
    return r
  }

  /**
   * Roda o ICP em lotes de `ICP_BATCH` iteracoes, cedendo o controle entre
   * eles. O resultado e identico ao de uma corrida unica — a unica coisa que
   * muda e a aba deixar de congelar quando o motor roda na thread principal.
   */
  private async runBatchedIcp(
    positions: Float32Array,
    closest: (p: Vec3, maxD: number) => (ClosestPointHit & { signed: number }) | null,
    initial: Mat4,
    step: { dist: number; iters: number; samples: number },
    trimRatio: number,
    onChunk?: ChunkCallback,
  ): Promise<IcpSummary> {
    let m = initial
    let iterations = 0
    let rmsd = Infinity
    let pairs = 0
    let converged = false

    for (let done = 0; done < step.iters; done += ICP_BATCH) {
      const r = runIcp(positions, closest, m, {
        maxIterations: Math.min(ICP_BATCH, step.iters - done),
        sampleSize: step.samples,
        maxCorrespondenceDistance: step.dist,
        trimRatio,
      })
      m = r.matrix
      iterations += r.iterations
      rmsd = r.rmsd
      pairs = r.pairs
      converged = r.converged
      await onChunk?.(Math.min(done + ICP_BATCH, step.iters), step.iters)
      if (converged) break
    }
    return { matrix: m, iterations, rmsd, pairs, converged }
  }

  correspondence(aId: string, bId: string, tolerance?: number): CorrespondenceSummary {
    const a = this.require(aId)
    const b = this.require(bId)
    const r = detectExactCorrespondence(a.positions, b.positions, tolerance)
    return {
      found: r.found,
      matrix: r.fit ? r.fit.matrix : null,
      rmsd: r.fit?.rmsd ?? NaN,
      maxError: r.fit?.maxError ?? NaN,
      angleDeg: r.fit?.angleDeg ?? NaN,
      translation: r.fit ? r.fit.translation : [0, 0, 0],
      sampled: r.sampled,
      reason: r.reason,
    }
  }
}

// ---------------------------------------------------------------------------
// Hipoteses de partida do registro global
// ---------------------------------------------------------------------------

/**
 * Numero de iteracoes de ICP entre duas oportunidades de ceder o controle.
 *
 * O ICP e iterativo e sem estado alem da matriz, entao da para roda-lo em lotes
 * e devolver o controle ao event loop entre eles. Sem isso, no modo sem worker
 * a aba congela por dezenas de segundos — e o proprio indicador de progresso
 * nasce e morre dentro do bloqueio, sem nunca chegar a ser pintado.
 */
const ICP_BATCH = 6

/**
 * Agenda grosso-para-fino do ICP, dimensionada pela escala do caso.
 *
 * Comecar largo e ir apertando e o que permite corrigir um desalinhamento
 * inicial de milimetros sem depois ficar preso a pares ruins. Os raios sao
 * fracoes da maior dimensao do alvo — fixar milimetros na mao quebraria com
 * qualquer outra escala de modelo.
 */
function refineSchedule(span: number): Array<{ dist: number; iters: number; samples: number }> {
  return [
    { dist: span * 0.12, iters: 20, samples: 1500 },
    { dist: span * 0.03, iters: 25, samples: 3000 },
    { dist: Math.max(1, span * 0.01), iters: 30, samples: 4000 },
  ]
}

/** Maior dimensao da caixa envolvente: a escala do caso, em mm. */
function extent(positions: Float32Array): number {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k]
      if (v < min[k]) min[k] = v
      if (v > max[k]) max[k] = v
    }
  }
  return Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2])
}

function centroidOf(positions: Float32Array, maxSamples = 20000): Vec3 {
  const n = positions.length / 3
  const stride = Math.max(1, Math.floor(n / maxSamples))
  const c: Vec3 = [0, 0, 0]
  let count = 0
  for (let i = 0; i < n; i += stride) {
    c[0] += positions[i * 3]; c[1] += positions[i * 3 + 1]; c[2] += positions[i * 3 + 2]
    count++
  }
  return [c[0] / count, c[1] / count, c[2] / count]
}

/** Eixos principais (PCA), do de maior para o de menor variancia. */
function principalAxes(positions: Float32Array, maxSamples = 20000): [Vec3, Vec3, Vec3] {
  const c = centroidOf(positions, maxSamples)
  const n = positions.length / 3
  const stride = Math.max(1, Math.floor(n / maxSamples))
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let i = 0; i < n; i += stride) {
    const d: Vec3 = [
      positions[i * 3] - c[0],
      positions[i * 3 + 1] - c[1],
      positions[i * 3 + 2] - c[2],
    ]
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) C[r][k] += d[r] * d[k]
  }
  const { vectors } = jacobiEigen(C)
  return [
    normalize(vectors[0] as Vec3),
    normalize(vectors[1] as Vec3),
    normalize(vectors[2] as Vec3),
  ]
}

/**
 * Poses de partida para o registro global.
 *
 * A incognita dominante entre duas malhas de um mesmo caso e uma INVERSAO mais
 * uma rotacao no plano: exportadores reapoiam cada arcada em Z = 0 com a face
 * oclusal para cima, e a orientacao no plano depende de como o caso foi
 * escaneado. Por isso a varredura e feita em torno dos eixos principais do
 * alvo — funciona qualquer que seja o referencial de origem do STL — e nao em
 * torno dos eixos do mundo.
 */
function buildHypotheses(
  sourcePositions: Float32Array,
  targetPositions: Float32Array,
  initial: Mat4,
  yawSteps: number,
): Mat4[] {
  const cs = centroidOf(sourcePositions)
  const ct = centroidOf(targetPositions)
  const [e1, e2, e3] = principalAxes(targetPositions)

  /** Pose que leva p -> R(p - cs) + ct. */
  const about = (r: number[][]): Mat4 => {
    const rcs = applyR(r, cs)
    return composeRT(r, [ct[0] - rcs[0], ct[1] - rcs[1], ct[2] - rcs[2]])
  }

  const identity = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  // Inverter 180 graus em torno de e3 e a mesma coisa que uma volta de meia
  // varredura, entao so e1 e e2 acrescentam poses novas.
  const flips = [identity, rotationAroundAxis(e1, Math.PI), rotationAroundAxis(e2, Math.PI)]

  // A pose atual entra na disputa: se o scanner ja exportou tudo no mesmo
  // referencial, ela vence sem custo nenhum.
  const out: Mat4[] = [initial]
  for (const flip of flips) {
    for (let k = 0; k < yawSteps; k++) {
      const yaw = rotationAroundAxis(e3, (2 * Math.PI * k) / yawSteps)
      out.push(about(matMul3(flip, yaw)))
    }
  }
  return out
}

/** Normal da face `faceIndex` de uma malha nao indexada (sopa de triangulos). */
function faceNormal(positions: Float32Array, faceIndex: number, out: Vec3): Vec3 {
  const k = faceIndex * 9
  const ax = positions[k], ay = positions[k + 1], az = positions[k + 2]
  const ux = positions[k + 3] - ax, uy = positions[k + 4] - ay, uz = positions[k + 5] - az
  const vx = positions[k + 6] - ax, vy = positions[k + 7] - ay, vz = positions[k + 8] - az
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const len = Math.hypot(nx, ny, nz) || 1
  out[0] = nx / len; out[1] = ny / len; out[2] = nz / len
  return out
}
