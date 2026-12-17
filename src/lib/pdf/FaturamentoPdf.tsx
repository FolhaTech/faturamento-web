import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { trechoCnpjDoCcusto } from "../calc/lojasChama";
import { PERCENTUAL_ISS_PADRAO, type RubricaSomada, type CcustoResumo } from "../calc/aggregate";
import { formatarDataBr } from "../dataBr";
import { tipoLabel } from "../export/relatorio";
import { calcularRetencoesSobreCobrado } from "../calc/retencoesCobranca";
import { justificativaFolhaFinal, linhasComplementarDaPrevia, PREVIA_VAZIA, type PreviaParaComparar } from "../calc/cobrancaPrevia";
import { calcularCobranca, formatarPercentualBr, somarCobranca, type DeducaoColaborador } from "../percentualCobranca";

/** Admissão e rescisão de um colaborador (datas AAAA-MM-DD) pro PDF. */
export interface VinculoPdf {
  admissao: string | null;
  dataDemissao: string | null;
  motivoDemissao: string | null;
}

const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
function fmt(n: number): string {
  return currency.format(n);
}

function sum<T>(items: T[], pick: (item: T) => number): number {
  return items.reduce((acc, item) => acc + pick(item), 0);
}

const INK = "#1e2420";
const INK_SOFT = "#4f5951";
const ACCENT = "#0f6b4c";
const ACCENT_SOFT = "#e4f2ec";
const LINE = "#d7ded9";
const HEADER_BG = "#0f6b4c";

const styles = StyleSheet.create({
  page: { paddingTop: 28, paddingBottom: 36, paddingHorizontal: 28, fontSize: 8.5, fontFamily: "Helvetica", color: INK },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    borderBottomWidth: 2,
    borderBottomColor: ACCENT,
    paddingBottom: 10,
    marginBottom: 14,
  },
  eyebrow: { fontSize: 8, color: ACCENT, textTransform: "uppercase", letterSpacing: 1, marginBottom: 3 },
  title: { fontSize: 16, fontFamily: "Helvetica-Bold", color: INK },
  subtitle: { fontSize: 9, color: INK_SOFT, marginTop: 2 },
  metaBlock: { alignItems: "flex-end" },
  metaLabel: { fontSize: 7, color: INK_SOFT, textTransform: "uppercase" },
  metaValue: { fontSize: 9, color: INK, marginBottom: 4 },

  sectionTitle: {
    fontSize: 10,
    fontFamily: "Helvetica-Bold",
    color: INK,
    marginTop: 16,
    marginBottom: 6,
    paddingBottom: 3,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },

  summaryGrid: { flexDirection: "row", gap: 10 },
  summaryCol: { flex: 1, gap: 5 },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 3,
    borderBottomWidth: 0.5,
    borderBottomColor: LINE,
  },
  summaryLabel: { fontSize: 8.5, color: INK_SOFT },
  summaryValue: { fontSize: 8.5, fontFamily: "Helvetica-Bold", color: INK },
  summaryRowStrong: {
    flexDirection: "row",
    justifyContent: "space-between",
    backgroundColor: ACCENT_SOFT,
    paddingVertical: 5,
    paddingHorizontal: 6,
    borderRadius: 2,
    marginTop: 2,
  },
  // Rótulo ocupa o espaço que sobra e quebra linha; o valor fica sempre inteiro na direita (sem sobrepor o texto do rótulo).
  summaryLabelStrong: { flex: 1, paddingRight: 8, fontSize: 9, fontFamily: "Helvetica-Bold", color: ACCENT },
  summaryValueStrong: { flexShrink: 0, fontSize: 10, fontFamily: "Helvetica-Bold", color: ACCENT },

  table: { borderWidth: 0.5, borderColor: LINE, marginTop: 4 },
  tHeadRow: { flexDirection: "row", backgroundColor: HEADER_BG },
  tHeadCell: { color: "#ffffff", fontSize: 7, fontFamily: "Helvetica-Bold", padding: 4, textTransform: "uppercase" },
  tRow: { flexDirection: "row", borderTopWidth: 0.5, borderTopColor: LINE },
  tRowAlt: { flexDirection: "row", borderTopWidth: 0.5, borderTopColor: LINE, backgroundColor: "#f7f9f7" },
  tCell: { fontSize: 7.5, padding: 4, color: INK },
  tCellRight: { fontSize: 7.5, padding: 4, color: INK, textAlign: "right" },
  tCellStrong: { fontSize: 7.5, padding: 4, color: INK, textAlign: "right", fontFamily: "Helvetica-Bold" },
  totalsRow: { flexDirection: "row", backgroundColor: ACCENT_SOFT, borderTopWidth: 1, borderTopColor: ACCENT },
  totalsCell: { fontSize: 7.5, padding: 4, color: ACCENT, fontFamily: "Helvetica-Bold" },
  totalsCellRight: { fontSize: 7.5, padding: 4, color: ACCENT, fontFamily: "Helvetica-Bold", textAlign: "right" },

  footer: {
    position: "absolute",
    bottom: 14,
    left: 28,
    right: 28,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: 7,
    color: INK_SOFT,
    borderTopWidth: 0.5,
    borderTopColor: LINE,
    paddingTop: 6,
  },
  footnote: { fontSize: 7, color: INK_SOFT, marginTop: 6 },
});

function Footer({ resumo, regimeLabel }: { resumo: CcustoResumo; regimeLabel: string | null }) {
  return (
    <Text
      style={styles.footer}
      render={({ pageNumber, totalPages }) =>
        `${resumo.ccustoNome} (${resumo.tomadorNome})${regimeLabel ? ` · Regime: ${regimeLabel}` : ""} · ${resumo.competencia}     •     página ${pageNumber} de ${totalPages}`
      }
      fixed
    />
  );
}

/** Soma por colaborador do que será cobrado/deduzido (percentual + adiantamento) — null quando nenhum colaborador desse relatório tem dedução. Sem dedução entra a NF inteira. */
function somaCobranca(resumo: CcustoResumo, deducoes: Map<number, DeducaoColaborador>): { cobrar: number; deduzido: number; adiantamentos: number } | null {
  if (!resumo.colaboradores.some((c) => deducoes.has(c.matricula))) return null;
  return somarCobranca(resumo.colaboradores, deducoes);
}

/** Quebra as linhas da justificativa em um grupo por etapa (cada título abre um grupo) pra caberem lado a lado no resumo. */
function gruposJustificativa(linhas: { rotulo: string; valor?: number; titulo?: boolean; destaque?: boolean }[]) {
  const grupos: { titulo: string; linhas: typeof linhas }[] = [];
  for (const l of linhas) {
    if (l.titulo) grupos.push({ titulo: l.rotulo, linhas: [] });
    else if (grupos.length > 0) grupos[grupos.length - 1].linhas.push(l);
  }
  return grupos;
}

function SummarySection({
  resumo,
  deducoesCobranca,
  baseRetencoesInformada,
  issPercentual,
  previa,
}: {
  resumo: CcustoResumo;
  deducoesCobranca: Map<number, DeducaoColaborador>;
  baseRetencoesInformada: number | null;
  issPercentual: number | null;
  previa: PreviaParaComparar | null;
}) {
  const cobranca = somaCobranca(resumo, deducoesCobranca);
  // Comparação com a Prévia (só no relatório da Folha inteira): Total fatura (com encargos) da Folha − Valor a cobrar da Prévia.
  const comparacao = previa ? linhasComplementarDaPrevia(resumo.totalFatura, cobranca ? cobranca.cobrar : null, previa) : null;
  // Folha Final (Grupo Chama): a soma que justifica o saldo (Adiantamento Folha + Prévia da Folha x Folha Final).
  const justificativa = justificativaFolhaFinal(resumo.competencia, resumo.totalFatura, cobranca ? cobranca.cobrar : resumo.totalFatura, previa ?? PREVIA_VAZIA);
  // Com deduções por colaborador as retenções incidem sobre o valor a cobrar, e com base informada à mão sobre ela (não sobre o Total fatura); o líquido sai delas.
  // Um percentual de ISS digitado à mão troca os 2% padrão e o ISS resultante entra no total das retenções.
  const sobre = calcularRetencoesSobreCobrado(resumo, deducoesCobranca, baseRetencoesInformada, issPercentual);
  const ret = sobre?.retencoes ?? resumo.retencoes;
  return (
    <View wrap={false}>
      <Text style={styles.sectionTitle}>Resumo</Text>
      <View style={styles.summaryGrid}>
        <View style={styles.summaryCol}>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Total de despesas</Text>
            <Text style={styles.summaryValue}>{fmt(resumo.totalDespesas)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Taxa administrativa</Text>
            <Text style={styles.summaryValue}>{fmt(resumo.taxaAdministrativa)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Fatura (despesas + taxa)</Text>
            <Text style={styles.summaryValue}>{fmt(resumo.totalFaturaSemEncargos)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Encargos (PIS/COFINS/ISS/CSLL/IRRF)</Text>
            <Text style={styles.summaryValue}>{fmt(resumo.encargosFatura.total)}</Text>
          </View>
          <View style={styles.summaryRowStrong}>
            <Text style={styles.summaryLabelStrong}>Total fatura (com encargos)</Text>
            <Text style={styles.summaryValueStrong}>{fmt(resumo.totalFatura)}</Text>
          </View>
          {cobranca && (
            <>
              <View style={styles.summaryRowStrong}>
                <Text style={styles.summaryLabelStrong}>Valor a cobrar (soma por colaborador)</Text>
                <Text style={styles.summaryValueStrong}>{fmt(cobranca.cobrar)}</Text>
              </View>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Deduzido (soma das deduções por colaborador)</Text>
                <Text style={styles.summaryValue}>{fmt(cobranca.deduzido)}</Text>
              </View>
              {cobranca.adiantamentos > 0 && (
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>do qual adiantamentos</Text>
                  <Text style={styles.summaryValue}>{fmt(cobranca.adiantamentos)}</Text>
                </View>
              )}
            </>
          )}
          {comparacao && !justificativa && (
            <>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>{comparacao.rotuloPrevia}</Text>
                <Text style={styles.summaryValue}>{fmt(comparacao.previaCobrar)}</Text>
              </View>
              <View style={styles.summaryRowStrong}>
                <Text style={styles.summaryLabelStrong}>{comparacao.rotuloComplementar}</Text>
                <Text style={styles.summaryValueStrong}>{fmt(comparacao.complementar)}</Text>
              </View>
            </>
          )}
        </View>
        <View style={styles.summaryCol}>
          {sobre && (
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>
                {sobre.baseInformada ? "Base das retenções (informada)" : cobranca ? "Base das retenções (valor a cobrar)" : "Base das retenções (Total fatura)"}
              </Text>
              <Text style={styles.summaryValue}>{fmt(sobre.baseRetencoes)}</Text>
            </View>
          )}
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Retenção IRRF (1%)</Text>
            <Text style={styles.summaryValue}>{fmt(ret.irrf)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Retenção CSLL (1%)</Text>
            <Text style={styles.summaryValue}>{fmt(ret.csll)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Retenção COFINS (3%)</Text>
            <Text style={styles.summaryValue}>{fmt(ret.cofins)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Retenção PIS (0,65%)</Text>
            <Text style={styles.summaryValue}>{fmt(ret.pis)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>
              Retenção ISS ({formatarPercentualBr(sobre?.issPercentual ?? PERCENTUAL_ISS_PADRAO)}
              {sobre?.issInformado ? ", informado" : ""})
            </Text>
            <Text style={styles.summaryValue}>{fmt(ret.iss)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Base do INSS (base − VT/VR/VA/Bonif.)</Text>
            <Text style={styles.summaryValue}>{fmt(sobre ? sobre.baseInss : resumo.baseRetencaoInss)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Retenção INSS (11%, s/ VT-VR-VA-Bonif.)</Text>
            <Text style={styles.summaryValue}>{fmt(ret.inss)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Total das retenções</Text>
            <Text style={styles.summaryValue}>{fmt(ret.total)}</Text>
          </View>
          <View style={styles.summaryRowStrong}>
            <Text style={styles.summaryLabelStrong}>Valor líquido a receber</Text>
            <Text style={styles.summaryValueStrong}>{fmt(sobre ? sobre.valorLiquido : resumo.valorLiquido)}</Text>
          </View>
        </View>
      </View>
      {justificativa && (
        <View wrap={false}>
          <Text style={[styles.sectionTitle, { marginTop: 8, marginBottom: 3 }]}>Justificativa do saldo da Folha Final</Text>
          {justificativa.aviso && <Text style={{ fontSize: 7, color: INK_SOFT, marginBottom: 3 }}>{justificativa.aviso}</Text>}
          <View style={{ flexDirection: "row", gap: 10 }}>
            {gruposJustificativa(justificativa.linhas).map((g, gi) => (
              <View key={gi} style={{ flex: 1 }}>
                <Text style={{ fontSize: 8, fontFamily: "Helvetica-Bold", color: ACCENT, marginBottom: 1 }}>{g.titulo}</Text>
                {g.linhas.map((l, i) => (
                  <View key={i} style={l.destaque ? [styles.summaryRowStrong, { paddingVertical: 2 }] : [styles.summaryRow, { paddingVertical: 1.5 }]}>
                    <Text style={[l.destaque ? styles.summaryLabelStrong : styles.summaryLabel, { fontSize: 7 }]}>{l.rotulo}</Text>
                    <Text style={[l.destaque ? styles.summaryValueStrong : styles.summaryValue, { fontSize: l.destaque ? 8 : 7 }]}>{fmt(l.valor ?? 0)}</Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const RUBRICA_COLS: { key: keyof RubricaSomada; label: string; width: string; strong?: boolean }[] = [
  { key: "evento", label: "Evento", width: "16%" },
  { key: "valorBruto", label: "Valor", width: "7%" },
  { key: "inss", label: "INSS", width: "7%" },
  { key: "fgts", label: "FGTS", width: "7%" },
  { key: "provFerias", label: "Prov. Férias", width: "7%" },
  { key: "prov13", label: "Prov. 13º", width: "7%" },
  { key: "encInss", label: "Enc. INSS/Prov.", width: "8%" },
  { key: "encFgts", label: "Enc. FGTS/Prov.", width: "8%" },
  { key: "totalProvisoes", label: "Total Prov.", width: "7%" },
  { key: "despesa", label: "Despesa (BASE)", width: "8%", strong: true },
  { key: "taxaAdm", label: "Taxa Adm", width: "7%" },
  { key: "fatura", label: "Fatura", width: "7%" },
  { key: "impostos", label: "Tributação", width: "7%" },
  { key: "nf", label: "Nota Fiscal", width: "7%", strong: true },
];

function RubricasSection({ resumo }: { resumo: CcustoResumo }) {
  const comImpacto = resumo.rubricas.filter((r) => r.trilha !== "excluido");
  const ocultas = resumo.rubricas.length - comImpacto.length;

  return (
    <View break>
      <Text style={styles.sectionTitle}>Detalhamento por evento</Text>
      <View style={styles.table}>
        <View style={styles.tHeadRow} fixed>
          {RUBRICA_COLS.map((c) => (
            <Text key={c.key} style={[styles.tHeadCell, { width: c.width, textAlign: c.key === "evento" ? "left" : "right" }]}>
              {c.label}
            </Text>
          ))}
        </View>
        {comImpacto.map((r, i) => (
          <View key={r.evento} style={i % 2 === 1 ? styles.tRowAlt : styles.tRow} wrap={false}>
            {RUBRICA_COLS.map((c) =>
              c.key === "evento" ? (
                <Text key={c.key} style={[styles.tCell, { width: c.width }]}>
                  {r.evento}
                </Text>
              ) : (
                <Text key={c.key} style={[c.strong ? styles.tCellStrong : styles.tCellRight, { width: c.width }]}>
                  {fmt(r[c.key] as number)}
                </Text>
              ),
            )}
          </View>
        ))}
        <View style={styles.totalsRow}>
          <Text style={[styles.totalsCell, { width: "16%" }]}>Total</Text>
          <Text style={[styles.totalsCellRight, { width: "7%" }]} />
          <Text style={[styles.totalsCellRight, { width: "7%" }]} />
          <Text style={[styles.totalsCellRight, { width: "7%" }]} />
          <Text style={[styles.totalsCellRight, { width: "7%" }]} />
          <Text style={[styles.totalsCellRight, { width: "7%" }]} />
          <Text style={[styles.totalsCellRight, { width: "8%" }]} />
          <Text style={[styles.totalsCellRight, { width: "8%" }]} />
          <Text style={[styles.totalsCellRight, { width: "7%" }]} />
          <Text style={[styles.totalsCellRight, { width: "8%" }]}>{fmt(resumo.totalDespesas)}</Text>
          <Text style={[styles.totalsCellRight, { width: "7%" }]}>{fmt(resumo.taxaAdministrativa)}</Text>
          <Text style={[styles.totalsCellRight, { width: "7%" }]}>{fmt(resumo.totalFaturaSemEncargos)}</Text>
          <Text style={[styles.totalsCellRight, { width: "7%" }]}>{fmt(sum(comImpacto, (r) => r.impostos))}</Text>
          <Text style={[styles.totalsCellRight, { width: "7%" }]}>{fmt(sum(comImpacto, (r) => r.nf))}</Text>
        </View>
      </View>
      {ocultas > 0 && (
        <Text style={styles.footnote}>
          {ocultas} evento(s) do tipo Desconto/FGTS/INSS não somam faturamento (já refletidos na base do provento) — ver detalhamento de descontos a seguir.
        </Text>
      )}
    </View>
  );
}

function DescontosSection({ resumo }: { resumo: CcustoResumo }) {
  const descontos = resumo.rubricas.filter((r) => r.trilha === "excluido");
  if (descontos.length === 0) return null;

  return (
    <View break>
      <Text style={styles.sectionTitle}>Descontos e linhas informativas</Text>
      <View style={styles.table}>
        <View style={styles.tHeadRow} fixed>
          <Text style={[styles.tHeadCell, { width: "50%" }]}>Evento</Text>
          <Text style={[styles.tHeadCell, { width: "20%" }]}>Tipo</Text>
          <Text style={[styles.tHeadCell, { width: "15%", textAlign: "right" }]}>Lançamentos</Text>
          <Text style={[styles.tHeadCell, { width: "15%", textAlign: "right" }]}>Valor</Text>
        </View>
        {descontos.map((r, i) => (
          <View key={r.evento} style={i % 2 === 1 ? styles.tRowAlt : styles.tRow} wrap={false}>
            <Text style={[styles.tCell, { width: "50%" }]}>{r.evento}</Text>
            <Text style={[styles.tCell, { width: "20%" }]}>{tipoLabel(r.tipo, r.evento)}</Text>
            <Text style={[styles.tCellRight, { width: "15%" }]}>{r.qtdLancamentos}</Text>
            <Text style={[styles.tCellRight, { width: "15%" }]}>{fmt(r.valorBruto)}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.footnote}>
        Descontos (Tipo D/R) são retidos do holerite do colaborador e não reduzem a fatura cobrada do tomador. Linhas informativas (FGTS/INSS) só
        reafirmam um valor já embutido no provento correspondente.
      </Text>
    </View>
  );
}

/** Larguras da tabela de colaboradores; com dedução (percentual e/ou adiantamento) entram 4 colunas e as demais ficam mais estreitas (somam 100% nos dois casos). */
const COLAB_LARGURAS = {
  base: { matricula: "8%", nome: "21%", cc: "6%", admissao: "8%", rescisao: "8%", despesa: "9%", taxaAdm: "8%", fatura: "9%", impostos: "9%", nf: "9%", pct: "0%", adiantamento: "0%", cobrar: "0%", deduzido: "0%" },
  comDeducao: { matricula: "7%", nome: "13%", cc: "4%", admissao: "7%", rescisao: "7%", despesa: "7%", taxaAdm: "6%", fatura: "7%", impostos: "7%", nf: "7%", pct: "4%", adiantamento: "7%", cobrar: "7%", deduzido: "7%" },
} as const;

function ColaboradoresSection({
  resumo,
  ccPorMatricula,
  deducoesCobranca,
  vinculoPorMatricula,
}: {
  resumo: CcustoResumo;
  ccPorMatricula: Map<number, string | null>;
  deducoesCobranca: Map<number, DeducaoColaborador>;
  vinculoPorMatricula: Map<number, VinculoPdf>;
}) {
  const totais = somaCobranca(resumo, deducoesCobranca);
  const comDeducao = totais !== null;
  const w = comDeducao ? COLAB_LARGURAS.comDeducao : COLAB_LARGURAS.base;
  return (
    <View break>
      <Text style={styles.sectionTitle}>Detalhamento por colaborador ({resumo.qtdColaboradores})</Text>
      <View style={styles.table}>
        <View style={styles.tHeadRow} fixed>
          <Text style={[styles.tHeadCell, { width: w.matricula, textAlign: "left" }]}>Matrícula</Text>
          <Text style={[styles.tHeadCell, { width: w.nome, textAlign: "left" }]}>Nome</Text>
          <Text style={[styles.tHeadCell, { width: w.cc, textAlign: "left" }]}>CC</Text>
          <Text style={[styles.tHeadCell, { width: w.admissao, textAlign: "left" }]}>Admissão</Text>
          <Text style={[styles.tHeadCell, { width: w.rescisao, textAlign: "left" }]}>Rescisão</Text>
          <Text style={[styles.tHeadCell, { width: w.despesa, textAlign: "right" }]}>Despesa</Text>
          <Text style={[styles.tHeadCell, { width: w.taxaAdm, textAlign: "right" }]}>Taxa Adm</Text>
          <Text style={[styles.tHeadCell, { width: w.fatura, textAlign: "right" }]}>Fatura</Text>
          <Text style={[styles.tHeadCell, { width: w.impostos, textAlign: "right" }]}>Tributação</Text>
          <Text style={[styles.tHeadCell, { width: w.nf, textAlign: "right" }]}>Nota Fiscal</Text>
          {comDeducao && (
            <>
              <Text style={[styles.tHeadCell, { width: w.pct, textAlign: "right" }]}>% deduzir</Text>
              <Text style={[styles.tHeadCell, { width: w.adiantamento, textAlign: "right" }]}>Adiantam.</Text>
              <Text style={[styles.tHeadCell, { width: w.cobrar, textAlign: "right" }]}>A cobrar</Text>
              <Text style={[styles.tHeadCell, { width: w.deduzido, textAlign: "right" }]}>Deduzido</Text>
            </>
          )}
        </View>
        {resumo.colaboradores.map((c, i) => {
          const deducao = deducoesCobranca.get(c.matricula);
          const cobranca = calcularCobranca(c.nf, deducao?.percentual ?? null, deducao?.adiantamento ?? 0);
          return (
            <View key={c.matricula} style={i % 2 === 1 ? styles.tRowAlt : styles.tRow} wrap={false}>
              <Text style={[styles.tCell, { width: w.matricula }]}>{c.matricula}</Text>
              <Text style={[styles.tCell, { width: w.nome }]}>{c.nome}</Text>
              <Text style={[styles.tCell, { width: w.cc }]}>{ccPorMatricula.get(c.matricula) ?? ""}</Text>
              <Text style={[styles.tCell, { width: w.admissao }]}>{formatarDataBr(vinculoPorMatricula.get(c.matricula)?.admissao) ?? "—"}</Text>
              <Text style={[styles.tCell, { width: w.rescisao }]}>{formatarDataBr(vinculoPorMatricula.get(c.matricula)?.dataDemissao) ?? "—"}</Text>
              <Text style={[styles.tCellRight, { width: w.despesa }]}>{fmt(c.despesa)}</Text>
              <Text style={[styles.tCellRight, { width: w.taxaAdm }]}>{fmt(c.taxaAdm)}</Text>
              <Text style={[styles.tCellRight, { width: w.fatura }]}>{fmt(c.fatura)}</Text>
              <Text style={[styles.tCellRight, { width: w.impostos }]}>{fmt(c.impostos)}</Text>
              <Text style={[styles.tCellStrong, { width: w.nf }]}>{fmt(c.nf)}</Text>
              {comDeducao && (
                <>
                  <Text style={[styles.tCellRight, { width: w.pct }]}>{deducao?.percentual ? `${deducao.percentual.toLocaleString("pt-BR")}%` : "—"}</Text>
                  <Text style={[styles.tCellRight, { width: w.adiantamento }]}>{deducao?.adiantamento ? fmt(deducao.adiantamento) : "—"}</Text>
                  <Text style={[styles.tCellStrong, { width: w.cobrar }]}>{deducao ? fmt(cobranca.cobrar) : "—"}</Text>
                  <Text style={[styles.tCellRight, { width: w.deduzido }]}>{deducao ? fmt(cobranca.deduzido) : "—"}</Text>
                </>
              )}
            </View>
          );
        })}
        <View style={styles.totalsRow}>
          <Text style={[styles.totalsCell, { width: `${parseFloat(w.matricula) + parseFloat(w.nome) + parseFloat(w.cc) + parseFloat(w.admissao) + parseFloat(w.rescisao)}%` }]}>Total</Text>
          <Text style={[styles.totalsCellRight, { width: w.despesa }]}>{fmt(resumo.totalDespesas)}</Text>
          <Text style={[styles.totalsCellRight, { width: w.taxaAdm }]}>{fmt(resumo.taxaAdministrativa)}</Text>
          <Text style={[styles.totalsCellRight, { width: w.fatura }]}>{fmt(resumo.totalFaturaSemEncargos)}</Text>
          <Text style={[styles.totalsCellRight, { width: w.impostos }]}>{fmt(sum(resumo.colaboradores, (c) => c.impostos))}</Text>
          <Text style={[styles.totalsCellRight, { width: w.nf }]}>{fmt(sum(resumo.colaboradores, (c) => c.nf))}</Text>
          {totais && (
            <>
              <Text style={[styles.totalsCellRight, { width: w.pct }]} />
              <Text style={[styles.totalsCellRight, { width: w.adiantamento }]}>{totais.adiantamentos > 0 ? fmt(totais.adiantamentos) : ""}</Text>
              <Text style={[styles.totalsCellRight, { width: w.cobrar }]}>{fmt(totais.cobrar)}</Text>
              <Text style={[styles.totalsCellRight, { width: w.deduzido }]}>{fmt(totais.deduzido)}</Text>
            </>
          )}
        </View>
      </View>
    </View>
  );
}

interface PropsPagina {
  resumo: CcustoResumo;
  regimeLabel?: string | null;
  ccPorMatricula: Map<number, string | null>;
  deducoesCobranca?: Map<number, DeducaoColaborador>;
  colaboradorLabel?: string | null;
  baseRetencoesInformada?: number | null;
  issPercentual?: number | null;
  vinculoPorMatricula?: Map<number, VinculoPdf>;
  previa?: PreviaParaComparar | null;
}

function PaginaFaturamento({
  resumo,
  regimeLabel = null,
  ccPorMatricula,
  deducoesCobranca = new Map<number, DeducaoColaborador>(),
  colaboradorLabel = null,
  baseRetencoesInformada = null,
  issPercentual = null,
  vinculoPorMatricula = new Map<number, VinculoPdf>(),
  previa = null,
}: PropsPagina) {
  // PDF individual: um colaborador só no resumo — mostra a admissão e a rescisão dele no cabeçalho.
  const vinculoIndividual = colaboradorLabel && resumo.colaboradores.length === 1 ? (vinculoPorMatricula.get(resumo.colaboradores[0].matricula) ?? null) : null;
  const geradoEm = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date());

  return (
      <Page size="A4" orientation="landscape" style={styles.page}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>
              {colaboradorLabel ? "Relatório de Faturamento individual" : "Relatório de Faturamento"}
              {regimeLabel ? ` · ${regimeLabel}` : ""}
            </Text>
            <Text style={styles.title}>{colaboradorLabel ?? resumo.ccustoNome}</Text>
            <Text style={styles.subtitle}>
              {colaboradorLabel ? `${resumo.ccustoNome} · ` : ""}Tomador: {resumo.tomadorNome}{trechoCnpjDoCcusto(resumo.ccustoNome)} · Competência {resumo.competencia}
            </Text>
            {vinculoIndividual && (
              <Text style={styles.subtitle}>
                Admissão: {formatarDataBr(vinculoIndividual.admissao) ?? "—"} · Rescisão: {formatarDataBr(vinculoIndividual.dataDemissao) ?? "—"}
                {vinculoIndividual.dataDemissao && vinculoIndividual.motivoDemissao ? ` (${vinculoIndividual.motivoDemissao})` : ""}
              </Text>
            )}
          </View>
          <View style={styles.metaBlock}>
            <Text style={styles.metaLabel}>Gerado em</Text>
            <Text style={styles.metaValue}>{geradoEm}</Text>
            <Text style={styles.metaLabel}>Colaboradores</Text>
            <Text style={styles.metaValue}>{resumo.qtdColaboradores}</Text>
          </View>
        </View>

        <SummarySection resumo={resumo} deducoesCobranca={deducoesCobranca} baseRetencoesInformada={baseRetencoesInformada} issPercentual={issPercentual} previa={previa} />

        <RubricasSection resumo={resumo} />
        <DescontosSection resumo={resumo} />
        <ColaboradoresSection resumo={resumo} ccPorMatricula={ccPorMatricula} deducoesCobranca={deducoesCobranca} vinculoPorMatricula={vinculoPorMatricula} />

        <Footer resumo={resumo} regimeLabel={regimeLabel} />
      </Page>
  );
}

export function FaturamentoPdf(props: PropsPagina) {
  const { resumo, regimeLabel } = props;
  return (
    <Document title={`Faturamento - ${resumo.ccustoNome}${regimeLabel ? ` - ${regimeLabel}` : ""} - ${resumo.competencia}`}>
      <PaginaFaturamento {...props} />
    </Document>
  );
}

/** Vários relatórios individuais (um por colaborador, uma página cada) num único PDF — seleção de colaboradores na tela de Faturamento. */
export function FaturamentoPdfVarios({ titulo, paginas }: { titulo: string; paginas: PropsPagina[] }) {
  return (
    <Document title={titulo}>
      {paginas.map((p, i) => (
        <PaginaFaturamento key={i} {...p} />
      ))}
    </Document>
  );
}
