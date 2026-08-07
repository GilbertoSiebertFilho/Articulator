/** Componentes de interface compartilhados. */

import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'

export function Section({
  title,
  children,
  defaultOpen = true,
  hint,
}: {
  title: string
  children: ReactNode
  defaultOpen?: boolean
  hint?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={`section ${open ? 'open' : ''}`}>
      <button className="section-head" onClick={() => setOpen(!open)}>
        <span className="chev">{open ? '▾' : '▸'}</span>
        {title}
      </button>
      {open && (
        <div className="section-body">
          {hint && <p className="hint">{hint}</p>}
          {children}
        </div>
      )}
    </section>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 0.1,
  unit = '',
  onChange,
  disabled,
  reference,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (v: number) => void
  disabled?: boolean
  /** Faixa de referencia clinica, exibida abaixo do controle. */
  reference?: string
}) {
  return (
    <label className={`slider ${disabled ? 'disabled' : ''}`}>
      <div className="slider-top">
        <span>{label}</span>
        <NumberField
          value={value}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          onCommit={onChange}
        />
        <span className="unit">{unit}</span>
      </div>
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      {reference && <span className="reference">{reference}</span>}
    </label>
  )
}

/**
 * Campo numerico que so limita a faixa quando o valor e CONFIRMADO.
 *
 * Limitar a cada tecla torna o campo inutilizavel: digitar "110" num campo de
 * faixa 80 a 140 comeca por "1", que vira 80, depois "80"+"1" = 801 -> 140, e
 * dali o valor nao sai mais. O usuario nunca consegue escrever o numero que
 * queria. Aqui o texto e livre enquanto se digita; a faixa e aplicada ao sair
 * do campo ou ao apertar Enter.
 */
function NumberField({
  value,
  min,
  max,
  step,
  disabled,
  onCommit,
}: {
  value: number
  min: number
  max: number
  step: number
  disabled?: boolean
  onCommit: (v: number) => void
}) {
  const shown = Number.isFinite(value) ? String(round(value, step)) : '0'
  const [text, setText] = useState(shown)
  const [editing, setEditing] = useState(false)

  // Enquanto o campo nao esta em edicao, ele espelha o estado (o controle
  // deslizante e os botoes tambem mexem no mesmo valor).
  useEffect(() => {
    if (!editing) setText(shown)
  }, [shown, editing])

  const commit = () => {
    setEditing(false)
    const v = parseFloat(text)
    if (!Number.isFinite(v)) {
      setText(shown)
      return
    }
    const clamped = clamp(v, min, max)
    setText(String(round(clamped, step)))
    if (clamped !== value) onCommit(clamped)
  }

  return (
    <input
      className="num"
      type="text"
      inputMode="decimal"
      value={text}
      disabled={disabled}
      aria-label={`valor entre ${min} e ${max}`}
      onFocus={() => setEditing(true)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setText(shown)
          setEditing(false)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  title,
  active,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  disabled?: boolean
  title?: string
  active?: boolean
}) {
  return (
    <button
      className={`btn ${variant} ${active ? 'active' : ''}`}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {children}
    </button>
  )
}

export function Row({ children }: { children: ReactNode }) {
  return <div className="row">{children}</div>
}

export function Stat({
  label,
  value,
  tone = 'neutral',
  hint,
}: {
  label: string
  value: string
  tone?: 'neutral' | 'ok' | 'warn' | 'bad'
  hint?: string
}) {
  return (
    <div className={`stat ${tone}`} title={hint}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const round = (v: number, step: number) => {
  const decimals = step < 1 ? String(step).split('.')[1]?.length ?? 1 : 0
  return Number(v.toFixed(decimals))
}
