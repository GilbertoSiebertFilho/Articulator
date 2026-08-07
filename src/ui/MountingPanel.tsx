/**
 * Montagem no articulador: marcacao dos pontos de referencia, transferencia
 * por arco facial / valores medios e assentamento dos modelos.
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
  const seatModels = useStore((s) => s.seatModels)
  const registerByIcp = useStore((s) => s.registerByIcp)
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
      <Section
        title="1. Pontos de referencia"
        hint="Marque na maxila os tres pontos que definem o plano oclusal e a linha media. Na mandibula, o ponto incisal — e ele que a guia incisal comanda."
      >
        {!maxillaId && <Empty>Defina um modelo como MAXILA na aba Modelos.</Empty>}
        {MAXILLARY_PICKS.map(renderPick)}
        <hr />
        {!mandibleId && <Empty>Defina um modelo como MANDIBULA na aba Modelos.</Empty>}
        {MANDIBULAR_PICKS.map(renderPick)}
      </Section>

      <Section
        title="2. Transferencia (arco facial / valores medios)"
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
            tone={Math.abs(balkwillAngle(mounting) - 26) < 8 ? 'ok' : 'warn'}
            hint="Entre o plano de Bonwill e o plano oclusal. Referencia: 26°."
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

      <Section
        title="3. Relacao intermaxilar"
        defaultOpen={false}
        hint="Se os STLs vieram sem registro de mordida do scanner, use estas ferramentas para estabelecer a relacao entre as arcadas."
      >
        <Row>
          <Button
            disabled={!maxillaId || !mandibleId}
            onClick={() => void seatModels()}
            title="Aproxima a mandibula ao longo da vertical ate o primeiro contato"
          >
            Assentar ate o primeiro contato
          </Button>
        </Row>
        <p className="hint">
          Busca binaria na elevacao da mandibula ate a folga minima chegar a zero. Serve
          para casos como os modelos exportados com bases independentes, em que cada arcada
          vem apoiada no proprio plano.
        </p>
        <Row>
          <Button
            disabled={!maxillaId || !mandibleId}
            onClick={() => mandibleId && maxillaId && void registerByIcp(mandibleId, maxillaId)}
            title="Refina o alinhamento atual da mandibula contra a maxila"
          >
            Refinar por ICP
          </Button>
        </Row>
        <p className="hint">
          ICP ponto-a-plano com corte de outliers. Refina um alinhamento ja proximo — nao
          substitui um registro de mordida clinico.
        </p>
      </Section>
    </>
  )
}
