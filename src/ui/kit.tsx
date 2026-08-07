/** Componentes de interface compartilhados. */

import type { ReactNode } from 'react'
import { useState } from 'react'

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
        <input
          className="num"
          type="number"
          value={Number.isFinite(value) ? round(value, step) : 0}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          onChange={(e) => {
            const v = parseFloat(e.target.value)
            if (Number.isFinite(v)) onChange(clamp(v, min, max))
          }}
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
