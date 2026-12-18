"use client";

import { Fragment, useMemo, useState } from "react";
import { CODIGO_DESCONTO_RESCISAO_PREVIA, rescisaoDoColaborador } from "@/lib/calc/rescisao";
import { trechoCnpjDoCcusto } from "@/lib/calc/lojasChama";
import { useRouter } from "next/navigation";
import { PERCENTUAL_ISS_PADRAO, type CcustoResumo, type ColaboradorResumo, type RubricaSomada } from "@/lib/calc/aggregate";
import { normalizaTexto } from "@/lib/text";
import type { Encargo } from "@/lib/types";
import { DescontoProvisaoColaborador } from "./DescontoProvisaoColaborador";
import { GrossUpConfigForm } from "./GrossUpConfigForm";
import {
  adiantamentoAtivo,
  calcularCobranca,
  deducoesDoCentroDeCusto,
  formatarPercentualBr,
  lerPercentual,
  lerValorReais,
  percentualEfetivo,
  serializarAdiantamentos,
  serializarPercentuais,
  somarCobranca,
  type DeducaoColaborador,
} from "@/lib/percentualCobranca";
import { calcularRetencoesSobreCobrado } from "@/lib/calc/retencoesCobranca";
import { casarPreviasComCcustos, complementarDaPrevia, justificativaFolhaFinal, PREVIA_VAZIA, valorCobrarDoCcusto, type PreviaDoCcusto, type PreviaParaComparar } from "@/lib/calc/cobrancaPrevia";
import { adiantamentoDoMesSeguinte, ehFolhaFinal, ehPrevia, percentualPadraoDaCompetencia } from "@/lib/calc/tipoCompetencia";
import type { CamposCompartilhados } from "@/lib/camposCompartilhados";
import { descarregarCamposPendentes, useCamposCompartilhados } from "./useCamposCompartilhados";
import { RegimeColaborador, type TomadorOpcao } from "./RegimeColaborador";
import { TomadorCentroCusto } from "./TomadorCentroCusto";
import { UnificarCentrosDeCusto } from "./UnificarCentrosDeCusto";
import { formatarDataBr } from "@/lib/dataBr";

const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
function fmt(n: number): string {
  return currency.format(n);
}

/** Formatos do relatório exportado (?formato= em /api/faturamento/export): as mesmas informações em PDF, Word ou Excel. */
type FormatoExport = "pdf" | "docx" | "xlsx";

/** Admissão e rescisão de um colaborador (datas AAAA-MM-DD) — vêm da planilha mensal Empregados em Excel. */
export interface VinculoColaborador {
  matricula: number;
  admissao: string | null;
  dataDemissao: string | null;
  /** Situação do cadastro (ex.: Demitido, Desligado) — define quem tem o "Descontar a rescisão na Prévia". */
  situacao?: string | null;
  motivoDemissao: string | null;
  /** Valor da rescisão do cadastro (campo "Rescisão", gravado pela Folha) — base do "Descontar a rescisão na Prévia". */
  valorRescisao?: number | null;
}

export function FaturamentoViewer({
  resumos,
  warnings,
  filtrosQuery,
  regimeLabel = null,
  encargos,
  colaboradoresCc,
  colaboradoresTomador,
  colaboradoresVinculo,
  camposIniciais,
  tomadoresOpcoes,
  previaTotalFaturaPorCcusto,
  saldoFolhaFinal,
  adiantamentoFolha,
  eventosExcluidos,
}: {
  resumos: CcustoResumo[];
  warnings: string[];
  /**
   * Filtros de colaborador (Cód Emp/Cargo/Dpto/Regime) ativos na tela, já como querystring —
   * repassados ao export de PDF pra não divergir do que está sendo mostrado. Precisa ser
   * string (não URLSearchParams): esse componente é Client e o valor cruza a fronteira
   * Server->Client como prop — um objeto URLSearchParams não sobrevive a essa serialização
   * (chega vazio no cliente), então os filtros somem silenciosamente do link do PDF.
   */
  filtrosQuery?: string;
  /** "Terceiro (CLT)" ou "Temporário" quando o filtro de Regime está ativo — mostrado junto do Tomador pra não confundir com a fatura sem esse filtro. */
  regimeLabel?: string | null;
  /** Cadastro completo de Encargos — usado pelos checkboxes de INSS/FGTS/Provisões por evento (ver EncargoComponentesToggle). */
  encargos: Encargo[];
  /** CC (não obrigatório) de cada colaborador mostrado — ver ColaboradoresTable/CcInput. Array (não Map) pelo mesmo motivo de filtrosQuery acima. */
  colaboradoresCc: { matricula: number; cc: string | null }[];
  /** Tomador (Cód Serviço) atual de cada colaborador mostrado e a lista de Tomadores pra escolher — ver RegimeColaborador. */
  colaboradoresTomador: { matricula: number; codServico: number | null }[];
  /** Admissão e rescisão de cada colaborador mostrado (planilha mensal Empregados em Excel) — colunas do detalhamento por colaborador. */
  colaboradoresVinculo: VinculoColaborador[];
  /** Valores compartilhados (% a deduzir, adiantamento, base das retenções) da competência, como estavam no banco ao abrir a página. */
  camposIniciais: { competencia: string; valores: CamposCompartilhados; somenteLocal: boolean };
  tomadoresOpcoes: TomadorOpcao[];
  /** Total fatura (NF) e Valor a cobrar (soma por colaborador) já cobrados na Prévia do mesmo mês, por Centro de Custo — vazio quando a competência atual não é uma Folha ou não tem Prévia correspondente. Ver page.tsx. */
  previaTotalFaturaPorCcusto: PreviaDoCcusto[];
  /** Grupo Chama, no Adiantamento Folha: saldo da Folha Final do mês anterior por centro de custo, cobrado junto com este Adiantamento. null nos demais tipos. */
  saldoFolhaFinal: { folhaFinal: string; porCcusto: { ccustoCodigo: string; saldo: number }[] } | null;
  /** Prévia da Folha: Valor a cobrar do Adiantamento Folha do mês por matrícula — descontado do Total fatura de cada colaborador. */
  adiantamentoFolha: Record<string, number>;
  /** Eventos excluídos manualmente da fatura, por colaborador (ver eventosExcluidos.ts) — usado só pro painel de restaurar, o cálculo já vem sem eles. */
  eventosExcluidos: { matricula: number; evento: string }[];
}) {
  const router = useRouter();
  const [ccustoCodigo, setCcustoCodigo] = useState<string | null>(resumos[0]?.ccustoCodigo ?? null);
  const [busyExclusao, setBusyExclusao] = useState(false);
  const [erroExclusao, setErroExclusao] = useState<string | null>(null);
  const resumo = useMemo(() => resumos.find((r) => r.ccustoCodigo === ccustoCodigo) ?? resumos[0] ?? null, [resumos, ccustoCodigo]);
  // Deduções digitadas por colaborador (campos na tabela de colaboradores): % a deduzir da Nota Fiscal e
  // adiantamento em reais — os dois saem do total dele. O card de totais soma e os links de PDF levam só
  // os do centro de custo mostrado. 0% / R$ 0 (ou vazio) é "sem dedução": o valor fica normal e o
  // colaborador nem entra nestes mapas.
  // Esses valores são COMPARTILHADOS entre todos os usuários (gravados no banco — ver useCamposCompartilhados): o que um digita
  // aparece pra todos, e o PDF/Word/Excel de qualquer pessoa sai com eles.
  const compartilhados = useCamposCompartilhados(camposIniciais.competencia, camposIniciais.valores, camposIniciais.somenteLocal);
  const percentuaisTexto = compartilhados.valores.percentual;
  const setPercentualColaborador = (matricula: number, novo: string) => compartilhados.alterar("percentual", String(matricula), novo);
  const limparPercentuais = (matriculas: number[]) => compartilhados.limpar("percentual", matriculas.map(String));
  const adiantamentosTexto = compartilhados.valores.adiantamento;
  const descontarRescisaoTexto = compartilhados.valores.descontarRescisao;
  // O desconto vira uma linha de verdade da fatura (ver generateDescontoRescisaoPreviaCharges): grava a escolha e recalcula a tela.
  const setDescontarRescisao = async (matricula: number, sim: boolean) => {
    compartilhados.alterar("descontarRescisao", String(matricula), sim ? "sim" : "");
    if (await descarregarCamposPendentes()) router.refresh();
  };
  const setAdiantamentoColaborador = (matricula: number, novo: string) => compartilhados.alterar("adiantamento", String(matricula), novo);
  const limparAdiantamentos = (matriculas: number[]) => compartilhados.limpar("adiantamento", matriculas.map(String));
  // Base das retenções digitada à mão, por centro de custo (chave = código do centro de custo). > 0 vale; vazio/0/inválido = base calculada.
  const basesTexto = compartilhados.valores.base;
  const setBaseRetencoes = (ccustoCodigoChave: string, novo: string) => compartilhados.alterar("base", ccustoCodigoChave, novo);
  const baseInformadaTexto = resumo ? (basesTexto[resumo.ccustoCodigo] ?? "") : "";
  const baseInformada = adiantamentoAtivo(baseInformadaTexto);
  // Percentual do ISS (%) digitado à mão, por centro de custo (chave = código do centro de custo): o ISS passa a ser esse percentual da
  // base das retenções (no lugar dos 2% padrão) e entra no total das retenções e no valor líquido. Diferente da base, 0 vale (ISS
  // zerado); só vazio/inválido volta ao padrão.
  const issTexto = compartilhados.valores.iss;
  const setIssPercentual = (ccustoCodigoChave: string, novo: string) => compartilhados.alterar("iss", ccustoCodigoChave, novo);
  const issPercentualTexto = resumo ? (issTexto[resumo.ccustoCodigo] ?? "") : "";
  const issPercentual = lerPercentual(issPercentualTexto);
  // % a deduzir do Total fatura (só na Prévia), por centro de custo (chave = código do centro de custo): vale como o "% a deduzir" de todo
  // colaborador dele que não tem percentual próprio — o Valor a cobrar (soma por colaborador) da Prévia já sai com ele, e é esse valor que a
  // Folha desconta no complementar (ver TotalsCard).
  const previa = ehPrevia(camposIniciais.competencia);
  const percentualFaturaTexto = previa && resumo ? (compartilhados.valores.percentualFatura[resumo.ccustoCodigo] ?? "") : "";
  // Adiantamento Folha / Prévia da Folha (Grupo Chama): campo vazio = 50% padrão; digitar outro valor (ou 0) troca.
  const percentualFaturaPadrao = previa ? percentualPadraoDaCompetencia(camposIniciais.competencia) : null;
  const percentualFatura = percentualFaturaTexto.trim() === "" ? percentualFaturaPadrao : lerPercentual(percentualFaturaTexto);
  const setPercentualFatura = (ccustoCodigoChave: string, novo: string) => compartilhados.alterar("percentualFatura", ccustoCodigoChave, novo);
  /** Quem tem alguma dedução (percentual > 0 — próprio ou o do centro de custo — e/ou adiantamento > 0) — base do card de totais. */
  const adiantamentoFolhaMap = useMemo(() => new Map(Object.entries(adiantamentoFolha).map(([m, v]) => [Number(m), v] as const)), [adiantamentoFolha]);
  const deducoesDoCcusto = useMemo(
    () =>
      deducoesDoCentroDeCusto(
        (resumo?.colaboradores ?? []).map((c) => c.matricula),
        percentuaisTexto,
        adiantamentosTexto,
        percentualFatura,
        adiantamentoFolhaMap,
      ),
    [resumo, percentuaisTexto, adiantamentosTexto, percentualFatura, adiantamentoFolhaMap],
  );
  /** Parâmetros do link de PDF com as deduções (só as dos colaboradores pedidos; todos quando `somente` é omitido). */
  function paramsDeducoes(somente?: number | Set<number>): string {
    const partes: string[] = [];
    const percentuais = new Map<number, number>();
    const adiantamentos = new Map<number, number>();
    for (const [matricula, d] of deducoesDoCcusto) {
      if (somente !== undefined && (typeof somente === "number" ? matricula !== somente : !somente.has(matricula))) continue;
      if (d.percentual !== null) percentuais.set(matricula, d.percentual);
      if (d.adiantamento > 0) adiantamentos.set(matricula, d.adiantamento);
    }
    if (percentuais.size > 0) partes.push(`percentuais=${encodeURIComponent(serializarPercentuais(percentuais))}`);
    if (adiantamentos.size > 0) partes.push(`adiantamentos=${encodeURIComponent(serializarAdiantamentos(adiantamentos))}`);
    return partes.join("&");
  }

  /** Link do relatório individual de um colaborador (PDF, Word ou Excel): mesmos filtros da tela, mas só a matrícula dele (e as deduções dele, se houver). */
  function hrefExportColaborador(matricula: number, formato: FormatoExport): string {
    const params = new URLSearchParams(filtrosQuery ?? "");
    if (resumo) {
      params.set("competencia", resumo.competencia);
      params.set("ccusto", resumo.ccustoCodigo);
    }
    params.set("colaborador", String(matricula));
    params.set("formato", formato);
    const deducoes = paramsDeducoes(matricula);
    return `/api/faturamento/export?${params.toString()}${deducoes ? `&${deducoes}` : ""}`;
  }

  /** Link de UM PDF só com os colaboradores selecionados (uma página individual por colaborador), com as deduções digitadas deles. */
  function hrefExportSelecionados(matriculas: number[]): string {
    const params = new URLSearchParams(filtrosQuery ?? "");
    params.delete("colaborador");
    if (resumo) {
      params.set("competencia", resumo.competencia);
      params.set("ccusto", resumo.ccustoCodigo);
    }
    params.set("colaboradores", matriculas.join(","));
    params.set("formato", "pdf");
    const deducoes = paramsDeducoes(new Set(matriculas));
    return `/api/faturamento/export?${params.toString()}${deducoes ? `&${deducoes}` : ""}`;
  }

  /** Link do relatório do centro de custo inteiro (PDF, Word ou Excel), com os filtros da tela e as deduções digitadas. */
  function hrefExport(formato: FormatoExport): string {
    if (!resumo) return "#";
    return `/api/faturamento/export?competencia=${encodeURIComponent(resumo.competencia)}&ccusto=${encodeURIComponent(resumo.ccustoCodigo)}${
      filtrosQuery ? `&${filtrosQuery}` : ""
    }&formato=${formato}${deducoesDoCcusto.size > 0 ? `&${paramsDeducoes()}` : ""}${
      baseInformada !== null ? `&baseRetencoes=${encodeURIComponent(String(baseInformada))}` : ""
    }${issPercentual !== null ? `&iss=${encodeURIComponent(String(issPercentual))}` : ""}`;
  }
  const encargosPorCodigo = useMemo(() => new Map(encargos.map((e) => [e.codigo, e])), [encargos]);
  const ccPorMatricula = useMemo(() => new Map(colaboradoresCc.map((c) => [c.matricula, c.cc])), [colaboradoresCc]);
  const vinculoPorMatricula = useMemo(() => new Map(colaboradoresVinculo.map((v) => [v.matricula, v])), [colaboradoresVinculo]);
  const codServicoPorMatricula = useMemo(() => new Map(colaboradoresTomador.map((c) => [c.matricula, c.codServico])), [colaboradoresTomador]);
  // A Prévia do centro de custo mostrado: a do mesmo código ou, quando o centro de custo da Folha tem outro nome (foi unificado ou salvo antes),
  // a Prévia INTEIRA do centro de custo que tem mais colaboradores em comum com ele — ver casarPreviasComCcustos.
  const previaDoCcusto = useMemo(() => {
    if (!resumo) return null;
    const casadas = casarPreviasComCcustos(
      resumos.map((r) => ({ ccustoCodigo: r.ccustoCodigo, matriculas: r.colaboradores.map((c) => c.matricula) })),
      previaTotalFaturaPorCcusto,
    );
    return casadas.get(resumo.ccustoCodigo) ?? null;
  }, [resumo, resumos, previaTotalFaturaPorCcusto]);
  const eventosExcluidosPorMatricula = useMemo(() => {
    const map = new Map<number, { matricula: number; evento: string }[]>();
    for (const e of eventosExcluidos) {
      const arr = map.get(e.matricula) ?? [];
      arr.push(e);
      map.set(e.matricula, arr);
    }
    return map;
  }, [eventosExcluidos]);

  async function excluirEvento(matricula: number, nomeColaborador: string, evento: string) {
    if (!resumo) return;
    if (!window.confirm(`Excluir "${evento}" da fatura de ${nomeColaborador}?\n\nNão afeta os demais colaboradores — dá pra restaurar depois.`)) {
      return;
    }
    setErroExclusao(null);
    setBusyExclusao(true);
    try {
      const res = await fetch("/api/faturamento/eventos-excluidos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matricula, competencia: resumo.competencia, evento }),
      });
      if (res.ok) {
        router.refresh();
      } else {
        const data = await res.json().catch(() => ({}));
        setErroExclusao(data.error ?? "Falha ao excluir o evento.");
      }
    } catch {
      setErroExclusao("Falha de rede ao excluir o evento.");
    } finally {
      setBusyExclusao(false);
    }
  }

  async function restaurarEvento(matricula: number, evento: string) {
    if (!resumo) return;
    setErroExclusao(null);
    setBusyExclusao(true);
    try {
      const params = new URLSearchParams({ matricula: String(matricula), competencia: resumo.competencia, evento });
      const res = await fetch(`/api/faturamento/eventos-excluidos?${params.toString()}`, { method: "DELETE" });
      if (res.ok) {
        router.refresh();
      } else {
        const data = await res.json().catch(() => ({}));
        setErroExclusao(data.error ?? "Falha ao restaurar o evento.");
      }
    } catch {
      setErroExclusao("Falha de rede ao restaurar o evento.");
    } finally {
      setBusyExclusao(false);
    }
  }

  if (resumos.length === 0) {
    return <p className="text-sm text-neutral-500">Nenhum centro de custo com lançamentos nessa competência.</p>;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-neutral-200 bg-white p-4">
        <label className="flex flex-col gap-1 text-xs font-medium text-neutral-500">
          Centro de custo
          <select
            value={ccustoCodigo ?? ""}
            onChange={(e) => setCcustoCodigo(e.target.value)}
            className="min-w-72 rounded-md border border-neutral-300 px-3 py-1.5 text-sm text-neutral-900"
          >
            {resumos.map((r) => (
              <option key={r.ccustoCodigo} value={r.ccustoCodigo}>
                {r.ccustoNome} ({r.qtdColaboradores} colab.)
              </option>
            ))}
          </select>
        </label>

        {resumo && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <a
              href={hrefExport("pdf")}
              className="flex items-center gap-2 rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800"
            >
              Exportar PDF
            </a>
            <a
              href={hrefExport("docx")}
              title="Mesmas informações do PDF, em Word (.docx)"
              className="flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Exportar Word
            </a>
            <a
              href={hrefExport("xlsx")}
              title="Mesmas informações do PDF, em Excel (.xlsx) — uma aba por seção"
              className="flex items-center gap-2 rounded-md bg-green-800 px-4 py-2 text-sm font-medium text-white hover:bg-green-900"
            >
              Exportar Excel
            </a>
            {compartilhados.estado === "salvando" && <span className="text-xs text-neutral-500">Salvando para todos…</span>}
            {compartilhados.estado === "erro" && <span className="text-xs font-medium text-red-700">Não consegui salvar — tentando de novo…</span>}
          </div>
        )}
        {resumo && previaDoCcusto !== null && !ehFolhaFinal(resumo.competencia) && (
          <a
            href={`/api/faturamento/export-comparativo?competencia=${encodeURIComponent(resumo.competencia)}&ccusto=${encodeURIComponent(resumo.ccustoCodigo)}${new URLSearchParams(filtrosQuery).get("aoVivo") === "1" ? "&aoVivo=1" : ""}`}
            className="flex items-center gap-2 rounded-md bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
          >
            Exportar comparativo Prévia × Folha
          </a>
        )}
      </div>

      <UnificarCentrosDeCusto
        centros={resumos.map((r) => ({ codigo: r.ccustoCodigo, nome: r.ccustoNome, qtdColaboradores: r.qtdColaboradores }))}
        onUnificado={setCcustoCodigo}
      />

      {warnings.length > 0 && <WarningsPanel warnings={warnings} />}

      {camposIniciais.somenteLocal && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-sm text-sky-900">
          Os valores de <strong>% a deduzir, adiantamento e base das retenções</strong> abaixo são os que foram gravados junto com esta versão
          (quando ela não tem, são os atuais). O que você digitar aqui só muda esta tela — não é gravado e não altera os valores que valem para todos.
        </div>
      )}

      {compartilhados.migrados > 0 && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-sm text-sky-900">
          {compartilhados.migrados} valor(es) de % a deduzir, adiantamento ou base das retenções que estavam salvos só neste navegador foram enviados e
          <strong> agora valem para todos os usuários</strong>. Confira nas colunas do detalhamento por colaborador.
        </div>
      )}

      {resumo && (
        <>
          <TotalsCard
            resumo={resumo}
            regimeLabel={regimeLabel}
            previaParaComparar={previaDoCcusto}
            saldoAnterior={saldoFolhaFinal ? { competencia: saldoFolhaFinal.folhaFinal, valor: saldoFolhaFinal.porCcusto.find((p) => p.ccustoCodigo === resumo.ccustoCodigo)?.saldo ?? 0 } : null}
            ehPrevia={previa}
            percentualFatura={percentualFatura}
            percentualFaturaPadrao={percentualFaturaPadrao}
            percentualFaturaTexto={percentualFaturaTexto}
            onPercentualFaturaChange={(novo) => setPercentualFatura(resumo.ccustoCodigo, novo)}
            deducoes={deducoesDoCcusto}
            onLimparDeducoes={() => {
              const matriculas = resumo.colaboradores.map((c) => c.matricula);
              limparPercentuais(matriculas.filter((m) => String(m) in percentuaisTexto));
              limparAdiantamentos(matriculas.filter((m) => String(m) in adiantamentosTexto));
              if (percentualFaturaTexto !== "") setPercentualFatura(resumo.ccustoCodigo, "");
            }}
            baseInformada={baseInformada}
            baseInformadaTexto={baseInformadaTexto}
            onBaseInformadaChange={(novo) => setBaseRetencoes(resumo.ccustoCodigo, novo)}
            issPercentual={issPercentual}
            issPercentualTexto={issPercentualTexto}
            onIssPercentualChange={(novo) => setIssPercentual(resumo.ccustoCodigo, novo)}
          />
          <TomadorCentroCusto
            ccustoNome={resumo.ccustoNome}
            matriculas={resumo.colaboradores.map((c) => c.matricula)}
            codServicoAtuais={resumo.colaboradores.map((c) => codServicoPorMatricula.get(c.matricula) ?? null)}
            tomadores={tomadoresOpcoes}
          />
          <RubricasTable rubricas={resumo.rubricas} encargosPorCodigo={encargosPorCodigo} />
          <DescontosTable rubricas={resumo.rubricas} />
          {erroExclusao && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">{erroExclusao}</div>
          )}
          <ColaboradoresTable
            colaboradores={resumo.colaboradores}
            encargosPorCodigo={encargosPorCodigo}
            ccPorMatricula={ccPorMatricula}
            percentuaisTexto={percentuaisTexto}
            percentualPadrao={percentualFatura}
            onPercentualChange={setPercentualColaborador}
            adiantamentosTexto={adiantamentosTexto}
            onAdiantamentoChange={setAdiantamentoColaborador}
            adiantamentoFolha={adiantamentoFolha}
            previa={previa}
            descontarRescisaoTexto={descontarRescisaoTexto}
            onDescontarRescisaoChange={setDescontarRescisao}
            hrefExportColaborador={hrefExportColaborador}
            hrefExportSelecionados={hrefExportSelecionados}
            competencia={resumo.competencia}
            codServicoPorMatricula={codServicoPorMatricula}
            vinculoPorMatricula={vinculoPorMatricula}
            tomadoresOpcoes={tomadoresOpcoes}
            eventosExcluidosPorMatricula={eventosExcluidosPorMatricula}
            onExcluir={excluirEvento}
            onRestaurar={restaurarEvento}
            busyExclusao={busyExclusao}
          />
        </>
      )}
    </div>
  );
}

function WarningsPanel({ warnings }: { warnings: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between px-4 py-2 text-sm font-medium text-amber-800">
        <span>{warnings.length} aviso(s) durante o cálculo</span>
        <span>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <ul className="max-h-64 overflow-y-auto border-t border-amber-200 px-4 py-2 text-xs text-amber-800">
          {warnings.map((w, i) => (
            <li key={i} className="py-0.5">
              {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TotalsCard({
  resumo,
  regimeLabel,
  previaParaComparar,
  saldoAnterior,
  ehPrevia: competenciaEPrevia,
  percentualFatura,
  percentualFaturaPadrao,
  percentualFaturaTexto,
  onPercentualFaturaChange,
  deducoes,
  onLimparDeducoes,
  baseInformada,
  baseInformadaTexto,
  onBaseInformadaChange,
  issPercentual,
  issPercentualTexto,
  onIssPercentualChange,
}: {
  resumo: CcustoResumo;
  regimeLabel: string | null;
  /** Total fatura (NF) e Valor a cobrar (soma por colaborador) já cobrados na Prévia do mesmo mês — null quando não há Prévia correspondente pra comparar (ver FaturamentoViewer). */
  previaParaComparar: PreviaParaComparar | null;
  /** Adiantamento Folha (Grupo Chama): saldo da Folha Final do mês anterior deste centro de custo, que entra no total a cobrar. null nos demais tipos. */
  saldoAnterior: { competencia: string; valor: number } | null;
  /** A competência mostrada é uma Prévia: mostra o campo "% a deduzir do Total fatura". */
  ehPrevia: boolean;
  /** % a deduzir do Total fatura (Prévia) digitado neste centro de custo — null = vazio/inválido. */
  percentualFatura: number | null;
  /** Padrão (50%) do Adiantamento Folha / Prévia da Folha quando o campo está vazio — null nos demais tipos. */
  percentualFaturaPadrao: number | null;
  percentualFaturaTexto: string;
  onPercentualFaturaChange: (novo: string) => void;
  /** Dedução (percentual > 0 e/ou adiantamento > 0) de cada colaborador desse centro de custo (matrícula -> dedução) — vazio quando nenhum foi digitado. */
  deducoes: Map<number, DeducaoColaborador>;
  /** Apaga os percentuais e adiantamentos desse centro de custo (volta tudo ao valor normal). */
  onLimparDeducoes: () => void;
  /** Base das retenções (R$) digitada à mão neste centro de custo (> 0) — null = usa a calculada. */
  baseInformada: number | null;
  baseInformadaTexto: string;
  onBaseInformadaChange: (novo: string) => void;
  /** Percentual do ISS (%) digitado à mão neste centro de custo (0 vale) — null = usa o padrão (2%). O ISS resultante entra no total das retenções e no valor líquido. */
  issPercentual: number | null;
  issPercentualTexto: string;
  onIssPercentualChange: (novo: string) => void;
}) {
  // Com deduções por colaborador (percentual + adiantamento), os tributos incidem sobre o VALOR A COBRAR — o que de fato
  // será faturado — e não sobre o Total fatura inteiro; com uma base informada à mão, incidem sobre ela. O líquido é
  // essa base menos as retenções. Um percentual de ISS informado à mão troca os 2% padrão nesse total.
  const sobre = calcularRetencoesSobreCobrado(resumo, deducoes, baseInformada, issPercentual);
  // ISS padrão (2%) que o sistema calcularia sem o percentual digitado — mostrado como referência ao lado do campo.
  const issPadrao = (issPercentual === null ? sobre : calcularRetencoesSobreCobrado(resumo, deducoes, baseInformada))?.retencoes.iss ?? resumo.retencoes.iss;
  const rows: [string, number, boolean?][] = [
    ["Total de despesas", resumo.totalDespesas],
    ["Taxa administrativa", resumo.taxaAdministrativa],
    ["Fatura (despesas + taxa)", resumo.totalFaturaSemEncargos],
    ["Encargos (PIS/COFINS/ISS/CSLL/IRRF)", resumo.encargosFatura.total],
    ["Total fatura (com encargos)", resumo.totalFatura, true],
    ...(sobre
      ? ([
          ...(deducoes.size > 0
            ? ([
                ["Deduções por colaborador (% e adiantamento)", -sobre.deduzido],
                ["Valor a cobrar", sobre.cobrar, true],
              ] as [string, number, boolean?][])
            : []),
          [
            sobre.baseInformada ? "Base das retenções (informada)" : deducoes.size > 0 ? "Base das retenções (= valor a cobrar)" : "Base das retenções (= Total fatura)",
            sobre.baseRetencoes,
          ],
          ["Base do INSS (base − VT/VR/VA/Bonif.)", sobre.baseInss],
          ...(sobre.issInformado
            ? ([[`ISS (${formatarPercentualBr(sobre.issPercentual)} da base, já somado nas retenções)`, -sobre.retencoes.iss]] as [string, number, boolean?][])
            : []),
          [
            sobre.baseInformada ? "Retenções na fonte (sobre a base informada)" : deducoes.size > 0 ? "Retenções na fonte (sobre o valor a cobrar)" : "Retenções na fonte",
            -sobre.retencoes.total,
          ],
          ["Valor líquido a receber", sobre.valorLiquido, true],
        ] as [string, number, boolean?][])
      : ([
          ["Base do INSS (base − VT/VR/VA/Bonif.)", resumo.baseRetencaoInss],
          ["Retenções na fonte", -resumo.retencoes.total],
          ["Valor líquido a receber", resumo.valorLiquido, true],
        ] as [string, number, boolean?][])),
  ];
  // Valor a cobrar (soma por colaborador) desta competência: sem deduções é o próprio Total fatura. Na Folha, é dele que sai o que já
  // foi cobrado na Prévia — o "Valor a cobrar (soma por colaborador)" dela, e não o Total fatura dela.
  const valorCobrar = valorCobrarDoCcusto(resumo, deducoes);
  const comparacao = previaParaComparar ? complementarDaPrevia(valorCobrar, previaParaComparar) : null;
  // Grupo Chama: a Folha Final desconta o Adiantamento Folha + a Prévia da Folha, e o saldo é cobrado no Adiantamento Folha do mês seguinte.
  const folhaFinal = ehFolhaFinal(resumo.competencia);
  const adiantamentoSeguinte = adiantamentoDoMesSeguinte(resumo.competencia);
  const justificativa = justificativaFolhaFinal(resumo.competencia, resumo.totalFatura, valorCobrar, previaParaComparar ?? PREVIA_VAZIA);
  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
            {resumo.ccustoNome} — {resumo.competencia}
          </h2>
          <p className="text-xs text-neutral-400">
            Tomador: {resumo.tomadorNome}{trechoCnpjDoCcusto(resumo.ccustoNome)}
            {regimeLabel && ` · Regime: ${regimeLabel}`}
          </p>
        </div>
        <GrossUpConfigForm
          key={`${resumo.competencia}|${resumo.ccustoCodigo}|${resumo.tomadorGrossUp}|${resumo.tomadorGrossUpOperacao}`}
          competencia={resumo.competencia}
          ccustoCodigo={resumo.ccustoCodigo}
          ccustoNome={resumo.ccustoNome}
          grossUpInicial={resumo.tomadorGrossUp}
          grossUpOperacaoInicial={resumo.tomadorGrossUpOperacao}
        />
      </div>
      <dl className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 sm:grid-cols-2">
        {rows.map(([label, value, strong]) => (
          <div key={label} className="flex items-baseline justify-between border-b border-dashed border-neutral-200 py-1">
            <dt className={strong ? "font-medium text-neutral-900" : "text-neutral-600"}>{label}</dt>
            <dd className={`font-mono tabular-nums ${strong ? "font-semibold text-neutral-900" : "text-neutral-700"}`}>{fmt(value)}</dd>
          </div>
        ))}
      </dl>
      {competenciaEPrevia && (
        <PercentualFaturaInput
          texto={percentualFaturaTexto}
          invalido={percentualFaturaTexto.trim() !== "" && percentualFatura === null}
          padrao={percentualFaturaPadrao}
          totalFatura={resumo.totalFatura}
          valorCobrar={valorCobrar}
          onChange={onPercentualFaturaChange}
        />
      )}
      <BaseRetencoesInput
        texto={baseInformadaTexto}
        invalido={baseInformadaTexto.trim() !== "" && baseInformada === null}
        onChange={onBaseInformadaChange}
        issTexto={issPercentualTexto}
        issInvalido={issPercentualTexto.trim() !== "" && issPercentual === null}
        issPadrao={issPadrao}
        onIssChange={onIssPercentualChange}
      />
      <CobrancaResumo resumo={resumo} deducoes={deducoes} onLimpar={onLimparDeducoes} />
      {comparacao != null && previaParaComparar != null && (
        <div className="mt-4 rounded-md border border-sky-200 bg-sky-50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-sky-700">{folhaFinal ? "Comparação com o Adiantamento Folha e a Prévia da Folha" : "Comparação com a Prévia"}</p>
          <dl className="mt-2 grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2">
            <div className="flex items-baseline justify-between py-0.5">
              <dt className="text-sky-800">{folhaFinal ? "Total fatura no Adiantamento Folha + Prévia da Folha" : "Total fatura na Prévia"}</dt>
              <dd className="font-mono tabular-nums text-sky-900">{fmt(previaParaComparar.totalFatura)}</dd>
            </div>
            <div className="flex items-baseline justify-between py-0.5">
              <dt className="text-sky-800">{folhaFinal ? "Valor a cobrar já cobrado no Adiantamento Folha + Prévia da Folha" : "Valor a cobrar (soma por colaborador) na Prévia"}</dt>
              <dd className="font-mono tabular-nums text-sky-900">{fmt(comparacao.previaCobrar)}</dd>
            </div>
            <div className="flex items-baseline justify-between py-0.5">
              <dt className="text-sky-800">{deducoes.size > 0 ? "Valor a cobrar (soma por colaborador) na Folha" : "Total fatura na Folha (sem deduções por colaborador)"}</dt>
              <dd className="font-mono tabular-nums text-sky-900">{fmt(valorCobrar)}</dd>
            </div>
            <div className="flex items-baseline justify-between py-0.5">
              <dt className="font-medium text-sky-900">
                {comparacao.complementar >= 0 ? "Complementar a cobrar" : "Complementar a creditar"} ({folhaFinal ? "Folha Final − Adiantamento Folha − Prévia da Folha" : "Folha − Valor a cobrar da Prévia"})
              </dt>
              <dd className={`font-mono font-semibold tabular-nums ${comparacao.complementar >= 0 ? "text-sky-900" : "text-amber-700"}`}>
                {fmt(comparacao.complementar)}
              </dd>
            </div>
          </dl>
          {folhaFinal && adiantamentoSeguinte && (
            <p className="mt-2 text-xs text-sky-800">
              Esse saldo é cobrado no <strong>{adiantamentoSeguinte}</strong>, junto com o Adiantamento do mês seguinte.
            </p>
          )}
        </div>
      )}
      {justificativa && (
        <div className="mt-4 rounded-md border border-sky-300 bg-sky-50 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-sky-700">Justificativa do saldo da Folha Final</p>
              {justificativa.aviso && <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">{justificativa.aviso}</p>}
              <dl className="mt-2 flex flex-col gap-y-1">
                {justificativa.linhas.map((l, i) =>
                  l.titulo ? (
                    <div key={i} className="mt-2 border-b border-sky-200 pb-0.5 text-xs font-semibold uppercase tracking-wide text-sky-700 first:mt-0">
                      {l.rotulo}
                    </div>
                  ) : (
                    <div key={i} className={`flex items-baseline justify-between gap-4 py-0.5 ${l.destaque ? "border-t border-sky-200 pt-1.5" : ""}`}>
                      <dt className={l.destaque ? "font-medium text-sky-900" : "text-sky-800"}>{l.rotulo}</dt>
                      <dd className={`font-mono tabular-nums ${l.destaque ? `font-semibold ${(l.valor ?? 0) >= 0 ? "text-sky-900" : "text-amber-700"}` : "text-sky-900"}`}>{fmt(l.valor ?? 0)}</dd>
                    </div>
                  ),
                )}
              </dl>
            </div>
      )}
      {saldoAnterior && (
        <div className="mt-4 rounded-md border border-sky-200 bg-sky-50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-sky-700">Saldo da Folha Final do mês anterior</p>
          <dl className="mt-2 grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2">
            <div className="flex items-baseline justify-between py-0.5">
              <dt className="text-sky-800">Saldo de {saldoAnterior.competencia} (Folha Final − Adiantamento Folha − Prévia da Folha)</dt>
              <dd className="font-mono tabular-nums text-sky-900">{fmt(saldoAnterior.valor)}</dd>
            </div>
            <div className="flex items-baseline justify-between py-0.5">
              <dt className="font-medium text-sky-900">Total a cobrar neste Adiantamento (valor a cobrar + saldo)</dt>
              <dd className="font-mono font-semibold tabular-nums text-sky-900">{fmt(valorCobrar + saldoAnterior.valor)}</dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}

function RubricasTable({
  rubricas,
  encargosPorCodigo,
  excluir,
}: {
  rubricas: RubricaSomada[];
  encargosPorCodigo: Map<number, Encargo>;
  /** Presente só na tabela do detalhamento por colaborador (não na do resumo do Centro de Custo inteiro) — dá um botão de excluir por linha, que tira o evento da fatura só desse colaborador (ver excluirEvento em FaturamentoViewer). */
  excluir?: { nomeColaborador: string; onExcluir: (evento: string) => void | Promise<void>; busy: boolean };
}) {
  const rubricasComImpacto = rubricas.filter((r) => r.trilha !== "excluido");
  const ocultas = rubricas.length - rubricasComImpacto.length;

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white">
        <table className="w-full min-w-[1360px] text-sm">
          <thead className="bg-neutral-50 text-xs uppercase tracking-wide text-neutral-500">
            <tr>
              <Th>Evento</Th>
              <Th right>Valor</Th>
              <Th right>INSS</Th>
              <Th right>FGTS</Th>
              <Th right>Prov. Férias</Th>
              <Th right>Prov. 13º</Th>
              <Th right>Enc. INSS/Prov.</Th>
              <Th right>Enc. FGTS/Prov.</Th>
              <Th right>Total Provisões</Th>
              <Th right>Despesa (BASE)</Th>
              <Th right>Taxa Adm</Th>
              <Th right>Fatura</Th>
              <Th right>Tributação</Th>
              <Th right>Nota Fiscal</Th>
              {excluir && <Th right>{""}</Th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rubricasComImpacto.map((r) => (
              <tr key={r.evento} className="hover:bg-neutral-50">
                <Td>
                  {r.evento}
                  {r.codigo !== CODIGO_DESCONTO_RESCISAO_PREVIA && <EncargoComponentesToggle codigo={r.codigo} evento={r.evento} tipo={r.tipo} encargo={encargosPorCodigo.get(r.codigo)} />}
                </Td>
                <Td right mono>
                  {fmt(r.valorBruto)}
                </Td>
                <Td right mono>
                  {fmt(r.inss)}
                </Td>
                <Td right mono>
                  {fmt(r.fgts)}
                </Td>
                <Td right mono>
                  {fmt(r.provFerias)}
                </Td>
                <Td right mono>
                  {fmt(r.prov13)}
                </Td>
                <Td right mono>
                  {fmt(r.encInss)}
                </Td>
                <Td right mono>
                  {fmt(r.encFgts)}
                </Td>
                <Td right mono>
                  <span className="font-medium text-neutral-700">{fmt(r.totalProvisoes)}</span>
                </Td>
                <Td right mono>
                  <span className="font-semibold text-neutral-900">{fmt(r.despesa)}</span>
                </Td>
                <Td right mono>
                  {fmt(r.taxaAdm)}
                </Td>
                <Td right mono>
                  {fmt(r.fatura)}
                </Td>
                <Td right mono>
                  {fmt(r.impostos)}
                </Td>
                <Td right mono>
                  <span className="font-semibold text-neutral-900">{fmt(r.nf)}</span>
                </Td>
                {excluir && (
                  <Td right>
                    {r.codigo === CODIGO_DESCONTO_RESCISAO_PREVIA ? (
                      <span className="text-neutral-300">—</span>
                    ) : (
                    <button
                      type="button"
                      disabled={excluir.busy}
                      onClick={() => excluir.onExcluir(r.evento)}
                      title={`Excluir "${r.evento}" só da fatura de ${excluir.nomeColaborador}`}
                      className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Excluir
                    </button>
                    )}
                  </Td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ocultas > 0 && (
        <p className="px-1 text-xs text-neutral-400">
          {ocultas} evento(s) do tipo Desconto/FGTS/INSS não entram na soma do faturamento — veja a tabela de descontos abaixo.
        </p>
      )}
    </div>
  );
}

/** Lista os eventos excluídos manualmente da fatura desse colaborador, com opção de restaurar (ver excluirEvento/restaurarEvento em FaturamentoViewer). */
function EventosExcluidosPanel({
  eventos,
  onRestaurar,
  busy,
}: {
  eventos: { matricula: number; evento: string }[];
  onRestaurar: (evento: string) => void | Promise<void>;
  busy: boolean;
}) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
      <p className="font-medium">{eventos.length} evento(s) excluído(s) manualmente da fatura desse colaborador — não entram no total dele:</p>
      <ul className="mt-1.5 flex flex-wrap gap-2">
        {eventos.map((e) => (
          <li key={e.evento} className="flex items-center gap-2 rounded-md border border-amber-300 bg-white px-2.5 py-1">
            <span>{e.evento}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRestaurar(e.evento)}
              className="text-xs font-medium text-amber-800 underline hover:no-underline disabled:opacity-50"
            >
              Restaurar
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Checkboxes rápidos pra ligar/desligar INSS, FGTS e Provisões (Férias+13º) de um evento sem
 * precisar saber os percentuais de cor — chama /api/encargos/[codigo]/componentes, que aplica
 * as alíquotas padrão (iguais a DIAS NORMAIS) quando ligado, ou zera quando desligado.
 */
function EncargoComponentesToggle({
  codigo,
  evento,
  tipo,
  encargo,
}: {
  codigo: number;
  evento: string;
  tipo: RubricaSomada["tipo"];
  encargo: Encargo | undefined;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [estado, setEstado] = useState(() => ({
    inss: (encargo?.inss515 ?? 0) > 0 || (encargo?.inss655 ?? 0) > 0,
    fgts: (encargo?.fgts ?? 0) > 0,
    provisoes: (encargo?.provFerias ?? 0) > 0 || (encargo?.prov13 ?? 0) > 0,
  }));

  async function toggle(campo: "inss" | "fgts" | "provisoes") {
    const estadoAnterior = estado;
    const novoEstado = { ...estado, [campo]: !estado[campo] };
    setEstado(novoEstado);
    setBusy(true);
    try {
      const res = await fetch(`/api/encargos/${codigo}/componentes`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ evento, tipo, ...novoEstado }),
      });
      if (!res.ok) {
        setEstado(estadoAnterior);
        return;
      }
      router.refresh();
    } catch {
      setEstado(estadoAnterior);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-1 flex gap-2 text-[10px] font-normal text-neutral-400" onClick={(e) => e.stopPropagation()}>
      <label className="flex cursor-pointer items-center gap-0.5" title="Aplica INSS 515/655 (28,8%/25,5%) quando ligado.">
        <input type="checkbox" checked={estado.inss} disabled={busy} onChange={() => toggle("inss")} className="h-3 w-3" />
        INSS
      </label>
      <label className="flex cursor-pointer items-center gap-0.5" title="Aplica FGTS (8%) quando ligado.">
        <input type="checkbox" checked={estado.fgts} disabled={busy} onChange={() => toggle("fgts")} className="h-3 w-3" />
        FGTS
      </label>
      <label className="flex cursor-pointer items-center gap-0.5" title="Aplica Prov. Férias (11,11%) + Prov. 13º (8,33%) quando ligado.">
        <input type="checkbox" checked={estado.provisoes} disabled={busy} onChange={() => toggle("provisoes")} className="h-3 w-3" />
        Prov.
      </label>
    </div>
  );
}

function tipoLabel(tipo: RubricaSomada["tipo"], evento: string): string {
  if (normalizaTexto(evento).includes("REEMBOLSO")) return "Reembolso";
  if (tipo === "D" || tipo === "R") return "Desconto";
  if (tipo === "FGTS" || tipo === "INSS") return "Informativo";
  return tipo;
}

/** Rubricas Tipo D/R (desconto real do holerite) e FGTS/INSS (restatement informativo) — não somam faturamento, mas o colaborador precisa ver o que foi retido/reafirmado. */
function DescontosTable({ rubricas }: { rubricas: RubricaSomada[] }) {
  const descontos = rubricas.filter((r) => r.trilha === "excluido");
  if (descontos.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <h3 className="px-1 text-sm font-semibold text-neutral-700">Descontos e linhas informativas</h3>
      <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="bg-neutral-50 text-xs uppercase tracking-wide text-neutral-500">
            <tr>
              <Th>Evento</Th>
              <Th>Tipo</Th>
              <Th right>Lançamentos</Th>
              <Th right>Valor</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {descontos.map((r) => (
              <tr key={r.evento} className="hover:bg-neutral-50">
                <Td>{r.evento}</Td>
                <Td>
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs font-medium ${
                      r.tipo === "D" || r.tipo === "R" ? "bg-red-50 text-red-700" : "bg-neutral-100 text-neutral-600"
                    }`}
                  >
                    {tipoLabel(r.tipo, r.evento)}
                  </span>
                </Td>
                <Td right mono>
                  {r.qtdLancamentos}
                </Td>
                <Td right mono>
                  <span className={r.valorBruto < 0 ? "text-red-700" : "text-neutral-700"}>{fmt(r.valorBruto)}</span>
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-1 text-xs text-neutral-400">
        Descontos (Tipo D/R) são retidos do holerite do colaborador e não reduzem a fatura cobrada do tomador. Linhas informativas (FGTS/INSS) só
        reafirmam um valor já embutido no provento correspondente.
      </p>
    </div>
  );
}

/** Cada linha abre o detalhamento por evento (rubricas) daquele colaborador — mesmas colunas da tabela de rubricas do centro de custo inteiro, só que restrita a ele. */
function ColaboradoresTable({
  colaboradores,
  encargosPorCodigo,
  ccPorMatricula,
  percentuaisTexto,
  percentualPadrao,
  onPercentualChange,
  adiantamentosTexto,
  onAdiantamentoChange,
  adiantamentoFolha,
  previa,
  descontarRescisaoTexto,
  onDescontarRescisaoChange,
  hrefExportColaborador,
  hrefExportSelecionados,
  competencia,
  codServicoPorMatricula,
  vinculoPorMatricula,
  tomadoresOpcoes,
  eventosExcluidosPorMatricula,
  onExcluir,
  onRestaurar,
  busyExclusao,
}: {
  colaboradores: ColaboradorResumo[];
  encargosPorCodigo: Map<number, Encargo>;
  /** CC (não obrigatório) de cada colaborador — ver CcInput. */
  ccPorMatricula: Map<number, string | null>;
  /** Percentual a deduzir digitado de cada colaborador (matrícula -> texto) e o setter — ver PercentualInput. */
  percentuaisTexto: Record<string, string>;
  /** "% a deduzir do Total fatura" do centro de custo (Prévia) — vale pra quem não tem percentual próprio; null = não há. */
  percentualPadrao: number | null;
  onPercentualChange: (matricula: number, novo: string) => void;
  /** Adiantamento em reais digitado de cada colaborador (matrícula -> texto) e o setter — ver AdiantamentoInput. */
  adiantamentosTexto: Record<string, string>;
  onAdiantamentoChange: (matricula: number, novo: string) => void;
  /** Prévia da Folha: Valor a cobrar do Adiantamento Folha de cada colaborador (matrícula -> valor), descontado da Nota Fiscal dele. */
  adiantamentoFolha: Record<string, number>;
  /** Competência de Prévia: habilita o "Sim/Não" que desconta a rescisão do colaborador direto no valor a cobrar. */
  previa: boolean;
  descontarRescisaoTexto: Record<string, string>;
  onDescontarRescisaoChange: (matricula: number, sim: boolean) => void;
  /** Link do relatório individual de um colaborador (botões PDF / Word / Excel da linha dele). */
  hrefExportColaborador: (matricula: number, formato: FormatoExport) => string;
  /** Link do PDF único com os colaboradores selecionados na tabela. */
  hrefExportSelecionados: (matriculas: number[]) => string;
  /** Competência mostrada — pra qual os botões de Prov. Férias / Prov. 13º lançam o desconto. */
  competencia: string;
  /** Tomador atual de cada colaborador + Tomadores disponíveis — alimentam o seletor de regime (ver RegimeColaborador). */
  codServicoPorMatricula: Map<number, number | null>;
  /** Admissão e rescisão de cada colaborador — colunas "Admissão" e "Rescisão" (motivo no tooltip). */
  vinculoPorMatricula: Map<number, VinculoColaborador>;
  tomadoresOpcoes: TomadorOpcao[];
  /** Eventos excluídos manualmente, por matrícula (ver eventosExcluidos.ts) — pro painel de restaurar dentro do detalhamento de cada colaborador. */
  eventosExcluidosPorMatricula: Map<number, { matricula: number; evento: string }[]>;
  onExcluir: (matricula: number, nomeColaborador: string, evento: string) => void | Promise<void>;
  onRestaurar: (matricula: number, evento: string) => void | Promise<void>;
  busyExclusao: boolean;
}) {
  const [expandida, setExpandida] = useState<number | null>(null);
  // Colaboradores marcados pra sair num PDF único (só os que estão na tabela agora — mudar de filtro/competência descarta os que sumiram).
  const [selecionadas, setSelecionadas] = useState<Set<number>>(new Set());
  const matriculasNaTabela = colaboradores.map((c) => c.matricula);
  const selecionadasVisiveis = matriculasNaTabela.filter((m) => selecionadas.has(m));
  const todasSelecionadas = matriculasNaTabela.length > 0 && selecionadasVisiveis.length === matriculasNaTabela.length;
  const alternar = (matricula: number) =>
    setSelecionadas((atual) => {
      const novo = new Set(atual);
      if (novo.has(matricula)) novo.delete(matricula);
      else novo.add(matricula);
      return novo;
    });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <h3 className="text-sm font-semibold text-neutral-700">Detalhamento por colaborador — clique numa linha pra ver o detalhamento por evento dele</h3>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-neutral-700">
            <input type="checkbox" checked={todasSelecionadas} onChange={() => setSelecionadas(todasSelecionadas ? new Set() : new Set(matriculasNaTabela))} />
            Selecionar todos
          </label>
          {selecionadasVisiveis.length > 0 ? (
            <a
              href={hrefExportSelecionados(selecionadasVisiveis)}
              title="Um único PDF, com uma página por colaborador selecionado"
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
            >
              Exportar PDF dos selecionados ({selecionadasVisiveis.length})
            </a>
          ) : (
            <span className="rounded-md bg-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-500">Exportar PDF dos selecionados (0)</span>
          )}
        </div>
      </div>
      <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white">
        <table className="w-full min-w-[1620px] text-sm">
          <thead className="bg-neutral-50 text-xs uppercase tracking-wide text-neutral-500">
            <tr>
              <Th>{""}</Th>
              <Th>Matrícula</Th>
              <Th>Nome</Th>
              <Th>CC</Th>
              <Th>Admissão</Th>
              <Th>Rescisão</Th>
              <Th right>Despesa</Th>
              <Th right>Taxa Adm</Th>
              <Th right>Fatura</Th>
              <Th right>Tributação</Th>
              <Th right>Nota Fiscal</Th>
              <Th right>% a deduzir</Th>
              <Th right>Adiantamento</Th>
              <Th right>Valor a cobrar</Th>
              <Th right>Deduzido</Th>
              <Th right>PDF</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {colaboradores.map((c) => {
              const aberta = expandida === c.matricula;
              const percentualTexto = percentuaisTexto[String(c.matricula)] ?? "";
              const percentual = percentualEfetivo(percentualTexto, percentualPadrao);
              const adiantamentoTexto = adiantamentosTexto[String(c.matricula)] ?? "";
              const adiantamento = adiantamentoAtivo(adiantamentoTexto);
              const doAdiantamentoFolha = adiantamentoFolha[String(c.matricula)] ?? 0;
              const cobranca = calcularCobranca(c.nf, percentual, (adiantamento ?? 0) + doAdiantamentoFolha);
              const temDeducao = percentual !== null || adiantamento !== null || doAdiantamentoFolha > 0;
              // Adiantamento maior que o que sobra do total dele deixaria o valor a cobrar negativo — avisa no campo.
              const adiantamentoAlto = adiantamento !== null && cobranca.cobrar < 0;
              return (
                <Fragment key={c.matricula}>
                  <tr
                    onClick={() => setExpandida(aberta ? null : c.matricula)}
                    className="cursor-pointer hover:bg-neutral-50"
                    aria-expanded={aberta}
                  >
                    <Td onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={selecionadas.has(c.matricula)} onChange={() => alternar(c.matricula)} aria-label={`Selecionar ${c.nome}`} />
                    </Td>
                    <Td mono>{c.matricula}</Td>
                    <Td>
                      <span className="mr-1 inline-block w-3 text-neutral-400">{aberta ? "▾" : "▸"}</span>
                      {c.nome}
                    </Td>
                    <Td onClick={(e) => e.stopPropagation()}>
                      <CcInput matricula={c.matricula} ccInicial={ccPorMatricula.get(c.matricula) ?? null} />
                    </Td>
                    <Td mono>{formatarDataBr(vinculoPorMatricula.get(c.matricula)?.admissao) ?? <span className="text-neutral-300">—</span>}</Td>
                    <Td mono>
                      {formatarDataBr(vinculoPorMatricula.get(c.matricula)?.dataDemissao) ? (
                        <span title={vinculoPorMatricula.get(c.matricula)?.motivoDemissao ?? undefined} className="text-red-700">
                          {formatarDataBr(vinculoPorMatricula.get(c.matricula)?.dataDemissao)}
                        </span>
                      ) : (
                        <span className="text-neutral-300">—</span>
                      )}
                    </Td>
                    <Td right mono>
                      {fmt(c.despesa)}
                    </Td>
                    <Td right mono>
                      {fmt(c.taxaAdm)}
                    </Td>
                    <Td right mono>
                      {fmt(c.fatura)}
                    </Td>
                    <Td right mono>
                      {fmt(c.impostos)}
                    </Td>
                    <Td right mono>
                      <span className="font-semibold text-neutral-900">{fmt(c.nf)}</span>
                    </Td>
                    <Td right onClick={(e) => e.stopPropagation()}>
                      <PercentualInput
                        texto={percentualTexto}
                        invalido={percentualTexto.trim() !== "" && lerPercentual(percentualTexto) === null}
                        placeholder={percentualPadrao !== null && percentualPadrao > 0 ? String(percentualPadrao).replace(".", ",") : undefined}
                        onChange={(novo) => onPercentualChange(c.matricula, novo)}
                      />
                    </Td>
                    <Td right onClick={(e) => e.stopPropagation()}>
                      <AdiantamentoInput
                        texto={adiantamentoTexto}
                        placeholder={doAdiantamentoFolha > 0 ? `${fmt(doAdiantamentoFolha)} (Adiant. Folha)` : undefined}
                        invalido={(adiantamentoTexto.trim() !== "" && lerValorReais(adiantamentoTexto) === null) || adiantamentoAlto}
                        aviso={adiantamentoAlto ? "Adiantamento maior que o total do colaborador após o percentual" : undefined}
                        onChange={(novo) => onAdiantamentoChange(c.matricula, novo)}
                      />
                    </Td>
                    <Td right mono>
                      {!temDeducao ? <span className="text-neutral-300">—</span> : <span className="font-semibold text-emerald-800">{fmt(cobranca.cobrar)}</span>}
                    </Td>
                    <Td right mono>
                      {!temDeducao ? <span className="text-neutral-300">—</span> : fmt(cobranca.deduzido)}
                    </Td>
                    <Td right onClick={(e) => e.stopPropagation()}>
                      <span className="inline-flex gap-1">
                        <a
                          href={hrefExportColaborador(c.matricula, "pdf")}
                          title={`Exportar o PDF individual de ${c.nome}`}
                          className="inline-block rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-800"
                        >
                          PDF
                        </a>
                        <a
                          href={hrefExportColaborador(c.matricula, "docx")}
                          title={`Exportar o Word individual de ${c.nome}`}
                          className="inline-block rounded-md bg-blue-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-800"
                        >
                          Word
                        </a>
                        <a
                          href={hrefExportColaborador(c.matricula, "xlsx")}
                          title={`Exportar o Excel individual de ${c.nome}`}
                          className="inline-block rounded-md bg-green-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-green-900"
                        >
                          Excel
                        </a>
                      </span>
                    </Td>
                  </tr>
                  {aberta && (
                    <tr>
                      <td colSpan={16} className="bg-neutral-50 p-3">
                        <div className="flex flex-col gap-3">
                          <RegimeColaborador matricula={c.matricula} codServicoAtual={codServicoPorMatricula.get(c.matricula) ?? null} tomadores={tomadoresOpcoes} />
                          {previa && colaboradorDesligado(vinculoPorMatricula.get(c.matricula)) && (
                            <DescontarRescisaoPrevia
                              nome={c.nome}
                              valorRescisao={rescisaoDoColaborador(c, vinculoPorMatricula.get(c.matricula)?.valorRescisao ?? null)}
                              sim={descontarRescisaoTexto[String(c.matricula)] === "sim"}
                              onChange={(sim) => onDescontarRescisaoChange(c.matricula, sim)}
                            />
                          )}
                          <DescontoProvisaoColaborador key={competencia} matricula={c.matricula} competencia={competencia} admissao={vinculoPorMatricula.get(c.matricula)?.admissao} dataDemissao={vinculoPorMatricula.get(c.matricula)?.dataDemissao} />
                          <RubricasTable
                            rubricas={c.rubricas}
                            encargosPorCodigo={encargosPorCodigo}
                            excluir={{ nomeColaborador: c.nome, onExcluir: (evento) => onExcluir(c.matricula, c.nome, evento), busy: busyExclusao }}
                          />
                          {(eventosExcluidosPorMatricula.get(c.matricula)?.length ?? 0) > 0 && (
                            <EventosExcluidosPanel
                              eventos={eventosExcluidosPorMatricula.get(c.matricula)!}
                              onRestaurar={(evento) => onRestaurar(c.matricula, evento)}
                              busy={busyExclusao}
                            />
                          )}
                          <DescontosTable rubricas={c.rubricas} />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Percentual da Nota Fiscal do colaborador a DEDUZIR (ex.: 20) — 0 ou vazio deixa o valor normal; o valor a cobrar e o deduzido saem ao lado e vão no PDF; lembrado neste navegador. */
/** Demitido/desligado: tem data de demissão ou a situação do cadastro diz isso. */
function colaboradorDesligado(v: VinculoColaborador | undefined): boolean {
  if (!v) return false;
  return !!v.dataDemissao || /demit|deslig|rescis/i.test(v.situacao ?? "");
}

/** Prévia, dentro do colaborador: "Sim" desconta a rescisão dele direto do valor a cobrar da Prévia. */
function DescontarRescisaoPrevia({ nome, valorRescisao, sim, onChange }: { nome: string; valorRescisao: number; sim: boolean; onChange: (sim: boolean) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
      <label className="flex items-center gap-2 text-xs font-medium text-emerald-900">
        Descontar a rescisão na Prévia
        <select
          value={sim ? "sim" : "nao"}
          onChange={(e) => onChange(e.target.value === "sim")}
          aria-label={`Descontar a rescisão de ${nome} na Prévia`}
          className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm font-normal text-neutral-900"
        >
          <option value="nao">Não</option>
          <option value="sim">Sim</option>
        </select>
      </label>
      <span className="text-xs text-emerald-900">
        {valorRescisao > 0
          ? `Rescisão: ${fmt(valorRescisao)} (Subtotal desconto da Rescisão do colaborador: Desc. Férias + Desc. 13º) — com "Sim" ele sai do valor a cobrar dele nesta Prévia.`
          : "Sem valor de Rescisão (Subtotal desconto da Rescisão) lançado por enquanto — a marcação fica guardada e vale assim que houver."}
      </span>
    </div>
  );
}

function PercentualInput({ texto, invalido, placeholder, onChange }: { texto: string; invalido: boolean; placeholder?: string; onChange: (novo: string) => void }) {
  return (
    <span className="inline-flex items-center gap-1">
      <input
        value={texto}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        placeholder={placeholder ?? "—"}
        title={placeholder ? `Vazio ou 0 usa o ${placeholder}% do Total fatura (Prévia) — digite outro % pra este colaborador ter um próprio` : undefined}
        aria-label="Percentual a deduzir"
        className={`w-16 rounded-md border px-2 py-1 text-right text-xs text-neutral-900 ${invalido ? "border-red-400 bg-red-50" : "border-neutral-300"}`}
      />
      <span className="text-xs text-neutral-500">%</span>
    </span>
  );
}

/** Adiantamento em reais (ex.: 1.500,00) deduzido do total do colaborador, somado à dedução do percentual — R$ 0 ou vazio = sem adiantamento; vai no PDF; lembrado neste navegador. */
function AdiantamentoInput({ texto, invalido, aviso, placeholder, onChange }: { texto: string; invalido: boolean; aviso?: string; placeholder?: string; onChange: (novo: string) => void }) {
  return (
    <span className="inline-flex items-center gap-1" title={aviso}>
      <span className="text-xs text-neutral-500">R$</span>
      <input
        value={texto}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        placeholder={placeholder ?? "—"}
        title={placeholder ? "Valor a cobrar do Adiantamento Folha do mês — já descontado do Total fatura dele nesta Prévia da Folha" : undefined}
        aria-label="Adiantamento em reais"
        className={`w-24 rounded-md border px-2 py-1 text-right text-xs text-neutral-900 ${invalido ? "border-red-400 bg-red-50" : "border-neutral-300"}`}
      />
    </span>
  );
}

/**
 * Valores digitados à mão para este centro de custo, gravados no banco e iguais pra todos os usuários:
 * - Base das retenções (R$): IRRF, CSLL, COFINS, PIS, ISS e INSS passam a ser calculados sobre ela (e o "Valor líquido a receber"
 *   sai dela). Vazio = a base calculada (valor a cobrar, ou o Total fatura quando não há deduções).
 * - ISS (%): percentual do ISS sobre a base das retenções, no lugar dos 2% padrão; o ISS resultante entra no total das retenções e,
 *   por isso, no valor líquido a receber. Vazio = 2%; 0 zera o ISS.
 * Na tela e nos PDF/Word/Excel.
 */
function BaseRetencoesInput({
  texto,
  invalido,
  onChange,
  issTexto,
  issInvalido,
  issPadrao,
  onIssChange,
}: {
  texto: string;
  invalido: boolean;
  onChange: (novo: string) => void;
  issTexto: string;
  issInvalido: boolean;
  /** ISS que o sistema calcularia com o percentual padrão (2%), sem o digitado — só referência. */
  issPadrao: number;
  onIssChange: (novo: string) => void;
}) {
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs font-medium text-neutral-600">
          Base das retenções (R$)
          <span className="flex items-center gap-1">
            <span className="text-neutral-500">R$</span>
            <input
              value={texto}
              onChange={(e) => onChange(e.target.value)}
              inputMode="decimal"
              placeholder="ex.: 9.274,42"
              aria-label="Base das retenções em reais"
              className={`w-32 rounded-md border px-2 py-1 text-right text-sm font-normal text-neutral-900 ${invalido ? "border-red-400 bg-red-50" : "border-neutral-300 bg-white"}`}
            />
          </span>
        </label>
        <span className="text-xs text-neutral-500">
          Opcional. Informe o valor sobre o qual os tributos (IRRF, CSLL, COFINS, PIS, ISS e INSS) devem incidir; vazio usa o valor calculado.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs font-medium text-neutral-600">
          ISS (%)
          <span className="flex items-center gap-1">
            <input
              value={issTexto}
              onChange={(e) => onIssChange(e.target.value)}
              inputMode="decimal"
              placeholder={String(PERCENTUAL_ISS_PADRAO)}
              aria-label="Percentual do ISS"
              className={`w-24 rounded-md border px-2 py-1 text-right text-sm font-normal text-neutral-900 ${issInvalido ? "border-red-400 bg-red-50" : "border-neutral-300 bg-white"}`}
            />
            <span className="text-neutral-500">%</span>
          </span>
        </label>
        <span className="text-xs text-neutral-500">
          Opcional. Percentual do ISS sobre a base das retenções, no lugar dos {formatarPercentualBr(PERCENTUAL_ISS_PADRAO)} padrão ({fmt(issPadrao)}); o ISS
          resultante é somado nas retenções e no valor líquido a receber. Vazio usa {formatarPercentualBr(PERCENTUAL_ISS_PADRAO)}.
        </span>
      </div>
    </div>
  );
}

/**
 * Só nas competências de Prévia: % a DEDUZIR do Total fatura (com encargos) deste centro de custo. Vale como o "% a deduzir" de todo colaborador sem percentual
 * próprio, então o "Valor a cobrar (soma por colaborador)" da Prévia sai igual ao Total fatura menos esse percentual (mais adiantamentos e
 * percentuais próprios, se houver). Esse Valor a cobrar é o que a Folha desconta no complementar. Gravado no banco, igual pra todos os usuários, e
 * herdado pelas Prévias seguintes do centro de custo (ver listCampos).
 */
function PercentualFaturaInput({
  texto,
  invalido,
  padrao,
  totalFatura,
  valorCobrar,
  onChange,
}: {
  texto: string;
  invalido: boolean;
  /** Percentual padrão usado quando o campo está vazio (Grupo Chama: 50) — null = sem padrão. */
  padrao: number | null;
  totalFatura: number;
  /** Valor a cobrar (soma por colaborador) desta Prévia depois das deduções — o "valor atual da Prévia". */
  valorCobrar: number;
  onChange: (novo: string) => void;
}) {
  const deduzido = Math.round((totalFatura - valorCobrar) * 100) / 100;
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs font-medium text-emerald-900">
          % a deduzir do Total fatura (com encargos)
          <span className="flex items-center gap-1">
            <input
              value={texto}
              onChange={(e) => onChange(e.target.value)}
              inputMode="decimal"
              placeholder={padrao !== null ? `${String(padrao).replace(".", ",")} (padrão)` : "ex.: 20"}
              title={padrao !== null ? "Vazio usa o padrão. Digite outro percentual (ou 0 para não deduzir nada)." : undefined}
              aria-label="Percentual a deduzir do Total fatura da Prévia"
              className={`w-20 rounded-md border px-2 py-1 text-right text-sm font-normal text-neutral-900 ${invalido ? "border-red-400 bg-red-50" : "border-neutral-300 bg-white"}`}
            />
            <span className="text-neutral-500">%</span>
          </span>
        </label>
      </div>
      <dl className="grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-3">
        <div className="flex items-baseline justify-between py-0.5">
          <dt className="text-emerald-900">Total fatura (com encargos)</dt>
          <dd className="font-mono tabular-nums text-emerald-900">{fmt(totalFatura)}</dd>
        </div>
        <div className="flex items-baseline justify-between py-0.5">
          <dt className="text-neutral-600">Deduzido (% e adiantamentos)</dt>
          <dd className="font-mono tabular-nums text-neutral-700">{fmt(-deduzido)}</dd>
        </div>
        <div className="flex items-baseline justify-between py-0.5">
          <dt className="font-medium text-emerald-900">Valor atual da Prévia (a cobrar)</dt>
          <dd className="font-mono font-semibold tabular-nums text-emerald-900">{fmt(valorCobrar)}</dd>
        </div>
      </dl>
      <span className="text-xs text-neutral-600">
        Opcional. Esse percentual sai do Total fatura (com encargos) — de cada colaborador do centro de custo; quem tem &quot;% a deduzir&quot; próprio na tabela usa o
        dele — e o resultado é o &quot;Valor a cobrar (soma por colaborador)&quot; desta Prévia, que a Folha desconta no complementar. Fica salvo e vale também nas
        Prévias dos meses seguintes deste centro de custo, até você mudar (meses anteriores não são alterados). Digite 0 pra não deduzir; apagar o campo volta ao
        % da Prévia anterior.
      </span>
    </div>
  );
}

/** Soma por colaborador do que será cobrado e do que foi deduzido (percentual + adiantamento) — só aparece quando algum colaborador tem dedução. Colaborador sem dedução entra com a NF inteira. */
function CobrancaResumo({ resumo, deducoes, onLimpar }: { resumo: CcustoResumo; deducoes: Map<number, DeducaoColaborador>; onLimpar: () => void }) {
  if (deducoes.size === 0) return null;
  const { cobrar, deduzido, adiantamentos } = somarCobranca(resumo.colaboradores, deducoes);
  return (
    <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Dedução por colaborador (% a deduzir e adiantamento)</p>
        <button type="button" onClick={onLimpar} className="text-xs font-medium text-emerald-800 hover:underline">
          Limpar deduções
        </button>
      </div>
      <dl className="mt-2 grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-3">
        <div className="flex items-baseline justify-between py-0.5">
          <dt className="text-emerald-900">Total fatura (NF)</dt>
          <dd className="font-mono tabular-nums text-emerald-900">{fmt(resumo.totalFatura)}</dd>
        </div>
        <div className="flex items-baseline justify-between py-0.5">
          <dt className="font-medium text-emerald-900">Valor a cobrar</dt>
          <dd className="font-mono font-semibold tabular-nums text-emerald-900">{fmt(cobrar)}</dd>
        </div>
        <div className="flex items-baseline justify-between py-0.5">
          <dt className="text-neutral-600">Deduzido{adiantamentos > 0 ? ` (inclui ${fmt(adiantamentos)} de adiantamento)` : ""}</dt>
          <dd className="font-mono tabular-nums text-neutral-700">{fmt(deduzido)}</dd>
        </div>
      </dl>
      <p className="mt-1 text-xs text-neutral-500">
        {deducoes.size} colaborador(es) com dedução — os demais entram com a Nota Fiscal inteira. As retenções (tributos) incidem sobre o &quot;Valor a cobrar&quot;, e não sobre o Total fatura, e o &quot;Valor líquido a receber&quot; acima já sai delas. 0% / R$ 0 ou campo vazio deixa o valor normal. Preencha as colunas &quot;% a deduzir&quot; e &quot;Adiantamento&quot; do detalhamento por colaborador; o PDF exportado leva esses valores.
      </p>
    </div>
  );
}

/** Campo livre, não obrigatório, digitado direto nessa tela — salva ao sair do campo (blur). Ver /api/colaboradores/[matricula]/cc. */
function CcInput({ matricula, ccInicial }: { matricula: number; ccInicial: string | null }) {
  const router = useRouter();
  const [valor, setValor] = useState(ccInicial ?? "");
  const [busy, setBusy] = useState(false);

  async function salvar() {
    if (valor === (ccInicial ?? "")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/colaboradores/${matricula}/cc`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cc: valor }),
      });
      if (res.ok) router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <input
      value={valor}
      onChange={(e) => setValor(e.target.value)}
      onBlur={salvar}
      disabled={busy}
      placeholder="—"
      className="w-24 rounded-md border border-neutral-300 px-2 py-1 text-xs text-neutral-900"
    />
  );
}

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={`px-4 py-2 font-medium ${right ? "text-right" : "text-left"}`}>{children}</th>;
}

function Td({
  children,
  right,
  mono,
  onClick,
}: {
  children: React.ReactNode;
  right?: boolean;
  mono?: boolean;
  onClick?: React.MouseEventHandler<HTMLTableCellElement>;
}) {
  return (
    <td onClick={onClick} className={`px-4 py-2 ${right ? "text-right" : "text-left"} ${mono ? "font-mono tabular-nums" : ""}`}>
      {children}
    </td>
  );
}
