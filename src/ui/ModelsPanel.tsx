/** Carga dos STLs e atribuicao de papeis (maxila / mandibula / registro). */

import { useRef } from 'react'
import { useStore, selectPose, type ModelRole } from '../state/store'
import { writeBinarySTL } from '../core/stl'
import { mat4Multiply } from '../core/linalg'
import { Button, Empty, Row, Section, Toggle } from './kit'

const ROLE_LABEL: Record<ModelRole, string> = {
  maxilla: 'Maxila',
  mandible: 'Mandibula',
  biteScan: 'Varredura de mordida (articula)',
  bite: 'Registro excursivo (mesma malha)',
  unassigned: 'Sem papel',
}

const ROLE_HINT: Record<ModelRole, string> = {
  maxilla: 'Arcada superior. Fica fixa; e a referencia de toda a montagem.',
  mandible: 'Arcada inferior de referencia. E ela que o articulador movimenta.',
  biteScan:
    'Varredura feita com o paciente ocluido, capturando as faces vestibulares das duas arcadas. ' +
    'Serve para ARTICULAR maxila e mandibula.',
  bite:
    'A mesma malha mandibular exportada numa posicao excursiva. Serve para LER a trajetoria ' +
    'condilar do paciente.',
  unassigned: 'Sem papel definido: este modelo nao participa de nenhum calculo.',
}

export function ModelsPanel() {
  const models = useStore((s) => s.models)
  const addFiles = useStore((s) => s.addFiles)
  const removeModel = useStore((s) => s.removeModel)
  const updateModel = useStore((s) => s.updateModel)
  const setRole = useStore((s) => s.setRole)
  const registerBite = useStore((s) => s.registerBite)
  const articulateWithBiteScan = useStore((s) => s.articulateWithBiteScan)
  const mandibleId = useStore((s) => s.mandibleId)
  const inputRef = useRef<HTMLInputElement>(null)

  const exportPositioned = (id: string) => {
    const state = useStore.getState()
    const model = state.models.find((m) => m.id === id)
    if (!model) return
    const pose = selectPose(state)
    const matrix =
      model.id === state.mandibleId && pose
        ? mat4Multiply(pose.matrix, model.matrix)
        : model.matrix
    const buf = writeBinarySTL(model.positions, matrix, `Articulador Digital - ${model.name}`)
    const url = URL.createObjectURL(new Blob([buf], { type: 'model/stl' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${model.name}-articulado.stl`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <>
      <Section
        title="Modelos"
        hint="Arraste os STLs para a janela 3D ou use o botao. Scanners intraorais exportam em milimetros — o app assume essa unidade."
      >
        <Row>
          <Button variant="primary" onClick={() => inputRef.current?.click()}>
            Abrir arquivos STL
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".stl"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length) void addFiles(files)
              e.target.value = ''
            }}
          />
        </Row>

        {!models.length && (
          <Empty>
            Nenhum modelo carregado. Comece pelo modelo superior e pelo inferior; os
            registros de mordida adicionais sao reconhecidos automaticamente.
          </Empty>
        )}

        <ul className="model-list">
          {models.map((m) => (
            <li key={m.id} className={`model-item role-${m.role}`}>
              <div className="model-head">
                <span className="swatch" style={{ background: m.color }} />
                <input
                  className="model-name"
                  value={m.name}
                  onChange={(e) => updateModel(m.id, { name: e.target.value })}
                />
                <Button variant="ghost" onClick={() => removeModel(m.id)} title="Remover">
                  ✕
                </Button>
              </div>

              <div className="model-meta">
                {m.triangleCount.toLocaleString('pt-BR')} triangulos ·{' '}
                {m.bbox.size.map((v) => v.toFixed(0)).join('×')} mm · {m.format}
                {m.scanner && <> · {m.scanner}</>}
              </div>

              <Row>
                <select
                  value={m.role}
                  onChange={(e) => setRole(m.id, e.target.value as ModelRole)}
                >
                  {(Object.keys(ROLE_LABEL) as ModelRole[]).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
                <Toggle
                  label="Visivel"
                  checked={m.visible}
                  onChange={(v) => updateModel(m.id, { visible: v })}
                />
              </Row>
              <p className="hint">{ROLE_HINT[m.role]}</p>

              <label className="opacity">
                Opacidade
                <input
                  type="range"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={m.opacity}
                  onChange={(e) => updateModel(m.id, { opacity: parseFloat(e.target.value) })}
                />
              </label>

              <Row>
                {m.role === 'bite' && mandibleId && m.id !== mandibleId && (
                  <Button onClick={() => void registerBite(m.id)}>Registrar excursao</Button>
                )}
                {m.role === 'biteScan' && (
                  <Button variant="primary" onClick={() => void articulateWithBiteScan(m.id)}>
                    Articular por esta mordida
                  </Button>
                )}
                <Button variant="ghost" onClick={() => exportPositioned(m.id)}>
                  Exportar posicionado
                </Button>
              </Row>
            </li>
          ))}
        </ul>
      </Section>
    </>
  )
}
