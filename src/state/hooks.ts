/**
 * Hooks para os valores DERIVADOS do estado.
 *
 * Por que existem: o zustand v5 usa `useSyncExternalStore`, que compara os
 * retornos do seletor por identidade. Um seletor que monta um objeto novo a
 * cada chamada — `selectPose`, `selectCaseGeometry`, qualquer coisa que
 * calcule — nunca devolve a mesma referencia, e o React entra em laco infinito
 * de render.
 *
 * A saida e selecionar apenas fatias com referencia ESTAVEL (um objeto que ja
 * mora no estado, um numero, uma string) e derivar delas com `useMemo`.
 */

import { useMemo } from 'react'
import { useStore } from './store'
import { applyMat4 } from '../core/linalg'
import { solvePose, type CaseGeometry, type Pose } from '../core/articulator'
import { measureOverjetOverbite, type OverjetOverbite } from '../core/analysis'

/** O modelo mandibular de referencia (referencia estavel, vinda do estado). */
export const useMandible = () =>
  useStore((s) => s.models.find((m) => m.id === s.mandibleId) ?? null)

export const useMaxilla = () =>
  useStore((s) => s.models.find((m) => m.id === s.maxillaId) ?? null)

/**
 * Ponto incisal mandibular no referencial do articulador.
 *
 * Exige `mounted`. Sem montagem, a matriz da mandibula ainda e a do espaco cru
 * do STL, e o ponto incisal cai em qualquer lugar — o articulador entao resolve
 * poses absurdas (aberturas negativas de 45 graus em repouso) e as apresenta
 * como leitura valida.
 */
export function useCaseGeometry(): CaseGeometry | null {
  const mounted = useStore((s) => s.mounted)
  const mandible = useMandible()
  const incisal = useStore((s) => s.landmarks.mandibularIncisal)
  return useMemo(
    () =>
      mounted && mandible && incisal
        ? { incisalPoint: applyMat4(mandible.matrix, incisal) }
        : null,
    [mounted, mandible, incisal],
  )
}

/** Pose atual da mandibula resolvida pelo articulador. */
export function usePose(): Pose | null {
  const geometry = useCaseGeometry()
  const params = useStore((s) => s.articulator)
  const movement = useStore((s) => s.movement)
  return useMemo(
    () => (geometry ? solvePose(params, movement, geometry) : null),
    [params, movement, geometry],
  )
}

/** Sobressaliencia e sobremordida a partir dos dois pontos incisais montados. */
export function useOverjetOverbite(): OverjetOverbite | null {
  const maxilla = useMaxilla()
  const mandible = useMandible()
  const upper = useStore((s) => s.landmarks.maxillaryIncisal)
  const lower = useStore((s) => s.landmarks.mandibularIncisal)

  return useMemo(() => {
    if (!maxilla || !mandible || !upper || !lower) return null
    return measureOverjetOverbite(
      applyMat4(maxilla.matrix, upper),
      applyMat4(mandible.matrix, lower),
    )
  }, [maxilla, mandible, upper, lower])
}
