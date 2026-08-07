/**
 * Relacao intermaxilar: descobrir se duas arcadas estao articuladas e, quando
 * nao estao, usar o registro de mordida para coloca-las na relacao correta.
 *
 * ============================  POR QUE ISTO EXISTE  ========================
 *
 * Marcar pontos de referencia na maxila NAO articula as arcadas. A montagem
 * posiciona a maxila em relacao ao eixo intercondilar; a mandibula so acompanha
 * rigidamente, preservando a relacao que ja tinha. Se os dois STLs chegaram sem
 * relacao entre si, montar nao inventa uma.
 *
 * E eles frequentemente chegam sem relacao: exportadores de modelo reapoiam
 * cada arcada em Z = 0 com a face oclusal para CIMA, porque e o que serve para
 * impressao 3D. As duas ficam deitadas lado a lado, nao encaixadas. Articular
 * exige um dado a mais — o registro de mordida.
 *
 * ==========================  TIPOS DE REGISTRO  ============================
 *
 * O que os scanners chamam de "mordida" e uma de tres coisas, e cada uma pede
 * um caminho diferente:
 *
 *  1. MORDIDA VESTIBULAR — uma varredura unica, com o paciente ocluido, que
 *     captura as faces vestibulares das DUAS arcadas ao mesmo tempo. E a mais
 *     comum. Cada arcada e registrada contra ela, e a composicao das duas poses
 *     da a relacao intermaxilar.
 *
 *  2. ARCADA EM OUTRA POSICAO — a mesma malha mandibular exportada numa posicao
 *     excursiva. Reconhecida por correspondencia exata de vertices e tratada em
 *     `registration.ts`.
 *
 *  3. NADA DE NOVO — as arcadas ja vieram no mesmo referencial, articuladas
 *     pelo proprio scanner. Nesse caso nao ha o que fazer, e o app precisa
 *     dizer isso em vez de mexer no que ja esta certo.
 */

import type { RelationshipStats } from './geom-engine'

export type ArchRelationship =
  | 'articulado'
  | 'atravessando'
  | 'misto'
  | 'separado'
  | 'sem-sobreposicao'

export interface ArticulationDiagnosis {
  status: ArchRelationship
  /** Frase curta para o cabecalho. */
  titulo: string
  /** Explicacao do que foi medido e o que fazer. */
  detalhe: string
  /** Verdadeiro quando da para seguir para a analise oclusal. */
  utilizavel: boolean
  stats: RelationshipStats
}

/**
 * Le as estatisticas de distancia entre as arcadas e decide em que situacao o
 * caso esta.
 *
 * Os limiares vem da anatomia, nao de ajuste fino: uma arcada humana tem 40 a
 * 90 mm; uma relacao de oclusao real deixa parte dos cuspides a fracoes de
 * milimetro e o resto a poucos milimetros. Sobreposicao profunda em larga
 * escala nao acontece em boca — so quando os modelos foram exportados cada um
 * no seu proprio plano.
 */
export function diagnoseArticulation(stats: RelationshipStats): ArticulationDiagnosis {
  const { samples, matched, penetrating, touching, median, p05, min } = stats
  const matchedFraction = samples > 0 ? matched / samples : 0
  const penetratingFraction = matched > 0 ? penetrating / matched : 0
  const touchingFraction = matched > 0 ? touching / matched : 0

  // Quase nenhum ponto encontrou a outra arcada dentro do raio de busca: elas
  // estao longe uma da outra no espaco.
  if (matchedFraction < 0.15) {
    return {
      status: 'sem-sobreposicao',
      titulo: 'As arcadas nao se encontram',
      detalhe:
        `Apenas ${(matchedFraction * 100).toFixed(0)}% dos pontos da mandibula acham a maxila ` +
        `num raio de ${stats.maxDistance} mm. Os dois STLs estao em regioes diferentes do ` +
        `espaco. Use o registro de mordida para estabelecer a relacao.`,
      utilizavel: false,
      stats,
    }
  }

  // Metade ou mais da malha atravessando a outra, e fundo: isso nao acontece em
  // boca. E a assinatura de dois modelos reapoiados cada um no proprio plano.
  if (penetratingFraction > 0.35 && min < -2) {
    return {
      status: 'atravessando',
      titulo: 'As arcadas se atravessam',
      detalhe:
        `${(penetratingFraction * 100).toFixed(0)}% dos pontos amostrados estao DENTRO da ` +
        `maxila, chegando a ${(-min).toFixed(1)} mm de profundidade. Sobreposicao assim nao ` +
        `existe em boca: os modelos provavelmente foram exportados cada um apoiado no proprio ` +
        `plano, com a face oclusal para cima. Use o registro de mordida para articula-los.`,
      utilizavel: false,
      stats,
    }
  }

  // Relacao plausivel: alguns pontos encostando, mediana a poucos milimetros.
  if (touchingFraction > 0.002 && median > -0.5 && median < 8) {
    return {
      status: 'articulado',
      titulo: 'Arcadas em relacao intermaxilar',
      detalhe:
        `Folga mediana de ${median.toFixed(2)} mm e ${touching} ponto(s) amostrado(s) ` +
        `encostando. A relacao parece valida — siga para a analise oclusal.`,
      utilizavel: true,
      stats,
    }
  }

  // Parte penetrando fundo, o grosso longe: a relacao esta torta, nao apenas
  // deslocada na vertical. Assentar nao resolve isso — assentar so translada.
  if (min < -0.5 && median > 1) {
    return {
      status: 'misto',
      titulo: 'Relacao inconsistente',
      detalhe:
        `Regioes isoladas penetram ate ${(-min).toFixed(1)} mm enquanto o grosso da mandibula ` +
        `esta a ${median.toFixed(1)} mm de distancia. Uma oclusao real nao se comporta assim: ` +
        `a relacao esta inclinada ou girada, nao apenas deslocada. Assentar nao corrige — ` +
        `refaca o alinhamento pela mordida.`,
      utilizavel: false,
      stats,
    }
  }

  return {
    status: 'separado',
    titulo: 'Arcadas afastadas',
    detalhe:
      `A mandibula esta a ${Math.max(0, p05).toFixed(1)} mm da maxila nos pontos mais proximos ` +
      `(mediana ${median.toFixed(1)} mm), sem nenhum contato. Falta o registro de mordida, ou ` +
      `os modelos precisam ser assentados.`,
    utilizavel: false,
    stats,
  }
}

/**
 * Qualidade de um registro contra a mordida, do ponto de vista de quem vai
 * confiar nele.
 *
 * A fracao de sobreposicao e o numero que importa. Uma mordida vestibular cobre
 * so uma FAIXA de cada arcada, entao sobreposicao total nunca acontece — mas
 * abaixo de mais ou menos um quinto da malha o encaixe deixa de ser confiavel:
 * pouca superficie em comum permite que o ICP assente numa pose errada com
 * residuo baixo.
 */
export interface BiteFitQuality {
  aceitavel: boolean
  nivel: 'bom' | 'aceitavel' | 'ruim'
  mensagem: string
}

export function judgeBiteFit(
  arcada: string,
  inlierFraction: number,
  rmsd: number,
): BiteFitQuality {
  const pct = (inlierFraction * 100).toFixed(0)
  const res = rmsd.toFixed(3)

  if (inlierFraction < 0.08) {
    return {
      aceitavel: false,
      nivel: 'ruim',
      mensagem:
        `${arcada}: so ${pct}% da malha encostou no registro de mordida (residuo ${res} mm). ` +
        `Superficie em comum de menos — o encaixe nao e confiavel. Confira se este arquivo e ` +
        `mesmo a mordida deste caso, ou alinhe por pontos homologos.`,
    }
  }
  if (inlierFraction < 0.2 || rmsd > 0.35) {
    return {
      aceitavel: true,
      nivel: 'aceitavel',
      mensagem:
        `${arcada}: ${pct}% da malha sobreposta, residuo ${res} mm. Encaixe fraco — confira ` +
        `visualmente antes de confiar na analise oclusal.`,
    }
  }
  return {
    aceitavel: true,
    nivel: 'bom',
    mensagem: `${arcada}: ${pct}% da malha sobreposta, residuo ${res} mm.`,
  }
}
