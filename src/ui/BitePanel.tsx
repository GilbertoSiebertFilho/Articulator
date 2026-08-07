/**
 * Registros de mordida e derivacao dos parametros condilares DO PACIENTE.
 *
 * Este e o ganho real do articulador digital sobre o de bancada: em vez de
 * ajustar as caixas condilares por valores medios de tabela, cada registro
 * excursivo do scanner devolve a trajetoria condilar que aquele paciente
 * efetivamente percorreu.
 */

import { useStore } from '../state/store'
import { Button, Empty, Row, Section, Stat } from './kit'

export function BitePanel() {
  const records = useStore((s) => s.biteRecords)
  const models = useStore((s) => s.models)
  const mandibleId = useStore((s) => s.mandibleId)
  const registerBite = useStore((s) => s.registerBite)
  const applyDerived = useStore((s) => s.applyDerivedParams)
  const autoDetect = useStore((s) => s.autoDetectBites)
  const mounted = useStore((s) => s.mounted)
  const setMovement = useStore((s) => s.setMovement)

  const candidates = models.filter(
    (m) => m.id !== mandibleId && m.role !== 'maxilla' && !records.some((r) => r.modelId === m.id),
  )

  return (
    <>
      <Section
        title="Registros de mordida"
        hint="Scanners intraorais exportam os registros excursivos como a MESMA malha mandibular em outra posicao. O app detecta essa correspondencia e recupera a transformacao rigida exata."
      >
        <Row>
          <Button onClick={() => void autoDetect()} disabled={!mandibleId}>
            Detectar registros automaticamente
          </Button>
        </Row>

        {!mandibleId && <Empty>Defina o modelo MANDIBULAR de referencia primeiro.</Empty>}

        {candidates.length > 0 && (
          <div className="candidates">
            <p className="hint">Modelos ainda nao registrados:</p>
            {candidates.map((m) => (
              <Row key={m.id}>
                <span className="candidate-name">{m.name}</span>
                <Button onClick={() => void registerBite(m.id)}>Registrar</Button>
              </Row>
            ))}
          </div>
        )}

        {!records.length && <Empty>Nenhum registro de mordida reconhecido ainda.</Empty>}

        {records.map((r) => (
          <div key={r.id} className="record">
            <div className="record-head">
              <strong>{r.name}</strong>
              <span className={`badge ${r.method}`}>{r.method}</span>
            </div>
            <div className="record-meta">
              Residuo do ajuste rigido: {r.rmsd.toFixed(4)} mm
              {r.rmsd < 0.02 && ' — no nivel do arredondamento de float32, ou seja, correspondencia exata.'}
            </div>

            {!mounted && (
              <p className="callout warn">
                Monte o caso no articulador para converter este registro em parametros
                condilares — sem o eixo intercondilar posicionado, nao ha como medir o
                percurso dos condilos.
              </p>
            )}

            {r.analysis && mounted && (
              <>
                <p className="classification">{r.analysis.classification}</p>
                <div className="stats">
                  <Stat
                    label="Rotacao total"
                    value={`${r.analysis.rotationDeg.toFixed(2)}°`}
                    hint="Angulo do eixo helicoidal instantaneo entre a posicao de referencia e a do registro."
                  />
                  <Stat
                    label="Deslocamento incisal"
                    value={`${norm(r.analysis.incisalDisplacement).toFixed(2)} mm`}
                  />
                </div>

                {(['right', 'left'] as const).map((side) => {
                  const d = r.analysis![side]
                  const roleLabel =
                    d.role === 'orbiting'
                      ? 'orbitante (nao-trabalho)'
                      : d.role === 'working'
                        ? 'de trabalho (rotante)'
                        : 'protrusivo'
                  return (
                    <div key={side} className={`condyle-read ${d.role}`}>
                      <div className="condyle-title">
                        Condilo {side === 'right' ? 'direito' : 'esquerdo'} — {roleLabel}
                      </div>
                      <div className="stats">
                        <Stat label="Percurso" value={`${d.travel.toFixed(2)} mm`} />
                        <Stat
                          label="ICS medida"
                          value={`${d.sagittalInclinationDeg.toFixed(1)}°`}
                          tone={
                            d.role === 'working'
                              ? 'neutral'
                              : d.retruding
                                ? 'bad'
                                : d.sagittalInclinationDeg > 15 && d.sagittalInclinationDeg < 60
                                  ? 'ok'
                                  : 'warn'
                          }
                          hint="Inclinacao da trajetoria condilar abaixo do plano horizontal de referencia."
                        />
                        <Stat
                          label={d.role === 'orbiting' ? 'Bennett medido' : 'Desvio horizontal'}
                          value={`${d.bennettAngleDeg.toFixed(1)}°`}
                          tone={
                            d.role !== 'orbiting'
                              ? 'neutral'
                              : d.bennettAngleDeg <= 30
                                ? 'ok'
                                : 'bad'
                          }
                          hint="Faixa possivel do angulo de Bennett: 0° a 30°."
                        />
                        <Stat
                          label="Desvio lateral"
                          value={`${d.lateralShift >= 0 ? '+' : ''}${d.lateralShift.toFixed(2)} mm`}
                          hint="Positivo = para fora. No condilo de trabalho, e o movimento de Bennett."
                        />
                      </div>
                    </div>
                  )
                })}

                <Row>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      // Leva o articulador ate a posicao equivalente ao registro.
                      const orbiting = r.analysis!.right.role === 'orbiting' ? 'right' : 'left'
                      const travel = r.analysis![orbiting].travel
                      if (r.analysis!.classification.startsWith('Protrusiva')) {
                        setMovement({ protrusion: travel, laterotrusion: 0, opening: 0 })
                      } else {
                        setMovement({
                          protrusion: 0,
                          laterotrusion: orbiting === 'left' ? travel : -travel,
                          opening: 0,
                        })
                      }
                    }}
                  >
                    Reproduzir esta posicao no articulador
                  </Button>
                </Row>
              </>
            )}
          </div>
        ))}
      </Section>

      <Section
        title="Ajuste pelos valores do paciente"
        hint="Substitui os valores medios das caixas condilares pelos que os registros mediram."
      >
        <Row>
          <Button
            variant="primary"
            disabled={!records.some((r) => r.analysis) || !mounted}
            onClick={applyDerived}
          >
            Programar articulador com os registros
          </Button>
        </Row>
        <p className="hint">
          A ICS de cada lado sai do condilo ORBITANTE da lateralidade oposta — que e onde
          ela e efetivamente mensuravel; o angulo de Bennett, do desvio medial desse mesmo
          condilo; e o ISS, do desvio lateral do condilo de trabalho. Havendo registro
          protrusivo, a ICS media dos dois lados vem dele.
        </p>
        <p className="callout warn">
          Tudo isto depende da MONTAGEM: os percursos condilares sao medidos onde a
          transferencia colocou o eixo intercondilar. Leituras fora do fisiologicamente
          possivel (Bennett acima de 30°, ISS acima de 3 mm, ICS acima de 70°) sao recusadas
          e relatadas no console em vez de entrarem nas caixas condilares — quase sempre
          apontam erro nos pontos de referencia, nao paciente atipico.
        </p>
      </Section>
    </>
  )
}

const norm = (v: [number, number, number]) => Math.hypot(v[0], v[1], v[2])
