/** Comando dos movimentos mandibulares e animacao dos movimentos-borda. */

import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { useCaseGeometry, usePose } from '../state/hooks'
import { type BorderMovement, DEFAULT_LIMITS, movementAt } from '../core/articulator'
import { Button, Empty, Row, Section, Slider, Stat, Toggle } from './kit'

const BORDER_LABELS: Record<BorderMovement, string> = {
  protrusive: 'Protrusiva',
  retrusive: 'Retrusiva',
  rightLateral: 'Lateralidade direita',
  leftLateral: 'Lateralidade esquerda',
  opening: 'Abertura (eixo de charneira)',
}

export function MovementPanel() {
  const movement = useStore((s) => s.movement)
  const setMovement = useStore((s) => s.setMovement)
  const incisalGuidance = useStore((s) => s.articulator.incisal.enabled)
  const setArticulator = useStore((s) => s.setArticulator)
  const showCondylarPaths = useStore((s) => s.showCondylarPaths)
  const showIncisalPath = useStore((s) => s.showIncisalPath)
  const showRig = useStore((s) => s.showArticulatorRig)
  const showLandmarks = useStore((s) => s.showLandmarks)
  const toggle = useStore((s) => s.toggle)

  const geometry = useCaseGeometry()
  const pose = usePose()

  const [playing, setPlaying] = useState<BorderMovement | null>(null)
  const rafRef = useRef(0)

  // Anima o movimento-borda selecionado, indo e voltando.
  useEffect(() => {
    if (!playing) return
    const start = performance.now()
    const period = 2600
    const tick = (now: number) => {
      const phase = ((now - start) % period) / period
      const t = phase < 0.5 ? phase * 2 : 2 - phase * 2
      useStore.getState().setMovement(movementAt(playing, t, DEFAULT_LIMITS))
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [playing])

  const stopAnd = (fn: () => void) => {
    setPlaying(null)
    fn()
  }

  return (
    <>
      <Section
        title="Movimentos"
        hint="Os controles comandam o PERCURSO CONDILAR em milimetros — a mesma grandeza que se le na caixa condilar de um articulador real."
      >
        {!geometry && (
          <Empty>
            Marque o ponto incisal inferior e monte o caso para o articulador reproduzir os
            movimentos.
          </Empty>
        )}

        <Slider
          label="Protrusao / retrusao"
          value={movement.protrusion}
          min={-DEFAULT_LIMITS.maxRetrusion}
          max={DEFAULT_LIMITS.maxProtrusion}
          step={0.1}
          unit="mm"
          onChange={(v) => stopAnd(() => setMovement({ protrusion: v }))}
          reference="Percurso do condilo pela vertente da eminencia. Negativo = retrusiva."
        />
        <Slider
          label="Lateralidade"
          value={movement.laterotrusion}
          min={-DEFAULT_LIMITS.maxLaterotrusion}
          max={DEFAULT_LIMITS.maxLaterotrusion}
          step={0.1}
          unit="mm"
          onChange={(v) => stopAnd(() => setMovement({ laterotrusion: v }))}
          reference="Positivo = para a DIREITA do paciente (lado direito em trabalho)."
        />
        <Slider
          label={incisalGuidance ? 'Abertura adicional' : 'Abertura'}
          value={movement.opening}
          min={0}
          max={DEFAULT_LIMITS.maxOpening}
          step={0.25}
          unit="°"
          onChange={(v) => stopAnd(() => setMovement({ opening: v }))}
          reference={
            incisalGuidance
              ? 'Somada a abertura que a guia incisal ja impoe.'
              : 'Rotacao pura em torno do eixo de charneira.'
          }
        />

        <Row>
          <Button
            variant="primary"
            onClick={() =>
              stopAnd(() => setMovement({ protrusion: 0, laterotrusion: 0, opening: 0 }))
            }
          >
            Voltar a posicao de referencia
          </Button>
        </Row>
        <Toggle
          label="Guia incisal ativa"
          checked={incisalGuidance}
          onChange={(v) =>
            setArticulator({ incisal: { ...useStore.getState().articulator.incisal, enabled: v } })
          }
        />
      </Section>

      <Section title="Movimentos-borda" hint="Animacao de ida e volta ao longo do trajeto completo.">
        <div className="border-grid">
          {(Object.keys(BORDER_LABELS) as BorderMovement[]).map((k) => (
            <Button
              key={k}
              active={playing === k}
              variant={playing === k ? 'primary' : 'default'}
              onClick={() => setPlaying(playing === k ? null : k)}
            >
              {playing === k ? '■ ' : '▶ '}
              {BORDER_LABELS[k]}
            </Button>
          ))}
        </div>
        {playing && (
          <Row>
            <Button variant="ghost" onClick={() => setPlaying(null)}>
              Parar animacao
            </Button>
          </Row>
        )}
      </Section>

      <Section title="Leitura da posicao atual">
        {pose ? (
          <div className="stats">
            <Stat
              label="Abertura resolvida"
              value={`${pose.openingDeg.toFixed(2)}°`}
              hint="Rotacao em torno do eixo de charneira, incluindo o que a guia incisal impos."
            />
            <Stat
              label="Separacao no ponto incisal"
              value={`${pose.incisalSeparation >= 0 ? '+' : ''}${pose.incisalSeparation.toFixed(2)} mm`}
              // Descer e o esperado: em protrusiva a borda incisal inferior
              // desliza pela vertente palatina ate topo a topo, e em abertura
              // ela desce mais ainda. SUBIR e que nao pode — significaria o
              // ponto incisal inferior entrando na maxila.
              tone={pose.incisalSeparation > 0.01 ? 'warn' : 'neutral'}
              hint="Deslocamento vertical do ponto incisal em relacao a posicao de referencia. Negativo = desceu, que e o normal fora da posicao de intercuspidacao."
            />
            <Stat
              label="Condilo direito"
              value={pose.condyles.right.map((v) => v.toFixed(1)).join(' / ')}
              hint="Coordenadas X / Y / Z no referencial do articulador (mm)."
            />
            <Stat
              label="Condilo esquerdo"
              value={pose.condyles.left.map((v) => v.toFixed(1)).join(' / ')}
              hint="Coordenadas X / Y / Z no referencial do articulador (mm)."
            />
            <Stat
              label="Desvio intercondilar"
              value={`${pose.intercondylarError >= 0 ? '+' : ''}${pose.intercondylarError.toFixed(2)} mm`}
              tone={Math.abs(pose.intercondylarError) > 0.5 ? 'warn' : 'ok'}
              hint="As posicoes exibidas sao os ALVOS das trajetorias condilares. A mandibula e rigida e nao pode atingir os dois quando eles mudam a distancia intercondilar: o desvio e repartido igualmente entre os lados. Acima de 0,5 mm, revise o desvio lateral de Bennett."
            />
          </div>
        ) : (
          <Empty>Monte o caso para ver a leitura da posicao.</Empty>
        )}
      </Section>

      <Section title="Exibicao" defaultOpen={false}>
        <Toggle label="Articulador virtual" checked={showRig} onChange={() => toggle('showArticulatorRig')} />
        <Toggle
          label="Trajetorias condilares"
          checked={showCondylarPaths}
          onChange={() => toggle('showCondylarPaths')}
        />
        <Toggle
          label="Trajetorias do ponto incisal"
          checked={showIncisalPath}
          onChange={() => toggle('showIncisalPath')}
        />
        <Toggle
          label="Pontos marcados"
          checked={showLandmarks}
          onChange={() => toggle('showLandmarks')}
        />
      </Section>
    </>
  )
}
