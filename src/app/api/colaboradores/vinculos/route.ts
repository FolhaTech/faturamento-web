import { NextResponse } from "next/server";
import { atualizarVinculosEmLote, importarColaboradoresEmLote, marcarDemitidosPelosMovimentos } from "@/lib/repo/colaboradores";
import { listMesesEmpregados, ordemDoMes, ordemMaisRecenteEmpregados, salvarEmpregadosDoMes } from "@/lib/repo/empregadosMensal";
import { parseCadastrosEmpregadosFile, parseEmpregadosFile } from "@/lib/xlsx/parseEmpregados";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Meses de Empregados em Excel já guardados (do mais recente pro mais antigo). */
export async function GET() {
  return NextResponse.json({ meses: await listMesesEmpregados() });
}

/** Mês de referência da planilha ("MM/AAAA"): o informado no envio ou, sem ele, o mês atual. */
function mesDeReferencia(formData: FormData): string | null {
  const informado = String(formData.get("mes") ?? "").trim();
  if (informado) return ordemDoMes(informado) === null ? null : informado;
  const agora = new Date();
  return `${String(agora.getMonth() + 1).padStart(2, "0")}/${agora.getFullYear()}`;
}

/**
 * Upload mensal da planilha "Empregados em Excel" do sistema de folha: atualiza a admissão e a rescisão (data e motivo)
 * dos colaboradores já cadastrados, pra aparecerem no Faturamento e nos PDFs. Não altera Tomador, Centro de Custo,
 * situação nem os demais dados do cadastro (ver atualizarVinculosEmLote).
 */
export async function POST(request: Request) {
  const formData = await request.formData();
  const file = formData.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: 'Envie o arquivo no campo "file".' }, { status: 400 });
  const nome = file.name.toLowerCase();
  if (!nome.endsWith(".xls") && !nome.endsWith(".xlsx")) {
    return NextResponse.json({ error: "Formato inválido — envie o arquivo .xls ou .xlsx de Empregados em Excel." }, { status: 400 });
  }

  const mes = mesDeReferencia(formData);
  if (!mes) return NextResponse.json({ error: "Mês de referência inválido — use o formato MM/AAAA." }, { status: 400 });
  const buffer = Buffer.from(await file.arrayBuffer());
  // Guarda a planilha INTEIRA desse mês (nada de outros meses se perde) e só mexe no cadastro atual se este mês for o mais recente enviado.
  const maisRecente = await ordemMaisRecenteEmpregados();
  const aplicarNoCadastroAtual = maisRecente === null || (ordemDoMes(mes) ?? 0) >= maisRecente;
  let mesGuardado = false;
  try {
    const completa = await parseCadastrosEmpregadosFile(buffer);
    if (completa.cadastros.length > 0) {
      await salvarEmpregadosDoMes(mes, completa.cadastros);
      mesGuardado = true;
    }
  } catch (err) {
    console.error("[colaboradores/vinculos] não guardou o mês", err instanceof Error ? err.name : "Erro desconhecido");
  }
  const extra = { mes, mesGuardado, cadastroAtualMantido: !aplicarNoCadastroAtual };

  if (formData.get("modo") === "cadastro") {
    const parsed = await parseCadastrosEmpregadosFile(buffer).catch(() => null);
    if (!parsed) return NextResponse.json({ error: "Não foi possível ler a planilha. Confira se a aba de empregados contém as colunas Cód Epr e Nome." }, { status: 422 });
    if (!parsed.cadastros.length) return NextResponse.json({ error: "Nenhum empregado reconhecido no arquivo." }, { status: 422 });
    try {
      if (!aplicarNoCadastroAtual) return NextResponse.json({ ...extra, criados: 0, atualizados: 0, semAlteracao: parsed.cadastros.length, tomadoresTrocados: [], naoCadastrados: 0, demitidosPelaRescisao: 0, naPlanilha: parsed.cadastros.length, linhasIgnoradas: parsed.linhasIgnoradas, duplicadas: parsed.duplicadas });
      const resultado = await importarColaboradoresEmLote(parsed.cadastros);
      // Quem tem evento de rescisão nos Movimentos continua "Demitido" mesmo que a planilha ainda o traga como "Trabalhando".
      const demitidosPelaRescisao = await marcarDemitidosPelosMovimentos();
      return NextResponse.json({ ...extra, ...resultado, demitidosPelaRescisao: demitidosPelaRescisao.length, naPlanilha: parsed.cadastros.length, linhasIgnoradas: parsed.linhasIgnoradas, duplicadas: parsed.duplicadas });
    } catch (error) {
      console.error("[colaboradores/vinculos] falha ao importar cadastros", error instanceof Error ? error.name : "Erro desconhecido");
      return NextResponse.json({ error: "Não foi possível salvar os cadastros." }, { status: 500 });
    }
  }

  let parsed;
  try {
    parsed = await parseEmpregadosFile(buffer);
  } catch (err) {
    return NextResponse.json({ error: `Não foi possível ler o arquivo: ${err instanceof Error ? err.message : "falha ao ler."}` }, { status: 422 });
  }
  if (parsed.vinculos.length === 0) return NextResponse.json({ error: "Nenhum empregado reconhecido no arquivo." }, { status: 422 });

  try {
    const resultado = aplicarNoCadastroAtual ? await atualizarVinculosEmLote(parsed.vinculos) : { atualizados: 0, semAlteracao: parsed.vinculos.length, naoCadastrados: 0 };
    return NextResponse.json({
      ...extra,
      naPlanilha: parsed.vinculos.length,
      linhasIgnoradas: parsed.linhasIgnoradas,
      duplicadas: parsed.duplicadas,
      ...resultado,
    });
  } catch (err) {
    console.error("[colaboradores/vinculos] erro:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Falha ao salvar." }, { status: 500 });
  }
}
