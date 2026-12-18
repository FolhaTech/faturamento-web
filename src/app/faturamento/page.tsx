import Link from "next/link";
import { aplicarEmpregadosDoMes } from "@/lib/calc/empregadosDoMes";
import { somaDescontosRescisaoPorMatriculas } from "@/lib/repo/descontosSaldo";
import { getUsuarioAtual } from "@/lib/auth/sessao";
import { aggregateByCcusto } from "@/lib/calc/aggregate";
import { ehAdiantamento, ORDEM_TIPOS, ROTULO_TIPO, ordemCompetencia, separarTipoCompetencia, type TipoCompetencia } from "@/lib/calc/tipoCompetencia";
import { adiantamentoFolhaPorMatricula, carregarEngineLines, resolverPreviaPorCcusto, saldoDaFolhaFinalAnterior, type PreviaTotalPorCcusto } from "@/lib/calc/faturaCompetencia";
import { filtrarLinesPorColaborador, type FiltrosColaborador } from "@/lib/calc/filtroColaboradores";
import { camposVazios, type CamposCompartilhados } from "@/lib/camposCompartilhados";
import { listCampos } from "@/lib/repo/camposFaturamento";
import { listEventosExcluidos } from "@/lib/repo/eventosExcluidos";
import { listCompetenciasComVersaoSalva, listMinhasCompetenciasComFaturaSalva, listTimelineFaturas } from "@/lib/repo/faturasSalvas";
import { countMovimentosPorCompetencia, listCompetencias } from "@/lib/repo/movimentos";
import { getColaboradoresPorMatriculas, listValoresDistintosDados } from "@/lib/repo/colaboradores";
import { CHAVE_PLR_CELETISTA, getConfigNumero } from "@/lib/repo/configuracoes";
import { listEncargos } from "@/lib/repo/encargos";
import { listTomadores } from "@/lib/repo/tomadores";
import { ExcluirCompetencia } from "./ExcluirCompetencia";
import { FaturaTimeline } from "./FaturaTimeline";
import { RestaurarFaturaSalva } from "./RestaurarFaturaSalva";
import { FaturamentoViewer } from "./FaturamentoViewer";
import type { TomadorOpcao } from "./RegimeColaborador";
import { TomadorPendenteForm, type TomadorPendente } from "./TomadorPendenteForm";
import { PlrConfigForm } from "./PlrConfigForm";
import { SalvarFaturaBanner } from "./SalvarFaturaBanner";
import { VersaoDeOutroBanner } from "./VersaoDeOutroBanner";
import { UploadEmpregadosForm } from "./UploadEmpregadosForm";
import { UploadMovimentosForm } from "./UploadMovimentosForm";
import type { VinculoColaborador } from "./FaturamentoViewer";

export const dynamic = "force-dynamic";

interface SearchParams {
  competencia?: string;
  codEmp?: string;
  descricaoCargo?: string;
  descricaoDpto?: string;
  /** FPAS do Tomador — "515" (Terceiro/CLT) ou "655" (Temporário) — ver FiltrosColaborador.fpas. */
  regime?: string;
  /** Matrícula escolhida na lista de colaboradores da tela — ver FiltrosColaborador.colaborador. */
  colaborador?: string;
  /** Id de uma fatura salva (de qualquer usuário) aberta só pra ver, pelo "Ver esta versão" da timeline — ver carregarEngineLines. */
  versao?: string;
  aoVivo?: string;
}

export default async function FaturamentoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const aoVivo = sp.aoVivo === "1";
  // Competência em branco (upload antigo que caiu num bug de leitura de coluna, já corrigido —
  // ver parseMovimentos.ts) não é uma competência de verdade: sem isso, virava um botão vazio
  // e sem link funcional no seletor abaixo.
  const competencias = (await listCompetencias()).filter((c) => c.trim() !== "");
  // Seletor agrupado: uma linha por mês, com Folha e Prévia (e o "sem tipo" das competências antigas) separadas. Mês mais novo primeiro; Folha antes da Prévia.
  const gruposMap = new Map<string, { competencia: string; tipo: TipoCompetencia | null }[]>();
  for (const c of competencias) {
    const { base, tipo } = separarTipoCompetencia(c);
    gruposMap.set(base, [...(gruposMap.get(base) ?? []), { competencia: c, tipo }]);
  }
  const rankTipo = (t: TipoCompetencia | null) => (t === null ? ORDEM_TIPOS.length : ORDEM_TIPOS.indexOf(t));
  const gruposCompetencia = [...gruposMap]
    .map(([base, itens]) => ({ base, itens: itens.sort((a, b) => rankTipo(a.tipo) - rankTipo(b.tipo)) }))
    .sort((a, b) => (ordemCompetencia(b.base) ?? -1) - (ordemCompetencia(a.base) ?? -1) || b.base.localeCompare(a.base));
  const competenciaAtual = sp.competencia ?? gruposCompetencia[0]?.itens[0]?.competencia ?? null;
  const codEmp = sp.codEmp ?? "";
  const descricaoCargo = sp.descricaoCargo ?? "";
  const descricaoDpto = sp.descricaoDpto ?? "";
  const regime = sp.regime === "515" || sp.regime === "655" ? sp.regime : "";
  const fpas = regime ? (Number(regime) as 515 | 655) : undefined;
  const colaborador = sp.colaborador ?? "";
  const filtrosAtivos = Boolean(codEmp || descricaoCargo || descricaoDpto || regime || colaborador);

  // Cada usuário vê a própria fatura salva, não a de outro (ver faturasSalvas.ts) — sem usuário
  // logado (sessão expirada bem no meio da requisição) tudo cai no cálculo ao vivo.
  const usuario = await getUsuarioAtual();
  const usuarioEmail = usuario?.email ?? null;

  const [codEmps, descricoesCargo, descricoesDpto, plrCeletista, encargos, minhasCompetenciasComFaturaSalva, ccustosCadastrados] = await Promise.all([
    listValoresDistintosDados("cod_emp"),
    listValoresDistintosDados("descricao_cargo"),
    listValoresDistintosDados("descricao_dpto"),
    getConfigNumero(CHAVE_PLR_CELETISTA, 29.32),
    listEncargos(),
    listMinhasCompetenciasComFaturaSalva(competencias, usuarioEmail ?? ""),
    // Centros de custo já cadastrados — sugestões do campo "Centro de custo deste arquivo" no upload.
    listValoresDistintosDados("descricao_ccusto"),
  ]);

  // Quantos lançamentos a competência mostrada tem — aparece no aviso do "Excluir esta Folha".
  const qtdLancamentosAtual = competenciaAtual ? ((await countMovimentosPorCompetencia([competenciaAtual])).get(competenciaAtual) ?? 0) : 0;
  // Competências que perderam os lançamentos (excluídas) mas ainda têm fatura salva no banco: aparecem no seletor pra restaurar a foto.
  const comLancamentos = new Set(competencias);
  const soComFaturaSalva = (await listCompetenciasComVersaoSalva())
    .filter((c) => !comLancamentos.has(c))
    .sort((a, b) => (ordemCompetencia(b) ?? -1) - (ordemCompetencia(a) ?? -1) || b.localeCompare(a));
  // Sem lançamentos e com fatura salva: a versão mais recente da timeline pode ser restaurada com um clique (ver RestaurarFaturaSalva).
  const timelineSemLancamentos = competenciaAtual && qtdLancamentosAtual === 0 ? await listTimelineFaturas(competenciaAtual) : [];
  const ultimaVersaoSalva = timelineSemLancamentos[0] ?? null;

  let resumos: ReturnType<typeof aggregateByCcusto> = [];
  let warnings: string[] = [];
  let faturaSalvaEm: string | null = null;
  // Preenchido quando a tela mostra uma fatura salva por outra pessoa (?versao=) — ver VersaoDeOutroBanner.
  let versaoDe: { id: string; usuarioEmail: string; usuarioNome: string } | null = null;
  // Opções do filtro "Colaborador" — todo mundo com lançamento nessa competência, ANTES de
  // aplicar esse mesmo filtro (senão escolher um colaborador faria os demais desaparecerem da
  // lista). Não muda com os outros filtros ativos, igual aos selects de Cargo/Dpto abaixo.
  let colaboradoresParaFiltro: { matricula: number; nome: string }[] = [];
  // Total fatura (NF) e Valor a cobrar (soma por colaborador) já cobrados na Prévia correspondente, por Centro de Custo — só quando a
  // competência atual é uma Folha (fechamento) E existe a Prévia do mesmo mês (ver
  // faturaCompetencia.ts). Mostrado na tela como "complementar a cobrar" (Folha − Prévia): a
  // Prévia já foi cobrada do cliente antes, só a diferença falta faturar agora que a Folha
  // fechou. Se a Folha já foi salva (fatura congelada), usa o valor da Prévia CONGELADO
  // naquele momento em vez de recalcular — senão editar a Prévia depois mudaria sozinho um
  // complementar que já devia estar fechado.
  let previaTotalFaturaPorCcusto: PreviaTotalPorCcusto[] = [];
  // Grupo Chama: no Adiantamento Folha, o saldo da Folha Final do mês anterior (Folha Final − Adiantamento − Prévia da Folha) que é cobrado junto.
  // Prévia da Folha (Grupo Chama): Valor a cobrar do Adiantamento Folha do mês por matrícula — descontado do Total fatura.
  let adiantamentoFolha: Record<string, number> = {};
  let saldoFolhaFinal: Awaited<ReturnType<typeof saldoDaFolhaFinalAnterior>> = null;
  // Eventos excluídos manualmente da fatura, por colaborador (ver eventosExcluidos.ts) — já
  // somem do cálculo ao vivo (carregarEngineLines abaixo aplica o filtro), essa lista aqui é só
  // pra mostrar o painel de "excluídos" com opção de restaurar (ver FaturamentoViewer.tsx).
  let eventosExcluidos: { matricula: number; evento: string }[] = [];
  let camposIniciais: CamposCompartilhados = camposVazios();
  if (competenciaAtual) {
    // Competência já salva (ver faturasSalvas.ts): mostra a foto congelada em vez de recalcular
    // ao vivo, pra não mudar retroativamente um mês fechado quando alguém edita uma configuração
    // global (Encargos, Gross Up, PLR) hoje.
    const {
      lines: engineLines,
      warnings: engineWarnings,
      salvoEm,
      previaTotalFaturaPorCcusto: previaCongelada,
      versaoDe: versaoAberta,
      campos: camposDaVersao,
    } = await carregarEngineLines(competenciaAtual, aoVivo ? null : usuarioEmail, aoVivo ? null : sp.versao?.trim() || null);
    versaoDe = versaoAberta;
    warnings = engineWarnings;
    faturaSalvaEm = salvoEm;

    const porMatricula = new Map(engineLines.map((l) => [l.matricula, l.nome]));
    colaboradoresParaFiltro = [...porMatricula.entries()].map(([matricula, nome]) => ({ matricula, nome })).sort((a, b) => a.nome.localeCompare(b.nome));

    const filtros: FiltrosColaborador = { codEmp, descricaoCargo, descricaoDpto, fpas, colaborador };
    const lines = await filtrarLinesPorColaborador(engineLines, filtros);
    resumos = aggregateByCcusto(lines, competenciaAtual);

    previaTotalFaturaPorCcusto = await resolverPreviaPorCcusto(competenciaAtual, usuarioEmail, previaCongelada);
    adiantamentoFolha = Object.fromEntries([...(await adiantamentoFolhaPorMatricula(competenciaAtual, aoVivo ? null : usuarioEmail))].map(([m, v]) => [String(m), v]));
    if (ehAdiantamento(competenciaAtual)) {
      saldoFolhaFinal = await saldoDaFolhaFinalAnterior(
        competenciaAtual,
        aoVivo ? null : usuarioEmail,
        resumos.map((r) => ({ ccustoCodigo: r.ccustoCodigo, matriculas: r.colaboradores.map((c) => c.matricula) })),
      );
    }
    eventosExcluidos = await listEventosExcluidos(competenciaAtual);
    // % a deduzir, adiantamento e base das retenções digitados por qualquer usuário (compartilhados — ver useCamposCompartilhados).
    // Numa versão salva por outra pessoa (?versao=), os valores são os que foram guardados junto com ela (as versões de antes disso
    // não têm — aí valem os atuais).
    camposIniciais = (versaoAberta ? camposDaVersao : null) ?? (await listCampos(competenciaAtual));
  }

  // CC (não obrigatório, digitado na própria tela de Faturamento — ver ColaboradoresTable em
  // FaturamentoViewer.tsx) não vem do motor de cálculo, então busca à parte por matrícula.
  const matriculasNaTela = [...new Set(resumos.flatMap((r) => r.colaboradores.map((c) => c.matricula)))];
  const colaboradoresPorMatricula = await aplicarEmpregadosDoMes(await getColaboradoresPorMatriculas(matriculasNaTela), competenciaAtual);
  const colaboradoresCc = matriculasNaTela.map((matricula) => ({ matricula, cc: colaboradoresPorMatricula.get(matricula)?.cc ?? null }));

  // Seletor de regime (Tomador) por colaborador — ver RegimeColaborador.tsx.
  const todosTomadores = await listTomadores();
  const tomadoresOpcoes: TomadorOpcao[] = todosTomadores.map((t) => ({ codigo: t.codigo, nome: t.nome, fpas: t.fpas, taxaAdm: t.taxaAdm, pendente: t.pendente }));
  // Tomador criado automaticamente pelo upload, ainda sem FPAS/Taxa Adm — preenchido direto na tela (ver TomadorPendenteForm).
  const tomadoresPendentes: TomadorPendente[] = todosTomadores
    .filter((t) => t.pendente)
    .map((t) => ({ codigo: t.codigo, nome: t.nome, grossUp: t.grossUp, grossUpOperacao: t.grossUpOperacao }));
  // Admissão e rescisão (planilha mensal "Empregados em Excel", ver UploadEmpregadosForm) — mostradas no detalhamento por colaborador.
  const rescisaoPorMatricula = await somaDescontosRescisaoPorMatriculas(matriculasNaTela);
  const colaboradoresVinculo: VinculoColaborador[] = matriculasNaTela.map((matricula) => {
    const c = colaboradoresPorMatricula.get(matricula);
    return {
      matricula,
      admissao: c?.admissao ?? null,
      dataDemissao: c?.dataDemissao ?? null,
      situacao: c?.situacao ?? null,
      motivoDemissao: c?.dados.motivo_demissao ? String(c.dados.motivo_demissao) : null,
      valorRescisao: rescisaoPorMatricula.get(matricula) ?? null,
    };
  });
  const colaboradoresTomador = matriculasNaTela.map((matricula) => ({ matricula, codServico: colaboradoresPorMatricula.get(matricula)?.codServico ?? null }));

  const filtrosQuery = new URLSearchParams();
  if (codEmp) filtrosQuery.set("codEmp", codEmp);
  if (descricaoCargo) filtrosQuery.set("descricaoCargo", descricaoCargo);
  if (descricaoDpto) filtrosQuery.set("descricaoDpto", descricaoDpto);
  if (regime) filtrosQuery.set("regime", regime);
  if (colaborador) filtrosQuery.set("colaborador", colaborador);
  // Os links de exportação (PDF/Word/Excel) levam a versão aberta, pra saírem exatamente do que está na tela.
  if (versaoDe) filtrosQuery.set("versao", versaoDe.id);
  if (aoVivo) filtrosQuery.set("aoVivo", "1");

  function filterHref(overrides: Partial<SearchParams>): string {
    const params = new URLSearchParams();
    const merged = { competencia: competenciaAtual ?? undefined, codEmp, descricaoCargo, descricaoDpto, regime, colaborador, versao: versaoDe?.id, aoVivo: aoVivo ? "1" : undefined, ...overrides };
    // A versão aberta pertence a uma competência: ao trocar de competência ela não vale mais.
    if (overrides.competencia !== undefined && overrides.competencia !== competenciaAtual) {
      merged.versao = undefined;
      merged.aoVivo = undefined;
    }
    if (merged.aoVivo) params.set("aoVivo", merged.aoVivo);
    if (merged.versao) params.set("versao", merged.versao);
    if (merged.competencia) params.set("competencia", merged.competencia);
    if (merged.codEmp) params.set("codEmp", merged.codEmp);
    if (merged.descricaoCargo) params.set("descricaoCargo", merged.descricaoCargo);
    if (merged.descricaoDpto) params.set("descricaoDpto", merged.descricaoDpto);
    if (merged.regime) params.set("regime", merged.regime);
    if (merged.colaborador) params.set("colaborador", merged.colaborador);
    return `/faturamento?${params.toString()}`;
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-6 py-12">
      <header>
        <Link href="/" className="text-sm text-emerald-700 hover:underline">
          ← Voltar
        </Link>
        <p className="mt-3 text-sm font-medium uppercase tracking-wide text-emerald-700">Faturamento</p>
        <h1 className="mt-1 text-2xl font-semibold text-neutral-900">Cálculo mensal por centro de custo</h1>
        <p className="mt-2 text-sm text-neutral-600">
          Sobe o arquivo de Movimentos do mês e calcula INSS, FGTS, provisões e faturamento por centro de custo
          (Ccusto), usando FPAS e taxa administrativa do Tomador de cada colaborador e as taxas cadastradas em
          Encargos.
        </p>
      </header>

      <UploadMovimentosForm ccustosCadastrados={ccustosCadastrados} />

      <UploadEmpregadosForm />

      <PlrConfigForm valorInicial={plrCeletista} />

      {tomadoresPendentes.length > 0 && (
        <div className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <div>
            <p className="font-semibold">Tomador sem FPAS — preencha pra os colaboradores dele entrarem no faturamento</p>
            <p className="mt-1">
              Enquanto o cadastro estiver pendente, os colaboradores desses Tomadores ficam fora da fatura (e o Centro de custo deles não aparece no seletor).
              Informe o <strong>FPAS</strong> e a <strong>Taxa Adm</strong> abaixo, ou edite o Tomador completo em{" "}
              <Link href="/tomadores" className="font-medium underline">
                Tomadores
              </Link>
              .
            </p>
          </div>
          {tomadoresPendentes.map((t) => (
            <TomadorPendenteForm key={t.codigo} tomador={t} />
          ))}
        </div>
      )}

      {competencias.length === 0 && soComFaturaSalva.length === 0 ? (
        <p className="text-sm text-neutral-500">Nenhum arquivo de Movimentos importado ainda.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-neutral-500">Competência:</span>
            {gruposCompetencia.map(({ base, itens }) => (
              <div key={base} className="flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1">
                <span className="text-sm font-semibold text-neutral-800">{base}</span>
                {itens.map(({ competencia: c, tipo }) => (
                  <Link
                    key={c}
                    href={filterHref({ competencia: c })}
                    title={minhasCompetenciasComFaturaSalva.has(c) ? "Você salvou uma fatura pra essa competência" : "Ainda não salva por você — mostra o cálculo ao vivo"}
                    className={`rounded-full px-3 py-1 text-sm ${
                      c === competenciaAtual ? "bg-emerald-700 text-white" : "border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                    }`}
                  >
                    {tipo ? ROTULO_TIPO[tipo] : "Sem tipo"}
                    {minhasCompetenciasComFaturaSalva.has(c) && (
                      <span className={`ml-1.5 text-[10px] uppercase tracking-wide ${c === competenciaAtual ? "text-emerald-200" : "text-emerald-600"}`}>
                        salva
                      </span>
                    )}
                  </Link>
                ))}
              </div>
            ))}
            {soComFaturaSalva.map((c) => (
              <Link
                key={c}
                href={filterHref({ competencia: c })}
                title="Sem lançamentos (foram excluídos) — só a fatura salva, que dá pra restaurar"
                className={`rounded-full border border-dashed px-3 py-1 text-sm ${
                  c === competenciaAtual ? "border-amber-600 bg-amber-600 text-white" : "border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100"
                }`}
              >
                {c}
                <span className={`ml-1.5 text-[10px] uppercase tracking-wide ${c === competenciaAtual ? "text-amber-100" : "text-amber-700"}`}>só fatura salva</span>
              </Link>
            ))}
          </div>

          {competenciaAtual && qtdLancamentosAtual > 0 && <ExcluirCompetencia key={competenciaAtual} competencia={competenciaAtual} qtdLancamentos={qtdLancamentosAtual} />}

          {competenciaAtual && ultimaVersaoSalva && !aoVivo && !faturaSalvaEm && !versaoDe && (
            <RestaurarFaturaSalva
              competencia={competenciaAtual}
              versao={ultimaVersaoSalva.id}
              autor={ultimaVersaoSalva.usuarioNome}
              salvoEm={ultimaVersaoSalva.salvoEm}
              qtdVersoes={timelineSemLancamentos.length}
            />
          )}

          {competenciaAtual && versaoDe && faturaSalvaEm ? (
            <VersaoDeOutroBanner
              competencia={competenciaAtual}
              versao={versaoDe.id}
              autor={versaoDe.usuarioNome}
              eMinha={versaoDe.usuarioEmail === usuarioEmail}
              salvoEm={faturaSalvaEm}
            />
          ) : (
            competenciaAtual && !(ultimaVersaoSalva && !aoVivo && !faturaSalvaEm && !versaoDe) && <SalvarFaturaBanner competencia={competenciaAtual} salvoEm={faturaSalvaEm} aoVivo={aoVivo} />
          )}
          {competenciaAtual && <FaturaTimeline competencia={competenciaAtual} usuarioEmail={usuarioEmail} versaoAberta={versaoDe?.id ?? null} />}

          <form method="GET" className="flex flex-wrap items-end gap-3 rounded-lg border border-neutral-200 bg-white p-4">
            {competenciaAtual && <input type="hidden" name="competencia" value={competenciaAtual} />}
            {versaoDe && <input type="hidden" name="versao" value={versaoDe.id} />}
            {aoVivo && <input type="hidden" name="aoVivo" value="1" />}
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-neutral-500">Colaborador</label>
              <select name="colaborador" defaultValue={colaborador} className="min-w-56 rounded-md border border-neutral-300 px-3 py-1.5 text-sm">
                <option value="">Todos</option>
                {colaboradoresParaFiltro.map((c) => (
                  <option key={c.matricula} value={c.matricula}>
                    {c.matricula} — {c.nome}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-neutral-500">Cód Emp</label>
              <select name="codEmp" defaultValue={codEmp} className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm">
                <option value="">Todos</option>
                {codEmps.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-neutral-500">Descrição cargo</label>
              <select
                name="descricaoCargo"
                defaultValue={descricaoCargo}
                className="min-w-48 rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
              >
                <option value="">Todos</option>
                {descricoesCargo.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-neutral-500">Descrição Dpto</label>
              <select
                name="descricaoDpto"
                defaultValue={descricaoDpto}
                className="min-w-48 rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
              >
                <option value="">Todos</option>
                {descricoesDpto.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-neutral-500">Regime</label>
              <select name="regime" defaultValue={regime} className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm">
                <option value="">Todos</option>
                <option value="515">515 — Terceiro (CLT)</option>
                <option value="655">655 — Temporário</option>
              </select>
            </div>
            <button type="submit" className="rounded-md border border-neutral-300 bg-white px-4 py-1.5 text-sm font-medium hover:bg-neutral-50">
              Filtrar
            </button>
            {filtrosAtivos && (
              <Link
                href={filterHref({ codEmp: undefined, descricaoCargo: undefined, descricaoDpto: undefined, regime: undefined, colaborador: undefined })}
                className="text-sm text-neutral-500 hover:underline"
              >
                limpar
              </Link>
            )}
          </form>
          {filtrosAtivos && (
            <p className="-mt-3 px-1 text-xs text-neutral-500">
              Faturamento recalculado só com os colaboradores que atendem aos filtros acima — os totais por centro de custo refletem essa seleção, não a folha inteira.
            </p>
          )}

          <FaturamentoViewer
            key={`${competenciaAtual ?? "sem-competencia"}|${versaoDe?.id ?? ""}`}
            resumos={resumos}
            warnings={warnings}
            filtrosQuery={filtrosQuery.toString()}
            regimeLabel={fpas === 515 ? "Terceiro (CLT)" : fpas === 655 ? "Temporário" : null}
            encargos={encargos}
            colaboradoresCc={colaboradoresCc}
            colaboradoresTomador={colaboradoresTomador}
            colaboradoresVinculo={colaboradoresVinculo}
            camposIniciais={{ competencia: competenciaAtual ?? "", valores: camposIniciais, somenteLocal: Boolean(versaoDe) }}
            tomadoresOpcoes={tomadoresOpcoes}
            previaTotalFaturaPorCcusto={previaTotalFaturaPorCcusto}
            saldoFolhaFinal={saldoFolhaFinal}
            adiantamentoFolha={adiantamentoFolha}
            eventosExcluidos={eventosExcluidos}
          />
        </>
      )}
    </main>
  );
}
