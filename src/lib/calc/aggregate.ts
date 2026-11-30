import { normalizaTexto } from "../text";
import type { CalculatedLine } from "./engine";
import type { GrossUpOperacao, TipoEvento } from "../types";

/**
 * Categorias de benefício excluídas da base de retenção de INSS na fonte (11%), replicando a
 * mesma regra usada no RESUMO real (C53 = TOTAL FATURA - VT/VR/VA/Bonificação) — Boa Permanência
 * entra junto com Bonificação porque no arquivo de origem o mesmo benefício às vezes vem
 * nomeado de um jeito, às vezes do outro. A dedução usa o valor BASE de cada evento (Valor/DRE,
 * antes de INSS/FGTS/provisões/taxa adm/gross-up), não a Nota Fiscal já tributada. As demais
 * retenções (IRRF, CSLL, COFINS, PIS, ISS) incidem sobre o total cheio da fatura.
 */
const CATEGORIAS_EXCLUIDAS_BASE_INSS = ["VALE TRANSPORTE", "VALE REFEI", "VALE ALIMENTA", "BONIFICA", "BOA PERMANEN"];

/** Alíquotas dos tributos da NF (PIS/COFINS/ISS/CSLL/IRRF) — somam 13,25%, o Gross Up padrão. Só definem a proporção de cada um dentro do total de encargos. */
const ALIQUOTAS_ENCARGOS = { pis: 0.0165, cofins: 0.076, iss: 0.02, csll: 0.01, irrf: 0.01 };
const ALIQUOTA_ENCARGOS_TOTAL = Object.values(ALIQUOTAS_ENCARGOS).reduce((a, b) => a + b, 0);

/** Percentual do ISS retido quando nenhum outro é informado à mão no card do centro de custo (ver calcularRetencoesSobreCobrado). */
export const PERCENTUAL_ISS_PADRAO = 2;

/**
 * Retenções na fonte sobre uma base: IRRF 1%, CSLL 1%, COFINS 3%, PIS 0,65% e ISS 2% incidem sobre `base` (o valor
 * faturado); o INSS (11%) incide sobre `baseInss` (a mesma base sem VT/VR/VA/Bonificação — ver CATEGORIAS_EXCLUIDAS_BASE_INSS).
 * Normalmente `base` é o Total fatura; com deduções por colaborador na tela, é o valor a cobrar (ver calc/retencoesCobranca.ts).
 */
export function calcularRetencoes(base: number, baseInss: number): RetencoesFonte {
  const r: RetencoesFonte = {
    irrf: base * 0.01,
    csll: base * 0.01,
    cofins: base * 0.03,
    pis: base * 0.0065,
    iss: base * (PERCENTUAL_ISS_PADRAO / 100),
    inss: baseInss * 0.11,
    total: 0,
  };
  r.total = r.irrf + r.csll + r.cofins + r.pis + r.iss + r.inss;
  return r;
}

/** Siglas VR/VA/VT como palavra inteira (ex.: "VR ANTECIPADO ADMISSAO", "VT/VR") — evita casar "VA" dentro de outras palavras. */
const SIGLAS_EXCLUIDAS_BASE_INSS = /\b(VR|VA|VT)\b/;

/** Eventos de VR/VA/VT (inclusive "VR/VA/VT ANTECIPADO", "VR ANTECIPADO ADMISSAO") saem da base do INSS, junto com os vales por extenso. */
export function ehBeneficioExcluidoDaBaseInss(evento: string): boolean {
  const n = normalizaTexto(evento);
  return CATEGORIAS_EXCLUIDAS_BASE_INSS.some((cat) => n.includes(cat)) || SIGLAS_EXCLUIDAS_BASE_INSS.test(n);
}

export interface RubricaSomada {
  /** Código do evento (Encargos) — mesmo evento sempre tem o mesmo código, vem da 1ª linha agregada. Usado pra editar INSS/FGTS/Provisões direto da tela de Faturamento. */
  codigo: number;
  evento: string;
  /** Tipo do evento (ver TipoEvento) — mesmo evento sempre tem o mesmo tipo, vem da 1ª linha agregada. */
  tipo: TipoEvento;
  /** "excluido" (Tipo D/R = desconto do colaborador, ou FGTS/INSS = restatement) não conta na fatura — ver engine.ts. */
  trilha: CalculatedLine["trilha"];
  qtdLancamentos: number;
  /** Valor de face (DRE) — o que está no arquivo, antes de qualquer encargo. Negativo para Tipo D/R (desconto). */
  valorBruto: number;
  inss: number;
  fgts: number;
  provFerias: number;
  prov13: number;
  /** Encargo trabalhista (INSS) sobre a provisão de férias/13º. */
  encInss: number;
  /** FGTS sobre a provisão de férias/13º. */
  encFgts: number;
  /** Subtotal só das provisões: provFerias + prov13 + encInss + encFgts. */
  totalProvisoes: number;
  /** BASE = valorBruto + inss + fgts + totalProvisoes. */
  despesa: number;
  taxaAdm: number;
  fatura: number;
  impostos: number;
  nf: number;
}

function novaRubrica(codigo: number, evento: string, tipo: TipoEvento, trilha: CalculatedLine["trilha"]): RubricaSomada {
  return {
    codigo,
    evento,
    tipo,
    trilha,
    qtdLancamentos: 0,
    valorBruto: 0,
    inss: 0,
    fgts: 0,
    provFerias: 0,
    prov13: 0,
    encInss: 0,
    encFgts: 0,
    totalProvisoes: 0,
    despesa: 0,
    taxaAdm: 0,
    fatura: 0,
    impostos: 0,
    nf: 0,
  };
}

function somaLinhaNaRubrica(r: RubricaSomada, l: CalculatedLine): void {
  r.qtdLancamentos += 1;
  r.valorBruto += l.dre;
  r.inss += l.inss;
  r.fgts += l.fgts;
  r.provFerias += l.provFerias;
  r.prov13 += l.prov13;
  r.encInss += l.encInss;
  r.encFgts += l.encFgts;
  r.totalProvisoes += l.provFerias + l.prov13 + l.encInss + l.encFgts;
  r.despesa += l.base;
  r.taxaAdm += l.taxaAdmValor;
  r.fatura += l.fatura;
  r.impostos += l.impostos;
  r.nf += l.nf;
}

function agruparPorEvento(lines: CalculatedLine[]): RubricaSomada[] {
  const map = new Map<string, RubricaSomada>();
  for (const l of lines) {
    const r = map.get(l.evento) ?? novaRubrica(l.codigo, l.evento, l.tipo, l.trilha);
    somaLinhaNaRubrica(r, l);
    map.set(l.evento, r);
  }
  return [...map.values()].sort((a, b) => b.despesa - a.despesa);
}

export interface EncargosFatura {
  pis: number;
  cofins: number;
  iss: number;
  csll: number;
  irrf: number;
  total: number;
}

export interface RetencoesFonte {
  irrf: number;
  csll: number;
  cofins: number;
  pis: number;
  inss: number;
  iss: number;
  total: number;
}

export interface ColaboradorResumo {
  matricula: number;
  nome: string;
  despesa: number;
  taxaAdm: number;
  fatura: number;
  impostos: number;
  nf: number;
  rubricas: RubricaSomada[];
}

export interface CcustoResumo {
  /** Eixo de agrupamento da fatura (ver aggregateByCcusto) — vem de dados.cod_ccusto/descricao_ccusto do colaborador. */
  ccustoCodigo: string;
  ccustoNome: string;
  /** Tomador do colaborador (cod_servico) — fonte de FPAS/taxa admin usada no cálculo; só referência aqui, não é mais o eixo de agrupamento. */
  tomadorCodigo: number;
  tomadorNome: string;
  /** Gross Up vigente desse Tomador (ver Tomador.grossUp) — exposto pra tela de Faturamento editar sem round-trip extra. */
  tomadorGrossUp: number;
  /** Operador do Gross Up vigente (ver Tomador.grossUpOperacao) — mesmo motivo do tomadorGrossUp acima. */
  tomadorGrossUpOperacao: GrossUpOperacao;
  competencia: string;
  qtdColaboradores: number;
  rubricas: RubricaSomada[];
  totalDespesas: number;
  taxaAdministrativa: number;
  totalFaturaSemEncargos: number;
  encargosFatura: EncargosFatura;
  totalFatura: number;
  baseRetencaoInss: number;
  retencoes: RetencoesFonte;
  valorLiquido: number;
  colaboradores: ColaboradorResumo[];
}

function sum<T>(items: T[], pick: (item: T) => number): number {
  return items.reduce((acc, item) => acc + pick(item), 0);
}

/** Agrega as linhas calculadas (já filtradas por competência) em um RESUMO por Centro de Custo, com detalhamento por colaborador. */
export function aggregateByCcusto(lines: CalculatedLine[], competencia: string): CcustoResumo[] {
  const doMes = lines.filter((l) => l.competencia === competencia);

  const porCcusto = new Map<string, CalculatedLine[]>();
  for (const l of doMes) {
    const arr = porCcusto.get(l.ccustoCodigo) ?? [];
    arr.push(l);
    porCcusto.set(l.ccustoCodigo, arr);
  }

  const out: CcustoResumo[] = [];
  for (const [ccustoCodigo, ccustoLines] of porCcusto) {
    const ccustoNome = ccustoLines[0].ccustoNome;
    const tomadorCodigo = ccustoLines[0].tomadorCodigo;
    const tomadorNome = ccustoLines[0].tomadorNome;
    const tomadorGrossUp = ccustoLines[0].tomadorGrossUp;
    const tomadorGrossUpOperacao = ccustoLines[0].tomadorGrossUpOperacao;

    const totalDespesas = sum(ccustoLines, (l) => l.base);
    const taxaAdministrativa = sum(ccustoLines, (l) => l.taxaAdmValor);
    const totalFaturaSemEncargos = totalDespesas + taxaAdministrativa;
    const totalFatura = sum(ccustoLines, (l) => l.nf);

    // Encargos = a tributação que o gross-up de cada linha realmente acrescentou (NF − fatura, a
    // mesma coluna "Tributação" das tabelas), repartida entre os cinco tributos na proporção das
    // alíquotas. Aplicar as alíquotas direto sobre a NF (já com gross-up) contava o gross-up duas
    // vezes no Gross Up "+" padrão (13,25% da NF em vez de da fatura) e o card não fechava:
    // Fatura + Encargos ≠ Total fatura.
    const totalEncargos = totalFatura - totalFaturaSemEncargos;
    const parte = (aliquota: number) => (totalEncargos * aliquota) / ALIQUOTA_ENCARGOS_TOTAL;
    const encargosFatura: EncargosFatura = {
      pis: parte(ALIQUOTAS_ENCARGOS.pis),
      cofins: parte(ALIQUOTAS_ENCARGOS.cofins),
      iss: parte(ALIQUOTAS_ENCARGOS.iss),
      csll: parte(ALIQUOTAS_ENCARGOS.csll),
      irrf: parte(ALIQUOTAS_ENCARGOS.irrf),
      total: totalEncargos,
    };

    const faturaExcluidaInss = sum(
      ccustoLines.filter((l) => l.trilha === "beneficio" && ehBeneficioExcluidoDaBaseInss(l.evento)),
      (l) => l.dre,
    );
    const baseRetencaoInss = totalFatura - faturaExcluidaInss;

    const retencoes = calcularRetencoes(totalFatura, baseRetencaoInss);

    const valorLiquido = totalFatura - retencoes.total;

    const porColaborador = new Map<number, CalculatedLine[]>();
    for (const l of ccustoLines) {
      const arr = porColaborador.get(l.matricula) ?? [];
      arr.push(l);
      porColaborador.set(l.matricula, arr);
    }
    const colaboradores: ColaboradorResumo[] = [...porColaborador.entries()]
      .map(([matricula, ls]) => ({
        matricula,
        nome: ls[0].nome,
        despesa: sum(ls, (l) => l.base),
        taxaAdm: sum(ls, (l) => l.taxaAdmValor),
        fatura: sum(ls, (l) => l.fatura),
        impostos: sum(ls, (l) => l.impostos),
        nf: sum(ls, (l) => l.nf),
        rubricas: agruparPorEvento(ls),
      }))
      .sort((a, b) => a.nome.localeCompare(b.nome));

    out.push({
      ccustoCodigo,
      ccustoNome,
      tomadorCodigo,
      tomadorNome,
      tomadorGrossUp,
      tomadorGrossUpOperacao,
      competencia,
      qtdColaboradores: colaboradores.length,
      rubricas: agruparPorEvento(ccustoLines),
      totalDespesas,
      taxaAdministrativa,
      totalFaturaSemEncargos,
      encargosFatura,
      totalFatura,
      baseRetencaoInss,
      retencoes,
      valorLiquido,
      colaboradores,
    });
  }

  return out.sort((a, b) => a.ccustoNome.localeCompare(b.ccustoNome));
}
