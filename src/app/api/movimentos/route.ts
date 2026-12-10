import { NextResponse } from "next/server";
import { getUsuarioAtual } from "@/lib/auth/sessao";
import { aplicarAbatimentoFerias } from "@/lib/calc/abatimentoFerias";
import { calcularLinesAoVivo } from "@/lib/calc/faturaCompetencia";
import { aplicarTipoNaCompetencia, type TipoCompetencia } from "@/lib/calc/tipoCompetencia";
import {
  getColaboradoresPorMatriculas,
  getTomadoresPorCcusto,
  listCcustosCadastrados,
  marcarDemitidosPelosMovimentos,
  salvarValoresRescisao,
  SITUACAO_CADASTRO_PENDENTE,
  SITUACAO_TRABALHANDO,
  upsertColaborador,
  upsertColaboradoresPendentes,
} from "@/lib/repo/colaboradores";
import { listCompetenciasComFaturaSalva } from "@/lib/repo/faturasSalvas";
import {
  countMovimentos,
  countMovimentosPorCompetenciaEMatriculas,
  excluirCompetencia,
  listCompetencias,
  replaceMovimentosPorCompetencia,
} from "@/lib/repo/movimentos";
import { salvarProvisoesMensais } from "@/lib/repo/provisoesMensais";
import { valoresRescisaoPorMatricula } from "@/lib/calc/rescisao";
import { getTomadorPorNome, listTomadores, upsertTomadoresPendentes } from "@/lib/repo/tomadores";
import { ccustoDoNomeDoArquivo, ccustoUnicoDoArquivo, resolverCcustoInformado } from "@/lib/xlsx/ccustoDoNomeArquivo";
import { parseMovimentosFile } from "@/lib/xlsx/parseMovimentos";

export const runtime = "nodejs";
// O upload grava os lançamentos e, na Folha, recalcula a competência inteira pra guardar as provisões —
// leva bem mais que o limite padrão de uma função em arquivos grandes.
export const maxDuration = 60;

/**
 * Exclui a Folha (ou a Prévia) de uma competência inteira — { competencia, confirmar: true }. O `confirmar` é a trava do servidor: o
 * botão da tela só o envia depois do "Confirmar exclusão". Ver excluirCompetencia em repo/movimentos.ts pro que é apagado.
 */
export async function DELETE(request: Request) {
  const usuario = await getUsuarioAtual();
  if (!usuario) return NextResponse.json({ error: "Sessão expirada — faça login de novo." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const competencia = typeof body?.competencia === "string" ? body.competencia.trim() : "";
  if (competencia === "") return NextResponse.json({ error: "Informe a competência." }, { status: 400 });
  if (body?.confirmar !== true) return NextResponse.json({ error: "Exclusão não confirmada." }, { status: 400 });

  try {
    const resultado = await excluirCompetencia(competencia);
    if (resultado.lancamentos === 0) return NextResponse.json({ error: `Não há lançamentos em ${competencia}.` }, { status: 404 });
    console.info(`[movimentos] ${usuario.email} excluiu ${competencia}: ${JSON.stringify(resultado)}`);
    return NextResponse.json(resultado);
  } catch (err) {
    console.error("[movimentos] erro ao excluir competência:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Falha ao excluir." }, { status: 500 });
  }
}

export async function GET() {
  const [competencias, total] = await Promise.all([listCompetencias(), countMovimentos()]);
  return NextResponse.json({ competencias, total });
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const file = formData.get("file");

  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Envie o arquivo no campo "file".' }, { status: 400 });
  }
  const lower = file.name.toLowerCase();
  if (!lower.endsWith(".xlsx") && !lower.endsWith(".xls")) {
    return NextResponse.json({ error: "Formato inválido — envie um arquivo .xlsx ou .xls." }, { status: 400 });
  }

  const tipoRaw = formData.get("tipo");
  const TIPOS_VALIDOS: TipoCompetencia[] = ["previa", "folha", "adiantamento", "previa_folha", "folha_final"];
  const tipo: TipoCompetencia = TIPOS_VALIDOS.find((t) => t === tipoRaw) ?? "previa";

  const buffer = Buffer.from(await file.arrayBuffer());

  let linhas, tomadorNomeArquivo, localTrabalhoPorMatricula;
  try {
    ({ linhas, tomadorNomeArquivo, localTrabalhoPorMatricula } = await parseMovimentosFile(buffer));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Falha ao ler o arquivo.";
    return NextResponse.json({ error: `Não foi possível ler o arquivo: ${message}` }, { status: 422 });
  }

  if (linhas.length === 0) {
    return NextResponse.json({ error: "Nenhum lançamento reconhecido no arquivo." }, { status: 422 });
  }

  // A competência é escolhida pelo usuário no upload (calendário Mês/Ano) — vale pra TODAS as linhas do arquivo,
  // no lugar do que vinha na planilha. Formato do campo: "AAAA-MM" (input type="month"), gravado como "MM/AAAA".
  const competenciaRaw = formData.get("competencia");
  const mesEscolhido = typeof competenciaRaw === "string" ? /^(\d{4})-(\d{2})$/.exec(competenciaRaw.trim()) : null;
  if (!mesEscolhido || Number(mesEscolhido[2]) < 1 || Number(mesEscolhido[2]) > 12) {
    return NextResponse.json({ error: "Escolha a competência (mês/ano) antes de enviar o arquivo." }, { status: 400 });
  }
  const competenciaEscolhida = `${mesEscolhido[2]}/${mesEscolhido[1]}`;

  linhas = linhas.map((l) => ({ ...l, competencia: aplicarTipoNaCompetencia(competenciaEscolhida, tipo) }));

  const competencias = [...new Set(linhas.map((l) => l.competencia))];
  const matriculasPorCompetencia = new Map<string, Set<number>>();
  for (const l of linhas) {
    const set = matriculasPorCompetencia.get(l.competencia) ?? new Set<number>();
    set.add(l.matricula);
    matriculasPorCompetencia.set(l.competencia, set);
  }
  const paresCompetenciaMatriculas = [...matriculasPorCompetencia].map(([competencia, matriculas]) => ({ competencia, matriculas: [...matriculas] }));

  // Subir um arquivo SUBSTITUI só os lançamentos das matrículas que estão nele (ver
  // replaceMovimentosPorCompetencia — não mexe em outro cliente já importado nessa mesma
  // competência) — avisa e pede confirmação só quando isso realmente vai apagar algo que já
  // existia pra essas matrículas, em vez de substituir silenciosamente.
  const confirmar = formData.get("confirmar") === "true";
  if (!confirmar) {
    const [existentesPorCompetencia, competenciasComFaturaSalva] = await Promise.all([
      countMovimentosPorCompetenciaEMatriculas(paresCompetenciaMatriculas),
      listCompetenciasComFaturaSalva(competencias),
    ]);
    const competenciasComDados = competencias
      .filter((c) => (existentesPorCompetencia.get(c) ?? 0) > 0)
      .map((c) => ({ competencia: c, existentes: existentesPorCompetencia.get(c) ?? 0, faturaSalva: competenciasComFaturaSalva.has(c) }));
    if (competenciasComDados.length > 0) {
      return NextResponse.json({ requerConfirmacao: true, competencias: competenciasComDados, novosLancamentos: linhas.length }, { status: 409 });
    }
  }

  // Matrícula do arquivo sem cadastro em Colaboradores: cria um cadastro mínimo (sem Tomador) em vez de só
  // descartar o lançamento — fica visível pra completar, e assim que tiver Cód Serviço entra no faturamento.
  const cadastrosNovos = await upsertColaboradoresPendentes(linhas.map((l) => ({ matricula: l.matricula, nome: l.nome })));

  const matriculasDoArquivo = [...new Set(linhas.map((l) => l.matricula))];
  let colaboradoresDoArquivo = await getColaboradoresPorMatriculas(matriculasDoArquivo);

  // O layout "relatório" (ver parseMovimentos.ts) declara a Empresa no cabeçalho do arquivo e o
  // Centro de Custo ("Local de trabalho") por colaborador. O cabeçalho "Empresa:" só serve de
  // ÚLTIMO recurso pro Tomador: pode ser só a prestadora que administra a folha (ex.: uma
  // agência de RH terceirizando pra vários clientes finais), não quem paga a fatura — ver
  // getTomadoresPorCcusto mais abaixo, que é o sinal preferido.
  let tomadorDoArquivo = null;
  let avisoTomadorArquivo: string | null = null;
  if (tomadorNomeArquivo) {
    const { tomador, ambiguo } = await getTomadorPorNome(tomadorNomeArquivo);
    if (tomador) {
      tomadorDoArquivo = tomador;
    } else {
      avisoTomadorArquivo = ambiguo
        ? `O arquivo indica a Empresa "${tomadorNomeArquivo}", mas há mais de um Tomador cadastrado com esse nome — vínculo automático não realizado, complete o Cód Serviço manualmente.`
        : `O arquivo indica a Empresa "${tomadorNomeArquivo}", mas não encontrei nenhum Tomador cadastrado com esse nome — vínculo automático não realizado.`;
    }
  }

  const matriculasEmOrdem: number[] = [];
  const matriculasVistas = new Set<number>();
  for (const l of linhas) {
    if (!matriculasVistas.has(l.matricula)) {
      matriculasVistas.add(l.matricula);
      matriculasEmOrdem.push(l.matricula);
    }
  }

  // 1ª passada: resolve o Centro de Custo de cada colaborador do arquivo (na ordem em que
  // aparecem nos Movimentos), sem gravar nada ainda.
  //
  // `explicito: true` = o PRÓPRIO arquivo diz esse Ccusto pra essa matrícula (coluna "Local de
  // trabalho" preenchida na linha dela, ou bloco "Centro de Custo:" que cobre ela — ver
  // parseMovimentos.ts) — sinal atual e confiável o bastante pra CORRIGIR um Ccusto já
  // cadastrado, quando o colaborador mudou de obra desde o último upload (senão ele ficava
  // preso pra sempre no Ccusto antigo, mesmo com arquivos novos dizendo outro).
  //
  // `explicito: false` = herdado do cadastro atual ou do colaborador ANTERIOR no arquivo, sem o
  // arquivo confirmar nada pra essa matrícula especificamente — só um palpite (um relatório de
  // folha normalmente vem agrupado por local de trabalho, e quem está logo acima de um
  // colaborador sem Ccusto é o sinal mais confiável disponível nesse caso), nunca sobrescreve um
  // cadastro já preenchido (ver 2ª passada).
  //
  // Sem "Local de trabalho" no arquivo, o NOME do arquivo pode dizer o cliente (ex.: "CARBRINK
  // 092026.xlsx" -> Ccusto "CARBRINK"; "Movimentos cc1130.xls" -> "XP 1130"; "Movimentos xp 1140.xls.xlsx" -> "XP 1140", que ainda
  // não existe mas é da mesma família de XP 1120/XP 1130 e passa a existir, ver ccustoDoNomeArquivo.ts) — também conta como explícito.
  // O centro de custo digitado no upload ("Centro de custo deste arquivo") vale mais que o inferido pelo nome do arquivo.
  const ccustosCadastrados = await listCcustosCadastrados();
  const ccustoInformado = resolverCcustoInformado(String(formData.get("ccusto") ?? ""), ccustosCadastrados);
  const ccustoDoArquivo = ccustoInformado ?? ccustoDoNomeDoArquivo(file.name, ccustosCadastrados);
  const ccustoPorMatricula = new Map<number, { codigo: string; nome: string; explicito: boolean; doNomeDoArquivo?: boolean }>();
  let ultimoCcusto: { codigo: string; nome: string; explicito: boolean; doNomeDoArquivo?: boolean } | null = null;
  for (const matricula of matriculasEmOrdem) {
    const c = colaboradoresDoArquivo.get(matricula);
    if (!c) continue;
    const ccustoVazio = c.dados.cod_ccusto === null || c.dados.cod_ccusto === undefined || String(c.dados.cod_ccusto).trim() === "";
    const localTrabalho = localTrabalhoPorMatricula.get(matricula);
    let ccusto: { codigo: string; nome: string; explicito: boolean; doNomeDoArquivo?: boolean } | null = null;
    if (localTrabalho) {
      ccusto = { codigo: localTrabalho, nome: localTrabalho, explicito: true };
    } else if (ccustoDoArquivo) {
      ccusto = { codigo: ccustoDoArquivo.codigo, nome: ccustoDoArquivo.nome, explicito: true, doNomeDoArquivo: true };
    } else if (!ccustoVazio) {
      ccusto = {
        codigo: String(c.dados.cod_ccusto),
        nome: c.dados.descricao_ccusto ? String(c.dados.descricao_ccusto) : String(c.dados.cod_ccusto),
        explicito: false,
      };
    } else if (ultimoCcusto) {
      ccusto = { codigo: ultimoCcusto.codigo, nome: ultimoCcusto.nome, explicito: false };
    }
    if (ccusto) {
      ccustoPorMatricula.set(matricula, ccusto);
      ultimoCcusto = ccusto;
    }
  }
  // Quem continua sem centro de custo (o primeiro do arquivo não tem "colaborador anterior" pra herdar) fica no centro de custo
  // dos demais, quando todos os outros do arquivo estão no mesmo. Só um palpite (não explícito): preenche cadastro vazio, nunca
  // sobrescreve um centro de custo já cadastrado.
  const ccustoDoGrupo = ccustoUnicoDoArquivo([...ccustoPorMatricula.values()]);
  if (ccustoDoGrupo) {
    for (const matricula of matriculasEmOrdem) {
      if (colaboradoresDoArquivo.has(matricula) && !ccustoPorMatricula.has(matricula)) {
        ccustoPorMatricula.set(matricula, { codigo: ccustoDoGrupo.codigo, nome: ccustoDoGrupo.nome, explicito: false });
      }
    }
  }

  // Descobre, pra cada Centro de Custo envolvido, qual Tomador os colaboradores JÁ CADASTRADOS
  // nesse mesmo Centro de Custo usam — sinal preferido sobre o cabeçalho "Empresa:" do arquivo
  // (ver getTomadoresPorCcusto). Um Centro de Custo ambíguo (mais de um Tomador) ou sem
  // histórico nenhum cai de volta pro cabeçalho "Empresa:".
  const tomadorPorCcusto = await getTomadoresPorCcusto([...ccustoPorMatricula.values()].map((c) => c.nome));
  const tomadoresPorCodigo = new Map((await listTomadores()).map((t) => [t.codigo, t]));

  // 2ª passada: aplica os dois vínculos — Cód Serviço (Tomador) e Centro de Custo. Cód Serviço
  // só é preenchido quando ainda estiver vazio (nunca sobrescrito). Centro de Custo é preenchido
  // quando vazio OU corrigido quando o arquivo diz explicitamente outro Ccusto pra essa matrícula
  // (colaborador mudou de obra) — um Ccusto só herdado (não explícito) nunca sobrescreve.
  const vinculadosAoArquivo: { matricula: number; nome: string }[] = [];
  const ccustoCompletado: { matricula: number; nome: string; ccusto: string }[] = [];
  const ccustoCorrigido: { matricula: number; nome: string; ccustoAntigo: string; ccustoNovo: string }[] = [];
  for (const matricula of matriculasEmOrdem) {
    const c = colaboradoresDoArquivo.get(matricula);
    if (!c) continue;

    const patch: Record<string, string | number> = {};
    if (c.codServico == null) {
      const ccusto = ccustoPorMatricula.get(matricula);
      const porCcusto = ccusto ? tomadorPorCcusto.get(ccusto.nome) : undefined;
      const tomadorResolvido =
        porCcusto && !porCcusto.ambiguo ? (tomadoresPorCodigo.get(porCcusto.codigo) ?? null) : tomadorDoArquivo;
      if (tomadorResolvido) {
        patch.cod_servico = tomadorResolvido.codigo;
        patch.descricao_servico = tomadorResolvido.nome;
        // Cadastro mínimo (ver upsertColaboradoresPendentes) que acabou de ganhar Cód Serviço
        // sozinho: sai do limbo "Cadastro pendente" — senão ficava travado ali pra sempre e
        // nunca entrava em PLR/provisões/informativas fixas (ver engine.ts, que exige
        // situacao === "Trabalhando" pra gerar essas cobranças).
        if (c.situacao === SITUACAO_CADASTRO_PENDENTE) {
          patch.situacao = SITUACAO_TRABALHANDO;
        }
      }
    }

    const ccustoAtual =
      c.dados.cod_ccusto !== null && c.dados.cod_ccusto !== undefined && String(c.dados.cod_ccusto).trim() !== "" ? String(c.dados.cod_ccusto) : null;
    const ccustoResolvido = ccustoPorMatricula.get(matricula);
    if (ccustoResolvido && (ccustoAtual === null || (ccustoResolvido.explicito && ccustoResolvido.codigo !== ccustoAtual))) {
      patch.cod_ccusto = ccustoResolvido.codigo;
      patch.descricao_ccusto = ccustoResolvido.nome;
      if (ccustoAtual !== null) {
        ccustoCorrigido.push({ matricula: c.matricula, nome: c.nome, ccustoAntigo: ccustoAtual, ccustoNovo: ccustoResolvido.nome });
        // Colaborador que mudou de Ccusto pelo nome do arquivo (ex.: caiu em "IPEC" e o arquivo é do
        // "CARBRINK") leva junto o Tomador que os demais desse Ccusto usam, quando não for ambíguo —
        // senão ficava no Tomador do Ccusto antigo. Tomador que ainda não existe vira pendente logo abaixo.
        const porCcusto = ccustoResolvido.doNomeDoArquivo ? tomadorPorCcusto.get(ccustoResolvido.nome) : undefined;
        if (porCcusto && !porCcusto.ambiguo && porCcusto.codigo !== c.codServico) {
          patch.cod_servico = porCcusto.codigo;
          patch.descricao_servico = tomadoresPorCodigo.get(porCcusto.codigo)?.nome ?? ccustoResolvido.nome;
        }
      }
    }
    if (Object.keys(patch).length === 0) continue;

    await upsertColaborador({ matricula: c.matricula, dados: { ...c.dados, ...patch } });
    if (patch.cod_servico) vinculadosAoArquivo.push({ matricula: c.matricula, nome: c.nome });
    if (patch.cod_ccusto && ccustoAtual === null) ccustoCompletado.push({ matricula: c.matricula, nome: c.nome, ccusto: String(patch.descricao_ccusto) });
  }
  if (vinculadosAoArquivo.length > 0 || ccustoCompletado.length > 0 || ccustoCorrigido.length > 0) {
    colaboradoresDoArquivo = await getColaboradoresPorMatriculas(matriculasDoArquivo);
  }

  // Colaborador (novo ou já cadastrado) com Cód Serviço apontando pra um Tomador que ainda não
  // existe: mesma lógica de cadastrosNovos, mas pro lado do Tomador — cria um cadastro mínimo em
  // vez de só descartar o faturamento desse colaborador com aviso.
  const tomadoresNovos = await upsertTomadoresPendentes(
    [...colaboradoresDoArquivo.values()]
      .filter((c) => c.codServico != null)
      .map((c) => ({ codigo: c.codServico!, nomeSugerido: c.descricaoServico })),
  );

  // Precisa rodar ANTES de substituir os lançamentos: devolve ao saldo o que um upload anterior
  // dessa(s) competência(s) já tinha abatido, antes de calcular o abatimento em cima do arquivo novo.
  // Cada lançamento guarda o centro de custo que o colaborador tem AGORA (já com as correções deste arquivo): subir outra competência (ex.: a Prévia
  // de 12 depois da Folha de 11) pode mudar o cadastro do colaborador, mas não o centro de custo das competências já subidas.
  const linhasComCcusto = linhas.map((l) => {
    const dados = colaboradoresDoArquivo.get(l.matricula)?.dados;
    const codigo = dados?.cod_ccusto != null && String(dados.cod_ccusto).trim() !== "" ? String(dados.cod_ccusto) : null;
    return codigo ? { ...l, codCcusto: codigo, descricaoCcusto: dados?.descricao_ccusto ? String(dados.descricao_ccusto) : codigo } : l;
  });
  const linhasComAbatimento = await aplicarAbatimentoFerias(linhasComCcusto);

  await replaceMovimentosPorCompetencia(linhasComAbatimento);

  // Palavra "rescisão" num evento = colaborador demitido: a situação dele no cadastro vira "Demitido" (antes de calcular a Folha abaixo, pra PLR/provisões
  // automáticas já saírem dele).
  const demitidosPelaRescisao = await marcarDemitidosPelosMovimentos([...matriculasVistas]);

  // Folha (fechamento, não Prévia) é a fonte de verdade da provisão de férias/13º de cada
  // colaborador — grava o que o motor calculou pra cada matrícula nessa competência, mês a mês,
  // pra servir de base (soma do acumulado) num cálculo de rescisão depois (ver
  // provisoesMensais.ts). Roda DEPOIS de substituir os lançamentos, pra refletir o arquivo novo.
  // Folha e Folha Final (fechamento): gravam as provisões e o valor de rescisão; as cobranças antecipadas (Prévia, Adiantamento, Prévia da Folha) não.
  if (tipo === "folha" || tipo === "folha_final") {
    for (const competencia of competencias) {
      const { lines } = await calcularLinesAoVivo(competencia);
      const provisoesPorMatricula = new Map<number, { provFerias: number; prov13: number }>();
      for (const l of lines) {
        const acumulado = provisoesPorMatricula.get(l.matricula) ?? { provFerias: 0, prov13: 0 };
        acumulado.provFerias += l.provFerias;
        acumulado.prov13 += l.prov13;
        provisoesPorMatricula.set(l.matricula, acumulado);
      }
      await salvarProvisoesMensais(competencia, provisoesPorMatricula);
      // Valor da rescisão de cada colaborador desta Folha, guardado no cadastro dele (campo "Rescisão") — ver calc/rescisao.ts.
      await salvarValoresRescisao(valoresRescisaoPorMatricula(lines), [...provisoesPorMatricula.keys()]);
    }
  }

  return NextResponse.json({
    importados: linhas.length,
    competencias,
    // Só quem ainda ficou sem Cód Serviço depois do vínculo automático acima precisa de atenção manual.
    cadastrosNovos: cadastrosNovos
      .filter((c) => colaboradoresDoArquivo.get(c.matricula)?.codServico == null)
      .map((c) => ({ matricula: c.matricula, nome: c.nome })),
    vinculadosAoArquivo,
    demitidosPelaRescisao,
    avisoTomadorArquivo,
    ccustoCompletado,
    ccustoCorrigido,
    tomadoresNovos: tomadoresNovos.map((t) => ({ codigo: t.codigo, nome: t.nome })),
  });
}
