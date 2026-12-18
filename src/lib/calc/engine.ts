import { getColaboradoresPorMatriculas } from "../repo/colaboradores";
import { CHAVE_PLR_CELETISTA, getConfigNumero } from "../repo/configuracoes";
import { listCampos } from "../repo/camposFaturamento";
import { listDescontosSaldoPorCompetencias, somaDescontosRescisaoPorMatriculas } from "../repo/descontosSaldo";
import { listEncargos } from "../repo/encargos";
import { listInformativas } from "../repo/informativas";
import { listTomadores } from "../repo/tomadores";
import { normalizaTexto } from "../text";
import type { Colaborador, Encargo, GrossUpOperacao, Movimento, TipoEvento, Tomador } from "../types";
import { aplicarEmpregadosDoMes } from "./empregadosDoMes";
import { CODIGO_DESCONTO_SALDO_FERIAS, CODIGO_DESCONTO_SALDO_UM_TERCO, eventoDoDescontoSaldo } from "./descontoSaldoFerias";
import { CODIGO_DESCONTO_RESCISAO_PREVIA, EVENTO_DESCONTO_RESCISAO_PREVIA } from "./rescisao";
import { mesReserva } from "./reservasFaturadas";
import { ehPrevia } from "./tipoCompetencia";

/**
 * Percentual de tributação padrão da Nota Fiscal (PIS 1,65% + COFINS 7,6% + ISS 2% + CSLL 1% +
 * IRRF 1% ≈ 13,25%), igual pra qualquer Tomador/regime. Editável por Tomador (ver
 * Tomador.grossUp); este valor só serve de referência/default da coluna no banco (ver db.ts).
 */
export const GROSS_UP_FACTOR = 0.1325;

/** Sentinela pra colaborador sem Ccusto cadastrado — mantém a linha visível em vez de sumir do faturamento. */
export const CCUSTO_SEM_CADASTRO = { codigo: "0", nome: "Sem centro de custo" };

/**
 * Códigos de evento cujo "Valor" (DRE) é só demonstrativo — não entra na Despesa/Fatura/Nota
 * Fiscal, só o encargo calculado em cima dele (ex.: FGTS). Decisão do usuário em 2026-09-04:
 * DIAS AFAST.P/ACID.TRABALHO (código 8786) é cobrado só pelo FGTS gerado, não pelo valor cheio
 * dos dias afastados.
 */
const CODIGOS_EVENTO_VALOR_SO_DEMONSTRATIVO = [8786];

/**
 * Eventos de falta que, ao contrário do resto do Tipo D/R (INSS empregado, IRRF, consignado
 * etc.), reduzem de fato o valor cobrado do Tomador — o cliente não deve pagar pelo dia/hora que
 * o colaborador não trabalhou. Decisão do usuário em 2026-09-08. Match pelo NOME do evento (não
 * pelo Tipo cadastrado, que continua "D"/"R" em Encargos) — mesmo padrão de REEMBOLSO/EMP CRED
 * TRAB logo abaixo em calculateLine.
 */
const EVENTOS_FALTA_DESCONTAM_FATURA = ["DIAS FALTAS", "DIAS FALTAS DSR", "HORAS FALTAS PARCIAL"];

/**
 * Outros descontos do holerite (Tipo D) que também reduzem de verdade o valor cobrado: o 8565 "DESCONTO HORAS
 * AFAST ACID TRAB 13o RESC" abate do 13º da rescisão as horas de afastamento por acidente de trabalho, que o
 * cliente não deve pagar — mesma regra das faltas acima (entra na Despesa com valor negativo, passando pelos
 * encargos cadastrados em Encargos pro código; sem cadastro vai sem encargos, com aviso). Decisão do usuário
 * em 2026-10-09. Casa pelo código (estável) ou pelo nome do evento.
 */
const CODIGOS_DESCONTO_QUE_ABATE_FATURA = [8565];
const EVENTOS_DESCONTO_QUE_ABATE_FATURA = ["DESCONTO HORAS AFAST ACID TRAB 13O RESC"];

function ehFaltaQueDescontaFatura(mov: Pick<Movimento, "codigo" | "evento">): boolean {
  const nome = normalizaTexto(mov.evento);
  return (
    EVENTOS_FALTA_DESCONTAM_FATURA.includes(nome) ||
    CODIGOS_DESCONTO_QUE_ABATE_FATURA.includes(mov.codigo) ||
    EVENTOS_DESCONTO_QUE_ABATE_FATURA.includes(nome)
  );
}

/**
 * Combina Fatura e Gross Up pra formar a Nota Fiscal, de acordo com o operador escolhido pelo
 * Tomador (ver Tomador.grossUpOperacao) — editável por Tomador na tela de Faturamento/Tomadores,
 * não é mais um caso especial fixo no código. '+' soma a tributação (fatura + fatura×grossUp,
 * padrão); '-' subtrai (fatura - fatura×grossUp); '*' multiplica direto (fatura×grossUp); '/'
 * divide direto (fatura/grossUp). Gross Up 0 "desliga": NF = fatura, sem tributação nenhuma.
 */
export function calcularNf(fatura: number, grossUp: number, operacao: GrossUpOperacao): number {
  if (grossUp <= 0) return fatura;
  switch (operacao) {
    case "-":
      return fatura - fatura * grossUp;
    case "*":
      return fatura * grossUp;
    case "/":
      return fatura / grossUp;
    default:
      return fatura + fatura * grossUp;
  }
}

interface EncargosCalculados {
  inss: number;
  fgts: number;
  provFerias: number;
  prov13: number;
  encInss: number;
  encFgts: number;
}

const ENCARGOS_ZERO: EncargosCalculados = { inss: 0, fgts: 0, provFerias: 0, prov13: 0, encInss: 0, encFgts: 0 };

/**
 * Calcula INSS, FGTS e provisões (Férias/13º + encargo sobre elas) de um valor de face, usando
 * as alíquotas de Encargos — mesma fórmula pra qualquer trilha (proventos tipo "P" e benefícios
 * tipo "I"/gerados por Informativas), pra que os checkboxes de INSS/FGTS/Provisões da tela de
 * Faturamento (ver EncargoComponentesToggle) funcionem em qualquer evento, não só em proventos.
 * Sem Encargo cadastrado pro código, tudo fica zero (sem encargo adicional).
 */
function calcularEncargosSobreValor(valorFace: number, encargo: Encargo | undefined, fpas: 515 | 655): EncargosCalculados {
  if (!encargo) return ENCARGOS_ZERO;
  const inssRate = fpas === 515 ? encargo.inss515 : encargo.inss655;
  const inss = valorFace * inssRate;
  const fgts = valorFace * encargo.fgts;
  const provFerias = valorFace * encargo.provFerias;
  const prov13 = valorFace * encargo.prov13;
  // Regime Temporário (FPAS 655): encargo incide só sobre a provisão de 13º.
  // Regime Terceiro (FPAS 515): incide sobre férias + 13º somados.
  // Mesma alíquota de INSS/FGTS já usada acima para o provento em si —
  // quando férias/13º forem pagos de fato, vão gerar o mesmo encargo.
  const baseEncProv = fpas === 655 ? prov13 : provFerias + prov13;
  const encInss = baseEncProv * inssRate;
  const encFgts = baseEncProv * encargo.fgts;
  return { inss, fgts, provFerias, prov13, encInss, encFgts };
}

export interface CalculatedLine {
  matricula: number;
  nome: string;
  codigo: number;
  evento: string;
  competencia: string;
  tipo: TipoEvento;
  /** Tomador do colaborador (cod_servico) — fonte de FPAS/taxa admin; não é mais o eixo de agrupamento da fatura, ver ccustoCodigo. */
  tomadorCodigo: number;
  tomadorNome: string;
  /** FPAS do Tomador — 515 (Terceiro/CLT) ou 655 (Temporário) — usado pra separar faturamento/PDF por regime (ver filtroColaboradores.ts). */
  fpas: 515 | 655;
  /** Gross Up do Tomador nesta linha (ver Tomador.grossUp) — já usado no cálculo de `nf` abaixo; exposto aqui só pra telas mostrarem/editarem o valor vigente sem round-trip extra. */
  tomadorGrossUp: number;
  /** Operador do Gross Up desse Tomador (ver Tomador.grossUpOperacao) — já usado no cálculo de `nf`; exposto aqui pelo mesmo motivo do tomadorGrossUp acima. */
  tomadorGrossUpOperacao: GrossUpOperacao;
  /** Centro de custo do colaborador (dados.cod_ccusto/descricao_ccusto) — eixo de agrupamento da fatura (ver aggregateByCcusto). */
  ccustoCodigo: string;
  ccustoNome: string;
  trilha: "encargos" | "beneficio" | "excluido";
  dre: number;
  inss: number;
  fgts: number;
  provFerias: number;
  prov13: number;
  /** Encargo trabalhista (INSS) sobre a provisão de férias/13º — mesma alíquota do INSS do evento (655/515). */
  encInss: number;
  /** FGTS sobre a provisão de férias/13º — mesma alíquota de FGTS do evento. */
  encFgts: number;
  base: number;
  taxaAdmValor: number;
  fatura: number;
  impostos: number;
  nf: number;
}

export interface EngineContext {
  encargosPorCodigo: Map<number, Encargo>;
  colaboradoresPorMatricula: Map<number, Colaborador>;
  tomadoresPorCodigo: Map<number, Tomador>;
  /** Valor de PLR aplicado a todo colaborador celetista — editável na tela de Faturamento (ver generatePlrCharges). */
  plrCeletista: number;
}

export async function buildContext(movimentos: Movimento[]): Promise<EngineContext> {
  const [encargos, tomadores, colaboradoresAtuais, plrCeletista] = await Promise.all([
    listEncargos(),
    listTomadores(),
    getColaboradoresPorMatriculas(movimentos.map((m) => m.matricula)),
    getConfigNumero(CHAVE_PLR_CELETISTA, 29.32),
  ]);
  // Cadastro como estava no Empregados em Excel do mês da competência (quando o cálculo é de uma competência só).
  const competencias = [...new Set(movimentos.map((m) => m.competencia))];
  const colaboradoresPorMatricula = await aplicarEmpregadosDoMes(colaboradoresAtuais, competencias.length === 1 ? competencias[0] : null);
  const encargosPorCodigo = new Map(encargos.map((e) => [e.codigo, e]));
  const tomadoresPorCodigo = new Map(tomadores.map((t) => [t.codigo, t]));
  return { encargosPorCodigo, colaboradoresPorMatricula, tomadoresPorCodigo, plrCeletista };
}

/** Centro de custo gravado num lançamento, ou null quando ele é de antes de isso ser guardado (aí vale o do cadastro). */
function ccustoDoMovimento(m: Pick<Movimento, "codCcusto" | "descricaoCcusto">): { codigo: string; nome: string } | null {
  if (!m.codCcusto) return null;
  return { codigo: m.codCcusto, nome: m.descricaoCcusto || m.codCcusto };
}

/** Lê o centro de custo do colaborador (dados.cod_ccusto/descricao_ccusto); cai no sentinela "Sem centro de custo" quando não cadastrado. */
function getCcusto(colaborador: Colaborador, doLancamento?: { codigo: string; nome: string } | null): { codigo: string; nome: string } {
  // Centro de custo gravado no lançamento (no upload da Folha/Prévia) vale mais que o do cadastro: subir outra competência não muda as já subidas.
  if (doLancamento) return doLancamento;
  const codigo = colaborador.dados.cod_ccusto;
  const nome = colaborador.dados.descricao_ccusto;
  if (codigo === null || codigo === undefined || String(codigo).trim() === "") return CCUSTO_SEM_CADASTRO;
  return { codigo: String(codigo), nome: nome ? String(nome) : String(codigo) };
}

function zeroLine(
  mov: Movimento,
  tomador: Tomador,
  ccusto: { codigo: string; nome: string },
  trilha: CalculatedLine["trilha"],
  dre: number,
  tipo: TipoEvento,
): CalculatedLine {
  return {
    matricula: mov.matricula,
    nome: mov.nome,
    codigo: mov.codigo,
    evento: mov.evento,
    competencia: mov.competencia,
    tipo,
    tomadorCodigo: tomador.codigo,
    tomadorNome: tomador.nome,
    fpas: tomador.fpas,
    tomadorGrossUp: tomador.grossUp,
    tomadorGrossUpOperacao: tomador.grossUpOperacao,
    ccustoCodigo: ccusto.codigo,
    ccustoNome: ccusto.nome,
    trilha,
    dre,
    inss: 0,
    fgts: 0,
    provFerias: 0,
    prov13: 0,
    encInss: 0,
    encFgts: 0,
    base: 0,
    taxaAdmValor: 0,
    fatura: 0,
    impostos: 0,
    nf: 0,
  };
}

export interface CalculateResult {
  line: CalculatedLine | null;
  warning: string | null;
}

/**
 * Calcula uma linha de movimento. A trilha de cobrança é decidida pelo Tipo
 * do CÓDIGO cadastrado em Encargos (não pela coluna G do arquivo em si) —
 * a coluna G costuma bater com Encargos, mas quando o sistema de origem
 * marca de forma inconsistente (ex.: "F.G.T.S DO MÊS" às vezes vem como "I"
 * em vez de "FGTS"), confiar nela duplicaria a cobrança: o FGTS daquele mês
 * já está embutido na BASE do provento correspondente (ver mais abaixo). Só
 * cai de volta na coluna G quando o código não está cadastrado em Encargos.
 *
 *  - "P" (provento): cadeia completa DRE -> INSS/FGTS/provisões -> encargo
 *    sobre a provisão, usando a alíquota de Encargos correspondente ao
 *    regime do Tomador (INSS 515 se FPAS 515, INSS 655 se FPAS 655).
 *  - "I" (benefício em espécie / reembolso, ex. vale-refeição fornecido):
 *    cobrado pelo valor de face + taxa administrativa + gross-up de NF, SEM
 *    INSS/FGTS/provisões — benefícios em espécie não geram encargo
 *    trabalhista, mas ainda são um custo real repassado ao cliente.
 *  - "D"/"R" (desconto): é dinheiro retido do HOLERITE do colaborador (INSS
 *    empregado, IRRF, adiantamento, empréstimo consignado, faltas etc.) —
 *    não reduz o custo que a agência cobra do cliente, que continua devendo
 *    o salário bruto + encargos independente do que foi descontado do
 *    empregado. Por isso não entra na soma do faturamento (excluído, igual
 *    FGTS/INSS). "R" é o indicador usado pelo sistema de origem para esse
 *    mesmo tipo de desconto (ex.: faltas).
 *  - "FGTS"/"INSS": linhas de restatement (ex. "F.G.T.S DO MÊS", "I.N.S.S.")
 *    que só reafirmam um valor já refletido nas rubricas de provento do
 *    mesmo colaborador; excluídas para não duplicar a cobrança.
 *
 * Pagamento real de férias OU de 1/3 (código marcado com "Abate saldo" =
 * Férias/1/3 em Encargos): o cliente já vem pagando isso mês a mês como
 * Prov. Férias embutida na BASE dos proventos normais — cobrar o valor
 * cheio de novo cobraria em dobro. `mov.abatimentoFerias` (congelado no
 * upload contra o saldo certo — férias ou 1/3, são saldos separados — ver
 * abatimentoFerias.ts) é subtraído do valor antes de qualquer outro cálculo.
 *
 * Desconto de saldo de férias/1/3 lançado manualmente na tela do colaborador
 * (códigos reservados CODIGO_DESCONTO_SALDO_*, ver descontoSaldoFerias.ts):
 * o valor digitado (negativo) passa pela mesma cadeia base -> taxa
 * administrativa -> fatura -> gross-up de NF de um provento normal — o
 * crédito reduz também a taxa adm e os impostos cobrados sobre ele, não só
 * o valor de face.
 *
 * Qualquer evento cujo NOME contenha "reembolso" (case/acento-insensitive) nunca entra no
 * faturamento, seja qual for o Tipo cadastrado (ex.: "REEMBOLSO VALE REFEICAO" hoje vem como
 * "P") — é dinheiro devolvido ao colaborador por algo que ele já pagou, não um custo a repassar
 * ao tomador. Mesma regra pro NOME conter "emp. cred. trab"/"emp cred trab" (empréstimo
 * consignado, ex.: "DESC. EMP. CRED. TRAB Nº ...") — dinheiro retido em favor do banco
 * consignante, também nunca repassado ao tomador.
 *
 * Exceção oposta: "DIAS FALTAS", "DIAS FALTAS DSR" e "HORAS FALTAS PARCIAL" (ver
 * EVENTOS_FALTA_DESCONTAM_FATURA) são cadastrados como Tipo D/R igual a qualquer desconto, mas
 * aqui o cliente realmente não deve pelo tempo não trabalhado — em vez de zerar, passam pela
 * mesma cadeia de um provento (INSS/FGTS/provisões conforme Encargos) com o valor negativo,
 * reduzindo Despesa/Fatura/NF de verdade e aparecendo em "Detalhamento por evento" em vez da
 * tabela de Descontos.
 */
export function calculateLine(mov: Movimento, ctx: EngineContext): CalculateResult {
  const colaborador = ctx.colaboradoresPorMatricula.get(mov.matricula);
  if (!colaborador) {
    return { line: null, warning: `Matrícula ${mov.matricula} (${mov.nome}) não encontrada em Colaboradores — lançamento "${mov.evento}" ignorado.` };
  }
  if (colaborador.codServico == null) {
    return { line: null, warning: `Colaborador ${mov.matricula} (${mov.nome}) sem Cód Serviço (Tomador) cadastrado — lançamento "${mov.evento}" ignorado.` };
  }
  const tomador = ctx.tomadoresPorCodigo.get(colaborador.codServico);
  if (!tomador) {
    return { line: null, warning: `Tomador cód. ${colaborador.codServico} (colaborador ${mov.matricula}) não encontrado em Tomadores — lançamento "${mov.evento}" ignorado.` };
  }
  if (tomador.pendente) {
    return {
      line: null,
      warning: `Tomador cód. ${colaborador.codServico} (${tomador.nome}) está com cadastro pendente — falta completar FPAS e Taxa Adm em Tomadores. Lançamento "${mov.evento}" do colaborador ${mov.matricula} ignorado até lá.`,
    };
  }
  const ccusto = getCcusto(colaborador, ccustoDoMovimento(mov));

  if (mov.codigo === CODIGO_DESCONTO_SALDO_FERIAS || mov.codigo === CODIGO_DESCONTO_SALDO_UM_TERCO) {
    const base = mov.valor;
    const taxaAdmValor = base * tomador.taxaAdm;
    const fatura = base + taxaAdmValor;
    const nf = calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);
    return {
      line: { ...zeroLine(mov, tomador, ccusto, "encargos", base, mov.tipo), base, taxaAdmValor, fatura, impostos: nf - fatura, nf },
      warning: null,
    };
  }

  const encargo = ctx.encargosPorCodigo.get(mov.codigo);
  const tipo: TipoEvento = encargo?.tipo ?? mov.tipo;

  const valorAbatido = mov.valor - (mov.abatimentoFerias ?? 0);
  const valorFace = tipo === "D" || tipo === "R" ? -valorAbatido : valorAbatido;

  // "Reembolso" nunca entra no faturamento, seja qual for o Tipo — regra vale pelo NOME do
  // evento, não pelo código/tipo cadastrado (ex.: "REEMBOLSO VALE REFEICAO", tipo P hoje).
  if (normalizaTexto(mov.evento).includes("REEMBOLSO")) {
    return { line: zeroLine(mov, tomador, ccusto, "excluido", valorFace, tipo), warning: null };
  }

  // Colaborador em rescisão (demissão na competência ou antes) nunca paga PLR/Participação nos Lucros,
  // nem quando o evento vem lançado na própria folha — vale pelo NOME do evento, como as demais exclusões.
  const nomeEvento = normalizaTexto(mov.evento);
  if ((/\bPLR\b/.test(nomeEvento) || nomeEvento.includes("LUCRO")) && emRescisaoNaCompetencia(colaborador.dataDemissao, mov.competencia)) {
    return { line: zeroLine(mov, tomador, ccusto, "excluido", valorFace, tipo), warning: null };
  }

  // "Desc. Emp. Créd. Trab" (empréstimo consignado) nunca entra no faturamento, seja qual for
  // o Tipo/código cadastrado — é dinheiro retido do colaborador em favor do banco consignante,
  // não um custo repassado ao cliente. Regra vale pelo NOME do evento (com ou sem pontuação,
  // ex.: "DESC. EMP. CRED. TRAB Nº ..." e "DESC EMP CRED TRAB FE Nº ...") pra cobrir qualquer
  // código novo (número de contrato varia) sem precisar cadastrar cada um em Encargos.
  const eventoNorm = normalizaTexto(mov.evento);
  if (eventoNorm.includes("EMP. CRED. TRAB") || eventoNorm.includes("EMP CRED TRAB")) {
    return { line: zeroLine(mov, tomador, ccusto, "excluido", valorFace, tipo), warning: null };
  }

  if ((tipo === "FGTS" || tipo === "INSS" || tipo === "D" || tipo === "R") && !ehFaltaQueDescontaFatura(mov)) {
    return { line: zeroLine(mov, tomador, ccusto, "excluido", valorFace, tipo), warning: null };
  }

  if (tipo === "I") {
    const { inss, fgts, provFerias, prov13, encInss, encFgts } = calcularEncargosSobreValor(valorFace, encargo, tomador.fpas);
    const base = valorFace + inss + fgts + provFerias + prov13 + encInss + encFgts;
    const taxaAdmValor = base * tomador.taxaAdm;
    const fatura = base + taxaAdmValor;
    const nf = calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);
    return {
      line: {
        ...zeroLine(mov, tomador, ccusto, "beneficio", valorFace, tipo),
        inss,
        fgts,
        provFerias,
        prov13,
        encInss,
        encFgts,
        base,
        taxaAdmValor,
        fatura,
        impostos: nf - fatura,
        nf,
      },
      warning: null,
    };
  }

  // tipo "P" -> trilha de encargos (também cai aqui a falta de EVENTOS_FALTA_DESCONTAM_FATURA, com valorFace negativo)
  const warning: string | null = encargo
    ? null
    : `Código de evento ${mov.codigo} ("${mov.evento}") não encontrado em Encargos — provento lançado sem encargos adicionais.`;
  const { inss, fgts, provFerias, prov13, encInss, encFgts } = calcularEncargosSobreValor(valorFace, encargo, tomador.fpas);

  const valorNaBase = CODIGOS_EVENTO_VALOR_SO_DEMONSTRATIVO.includes(mov.codigo) ? 0 : valorFace;
  const base = valorNaBase + inss + fgts + provFerias + prov13 + encInss + encFgts;
  const taxaAdmValor = base * tomador.taxaAdm;
  const fatura = base + taxaAdmValor;
  const nf = calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);

  return {
    line: {
      matricula: mov.matricula,
      nome: mov.nome,
      codigo: mov.codigo,
      evento: mov.evento,
      competencia: mov.competencia,
      tipo,
      tomadorCodigo: tomador.codigo,
      tomadorNome: tomador.nome,
      fpas: tomador.fpas,
      tomadorGrossUp: tomador.grossUp,
    tomadorGrossUpOperacao: tomador.grossUpOperacao,
      ccustoCodigo: ccusto.codigo,
      ccustoNome: ccusto.nome,
      trilha: "encargos",
      dre: valorFace,
      inss,
      fgts,
      provFerias,
      prov13,
      encInss,
      encFgts,
      base,
      taxaAdmValor,
      fatura,
      impostos: nf - fatura,
      nf,
    },
    warning,
  };
}

export interface RunResult {
  lines: CalculatedLine[];
  warnings: string[];
}

/**
 * `competenciasAlvo`: competências que devem ser calculadas mesmo sem nenhum lançamento de movimento — um saldo/provisão de férias
 * ou 13º lançado pra um mês ainda sem arquivo importado precisa aparecer na fatura desse mês (ver generateDescontoSaldoFeriasCharges).
 */
export async function runEngine(movimentos: Movimento[], competenciasAlvo: string[] = []): Promise<RunResult> {
  const ctx = await buildContext(movimentos);
  const lines: CalculatedLine[] = [];
  const warnings: string[] = [];

  for (const mov of movimentos) {
    const { line, warning } = calculateLine(mov, ctx);
    if (line) lines.push(line);
    if (warning) warnings.push(warning);
  }

  lines.push(...(await generateComplementaryCharges(movimentos, ctx, warnings)));
  lines.push(...generateProvisaoRescisaoCharges(movimentos, ctx));
  lines.push(...generatePlrCharges(movimentos, ctx));
  lines.push(...(await generateDescontoSaldoFeriasCharges(movimentos, ctx, competenciasAlvo)));
  lines.push(...(await generateDescontoRescisaoPreviaCharges(movimentos, ctx)));

  return { lines, warnings };
}

/**
 * Preenche, para cada competência presente em Movimentos, os benefícios de
 * Informativas com "Recorrência = Valor fixo mensal" que os colaboradores
 * ativos *presentes no arquivo daquela competência* deveriam ter mas que
 * não vieram como lançamento (ex.: Ponto Eletrônico, Crachá, ASO — itens
 * cujo código ainda não existe na folha). Cobrados pelo valor de face +
 * taxa administrativa + gross-up, sem INSS/FGTS/provisões. Itens sem valor
 * cadastrado geram um aviso agregado em vez de cobrar R$ 0 silenciosamente.
 *
 * Escopo é "quem está no arquivo do mês", não "todo colaborador ativo no
 * sistema": um upload cobrindo só parte do quadro (ex. um colaborador de
 * teste) não deve gerar cobrança para o resto da empresa.
 */
async function generateComplementaryCharges(movimentos: Movimento[], ctx: EngineContext, warnings: string[]): Promise<CalculatedLine[]> {
  const informativas = await listInformativas();
  const fixas = informativas.filter((i) => normalizaTexto(i.recorrencia ?? "") === normalizaTexto("Valor fixo mensal"));
  if (fixas.length === 0) return [];

  const competencias = [...new Set(movimentos.map((m) => m.competencia))];
  if (competencias.length === 0) return [];

  const semValorAtingiuAlguem = new Set<string>();
  const out: CalculatedLine[] = [];

  for (const competencia of competencias) {
    const jaLancadoPorColaborador = new Map<number, Set<string>>();
    const matriculasDoMes = new Set<number>();
    const ccustoDoMes = new Map<number, { codigo: string; nome: string }>();
    for (const m of movimentos) {
      if (m.competencia !== competencia) continue;
      matriculasDoMes.add(m.matricula);
      if (!ccustoDoMes.has(m.matricula)) {
        const c = ccustoDoMovimento(m);
        if (c) ccustoDoMes.set(m.matricula, c);
      }
      const set = jaLancadoPorColaborador.get(m.matricula) ?? new Set<string>();
      set.add(normalizaTexto(m.evento));
      jaLancadoPorColaborador.set(m.matricula, set);
    }

    const ativosDoMes = [...matriculasDoMes]
      .map((m) => ctx.colaboradoresPorMatricula.get(m))
      .filter((c): c is NonNullable<typeof c> => c != null && c.situacao === "Trabalhando");

    for (const colaborador of ativosDoMes) {
      if (colaborador.codServico == null) continue;
      const tomador = ctx.tomadoresPorCodigo.get(colaborador.codServico);
      if (!tomador || tomador.pendente) continue;
      const ccusto = getCcusto(colaborador, ccustoDoMes.get(colaborador.matricula));
      const jaLancado = jaLancadoPorColaborador.get(colaborador.matricula) ?? new Set<string>();

      for (const item of fixas) {
        if (jaLancado.has(normalizaTexto(item.evento))) continue; // já veio como lançamento real este mês

        if (item.valor <= 0) {
          semValorAtingiuAlguem.add(item.evento);
          continue;
        }

        const valorFace = item.valor;
        const encargo = item.codigo != null ? ctx.encargosPorCodigo.get(item.codigo) : undefined;
        const { inss, fgts, provFerias, prov13, encInss, encFgts } = calcularEncargosSobreValor(valorFace, encargo, tomador.fpas);
        const base = valorFace + inss + fgts + provFerias + prov13 + encInss + encFgts;
        const taxaAdmValor = base * tomador.taxaAdm;
        const fatura = base + taxaAdmValor;
        const nf = calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);
        out.push({
          matricula: colaborador.matricula,
          nome: colaborador.nome,
          codigo: item.codigo ?? -1,
          evento: item.evento,
          competencia,
          tipo: "I",
          tomadorCodigo: tomador.codigo,
          tomadorNome: tomador.nome,
          fpas: tomador.fpas,
          tomadorGrossUp: tomador.grossUp,
    tomadorGrossUpOperacao: tomador.grossUpOperacao,
          ccustoCodigo: ccusto.codigo,
          ccustoNome: ccusto.nome,
          trilha: "beneficio",
          dre: valorFace,
          inss,
          fgts,
          provFerias,
          prov13,
          encInss,
          encFgts,
          base,
          taxaAdmValor,
          fatura,
          impostos: nf - fatura,
          nf,
        });
      }
    }
  }

  for (const item of fixas) {
    if (item.valor <= 0 && semValorAtingiuAlguem.has(item.evento)) {
      warnings.push(`Benefício "${item.evento}" (Informativas) está com recorrência fixa mas sem valor cadastrado — não foi cobrado de nenhum colaborador.`);
    }
  }

  return out;
}

/** Códigos reservados (fora da faixa da folha real) pras 5 linhas de provisão de rescisão. */
export const CODIGO_AVISO_PREVIO = 900010;
const CODIGO_13_SOBRE_AVISO_PREVIO = 900011;
const CODIGO_FERIAS_SOBRE_AVISO_PREVIO = 900012;
const CODIGO_FGTS_SOBRE_13_E_FERIAS_AVISO_PREVIO = 900013;
const CODIGO_FGTS_MULTA = 900014;

/**
 * Para cada competência presente em Movimentos, gera a provisão mensal de rescisão (aviso
 * prévio indenizado e reflexos) de todo colaborador CELETISTA (dados.tipo_empregado ===
 * "Empregado" — os demais valores encontrados no cadastro real, "Estágiario" e
 * "Contribuinte", não seguem esse regime) do regime TERCEIRO (Tomador FPAS 515) ativo
 * *presente no arquivo daquela competência*. Colaborador do regime TEMPORÁRIO (Tomador FPAS
 * 655) não recebe essas linhas mesmo com tipo_empregado = "Empregado" — os dois regimes
 * coexistem no cadastro (~1.049 dos 1.202 "Empregado" reais são FPAS 655), e só o Terceiro
 * entra nessa provisão. Fórmulas fornecidas pelo usuário, encadeadas a partir do salário
 * cadastrado:
 *
 *   Aviso Prévio                              = Salário × 8,33%
 *   13º s/Aviso Prévio                        = Aviso Prévio / 12
 *   Férias s/Aviso Prévio + 1/3 s/Férias      = (13º s/Aviso Prévio / 3) + 13º s/Aviso Prévio
 *   FGTS s/13º e Férias s/Aviso Prévio         = (Aviso Prévio + 13º s/Aviso Prévio) × 8%
 *   FGTS - Multa                               = (Aviso Prévio + 13º s/Aviso Prévio + Férias s/Aviso Prévio) × 5,18%
 *
 * Cobradas pelo valor cheio + taxa administrativa + gross-up, sem INSS/FGTS/provisões do
 * motor (essas 5 linhas JÁ SÃO os reflexos/FGTS — aplicar a cadeia padrão em cima duplicaria).
 * Mesmo escopo "quem está no arquivo do mês" de generateComplementaryCharges, pelo mesmo
 * motivo: um upload parcial não deve provisionar rescisão pro resto do quadro.
 */
function generateProvisaoRescisaoCharges(movimentos: Movimento[], ctx: EngineContext): CalculatedLine[] {
  const competencias = [...new Set(movimentos.map((m) => m.competencia))];
  if (competencias.length === 0) return [];

  const out: CalculatedLine[] = [];

  for (const competencia of competencias) {
    const jaLancadoPorColaborador = new Map<number, Set<string>>();
    const matriculasDoMes = new Set<number>();
    const ccustoDoMes = new Map<number, { codigo: string; nome: string }>();
    for (const m of movimentos) {
      if (m.competencia !== competencia) continue;
      matriculasDoMes.add(m.matricula);
      if (!ccustoDoMes.has(m.matricula)) {
        const c = ccustoDoMovimento(m);
        if (c) ccustoDoMes.set(m.matricula, c);
      }
      const set = jaLancadoPorColaborador.get(m.matricula) ?? new Set<string>();
      set.add(normalizaTexto(m.evento));
      jaLancadoPorColaborador.set(m.matricula, set);
    }

    const celetistasDoMes = [...matriculasDoMes]
      .map((m) => ctx.colaboradoresPorMatricula.get(m))
      .filter((c): c is NonNullable<typeof c> => c != null && c.situacao === "Trabalhando" && String(c.dados.tipo_empregado ?? "") === "Empregado");

    for (const colaborador of celetistasDoMes) {
      if (colaborador.codServico == null) continue;
      const tomador = ctx.tomadoresPorCodigo.get(colaborador.codServico);
      if (!tomador || tomador.pendente) continue;
      if (tomador.fpas === 655) continue; // Temporário — só o regime Terceiro (FPAS 515) recebe essa provisão
      const ccusto = getCcusto(colaborador, ccustoDoMes.get(colaborador.matricula));
      const jaLancado = jaLancadoPorColaborador.get(colaborador.matricula) ?? new Set<string>();

      const avisoPrevio = colaborador.salario * 0.0833;
      const dec13SobreAviso = avisoPrevio / 12;
      const feriasSobreAviso = dec13SobreAviso / 3 + dec13SobreAviso;
      const fgtsSobre13EFerias = (avisoPrevio + dec13SobreAviso) * 0.08;
      const fgtsMulta = (avisoPrevio + dec13SobreAviso + feriasSobreAviso) * 0.0518;

      const itens: { codigo: number; evento: string; valor: number }[] = [
        { codigo: CODIGO_AVISO_PREVIO, evento: "AVISO PRÉVIO", valor: avisoPrevio },
        { codigo: CODIGO_13_SOBRE_AVISO_PREVIO, evento: "13º S/AVISO PRÉVIO", valor: dec13SobreAviso },
        { codigo: CODIGO_FERIAS_SOBRE_AVISO_PREVIO, evento: "FÉRIAS S/AVISO PRÉVIO + 1/3 S/FÉRIAS", valor: feriasSobreAviso },
        { codigo: CODIGO_FGTS_SOBRE_13_E_FERIAS_AVISO_PREVIO, evento: "FGTS S/13º E FÉRIAS S/AVISO PRÉVIO", valor: fgtsSobre13EFerias },
        { codigo: CODIGO_FGTS_MULTA, evento: "FGTS - MULTA", valor: fgtsMulta },
      ];

      for (const item of itens) {
        if (jaLancado.has(normalizaTexto(item.evento))) continue; // já veio como lançamento real este mês (ex.: rescisão de fato)
        if (item.valor <= 0) continue;

        const base = item.valor;
        const taxaAdmValor = base * tomador.taxaAdm;
        const fatura = base + taxaAdmValor;
        const nf = calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);
        out.push({
          matricula: colaborador.matricula,
          nome: colaborador.nome,
          codigo: item.codigo,
          evento: item.evento,
          competencia,
          tipo: "P",
          tomadorCodigo: tomador.codigo,
          tomadorNome: tomador.nome,
          fpas: tomador.fpas,
          tomadorGrossUp: tomador.grossUp,
    tomadorGrossUpOperacao: tomador.grossUpOperacao,
          ccustoCodigo: ccusto.codigo,
          ccustoNome: ccusto.nome,
          trilha: "encargos",
          dre: base,
          inss: 0,
          fgts: 0,
          provFerias: 0,
          prov13: 0,
          encInss: 0,
          encFgts: 0,
          base,
          taxaAdmValor,
          fatura,
          impostos: nf - fatura,
          nf,
        });
      }
    }
  }

  return out;
}

/**
 * True se a data de demissão (AAAA-MM-DD ou DD/MM/AAAA, como vem da planilha Empregados em Excel) cai na competência
 * ("MM/AAAA", com ou sem "(Folha)"/"(Prévia)") ou antes dela — o colaborador está em rescisão e não gera cobranças automáticas como a PLR.
 */
function emRescisaoNaCompetencia(dataDemissao: string | null | undefined, competencia: string): boolean {
  const mesCompetencia = mesReserva(competencia);
  if (!dataDemissao || mesCompetencia === null) return false;
  const iso = /^(\d{4})-(\d{2})/.exec(dataDemissao);
  const br = /^\d{2}\/(\d{2})\/(\d{4})/.exec(dataDemissao);
  const mesDemissao = iso ? Number(iso[1]) * 12 + Number(iso[2]) - 1 : br ? Number(br[2]) * 12 + Number(br[1]) - 1 : null;
  return mesDemissao !== null && mesDemissao <= mesCompetencia;
}

/** Código reservado (fora da faixa da folha real) pra linha de PLR. */
const CODIGO_PLR_CELETISTA = 900020;

/**
 * Para cada competência presente em Movimentos, gera uma linha de PLR (ctx.plrCeletista,
 * editável na tela de Faturamento — ver repo/configuracoes.ts) pra todo colaborador CELETISTA
 * (mesmo critério de generateProvisaoRescisaoCharges: dados.tipo_empregado === "Empregado")
 * do regime TERCEIRO (Tomador FPAS 515) ativo presente no arquivo daquela competência.
 * Colaborador do regime TEMPORÁRIO (Tomador FPAS 655) não recebe PLR mesmo sendo "Empregado"
 * — mesma exceção de generateProvisaoRescisaoCharges. Cobrada pelo valor cheio + taxa
 * administrativa + gross-up, sem INSS/FGTS/provisões. Mesmo escopo "quem está no arquivo do
 * mês" das outras gerações complementares.
 */
function generatePlrCharges(movimentos: Movimento[], ctx: EngineContext): CalculatedLine[] {
  if (ctx.plrCeletista <= 0) return [];

  const competencias = [...new Set(movimentos.map((m) => m.competencia))];
  if (competencias.length === 0) return [];

  const out: CalculatedLine[] = [];

  for (const competencia of competencias) {
    const jaLancadoPorColaborador = new Map<number, Set<string>>();
    const matriculasDoMes = new Set<number>();
    const ccustoDoMes = new Map<number, { codigo: string; nome: string }>();
    for (const m of movimentos) {
      if (m.competencia !== competencia) continue;
      matriculasDoMes.add(m.matricula);
      if (!ccustoDoMes.has(m.matricula)) {
        const c = ccustoDoMovimento(m);
        if (c) ccustoDoMes.set(m.matricula, c);
      }
      const set = jaLancadoPorColaborador.get(m.matricula) ?? new Set<string>();
      set.add(normalizaTexto(m.evento));
      jaLancadoPorColaborador.set(m.matricula, set);
    }

    const celetistasDoMes = [...matriculasDoMes]
      .map((m) => ctx.colaboradoresPorMatricula.get(m))
      .filter((c): c is NonNullable<typeof c> => c != null && c.situacao === "Trabalhando" && String(c.dados.tipo_empregado ?? "") === "Empregado");

    for (const colaborador of celetistasDoMes) {
      if (colaborador.codServico == null) continue;
      const tomador = ctx.tomadoresPorCodigo.get(colaborador.codServico);
      if (!tomador || tomador.pendente) continue;
      if (tomador.fpas === 655) continue; // Temporário — só o regime Terceiro (FPAS 515) recebe PLR
      if (emRescisaoNaCompetencia(colaborador.dataDemissao, competencia)) continue; // rescisão no mês (ou antes): não cobra PLR
      const jaLancado = jaLancadoPorColaborador.get(colaborador.matricula) ?? new Set<string>();
      if (jaLancado.has(normalizaTexto("PLR"))) continue; // já veio como lançamento real este mês

      const ccusto = getCcusto(colaborador, ccustoDoMes.get(colaborador.matricula));
      const base = ctx.plrCeletista;
      const taxaAdmValor = base * tomador.taxaAdm;
      const fatura = base + taxaAdmValor;
      const nf = calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);
      out.push({
        matricula: colaborador.matricula,
        nome: colaborador.nome,
        codigo: CODIGO_PLR_CELETISTA,
        evento: "PLR",
        competencia,
        tipo: "P",
        tomadorCodigo: tomador.codigo,
        tomadorNome: tomador.nome,
        fpas: tomador.fpas,
        tomadorGrossUp: tomador.grossUp,
    tomadorGrossUpOperacao: tomador.grossUpOperacao,
        ccustoCodigo: ccusto.codigo,
        ccustoNome: ccusto.nome,
        trilha: "encargos",
        dre: base,
        inss: 0,
        fgts: 0,
        provFerias: 0,
        prov13: 0,
        encInss: 0,
        encFgts: 0,
        base,
        taxaAdmValor,
        fatura,
        impostos: nf - fatura,
        nf,
      });
    }
  }

  return out;
}

/**
 * Para cada competência presente em Movimentos, gera a linha de PROVISÃO lançada de férias, 13º
 * e aviso prévio (valor positivo, cobrada do tomador) digitada manualmente na tela do colaborador
 * (ver descontoSaldoFerias.ts) e as linhas de crédito (desconto, valor negativo) da reserva da Folha, lendo de
 * descontos_saldo em vez de esperar uma linha física em Movimentos — por isso o desconto
 * continua sendo cobrado mesmo depois de reenviar o arquivo daquela competência (que substitui
 * as linhas de Movimentos, mas não mexe em descontos_saldo). Mesma cadeia de cálculo do desconto
 * de saldo cadastrado direto em Movimentos (ver o bloco de CODIGO_DESCONTO_SALDO_* em
 * calculateLine, mantido por compatibilidade com lançamentos antigos): valor cheio (negativo) ->
 * taxa administrativa -> fatura -> gross-up de NF, sem INSS/FGTS/provisões.
 *
 * Busca os colaboradores dos descontos separadamente de ctx.colaboradoresPorMatricula — que só
 * cobre quem tem lançamento nesse upload — porque o desconto vale pra matrícula independente
 * dela aparecer de novo no arquivo reenviado.
 */
async function generateDescontoSaldoFeriasCharges(movimentos: Movimento[], ctx: EngineContext, competenciasAlvo: string[] = []): Promise<CalculatedLine[]> {
  const competencias = [...new Set([...movimentos.map((m) => m.competencia), ...competenciasAlvo])];
  if (competencias.length === 0) return [];

  // Aviso prévio em "Não" no Faturamento (aplicado = false) fica guardado, mas não é cobrado.
  const descontos = (await listDescontosSaldoPorCompetencias(competencias)).filter((d) => d.valor !== 0 && d.aplicado);
  if (descontos.length === 0) return [];

  const colaboradoresPorMatricula = await getColaboradoresPorMatriculas(descontos.map((d) => d.matricula));

  const out: CalculatedLine[] = [];
  for (const d of descontos) {
    const colaborador = colaboradoresPorMatricula.get(d.matricula);
    if (!colaborador || colaborador.codServico == null) continue;
    const tomador = ctx.tomadoresPorCodigo.get(colaborador.codServico);
    if (!tomador || tomador.pendente) continue;
    const ccusto = getCcusto(colaborador);

    // Lançamento da ficha do colaborador (não gerenciado) = PROVISÃO lançada, valor positivo, cobrada; crédito da reserva (gerenciado) = desconto.
    const { codigo, evento } = eventoDoDescontoSaldo(d.tipo, !d.gerenciado);

    const base = d.valor;
    const taxaAdmValor = d.automatico ? 0 : base * tomador.taxaAdm;
    const fatura = base + taxaAdmValor;
    const nf = d.automatico ? fatura : calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);
    out.push({
      matricula: colaborador.matricula,
      nome: colaborador.nome,
      codigo,
      evento,
      competencia: d.competencia,
      tipo: "P",
      tomadorCodigo: tomador.codigo,
      tomadorNome: tomador.nome,
      fpas: tomador.fpas,
      tomadorGrossUp: tomador.grossUp,
      tomadorGrossUpOperacao: tomador.grossUpOperacao,
      ccustoCodigo: ccusto.codigo,
      ccustoNome: ccusto.nome,
      trilha: "encargos",
      dre: base,
      inss: 0,
      fgts: 0,
      provFerias: 0,
      prov13: 0,
      encInss: 0,
      encFgts: 0,
      base,
      taxaAdmValor,
      fatura,
      impostos: nf - fatura,
      nf,
    });
  }

  return out;
}

/**
 * "Descontar a rescisão na Prévia" = Sim (campo descontarRescisao da competência, por matrícula): gera, nas competências de Prévia, uma linha de desconto
 * (valor negativo) igual ao Subtotal desconto da Rescisão do colaborador (Desc. Férias + Desc. 13º, ver somaDescontosRescisaoPorMatriculas). Passa pela mesma
 * cadeia do desconto de saldo — valor cheio -> taxa administrativa -> fatura -> gross-up de NF, sem INSS/FGTS/provisões —, então reduz Despesa, Fatura,
 * NF, o Total fatura do centro de custo e o PDF. O centro de custo é o do lançamento do colaborador na própria competência.
 */
async function generateDescontoRescisaoPreviaCharges(movimentos: Movimento[], ctx: EngineContext): Promise<CalculatedLine[]> {
  const out: CalculatedLine[] = [];
  const competencias = [...new Set(movimentos.map((m) => m.competencia))].filter(ehPrevia);
  for (const competencia of competencias) {
    const campos = await listCampos(competencia, false);
    const matriculas = Object.entries(campos.descontarRescisao)
      .filter(([, v]) => v === "sim")
      .map(([m]) => Number(m))
      .filter((m) => Number.isInteger(m));
    if (matriculas.length === 0) continue;
    const valores = await somaDescontosRescisaoPorMatriculas(matriculas);
    for (const matricula of matriculas) {
      const valor = valores.get(matricula) ?? 0;
      const doColaborador = movimentos.find((m) => m.competencia === competencia && m.matricula === matricula);
      if (valor <= 0 || !doColaborador) continue; // só em quem tem lançamento na Prévia
      const colaborador = ctx.colaboradoresPorMatricula.get(matricula);
      if (!colaborador || colaborador.codServico == null) continue;
      const tomador = ctx.tomadoresPorCodigo.get(colaborador.codServico);
      if (!tomador || tomador.pendente) continue;
      const ccusto = getCcusto(colaborador, ccustoDoMovimento(doColaborador));
      const base = -valor;
      const taxaAdmValor = base * tomador.taxaAdm;
      const fatura = base + taxaAdmValor;
      const nf = calcularNf(fatura, tomador.grossUp, tomador.grossUpOperacao);
      out.push({
        ...zeroLine({ ...doColaborador, codigo: CODIGO_DESCONTO_RESCISAO_PREVIA, evento: EVENTO_DESCONTO_RESCISAO_PREVIA }, tomador, ccusto, "encargos", base, "P"),
        base,
        taxaAdmValor,
        fatura,
        impostos: nf - fatura,
        nf,
      });
    }
  }
  return out;
}
