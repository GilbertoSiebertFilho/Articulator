import { useCallback, useState } from 'react'
import { Viewer, type CameraPreset } from './scene/Viewer'
import { ModelsPanel } from './ui/ModelsPanel'
import { MountingPanel } from './ui/MountingPanel'
import { ArticulatorPanel } from './ui/ArticulatorPanel'
import { MovementPanel } from './ui/MovementPanel'
import { BitePanel } from './ui/BitePanel'
import { AnalysisPanel } from './ui/AnalysisPanel'
import { useStore } from './state/store'

const TABS = [
  { id: 'modelos', label: 'Modelos', Panel: ModelsPanel },
  { id: 'montagem', label: 'Montagem', Panel: MountingPanel },
  { id: 'mordidas', label: 'Mordidas', Panel: BitePanel },
  { id: 'articulador', label: 'Articulador', Panel: ArticulatorPanel },
  { id: 'movimentos', label: 'Movimentos', Panel: MovementPanel },
  { id: 'analise', label: 'Analise', Panel: AnalysisPanel },
] as const

const VIEWS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'frontal', label: 'Frontal' },
  { id: 'direita', label: 'Direita' },
  { id: 'esquerda', label: 'Esquerda' },
  { id: 'oclusal', label: 'Oclusal' },
  { id: 'posterior', label: 'Posterior' },
  { id: 'obliqua', label: 'Obliqua' },
]

export default function App() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('modelos')
  const [preset, setPreset] = useState<{ value: CameraPreset; nonce: number }>({
    value: 'obliqua',
    nonce: 0,
  })
  const [dragging, setDragging] = useState(false)

  const addFiles = useStore((s) => s.addFiles)
  const busy = useStore((s) => s.busy)
  const log = useStore((s) => s.log)
  const pickTarget = useStore((s) => s.pickTarget)
  const mounted = useStore((s) => s.mounted)
  const modelCount = useStore((s) => s.models.length)

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setDragging(false)
      const files = Array.from(e.dataTransfer.files).filter((f) => /\.stl$/i.test(f.name))
      if (files.length) void addFiles(files)
    },
    [addFiles],
  )

  const Panel = TABS.find((t) => t.id === tab)!.Panel

  return (
    <div
      className={`app ${dragging ? 'dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <header className="topbar">
        <div className="brand">
          <span className="logo">◔</span>
          <div>
            <h1>Articulador Digital</h1>
            <p>Articulador semiajustavel virtual para modelos de scanner intraoral</p>
          </div>
        </div>

        <div className="views">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              className={`view-btn ${preset.value === v.id ? 'active' : ''}`}
              onClick={() => setPreset({ value: v.id, nonce: preset.nonce + 1 })}
            >
              {v.label}
            </button>
          ))}
          <button
            className="view-btn"
            title="Reenquadra a camera no que esta em cena"
            onClick={() => setPreset({ value: preset.value, nonce: preset.nonce + 1 })}
          >
            ⤢ Enquadrar
          </button>
        </div>

        <div className={`status ${mounted ? 'ok' : ''}`}>
          {modelCount === 0
            ? 'Sem modelos'
            : mounted
              ? 'Caso montado no articulador'
              : `${modelCount} modelo(s) — nao montado`}
        </div>
      </header>

      <main>
        <div className="stage">
          <Viewer preset={preset} />

          {pickTarget && (
            <div className="pick-banner">
              Clique sobre o modelo para marcar o ponto · <kbd>Esc</kbd> para cancelar
            </div>
          )}

          {modelCount === 0 && (
            <div className="dropzone">
              <div>
                <h2>Arraste os STLs aqui</h2>
                <p>
                  Modelo superior, modelo inferior e quantos registros de mordida o scanner
                  tiver exportado. Os registros excursivos sao reconhecidos automaticamente.
                </p>
              </div>
            </div>
          )}

          {busy && (
            <div className="busy">
              <div className="busy-card">
                <span>{busy.label}</span>
                <div className="bar">
                  <div style={{ width: `${Math.round(busy.progress * 100)}%` }} />
                </div>
              </div>
            </div>
          )}
        </div>

        <aside className="sidebar">
          <nav className="tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                className={tab === t.id ? 'active' : ''}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <div className="panel-scroll">
            <Panel />
          </div>
        </aside>
      </main>

      <footer className="console">
        {log.length === 0 ? (
          <span className="log-empty">Pronto. Carregue os modelos para comecar.</span>
        ) : (
          <ul>
            {log.slice(0, 6).map((e, i) => (
              <li key={`${e.time}-${i}`} className={e.level}>
                <time>
                  {new Date(e.time).toLocaleTimeString('pt-BR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </time>
                {e.message}
              </li>
            ))}
          </ul>
        )}
      </footer>
    </div>
  )
}
