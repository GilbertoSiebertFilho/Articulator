# Articulador Digital

Articulador semiajustável virtual para modelos de scanner intraoral. Carrega os
STLs, monta o caso em relação ao eixo intercondilar, reproduz os movimentos
mandibulares com as guias condilar e incisal, e analisa a oclusão resultante.

O ganho real sobre o articulador de bancada está nos **registros de mordida**:
scanners intraorais exportam as excursões como a *mesma malha mandibular* em
outra posição. O app reconhece essa correspondência, recupera a transformação
rígida exata e deriva dela a trajetória condilar **daquele paciente** — em vez
de programar as caixas condilares por valores médios de tabela.

```
npm install
npm run dev       # http://localhost:5173
npm test          # 64 testes
npm run build     # saida normal, em dist/
npm run artifact  # HTML unico autocontido, em dist-single/artifact.html
```

Precisa de **Node 20 ou mais novo**. Nao ha servidor nem backend: os STLs sao
lidos e processados no proprio navegador, e nenhum arquivo sai da maquina.

---

## Instalar no Windows

Baixe ou clone o repositorio e abra `instalar.bat`. Ele cria o icone **Articulador
Digital** na area de trabalho e no menu Iniciar. Precisa do Chrome ou do Edge; nao
precisa de Node nem de internet.

`app/index.html` e a versao publicada em 24/12/2026, com a tela de abertura. O
codigo dessa tela ainda nao esta em `src/`: `npm run artifact` gera a versao
anterior, sem ela.

---

## Sistema de coordenadas

Tudo opera no **referencial do articulador (RA)**, em milímetros:

| | |
|---|---|
| origem | ponto médio do eixo intercondilar (eixo de charneira) |
| +X | direita do paciente |
| +Y | anterior |
| +Z | superior |
| plano Z = 0 | plano horizontal de referência (eixo-orbitário / Frankfurt) |

A **maxila fica fixa** e a mandíbula se move — que é o que o clínico enxerga, e
o que torna o mapa de contatos direto de calcular. A cadeia de transformações:

```
STL local ──(matrix)──▶ RA ──(pose)──▶ cena

maxila.matrix    = montagem por arco facial / valores médios
mandíbula.matrix = maxila.matrix ∘ registro de mordida
```

Os pontos de referência são guardados em espaço **local** do modelo, para
sobreviverem a qualquer remontagem.

## Fluxo de trabalho

1. **Modelos** — arraste os STLs. Os papéis são deduzidos do nome do arquivo e
   podem ser corrigidos. Binário e ASCII, com detecção do fabricante pelo header.
2. **Montagem** — em três passos, nesta ordem:
   1. **relação intermaxilar** — pôr as arcadas em oclusão uma com a outra;
   2. **pontos de referência** — ponto incisal e plano oclusal;
   3. **transferência** — levar o conjunto ao eixo intercondilar.
3. **Mordidas** — os registros excursivos são detectados automaticamente. Cada
   um vira uma leitura de ICS, ângulo de Bennett e desvio lateral.
4. **Articulador** — programe as caixas condilares, manualmente ou a partir dos
   registros do paciente.
5. **Movimentos** — protrusiva, lateralidades e abertura, comandadas em
   milímetros de percurso condilar; movimentos-borda animados.
6. **Análise** — mapa de contatos, curvas de Spee e Wilson, plano oclusal,
   sobressaliência/sobremordida e envelope de Posselt.

### A ordem do passo 2 importa

Marcar pontos e montar posiciona a **maxila** em relação ao eixo intercondilar;
a mandíbula apenas acompanha rigidamente. Se as duas arcadas chegaram sem
relação entre si, montar não inventa uma — e nenhum ponto marcado na maxila vai
articulá-las.

E elas frequentemente chegam sem relação: exportadores de modelo reapoiam cada
arcada em Z = 0 com a face oclusal para **cima**, porque é o que serve para
impressão 3D. As duas ficam deitadas lado a lado. O app mede essa relação e
diz em que situação o caso está — *articulado*, *atravessando*, *inconsistente*,
*afastado* ou *sem sobreposição* — antes de deixar seguir para a análise.

### Os dois sentidos de "mordida"

Os scanners chamam de mordida duas coisas que pedem tratamentos opostos:

| Papel no app | O que é | Para que serve |
|---|---|---|
| **Varredura de mordida** | Varredura vestibular com o paciente ocluído, capturando as duas arcadas de uma vez. Malha própria. | **Articular** maxila e mandíbula |
| **Registro excursivo** | A mesma malha mandibular exportada noutra posição. | **Ler** a trajetória condilar do paciente |

O app distingue as duas pela contagem de vértices: malha idêntica à da
mandíbula é registro excursivo; malha diferente é varredura de mordida.

### Articular pela varredura de mordida

Cada arcada é registrada contra a mordida; a composição das duas poses dá a
relação intermaxilar (`mandíbula → mordida → maxila`). A maxila não se move.

Dois caminhos, e a diferença entre eles foi **medida**, não suposta
(`src/core/bite-scan.test.ts` monta uma mordida vestibular sintética a partir do
caso A, com oclusão conhecida, e mede o erro de recuperação):

- **Pontos homólogos** (3 ou mais por arcada) — o caminho confiável, e o que os
  CADs odontológicos usam. Com marcação de ±0,5 mm, recupera a oclusão com erro
  máximo de ponto abaixo de 2 mm; com pares exatos, 0,001 mm.
- **Busca automática** — só acerta quando a mordida já chega perto das arcadas.
  Com sobreposição parcial o ICP tem bacia de atração pequena: mesmo partindo da
  rotação **correta**, um erro de translação de 11 mm já o faz assentar num
  mínimo local (0,35 de sobreposição contra 0,68 possíveis). Por isso o
  resultado passa por um critério de qualidade e, se o encaixe for fraco,
  **nada é movido**.

## Modelo cinemático

A mandíbula é um corpo rígido com 6 graus de liberdade. Cinco saem das posições
dos dois côndilos — dois pontos definem posição mais rotação em torno da reta
que os une. O sexto, a rotação em torno do próprio eixo intercondilar (a
abertura), vem da guia incisal ou é definido diretamente.

Cada côndilo recebe a superposição de duas parcelas:

- **protrusiva** — `p · (cos(ICS)·ŷ − sen(ICS)·ẑ)`
- **lateral** — depende do papel do côndilo: o **orbitante** avança, desce e
  desvia medialmente pelo ângulo de Bennett; o **de trabalho** sofre o
  deslocamento de Bennett (imediato + progressivo), com componentes vertical e
  sagital ajustáveis.

Parâmetros: distância intercondilar, ICS, ângulo de Bennett, ISS, desvio
progressivo, ângulo de Fischer, trajeto de trabalho (vertical e sagital) e guia
incisal (sagital e lateral) — independentes para cada lado.

### O sentido da guia incisal

Com trespasse vertical normal, a borda incisal inferior repousa contra a face
palatina do incisivo superior, **acima** da borda incisal superior. Ao protruir,
ela desliza até a posição de topo a topo — isto é, até a altura da borda incisal
superior, que é mais **baixa**. O ponto incisal mandibular portanto **desce**
durante a protrusiva.

É daí que vem o critério clássico: para haver desoclusão posterior, a guia
anterior precisa ser mais inclinada que a condilar. Se o ponto incisal desce
mais rápido que os côndilos, a mandíbula gira abrindo e os posteriores se
separam; se desce mais devagar, ela gira fechando e os posteriores tendem a
interferir. O painel do articulador confere isso e avisa.

### Erro intercondilar

O deslocamento de Bennett é um movimento corpóreo, então as posições-alvo dos
dois côndilos podem implicar uma distância intercondilar diferente da original.
A mandíbula é rígida e não pode atingir as duas: o desvio é repartido igualmente
entre os lados e exposto em `Pose.intercondylarError`. É inerente ao articulador
semiajustável e só fica relevante com ISS grande.

## Registro entre malhas

Quatro caminhos, do mais preciso ao mais genérico:

1. **Correspondência exata** — quando o scanner exporta a mesma malha em várias
   posições de mordida, os vértices são os mesmos na mesma ordem. Kabsch por
   quatérnions (método de Horn) recupera a transformação com resíduo no nível do
   arredondamento de float32. Nos exemplos testados: 667.857 vértices
   correspondentes, RMS de 0,006 mm.
2. **Pontos homólogos** — 3 ou mais pares marcados pelo usuário, seguidos de
   refino grosso-para-fino.
3. **ICP ponto-a-plano** com corte de outliers, para refinar um alinhamento já
   próximo.
4. **Busca global multi-hipótese** — triagem de dezenas de poses de partida
   seguida de refino nos finalistas. Pontuada por **fração de sobreposição**, não
   por resíduo: com malhas que se cobrem parcialmente, um encaixe minúsculo tem
   resíduo minúsculo e venceria por RMS.

Mais o **assentamento**: raycast na vertical do articulador que calcula, em uma
passada, o deslocamento até o primeiro contato — inclusive negativo, quando os
modelos chegam se atravessando (típico de arcadas exportadas com bases
independentes).

## Derivação dos parâmetros do paciente

De cada registro excursivo, expresso no RA, sai o deslocamento de cada côndilo e
daí a ICS medida, o ângulo de Bennett e o desvio lateral. A classificação do
movimento usa dois sinais independentes, porque nenhum basta sozinho:

- **simetria dos percursos** — sozinha, confunde uma protrusiva com ICS
  assimétrica;
- **desvio lateral médio** — sozinho, perde a lateralidade por rotação pura, em
  que o desvio medial do orbitante é de segunda ordem.

> **Isto depende inteiramente da montagem.** Os percursos são medidos onde a
> transferência colocou o eixo intercondilar; com o modelo mal montado, as
> leituras são lixo. Por isso toda leitura passa por um filtro de
> plausibilidade (ICS 0–70°, Bennett 0–30°, ISS 0–3 mm): o que cai fora é
> recusado e relatado, nunca escrito calado nas caixas condilares. Várias
> recusas apontam erro de montagem, não paciente atípico.

## Análise oclusal

Distância **com sinal** de cada vértice mandibular até a superfície maxilar, na
posição atual do articulador — negativa significa penetração, ou seja,
interferência. O sinal vem da normal da face mais próxima.

Os vértices em contato são agrupados em pontos clínicos por grade espacial com
union-find (STL é sopa de triângulos, não há conectividade de malha). O
relatório traz área por ponto, penetração máxima, equilíbrio direita/esquerda e
menor folga. Interferência generalizada é sinalizada como falta de registro, não
como achado clínico.

## Arquitetura

```
src/
├── core/            lógica pura, sem React — testável isolada
│   ├── linalg.ts        Kabsch/Horn, Jacobi, ajuste de plano e circunferência
│   ├── stl.ts           leitura e escrita de STL binário e ASCII
│   ├── mesh.ts          normais suavizadas preservando índice dos vértices
│   ├── articulator.ts   cinemática, guias, movimentos-borda, leitura dos registros
│   ├── mounting.ts      transferência por arco facial / valores médios
│   ├── registration.ts  correspondência exata, pontos homólogos, ICP
│   ├── articulation.ts  diagnóstico da relação intermaxilar, qualidade do encaixe
│   ├── geom-engine.ts   BVH, campo de distâncias, assentamento, busca global
│   ├── occlusion.ts     rampa de cores, agrupamento de contatos, relatório
│   └── analysis.ts      plano oclusal, Spee, Wilson, Posselt, overjet/overbite
├── workers/         invólucro de mensagens sobre o motor de geometria
├── state/           store (zustand) + hooks memoizados dos valores derivados
├── scene/           three.js imperativo: modelos, articulador, trajetórias
└── ui/              painéis
```

Duas decisões que valem explicação:

**As malhas não são indexadas.** O mapa de contatos guarda uma distância por
vértice do array de posições; indexar quebraria essa correspondência 1:1. A
suavização das normais solda os vértices apenas para *somar* as normais e
escreve o resultado de volta na malha não indexada.

**O motor de geometria vive fora do worker.** As mesmas operações precisam rodar
na thread principal quando o ambiente não deixa criar o worker — uma página sob
CSP que bloqueie `blob:`, ou um HTML aberto do disco. O cliente sonda o worker
com um `ping` na inicialização (falha de CSP aparece como evento de erro
assíncrono, não como exceção no construtor) e cai para o mesmo motor em blocos
que devolvem o controle ao event loop.

**Os valores derivados vêm de hooks, não de seletores.** O zustand v5 compara os
retornos do seletor por identidade. Um seletor que monta um objeto novo a cada
chamada nunca devolve a mesma referência e leva o React a laço infinito de
render. `src/state/hooks.ts` seleciona apenas fatias com referência estável e
deriva delas com `useMemo`.

## Dados de exemplo

Os STLs de paciente **não vão para o repositório** (ver `.gitignore`). Para
rodar os testes de integração, coloque-os em `samples/` com estes nomes:

```
samples/caseA-upper.stl       arcada superior
samples/caseA-lower.stl       arcada inferior
samples/caseB-bite-normal.stl mandíbula em relação de referência
samples/caseB-bite-1.stl      excursão 1
samples/caseB-bite-2.stl      excursão 2
```

Sem eles, `src/core/samples.test.ts` e `src/core/bite-scan.test.ts` são pulados
em vez de falharem. O teste da varredura de mordida **gera a própria mordida
sintética** a partir do caso A, com oclusão conhecida — não precisa de arquivo
extra.

## Publicar como página autocontida

```
npm run artifact     # gera dist-single/artifact.html (~980 KB, tudo embutido)
```

O worker de geometria é importado com `?worker&inline` e vai embutido no bundle.
`scripts/make-artifact.mjs` valida que nada no bundle aponta para host externo.

## Verificação

Além dos testes unitários, o bundle publicado passou por uma verificação
multi-agente conduzindo o app num navegador real (fluxo clínico, matemática dos
registros, fallback sem worker, layout em 6 resoluções, interação 3D, contraste),
com cada achado submetido a um verificador cético antes de ser aceito. Os três
defeitos críticos que ela encontrou estão corrigidos e cobertos por teste:

- **A montagem espelhava o modelo.** A base local do modelo era canhota e a do
  articulador destra, então a correspondência pedida ao Kabsch era uma
  *reflexão* — e como o método de Horn só devolve rotação própria, ele a
  absorvia como um giro de 180°. O modelo saía de cabeça para baixo e com
  direita e esquerda trocadas, **com resíduo praticamente zero**: nenhuma
  checagem de resíduo pegaria isso. Agora as duas bases são destras por
  construção, e o sentido superior sai dos rótulos direita/esquerda do usuário —
  a única informação que resolve a ambiguidade. `mounting.test.ts` verifica a
  recuperação de uma pose conhecida a partir de 4 poses arbitrárias.
- **Os parâmetros condilares eram calculados no espaço do STL.** O registro de
  mordida era convertido para o referencial do articulador *uma vez*, no
  instante da detecção — quando ainda não havia montagem. Duas montagens
  diferentes produziam leituras byte a byte idênticas. Agora o registro é
  guardado em espaço local e reconvertido a cada montagem.
- **O fallback sem worker congelava a aba** por até 35 s. O ICP agora roda em
  lotes que devolvem o controle ao event loop: maior bloqueio medido, 341 ms.

## Limitações

- A montagem por valores médios é uma aproximação. Com arco facial, substitua os
  números medidos no paciente nos campos de transferência.
- As guias condilar e incisal são superfícies planas, como no articulador
  semiajustável real — não reproduzem a curvatura da eminência articular nem o
  formato individual da concavidade palatina.
- O modelo é rígido e puramente geométrico: não há disco articular,
  complacência de tecido, nem deformação mandibular.
- A busca automática de alinhamento pela mordida só resolve casos em que a
  varredura já chega próxima das arcadas. Fora disso, use os pontos homólogos —
  o limite está medido em `src/core/bite-scan.test.ts`, não estimado.
- O assentamento vertical não corrige rotação nem posição ântero-posterior.
- Ferramenta de estudo e planejamento. Não é dispositivo médico e não substitui
  avaliação clínica.
