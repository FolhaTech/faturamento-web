import { NextResponse } from "next/server";
import { getUsuarioAtual } from "@/lib/auth/sessao";
import { calcularLinesAoVivo, calcularPreviaTotalFaturaPorCcusto } from "@/lib/calc/faturaCompetencia";
import { listCampos } from "@/lib/repo/camposFaturamento";
import { descartarFaturaSalva, salvarFatura } from "@/lib/repo/faturasSalvas";
import { listMovimentosByCompetencia } from "@/lib/repo/movimentos";

export const runtime = "nodejs";

/**
 * Congela o cálculo ao vivo da competência pro usuário logado (ver faturasSalvas.ts) — vira uma
 * entrada nova na timeline dessa competência, atribuída a ele; não mexe na versão de outro
 * usuário que já tenha salvo a mesma competência. Quando `competencia` é uma Folha, também
 * congela o total já cobrado na Prévia correspondente QUE ESSE USUÁRIO VÊ (ver
 * calcularPreviaTotalFaturaPorCcusto) — o "complementar a cobrar" mostrado depois não muda mais
 * se a Prévia for editada/reenviada.
 *
 * `ccustoCodigo` (opcional): salva SÓ esse centro de custo — os demais da competência seguem ao vivo (ver salvarFatura/carregarEngineLines).
 * Sem ele, congela a competência inteira.
 */
export async function POST(request: Request) {
  const usuario = await getUsuarioAtual();
  if (!usuario) {
    return NextResponse.json({ error: "Sessão expirada — faça login de novo." }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const competencia = typeof body?.competencia === "string" ? body.competencia : null;
  if (!competencia) {
    return NextResponse.json({ error: "Informe a competência." }, { status: 400 });
  }

  const ccustoCodigo = typeof body?.ccustoCodigo === "string" && body.ccustoCodigo.trim() !== "" ? body.ccustoCodigo : null;

  const movimentos = await listMovimentosByCompetencia(competencia);
  if (movimentos.length === 0) {
    return NextResponse.json({ error: `Nenhum lançamento encontrado para a competência ${competencia}.` }, { status: 404 });
  }

  const [{ lines, warnings }, previaTotalFaturaPorCcusto, campos] = await Promise.all([
    calcularLinesAoVivo(competencia),
    calcularPreviaTotalFaturaPorCcusto(competencia, usuario.email),
    // % a deduzir, adiantamento e base das retenções como estão agora no banco — ficam guardados junto com a versão.
    listCampos(competencia),
  ]);
  if (ccustoCodigo && !lines.some((l) => l.ccustoCodigo === ccustoCodigo)) {
    return NextResponse.json({ error: `O centro de custo ${ccustoCodigo} não tem lançamentos na competência ${competencia}.` }, { status: 404 });
  }
  const fatura = ccustoCodigo
    ? await salvarFatura(
        competencia,
        usuario,
        lines.filter((l) => l.ccustoCodigo === ccustoCodigo),
        warnings,
        previaTotalFaturaPorCcusto.filter((p) => p.ccustoCodigo === ccustoCodigo),
        campos,
        [ccustoCodigo],
      )
    : await salvarFatura(competencia, usuario, lines, warnings, previaTotalFaturaPorCcusto, campos);

  return NextResponse.json({ salvoEm: fatura.salvoEm });
}

/** Descarta a versão ativa do usuário logado — ele volta a ver o cálculo ao vivo dessa competência (fica na timeline, marcada como descartada). Não afeta a versão de outros usuários. */
export async function DELETE(request: Request) {
  const usuario = await getUsuarioAtual();
  if (!usuario) {
    return NextResponse.json({ error: "Sessão expirada — faça login de novo." }, { status: 401 });
  }

  const url = new URL(request.url);
  const competencia = url.searchParams.get("competencia");
  if (!competencia) {
    return NextResponse.json({ error: "Informe a competência." }, { status: 400 });
  }

  await descartarFaturaSalva(competencia, usuario.email);
  return NextResponse.json({ ok: true });
}
