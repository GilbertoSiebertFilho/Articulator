/** Analise oclusal: contatos, curvas de compensacao e envelope de Posselt. */

import { useMemo } from 'react'
import { useStore, type MultiPointKey } from '../state/store'
import { useCaseGeometry, useMandible, useOverjetOverbite } from '../state/hooks'
import {
  analyzeCurveOfSpee,
  analyzeCurveOfWilson,
  analyzeOcclusalPlane,
  buildPosseltDiagram,
} from '../core/analysis'
import { applyMat4 } from '../core/linalg'
import { Button, Empty, Row, Section, Slider, Stat, Toggle } from './kit'
import { PosseltChart } from './PosseltChart'

export function AnalysisPanel() {
  const computeContacts = useStore((s) => s.computeContacts)
  const report = useStore((s) => s.occlusalReport)
  const thresholds = useStore((s) => s.thresholds)
  const setThresholds = useStore((s) => s.setThresholds)
  const viewMode = useStore((s) => s.viewMode)
  const setViewMode = useStore((s) => s.setViewMode)
  const mounted = useStore((s) => s.mounted)
  const busy = useStore((s) => s.busy)

  return (
    <>
      <Section
        title="Mapa de contatos"
        hint="Calcula a distancia com sinal de cada vertice mandibular ate a superficie maxilar, na posicao ATUAL do articulador. Distancia negativa = penetracao = interferencia."
      >
        <Row>
          <Button variant="primary" onClick={() => void computeContacts()} disabled={!!busy}>
            Calcular contatos na posicao atual
          </Button>
          <Toggle
            label="Exibir mapa"
            checked={viewMode === 'contatos'}
            onChange={(v) => setViewMode(v ? 'contatos' : 'normal')}
          />
        </Row>

        <Slider
          label="Limiar de contato"
          value={thresholds.contact}
          min={0.01}
          max={0.5}
          step={0.01}
          unit="mm"
          onChange={(v) => setThresholds({ contact: v })}
          reference="Equivale a espessura do papel carbono: 8 a 12 µm no papel fino, 40 a 200 µm no comum."
        />
        <Slider
          label="Limiar de proximidade"
          value={thresholds.proximity}
          min={0.1}
          max={3}
          step={0.05}
          unit="mm"
          onChange={(v) => setThresholds({ proximity: v })}
          reference="Ate onde o mapa mostra aproximacao antes de considerar 'sem contato'."
        />

        <div className="legend">
          <span className="chip pen" /> penetracao
          <span className="chip contact" /> contato
          <span className="chip near" /> proximo
          <span className="chip far" /> sem contato
        </div>

        {report ? (
          <>
            <div className="stats">
              <Stat label="Pontos de contato" value={String(report.spots.length)} />
              <Stat
                label="Area de contato"
                value={`${report.totalContactArea.toFixed(1)} mm²`}
              />
              <Stat
                label="Penetracao maxima"
                value={`${report.maxPenetration.toFixed(3)} mm`}
                tone={report.maxPenetration > 0.1 ? 'bad' : report.maxPenetration > 0 ? 'warn' : 'ok'}
                hint="Indica interferencia: as superficies se atravessam nesta posicao."
              />
              <Stat
                label="Area em interferencia"
                value={`${report.totalInterferenceArea.toFixed(1)} mm²`}
                tone={report.totalInterferenceArea > 0 ? 'warn' : 'ok'}
              />
              <Stat
                label="Equilibrio D / E"
                value={`${report.balance.right.toFixed(0)}% / ${report.balance.left.toFixed(0)}%`}
                tone={Math.abs(report.balance.right - 50) < 15 ? 'ok' : 'warn'}
                hint="Distribuicao da area de contato entre os lados. Assimetria acima de 15 pontos merece atencao."
              />
              <Stat
                label="Menor folga"
                value={`${report.minClearance.toFixed(2)} mm`}
                hint="Menor distancia fora das areas ja consideradas em contato."
              />
            </div>

            <table className="spots">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Lado</th>
                  <th>Area</th>
                  <th>Folga min.</th>
                  <th>Posicao (X / Y / Z)</th>
                </tr>
              </thead>
              <tbody>
                {report.spots.slice(0, 24).map((s, i) => (
                  <tr key={i} className={s.isInterference ? 'interference' : ''}>
                    <td>{i + 1}</td>
                    <td>{s.side === 'right' ? 'D' : 'E'}</td>
                    <td>{s.area.toFixed(2)} mm²</td>
                    <td>{s.minDistance.toFixed(3)} mm</td>
                    <td>{s.center.map((v) => v.toFixed(1)).join(' / ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {report.spots.length > 24 && (
              <p className="hint">
                Mostrando os 24 maiores de {report.spots.length} pontos, ordenados por area.
              </p>
            )}
          </>
        ) : (
          <Empty>Ainda sem mapa calculado nesta posicao.</Empty>
        )}
      </Section>

      <OverjetOverbiteSection />
      <CurvesSection />

      <Section
        title="Envelope de movimentos (Posselt)"
        defaultOpen={false}
        hint="Trajetos-borda do ponto incisal gerados pela cinematica do articulador ja ajustado."
      >
        {mounted ? <PosseltSection /> : <Empty>Monte o caso para tracar o envelope.</Empty>}
      </Section>
    </>
  )
}

// ---------------------------------------------------------------------------

function OverjetOverbiteSection() {
  const result = useOverjetOverbite()

  return (
    <Section title="Sobressaliencia e sobremordida">
      {result ? (
        <>
          <div className="stats">
            <Stat
              label="Overjet"
              value={`${result.overjet.toFixed(2)} mm`}
              tone={result.overjet < 0 || result.overjet > 4 ? 'warn' : 'ok'}
            />
            <Stat
              label="Overbite"
              value={`${result.overbite.toFixed(2)} mm`}
              tone={result.overbite < 0 || result.overbite > 4 ? 'warn' : 'ok'}
            />
          </div>
          <p className="callout">{result.interpretation}</p>
        </>
      ) : (
        <Empty>Marque os pontos incisais superior e inferior na aba Montagem.</Empty>
      )}
    </Section>
  )
}

// ---------------------------------------------------------------------------

const CURVE_SPECS = [
  {
    key: 'spee' as const,
    title: 'Curva de Spee',
    hint: 'Marque as cuspides vestibulares inferiores de um lado, do canino ao ultimo molar. O ajuste e feito no plano sagital.',
    analyze: analyzeCurveOfSpee,
  },
  {
    key: 'wilson' as const,
    title: 'Curva de Wilson',
    hint: 'Marque as cuspides vestibular e lingual de molares homologos (direito e esquerdo). O ajuste e feito no plano frontal.',
    analyze: analyzeCurveOfWilson,
  },
]

function CurvesSection() {
  const landmarks = useStore((s) => s.landmarks)
  const mandible = useMandible()
  const pickTarget = useStore((s) => s.pickTarget)
  const setPickTarget = useStore((s) => s.setPickTarget)
  const clearLandmark = useStore((s) => s.clearLandmark)

  const toWorld = (key: MultiPointKey) =>
    mandible ? landmarks[key].map((p) => applyMat4(mandible.matrix, p)) : []

  return (
    <Section title="Curvas de compensacao" defaultOpen={false}>
      {!mandible && <Empty>Defina o modelo mandibular para marcar as cuspides.</Empty>}

      {CURVE_SPECS.map((spec) => {
        const world = toWorld(spec.key)
        const armed = pickTarget === spec.key
        let result: ReturnType<typeof analyzeCurveOfSpee> | null = null
        let error: string | null = null
        try {
          if (world.length >= 3) result = spec.analyze(world)
        } catch (e) {
          error = e instanceof Error ? e.message : String(e)
        }

        return (
          <div key={spec.key} className="curve">
            <strong>{spec.title}</strong>
            <p className="hint">{spec.hint}</p>
            <Row>
              <Button
                variant={armed ? 'primary' : 'default'}
                active={armed}
                disabled={!mandible}
                onClick={() => setPickTarget(armed ? null : spec.key)}
              >
                {armed ? `Marcando… (${world.length})` : `Marcar pontos (${world.length})`}
              </Button>
              {world.length > 0 && (
                <Button variant="ghost" onClick={() => clearLandmark(spec.key)}>
                  Limpar
                </Button>
              )}
            </Row>
            {error && <p className="callout bad">{error}</p>}
            {result && (
              <>
                <div className="stats">
                  <Stat
                    label="Raio"
                    value={Number.isFinite(result.radius) ? `${result.radius.toFixed(0)} mm` : '∞'}
                  />
                  <Stat label="Profundidade" value={`${result.depth.toFixed(2)} mm`} />
                  <Stat label="Residuo do ajuste" value={`${result.rmsd.toFixed(3)} mm`} />
                </div>
                <p className="callout">{result.interpretation}</p>
              </>
            )}
            {!result && !error && world.length > 0 && (
              <p className="hint">Faltam {3 - world.length} ponto(s) para ajustar a curva.</p>
            )}
          </div>
        )
      })}

      <OcclusalPlaneBlock />
    </Section>
  )
}

function OcclusalPlaneBlock() {
  const landmarks = useStore((s) => s.landmarks)
  const mandible = useMandible()
  const pickTarget = useStore((s) => s.pickTarget)
  const setPickTarget = useStore((s) => s.setPickTarget)
  const clearLandmark = useStore((s) => s.clearLandmark)
  const armed = pickTarget === 'occlusalPlane'

  const result = useMemo(() => {
    if (!mandible || landmarks.occlusalPlane.length < 3) return null
    try {
      return analyzeOcclusalPlane(
        landmarks.occlusalPlane.map((p) => applyMat4(mandible.matrix, p)),
      )
    } catch {
      return null
    }
  }, [mandible, landmarks.occlusalPlane])

  return (
    <div className="curve">
      <strong>Plano oclusal (verificacao)</strong>
      <p className="hint">
        Marque 3 ou mais cuspides inferiores para conferir a inclinacao e o canting do plano
        oclusal ja montado.
      </p>
      <Row>
        <Button
          variant={armed ? 'primary' : 'default'}
          active={armed}
          disabled={!mandible}
          onClick={() => setPickTarget(armed ? null : 'occlusalPlane')}
        >
          {armed
            ? `Marcando… (${landmarks.occlusalPlane.length})`
            : `Marcar pontos (${landmarks.occlusalPlane.length})`}
        </Button>
        {landmarks.occlusalPlane.length > 0 && (
          <Button variant="ghost" onClick={() => clearLandmark('occlusalPlane')}>
            Limpar
          </Button>
        )}
      </Row>
      {result && (
        <div className="stats">
          <Stat
            label="Inclinacao"
            value={`${result.inclinationDeg.toFixed(1)}°`}
            hint="Positivo = o plano desce anteriormente."
          />
          <Stat
            label="Canting"
            value={`${result.cantingDeg.toFixed(1)}°`}
            tone={Math.abs(result.cantingDeg) > 3 ? 'warn' : 'ok'}
            hint="Inclinacao lateral. Positivo = lado direito mais baixo."
          />
          <Stat label="Residuo" value={`${result.rmsd.toFixed(2)} mm`} />
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------

function PosseltSection() {
  const params = useStore((s) => s.articulator)
  const geom = useCaseGeometry()

  const diagram = useMemo(
    () => (geom ? buildPosseltDiagram(params, geom) : null),
    [params, geom],
  )

  if (!diagram) return <Empty>Marque o ponto incisal inferior para tracar o envelope.</Empty>

  return (
    <>
      <div className="stats">
        <Stat
          label="Abertura maxima (incisal)"
          value={`${diagram.maxOpening.toFixed(1)} mm`}
          hint="Do ponto incisal, na amplitude simulada de rotacao pura do eixo de charneira."
        />
        <Stat label="Percurso protrusivo" value={`${diagram.protrusiveRange.toFixed(1)} mm`} />
        <Stat
          label="Angulo do arco gotico"
          value={`${diagram.gothicArchAngleDeg.toFixed(0)}°`}
          tone={
            diagram.gothicArchAngleDeg > 100 && diagram.gothicArchAngleDeg < 130 ? 'ok' : 'warn'
          }
          hint="Entre os dois trajetos de lateralidade, vistos de cima. Faixa usual: 110° a 120°."
        />
      </div>
      <PosseltChart diagram={diagram} />
    </>
  )
}
