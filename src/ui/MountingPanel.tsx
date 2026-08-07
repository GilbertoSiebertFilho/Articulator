/**
 * Montagem no articulador, na ordem em que as coisas precisam acontecer:
 *
 *   1. relacao intermaxilar — pôr as duas arcadas em oclusao uma com a outra
 *   2. pontos de referencia — onde estao o ponto incisal e o plano oclusal
 *   3. transferencia        — levar o conjunto ao eixo intercondilar
 *
 * A ordem importa e nao e obvia. Marcar pontos e montar posiciona a MAXILA em
 * relacao ao eixo intercondilar; a mandibula so acompanha rigidamente. Se as
 * duas arcadas chegaram sem relacao entre si — o que e comum, porque
 * exportadores reapoiam cada uma no proprio plano —, montar nao inventa uma. O
 * passo 1 tem de vir antes.
 */

import { useStore, type SinglePointKey } from '../state/store'
import { balkwillAngle } from '../core/mounting'
import { Button, Empty, Row, Section, Slider, Stat } from './kit'

interface PickSpec {
  key: SinglePointKey
  label: string
  model: 'maxila' | 'mandibula'
  hint: string
}

const MAXILLARY_PICKS: PickSpec[] = [
  {
    key: 'maxillaryIncisal',
    label: 'Ponto incisal superior',
    model: 'maxila',
    hint: 'Meio das bordas incisais dos incisivos centrais superiores.',
  },
  {
    key: 'maxillaryMolarRight',
    label: 'Referencia posterior DIREITA',
    model: 'maxila',
    hint: 'Cuspide mesiovestibular do primeiro molar superior direito (16).',
  },
  {
    key: 'maxillaryMolarLeft',
    label: 'Referencia posterior ESQUERDA',
    model: 'maxila',
    hint: 'Cuspide mesiovestibular do primeiro molar superior esquerdo (26).',
  },
]

const MANDIBULAR_PICKS: PickSpec[] = [
  {
    key: 'mandibularIncisal',
    label: 'Ponto incisal inferior',
    model: 'mandibula',
    hint: 'Meio das bordas incisais dos incisivos centrais inferiores. E o ponto que a guia incisal controla.',
  },
]

export function MountingPanel() {
  const landmarks = useStore((s) => s.landmarks)
  const pickTarget = useStore((s) => s.pickTarget)
  const setPickTarget = useStore((s) => s.setPickTarget)
  const clearLandmark = useStore((s) => s.clearLandmark)
  const mounting = useStore((s) => s.mounting)
  const setMounting = useStore((s) => s.setMounting)
  const applyMounting = useStore((s) => s.applyMounting)
  const mounted = useStore((s) => s.mounted)
  const maxillaId = useStore((s) => s.maxillaId)
  const mandibleId = useStore((s) => s.mandibleId)
  const icd = useStore((s) => s.articulator.intercondylarDistance)

  const renderPick = (spec: PickSpec) => {
    const value = landmarks[spec.key]
    const isSet = value !== null
    const armed = pickTarget === spec.key
    const modelReady = spec.model === 'maxila' ? !!maxillaId : !!mandibleId
    return (
      <div key={spec.key} className={`pick ${isSet ? 'set' : ''}`}>
        <div className="pick-head">
          <span className="pick-dot" />
          <div>
            <strong>{spec.label}</strong>
            <p className="hint">{spec.hint}</p>
          </div>
        </div>
        <Row>
          <Button
            variant={armed ? 'primary' : 'default'}
            active={armed}
            disabled={!modelReady}
            onClick={() => setPickTarget(armed ? null : spec.key)}
            title={modelReady ? undefined : `Defina o modelo ${spec.model} primeiro`}
          >
            {armed ? 'Clique no modelo…' : isSet ? 'Remarcar' : 'Marcar'}
          </Button>
          {isSet && (
            <Button variant="ghost" onClick={() => clearLandmark(spec.key)}>
              Limpar
            </Button>
          )}
          {value && (
            <span className="coords">{value.map((v) => v.toFixed(1)).join(', ')}</span>
          )}
        </Row>
      </div>
    )
  }

  const maxReady =
    landmarks.maxillaryIncisal && landmarks.maxillaryMolarRight && landmarks.maxillaryMolarLeft

  return (
    <>
      <ArticulationSection />

      <Section
        title="2. Pontos de referencia"
        hint="Marque na maxila os tres pontos que definem o plano oclusal e a linha media. Na mandibula, o ponto incisal — e ele que a guia incisal comanda."
      >
        {!maxillaId && <Empty>Defina um modelo como MAXILA na aba Modelos.</Empty>}
        {MAXILLARY_PICKS.map(renderPick)}
        <hr />
        {!mandibleId && <Empty>Defina um modelo como MANDIBULA na aba Modelos.</Empty>}
        {MANDIBULAR_PICKS.map(renderPick)}
        <p className="hint">
          Estes pontos posicionam o conjunto em relacao ao eixo intercondilar. Eles NAO
          articulam as arcadas uma com a outra — isso e o passo 1.
        </p>
      </Section>

      <Section
        title="3. Transferencia (arco facial / valores medios)"
        hint="Os valores medios abaixo reproduzem a montagem por valores medios. Com arco facial, substitua pelos numeros medidos no paciente."
      >
        <Slider
          label="Triangulo de Bonwill"
          value={mounting.bonwillDistance}
          min={80}
          max={140}
          step={1}
          unit="mm"
          onChange={(v) => setMounting({ bonwillDistance: v })}
          reference="Condilo ao ponto incisal. Media classica: 110 mm (4 polegadas)."
        />
        <Slider
          label="Inclinacao do plano de Bonwill"
          value={mounting.bonwillAngle}
          min={0}
          max={45}
          step={0.5}
          unit="°"
          onChange={(v) => setMounting({ bonwillAngle: v })}
          reference="Abaixo do horizontal de referencia. ~24° em valores medios."
        />
        <Slider
          label="Inclinacao do plano oclusal"
          value={mounting.occlusalPlaneAngle}
          min={-10}
          max={30}
          step={0.5}
          unit="°"
          onChange={(v) => setMounting({ occlusalPlaneAngle: v })}
          reference="Positivo = desce anteriormente. Faixa usual: 5° a 15°."
        />
        <Slider
          label="Desvio da linha media"
          value={mounting.midlineOffset}
          min={-10}
          max={10}
          step={0.5}
          unit="mm"
          onChange={(v) => setMounting({ midlineOffset: v })}
          reference="Assimetria registrada pelo arco facial. Zero em casos simetricos."
        />

        <div className="stats">
          <Stat
            label="Angulo de Balkwill implicito"
            value={`${balkwillAngle(mounting).toFixed(1)}°`}
            tone={
              balkwillAngle(mounting) >= 8 && balkwillAngle(mounting) <= 34 ? 'ok' : 'warn'
            }
            hint="Diferenca entre a inclinacao do plano de Bonwill e a do plano oclusal. Os 26° de tabela sao medidos contra outra referencia, entao aqui a faixa util e mais larga: 8° a 34°."
          />
          <Stat label="Distancia intercondilar" value={`${icd.toFixed(0)} mm`} />
        </div>

        <Row>
          <Button variant="primary" disabled={!maxReady} onClick={applyMounting}>
            {mounted ? 'Remontar no articulador' : 'Montar no articulador'}
          </Button>
        </Row>
        {!maxReady && <Empty>Marque os tres pontos maxilares para habilitar a montagem.</Empty>}
      </Section>
    </>
  )
}

// ---------------------------------------------------------------------------

/**
 * Passo 1: pôr as duas arcadas em relacao uma com a outra.
 *
 * Mostra o diagnostico medido — nao uma suposicao — e oferece os tres caminhos,
 * do mais confiavel ao mais aproximado: varredura de mordida, refino por ICP e
 * assentamento vertical.
 */
function ArticulationSection() {
  const models = useStore((s) => s.models)
  const maxillaId = useStore((s) => s.maxillaId)
  const mandibleId = useStore((s) => s.mandibleId)
  const articulation = useStore((s) => s.articulation)
  const busy = useStore((s) => s.busy)
  const articulateWithBiteScan = useStore((s) => s.articulateWithBiteScan)
  const checkArticulation = useStore((s) => s.checkArticulation)
  const seatModels = useStore((s) => s.seatModels)
  const registerByIcp = useStore((s) => s.registerByIcp)

  const scans = models.filter((m) => m.role === 'biteScan')
  const ready = !!maxillaId && !!mandibleId
  const tone =
    articulation?.status === 'articulado'
      ? 'ok'
      : articulation
        ? 'bad'
        : 'neutral'

  return (
    <Section
      title="1. Relacao intermaxilar"
      hint="Antes de qualquer coisa: as duas arcadas precisam estar ocluidas uma com a outra. Scanners costumam exportar cada modelo apoiado no proprio plano, com a face oclusal para cima — nesse estado eles nao tem relacao nenhuma."
    >
      {!ready && <Empty>Defina a MAXILA e a MANDIBULA na aba Modelos.</Empty>}

      {ready && (
        <>
          <Row>
            <Button onClick={() => void checkArticulation()} disabled={!!busy}>
              Verificar relacao
            </Button>
          </Row>

          {articulation && (
            <>
              <p className={`callout ${tone === 'ok' ? 'ok' : 'bad'}`}>
                <strong>{articulation.titulo}.</strong> {articulation.detalhe}
              </p>
              <div className="stats">
                {/* Distancia SEM sinal. Numa malha de scanner, que e superficie
                    aberta e nao solido, o sinal so significa alguma coisa bem
                    perto da superficie — longe dela ele inverte sozinho e
                    produz "folgas" de dezenas de milimetros negativos que nao
                    existem. O texto do diagnostico usa esta mesma medida. */}
                <Stat
                  label="Folga minima"
                  value={`${articulation.stats.minUnsigned.toFixed(2)} mm`}
                  tone={articulation.stats.minUnsigned <= 0.6 ? 'ok' : 'neutral'}
                />
                <Stat
                  label="Folga mediana"
                  value={`${articulation.stats.median.toFixed(2)} mm`}
                  tone={tone === 'ok' ? 'ok' : 'warn'}
                />
                <Stat
                  label="Pontos penetrando"
                  value={`${articulation.stats.matched > 0 ? ((articulation.stats.penetrating / articulation.stats.matched) * 100).toFixed(0) : 0}%`}
                  tone={
                    articulation.stats.matched > 0 &&
                    articulation.stats.penetrating / articulation.stats.matched > 0.15
                      ? 'bad'
                      : 'ok'
                  }
                />
                {/* Quanta superficie chega perto o bastante para ser oclusao, e
                    nao apenas duas malhas vizinhas. Substitui a contagem de
                    "encostando", que e zero na maioria dos registros bons. */}
                <Stat
                  label="Pontos a menos de 1 mm"
                  value={`${(articulation.stats.nearFraction * 100).toFixed(1)}%`}
                  tone={articulation.stats.nearFraction >= 0.004 ? 'ok' : 'warn'}
                />
              </div>
            </>
          )}
        </>
      )}

      <hr />

      <strong>Articular pela varredura de mordida</strong>
      <p className="hint">
        Cada arcada e registrada contra a mordida por busca global — nao exige que os STLs
        cheguem em posicoes parecidas. A composicao das duas poses da a relacao intermaxilar.
        A maxila nao se move: quem vai ao lugar e a mandibula.
      </p>
      {scans.length === 0 ? (
        <Empty>
          Nenhum modelo marcado como "Varredura de mordida". Carregue o STL da mordida e
          escolha esse papel para ele na aba Modelos.
        </Empty>
      ) : (
        scans.map((scan) => (
          <Row key={scan.id}>
            <span className="candidate-name">{scan.name}</span>
            <Button
              variant="primary"
              disabled={!ready || !!busy}
              onClick={() => void articulateWithBiteScan(scan.id)}
            >
              Articular
            </Button>
          </Row>
        ))
      )}

      {scans.length > 0 && <BiteLandmarkPairs />}

      <hr />

      <strong>Ajustes finos</strong>
      <Row>
        <Button
          disabled={!ready || !!busy}
          onClick={() => mandibleId && maxillaId && void registerByIcp(mandibleId, maxillaId)}
          title="Refina o alinhamento atual da mandibula contra a maxila"
        >
          Refinar por ICP
        </Button>
        <Button
          disabled={!ready || !!busy}
          onClick={() => void seatModels()}
          title="Aproxima a mandibula na vertical ate o primeiro contato"
        >
          Assentar ate o primeiro contato
        </Button>
      </Row>
      <p className="hint">
        O ICP refina um alinhamento JA proximo — nao conserta arcadas sem relacao nenhuma. O
        assentamento so desloca na vertical, ate o primeiro contato; nao corrige rotacao nem
        posicao antero-posterior. Nenhum dos dois substitui um registro de mordida clinico.
      </p>
    </Section>
  )
}

// ---------------------------------------------------------------------------

/**
 * Alinhamento por pontos homologos: o caminho confiavel.
 *
 * A busca automatica so acerta quando a mordida ja chega perto das arcadas. Com
 * malhas que se cobrem apenas em parte — que e o caso de uma mordida vestibular
 * — o ICP tem bacia de atracao pequena e assenta num minimo local. Tres pontos
 * marcados resolvem isso, e e o que os CADs odontologicos fazem.
 */
function BiteLandmarkPairs() {
  const landmarks = useStore((s) => s.landmarks)
  const pickTarget = useStore((s) => s.pickTarget)
  const setPickTarget = useStore((s) => s.setPickTarget)
  const clearLandmark = useStore((s) => s.clearLandmark)
  const alignBiteByLandmarks = useStore((s) => s.alignBiteByLandmarks)
  const busy = useStore((s) => s.busy)

  const groups = [
    { arch: 'biteMaxillaArch', scan: 'biteMaxillaScan', label: 'Maxila' },
    { arch: 'biteMandibleArch', scan: 'biteMandibleScan', label: 'Mandibula' },
  ] as const

  const ready = groups.every(
    (g) =>
      landmarks[g.arch].length >= 3 && landmarks[g.arch].length === landmarks[g.scan].length,
  )

  return (
    <>
      <hr />
      <strong>Alinhar por pontos homologos</strong>
      <p className="hint">
        Para cada arcada, marque 3 ou mais pontos bem espalhados e faceis de reconhecer —
        pontas de cuspide, angulos incisais — e depois os MESMOS pontos, na mesma ordem, sobre
        a varredura de mordida. Os pontos na arcada aparecem em verde; os na mordida, em
        laranja.
      </p>

      {groups.map((g) => {
        const nArch = landmarks[g.arch].length
        const nScan = landmarks[g.scan].length
        const balanced = nArch === nScan
        return (
          <div key={g.label} className={`pick ${balanced && nArch >= 3 ? 'set' : ''}`}>
            <div className="pick-head">
              <span className="pick-dot" />
              <div>
                <strong>{g.label} ↔ mordida</strong>
                <p className="hint">
                  {nArch} na arcada · {nScan} na mordida
                  {!balanced && ' — as contagens precisam ser iguais'}
                </p>
              </div>
            </div>
            <Row>
              <Button
                variant={pickTarget === g.arch ? 'primary' : 'default'}
                active={pickTarget === g.arch}
                onClick={() => setPickTarget(pickTarget === g.arch ? null : g.arch)}
              >
                {pickTarget === g.arch ? `Clique na ${g.label.toLowerCase()}…` : `Marcar na ${g.label.toLowerCase()}`}
              </Button>
              <Button
                variant={pickTarget === g.scan ? 'primary' : 'default'}
                active={pickTarget === g.scan}
                onClick={() => setPickTarget(pickTarget === g.scan ? null : g.scan)}
              >
                {pickTarget === g.scan ? 'Clique na mordida…' : 'Marcar na mordida'}
              </Button>
              {(nArch > 0 || nScan > 0) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    clearLandmark(g.arch)
                    clearLandmark(g.scan)
                  }}
                >
                  Limpar
                </Button>
              )}
            </Row>
          </div>
        )
      })}

      <Row>
        <Button variant="primary" disabled={!ready || !!busy} onClick={() => void alignBiteByLandmarks()}>
          Alinhar pelos pontos marcados
        </Button>
      </Row>
      {!ready && (
        <Empty>
          Faltam pontos: sao necessarios ao menos 3 pares por arcada, com o mesmo numero dos
          dois lados.
        </Empty>
      )}
    </>
  )
}
