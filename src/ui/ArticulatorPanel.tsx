/** Ajuste dos parametros do articulador semiajustavel. */

import { useStore } from '../state/store'
import { hanauBennett, type CondylarSideParams } from '../core/articulator'
import { Button, Row, Section, Slider, Toggle } from './kit'

export function ArticulatorPanel() {
  const params = useStore((s) => s.articulator)
  const setArticulator = useStore((s) => s.setArticulator)
  const refresh = useStore((s) => s.refreshBiteAnalyses)

  const setSide = (side: 'right' | 'left', patch: Partial<CondylarSideParams>) => {
    setArticulator({ [side]: { ...params[side], ...patch } } as any)
    refresh()
  }
  const setBoth = (patch: Partial<CondylarSideParams>) => {
    setArticulator({
      right: { ...params.right, ...patch },
      left: { ...params.left, ...patch },
    })
    refresh()
  }

  return (
    <>
      <Section
        title="Estrutura"
        hint="A distancia intercondilar define a largura do articulador e entra no triangulo de Bonwill."
      >
        <Slider
          label="Distancia intercondilar"
          value={params.intercondylarDistance}
          min={80}
          max={140}
          step={1}
          unit="mm"
          onChange={(v) => {
            setArticulator({ intercondylarDistance: v })
            refresh()
          }}
          reference="Pequeno 96 · Medio 110 · Grande 124 mm."
        />
        <Row>
          {[96, 110, 124].map((v) => (
            <Button
              key={v}
              active={params.intercondylarDistance === v}
              onClick={() => {
                setArticulator({ intercondylarDistance: v })
                refresh()
              }}
            >
              {v === 96 ? 'P' : v === 110 ? 'M' : 'G'} · {v}
            </Button>
          ))}
        </Row>
      </Section>

      {(['right', 'left'] as const).map((side) => {
        const sp = params[side]
        const label = side === 'right' ? 'DIREITO' : 'ESQUERDO'
        return (
          <Section key={side} title={`Condilo ${label}`} defaultOpen={side === 'right'}>
            <Slider
              label="Inclinacao condilar sagital (ICS)"
              value={sp.sagittalInclination}
              min={0}
              max={60}
              step={0.5}
              unit="°"
              onChange={(v) => setSide(side, { sagittalInclination: v })}
              reference="Guia condilar. Faixa clinica 25° a 45°; media ~30°."
            />
            <Slider
              label="Angulo de Bennett"
              value={sp.bennettAngle}
              min={0}
              max={30}
              step={0.25}
              unit="°"
              onChange={(v) => setSide(side, { bennettAngle: v })}
              reference={`Desvio medial do condilo orbitante. Hanau (L = H/8 + 12): ${hanauBennett(
                sp.sagittalInclination,
              ).toFixed(1)}°.`}
            />
            <Row>
              <Button
                onClick={() => setSide(side, { bennettAngle: hanauBennett(sp.sagittalInclination) })}
              >
                Aplicar formula de Hanau
              </Button>
            </Row>
            <Slider
              label="Deslocamento lateral imediato (ISS)"
              value={sp.immediateSideShift}
              min={0}
              max={4}
              step={0.05}
              unit="mm"
              onChange={(v) => setSide(side, { immediateSideShift: v })}
              reference="Movimento de Bennett do condilo de trabalho. 0 a 2 mm; acima de 1,5 mm e clinicamente relevante."
            />
            <Slider
              label="Desvio lateral progressivo"
              value={sp.progressiveSideShift}
              min={0}
              max={20}
              step={0.5}
              unit="°"
              onChange={(v) => setSide(side, { progressiveSideShift: v })}
              reference="Parcela do desvio lateral proporcional ao percurso."
            />
            <Slider
              label="Angulo de Fischer"
              value={sp.fischerAngle}
              min={-10}
              max={15}
              step={0.5}
              unit="°"
              onChange={(v) => setSide(side, { fischerAngle: v })}
              reference="Quanto o trajeto latero-protrusivo e mais inclinado que o protrusivo puro. Media 5°."
            />
            <Slider
              label="Trajeto de trabalho — vertical"
              value={sp.workingVerticalAngle}
              min={-30}
              max={30}
              step={1}
              unit="°"
              onChange={(v) => setSide(side, { workingVerticalAngle: v })}
              reference="Positivo = laterossurtrusao (sobe); negativo = laterodetrusao (desce)."
            />
            <Slider
              label="Trajeto de trabalho — sagital"
              value={sp.workingSagittalAngle}
              min={-40}
              max={40}
              step={1}
              unit="°"
              onChange={(v) => setSide(side, { workingSagittalAngle: v })}
              reference="Positivo = lateroprotrusao; negativo = lateroretrusao."
            />
          </Section>
        )
      })}

      <Section title="Simetria">
        <Row>
          <Button onClick={() => setBoth(params.right)}>Copiar direito → esquerdo</Button>
          <Button onClick={() => setBoth(params.left)}>Copiar esquerdo → direito</Button>
        </Row>
      </Section>

      <Section
        title="Guia incisal"
        hint="Com a guia ativa, a abertura deixa de ser livre: o ponto incisal passa a percorrer a mesa incisal, e a desoclusao posterior surge da combinacao entre guia anterior e guia condilar."
      >
        <Toggle
          label="Mesa incisal ativa"
          checked={params.incisal.enabled}
          onChange={(v) => setArticulator({ incisal: { ...params.incisal, enabled: v } })}
        />
        <Slider
          label="Guia incisal sagital"
          value={params.incisal.sagittalAngle}
          min={0}
          max={70}
          step={0.5}
          unit="°"
          disabled={!params.incisal.enabled}
          onChange={(v) => setArticulator({ incisal: { ...params.incisal, sagittalAngle: v } })}
          reference="Precisa ser MAIOR que a ICS para haver desoclusao posterior em protrusiva."
        />
        <Slider
          label="Guia incisal lateral (asas)"
          value={params.incisal.lateralAngle}
          min={0}
          max={70}
          step={0.5}
          unit="°"
          disabled={!params.incisal.enabled}
          onChange={(v) => setArticulator({ incisal: { ...params.incisal, lateralAngle: v } })}
          reference="Governa a desoclusao nas lateralidades (guia de canino)."
        />
        <DisclusionCheck
          sagittal={params.incisal.sagittalAngle}
          lateral={params.incisal.lateralAngle}
          icsRight={params.right.sagittalInclination}
          icsLeft={params.left.sagittalInclination}
          enabled={params.incisal.enabled}
        />
      </Section>
    </>
  )
}

/**
 * Checagem do criterio classico: guia anterior mais inclinada que a condilar,
 * caso contrario nao ha desoclusao posterior nos movimentos excursivos.
 */
function DisclusionCheck({
  sagittal,
  lateral,
  icsRight,
  icsLeft,
  enabled,
}: {
  sagittal: number
  lateral: number
  icsRight: number
  icsLeft: number
  enabled: boolean
}) {
  if (!enabled) {
    return (
      <p className="callout warn">
        Mesa incisal desativada: a abertura fica sob controle manual e nenhuma desoclusao
        anterior e imposta pelo articulador.
      </p>
    )
  }
  const maxIcs = Math.max(icsRight, icsLeft)
  const marginSag = sagittal - maxIcs
  const marginLat = lateral - maxIcs
  const ok = marginSag > 0 && marginLat > 0
  return (
    <p className={`callout ${ok ? 'ok' : 'bad'}`}>
      {ok ? (
        <>
          Guia anterior mais inclinada que a condilar em {marginSag.toFixed(1)}° (sagital) e{' '}
          {marginLat.toFixed(1)}° (lateral): ha desoclusao posterior nos movimentos excursivos.
        </>
      ) : (
        <>
          Guia anterior insuficiente: com ICS de {maxIcs.toFixed(1)}°, a guia sagital
          ({sagittal.toFixed(1)}°) e a lateral ({lateral.toFixed(1)}°) precisam ser maiores para
          desocluir os posteriores. Do jeito atual, os dentes posteriores permanecem em
          contato durante as excursoes.
        </>
      )}
    </p>
  )
}
