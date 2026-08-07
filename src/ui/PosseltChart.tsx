/**
 * Diagrama de Posselt em SVG: vista sagital (o "banana" classico) e vista
 * horizontal (arco gotico de Gysi), ambas centradas no ponto incisal em
 * posicao de referencia.
 */

import type { PosseltDiagram } from '../core/analysis'

const W = 300
const H = 220
const PAD = 26

interface Series {
  points: Array<[number, number]>
  color: string
  label: string
  dashed?: boolean
}

export function PosseltChart({ diagram }: { diagram: PosseltDiagram }) {
  const sagittal: Series[] = [
    { points: diagram.sagittal.protrusive, color: '#f5a623', label: 'Protrusiva' },
    { points: diagram.sagittal.retrusive, color: '#e86a92', label: 'Retrusiva' },
    { points: diagram.sagittal.opening, color: '#9d7bf5', label: 'Abertura', dashed: true },
  ]
  const horizontal: Series[] = [
    { points: diagram.horizontal.protrusive, color: '#f5a623', label: 'Protrusiva' },
    { points: diagram.horizontal.rightLateral, color: '#4c8bf5', label: 'Lat. direita' },
    { points: diagram.horizontal.leftLateral, color: '#28d17c', label: 'Lat. esquerda' },
  ]

  return (
    <div className="posselt">
      <Chart
        title="Vista sagital"
        xLabel="anterior →"
        yLabel="superior →"
        series={sagittal}
      />
      <Chart
        title="Vista horizontal (arco gotico)"
        xLabel="direita →"
        yLabel="anterior →"
        series={horizontal}
      />
    </div>
  )
}

function Chart({
  title,
  xLabel,
  yLabel,
  series,
}: {
  title: string
  xLabel: string
  yLabel: string
  series: Series[]
}) {
  const all = series.flatMap((s) => s.points)
  if (!all.length) return null

  // Escala isometrica: sem ela, o envelope aparece distorcido e as leituras
  // angulares que o clinico faz no diagrama deixam de valer.
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1])
  const minX = Math.min(...xs, 0), maxX = Math.max(...xs, 0)
  const minY = Math.min(...ys, 0), maxY = Math.max(...ys, 0)
  const span = Math.max(maxX - minX, maxY - minY, 4) * 1.15
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const scale = (Math.min(W, H) - PAD * 2) / span

  const px = (x: number) => W / 2 + (x - cx) * scale
  const py = (y: number) => H / 2 - (y - cy) * scale

  const path = (pts: Array<[number, number]>) =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${px(p[0]).toFixed(1)},${py(p[1]).toFixed(1)}`).join(' ')

  const originX = px(0)
  const originY = py(0)

  return (
    <figure className="chart">
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        <rect x={0} y={0} width={W} height={H} fill="#141924" rx={6} />
        <line x1={PAD / 2} y1={originY} x2={W - PAD / 2} y2={originY} stroke="#39415a" strokeWidth={1} />
        <line x1={originX} y1={PAD / 2} x2={originX} y2={H - PAD / 2} stroke="#39415a" strokeWidth={1} />

        {/* escala de 5 mm */}
        <line
          x1={W - PAD - 5 * scale}
          y1={H - 12}
          x2={W - PAD}
          y2={H - 12}
          stroke="#6b7590"
          strokeWidth={2}
        />
        <text x={W - PAD - 5 * scale} y={H - 16} fill="#8b95ad" fontSize={9}>
          5 mm
        </text>

        {series.map((s) => (
          <path
            key={s.label}
            d={path(s.points)}
            fill="none"
            stroke={s.color}
            strokeWidth={1.8}
            strokeDasharray={s.dashed ? '4 3' : undefined}
            strokeLinecap="round"
          />
        ))}

        <circle cx={originX} cy={originY} r={3} fill="#ffd166" />
        <text x={originX + 6} y={originY - 5} fill="#ffd166" fontSize={9}>
          RC
        </text>
        <text x={W - PAD} y={originY - 6} fill="#6b7590" fontSize={9} textAnchor="end">
          {xLabel}
        </text>
        <text x={originX + 6} y={PAD / 2 + 8} fill="#6b7590" fontSize={9}>
          {yLabel}
        </text>
      </svg>
      <div className="chart-legend">
        {series.map((s) => (
          <span key={s.label}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </figure>
  )
}
