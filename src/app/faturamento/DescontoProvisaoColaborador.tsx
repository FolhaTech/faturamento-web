"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { baseFeriasGozadas, creditoReserva, mesReserva, saldoReserva, PERIODO_FOLHA, type ReservaTipo } from "@/lib/calc/reservasFaturadas";
import { hojeSaoPaulo, saldoDiasFerias, type DiasGozados } from "@/lib/calc/diasFerias";
import type { consultarReservas } from "@/lib/repo/reservasFaturadas";

type Historico = Awaited<ReturnType<typeof consultarReservas>>;
const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const valor = (n: number) => moeda.format(n / 100);
const rotulos = { ferias: "Férias + 1/3", terco: "13º salário", aviso: "Aviso prévio" } as const;
const tipos = Object.keys(rotulos) as ReservaTipo[];
const campo = "min-h-11 rounded-md border border-neutral-300 px-2 text-sm";
const botao = "min-h-11 rounded-md border border-neutral-400 px-3 text-sm font-medium hover:bg-neutral-100 disabled:opacity-50";
const exibirMes = (m: number) => String(m % 12 + 1).padStart(2, "0") + "/" + Math.floor(m / 12);

export function DescontoProvisaoColaborador({ matricula, competencia, admissao = null, dataDemissao, diasGozadosIniciais, consultarSemFolha = false }: { matricula: number; competencia: string | null; admissao?: string | null; dataDemissao?: string | null; diasGozadosIniciais?: DiasGozados[]; consultarSemFolha?: boolean }) {
  const router = useRouter();
  const [dados, setDados] = useState<Historico | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [diasInformados, setDiasInformados] = useState("");
  const [edicaoDias, setEdicaoDias] = useState<{ id: string; mes: number; dias: string; chave: string } | null>(null);
  const [mesLancamento, setMesLancamento] = useState(() => {
    const m = competencia ? mesReserva(competencia) : null;
    return m === null ? hojeSaoPaulo().slice(0, 7) : Math.floor(m / 12) + "-" + String(m % 12 + 1).padStart(2, "0");
  });
  const chaveLancamento = useRef<string | null>(null);
  const [periodoEscolhido, setPeriodoEscolhido] = useState("");
  const [hoje, setHoje] = useState(hojeSaoPaulo);
  useEffect(() => {
    const timer = window.setInterval(() => setHoje(hojeSaoPaulo()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const diasDaFolha = dados?.diasGozados.find((d) => d.mes === (competencia ? mesReserva(competencia) : null))?.dias ?? 0;
  const mes = competencia ? mesReserva(competencia) : null;
  const podeLancar = mes !== null && !competencia?.endsWith(" (Prévia)");
  if (!podeLancar && !consultarSemFolha) return null;
  const mesDemissao = dataDemissao?.includes("-") ? dataDemissao.slice(5, 7) + "/" + dataDemissao.slice(0, 4) : dataDemissao?.slice(3);
  const rescisao = mes !== null && mesDemissao === exibirMes(mes);
  const periodos = [...new Set(dados?.cobrancas.filter((c) => mes !== null && c.mes <= mes && c.ferias > 0).map((c) => c.periodo))];
  const periodo = periodoEscolhido || (periodos.includes(PERIODO_FOLHA) ? PERIODO_FOLHA : periodos[0] ?? "");
  const saldoDias = saldoDiasFerias(admissao, dataDemissao ?? null, dados?.diasGozados ?? diasGozadosIniciais ?? [], hoje);
  const endpoint = "/api/faturamento/desconto-provisao";

  async function atualizar(body?: Record<string, unknown>) {
    setOcupado(true);
    setErro("");
    try {
      const resposta = await fetch(body ? endpoint : endpoint + "?matricula=" + matricula, body ? {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, matricula, competencia: body.competencia ?? competencia }),
      } : undefined);
      const resultado = await resposta.json();
      if (!resposta.ok) throw new Error(resultado.error ?? "Não foi possível consultar o histórico.");
      setDados(resultado);
      if (body?.tipo === "dias-gozados") {
        setDiasInformados("");
        setEdicaoDias(null);
        chaveLancamento.current = null;
      }
      if (body) router.refresh();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Falha ao consultar as reservas.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-neutral-200 bg-white p-4 text-sm text-neutral-900">
      <h4 className="font-semibold">Reservas cobradas e abatimentos</h4>
      {!dados && <button type="button" className={botao} disabled={ocupado} onClick={() => atualizar()}>Consultar reservas</button>}
      {consultarSemFolha && <div className="space-y-2 rounded border border-neutral-200 p-3">
        <h5 className="font-medium">Dias de férias até {hoje.split("-").reverse().join("/")}</h5>
        <dl className="grid gap-2 sm:grid-cols-3">
          <div><dt>Acumulados</dt><dd className="font-semibold">{saldoDias.acumulados?.toLocaleString("pt-BR") ?? "Admissão não informada"}</dd></div>
          <div><dt>Gozados na Folha</dt><dd className="font-semibold">{saldoDias.utilizados.toLocaleString("pt-BR")}</dd></div>
          <div><dt>Saldo em dias</dt><dd className="font-semibold">{saldoDias.saldo?.toLocaleString("pt-BR") ?? "—"}</dd></div>
        </dl>
        <p className="text-neutral-600">2,5 dias no mês da admissão e a cada mês completo de vínculo, até o desligamento.</p>
        {saldoDias.historico.length > 0 ? <>
          <p className="font-medium">Dias gozados por competência</p>
          <ul>{saldoDias.historico.map((d) => {
            const manual = dados?.lancamentosDias.find((l) => l.mes === d.mes && !l.corrigido);
            return <li key={d.mes} className="flex flex-wrap items-center gap-2">
              <span>{exibirMes(d.mes)} · {d.dias.toLocaleString("pt-BR")} dias{d.manual ? " · informado manualmente" : ""}</span>
              {manual && <a className="text-emerald-700 underline" href={"#dias-gozados-" + manual.id} onClick={() => setEdicaoDias({ id: manual.id, mes: manual.mes, dias: String(manual.dias), chave: crypto.randomUUID() })}>Editar lançamento</a>}
            </li>;
          })}</ul>
        </> : <p className="text-neutral-600">Nenhum dia de férias registrado na Folha.</p>}
      </div>}
      {dados && <>
            <form className="space-y-2 rounded border border-neutral-200 p-3" onSubmit={(event) => {
              event.preventDefault();
              if (diasInformados.trim() && mesLancamento) {
                chaveLancamento.current ??= crypto.randomUUID();
                void atualizar({ tipo: "dias-gozados", competencia: mesLancamento.slice(5, 7) + "/" + mesLancamento.slice(0, 4) + " (Folha)", dias: Number(diasInformados), chave: chaveLancamento.current });
              }
            }}>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Mês em que gozou as férias
                <input type="month" className={campo} required value={mesLancamento} disabled={ocupado} onChange={(event) => { setMesLancamento(event.target.value); chaveLancamento.current = null; }} />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Dias gozados a adicionar
                <input type="number" className={campo} min="0.5" max="31" step="0.5" required value={diasInformados} disabled={ocupado} onChange={(event) => { setDiasInformados(event.target.value); chaveLancamento.current = null; }} />
              </label>
              <p className="text-xs text-neutral-600">Escolha qualquer mês, mesmo sem registro na Folha. Cada lançamento soma dias ao histórico. Abatimentos posteriores já registrados ficam preservados.</p>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={botao} disabled={ocupado}>Lançar dias gozados</button>

              </div>
            </form>
        {mes === null ? <p className="text-neutral-600">Selecione uma competência de Folha para lançar créditos.</p> : <>
          <p className="text-neutral-600">Férias e 13º vêm das provisões da Folha e consideram os abatimentos já registrados. O aviso prévio usa o histórico de faturas salvas. O crédito aplicado entra no cálculo ao vivo; versões salvas precisam ser atualizadas.</p>
          {!podeLancar && <p className="text-neutral-600">Selecione uma competência de Folha para lançar créditos.</p>}
          <div className="grid gap-3 lg:grid-cols-3">
            {tipos.map((tipo) => {
              const atual = dados.usos.find((u) => u.tipo === tipo && u.mes === mes && !u.retirado);
              const periodoAplicado = tipo === "ferias" && rescisao ? "*" : periodo;
              // O crédito automático deste mês e tipo sai do cálculo: o "Aplicar" o substitui pelo valor aplicado à mão (ver alterarReserva).
              const usos = [...dados.usos.filter((u) => !u.retirado && !(u.automatico && u.mes === mes && u.tipo === tipo)), ...dados.manuais];
              const saldo = saldoReserva(dados.cobrancas, usos, mes, tipo, periodoAplicado);
              const manual = dados.manuais.some((u) => u.tipo === tipo && u.mes === mes);
              const quitar = tipo !== "ferias" || rescisao;
              const base = quitar ? saldo : baseFeriasGozadas(dados.cobrancas, usos, mes, periodoAplicado, saldoDias.acumulados ?? 0);
              const sugestao = creditoReserva(base, diasDaFolha, quitar);
              const mostrarSaldoAposFerias = tipo === "ferias" && !rescisao && diasDaFolha > 0;
              const abatidoNoMes = mostrarSaldoAposFerias
                ? usos.filter((u) => u.tipo === "ferias" && u.mes === mes && (!u.periodo || u.periodo === periodoAplicado))
                    .reduce((total, u) => total + u.valor, 0)
                : 0;
              const elegivel = tipo === "ferias" || rescisao || (tipo === "terco" && mes % 12 === 11);
              return <div className="space-y-2 rounded border border-neutral-200 p-3" key={tipo}>
                <h5 className="font-medium">{rotulos[tipo]}</h5>
                {tipo === "ferias" && rescisao && <p>Quitação dos períodos de férias deste vínculo.</p>}
                {tipo === "ferias" && !rescisao && <>
                  <label className="flex flex-col gap-1">Período de férias
                    <select className={campo} value={periodo} onChange={(e) => setPeriodoEscolhido(e.target.value)}>
                      {periodos.length === 0 && <option value="">Sem provisões de férias</option>}
                      {periodos.map((p) => <option key={p} value={p}>{p === PERIODO_FOLHA ? "Histórico da Folha" : p}</option>)}
                    </select>
                  </label>
                  <p>Dias gozados na Folha de {exibirMes(mes)}: <strong>{diasDaFolha.toLocaleString("pt-BR")}</strong></p>
                  {diasDaFolha > 0 && (sugestao > 0 ? (
                    <p>Reserva anterior ao mês ÷ dias disponíveis antes do abatimento × dias gozados: <strong>{valor(base.saldo)} ÷ {base.dias.toLocaleString("pt-BR")} dias × {diasDaFolha.toLocaleString("pt-BR")} dias = {valor(sugestao)}</strong></p>
                  ) : <p>Confira a data de admissão, o saldo anterior e os dias acumulados para calcular o crédito.</p>)}
                </>}
                {tipo === "aviso" && <p>De {exibirMes(mes - 12)} a {exibirMes(mes - 1)}.</p>}
                {tipo === "terco" && <p>Exercício de {Math.floor(mes / 12)}.</p>}
                {mostrarSaldoAposFerias ? (
                  <p>Saldo: <strong>{valor(base.saldo)} − {valor(abatidoNoMes)} = {valor(base.saldo - abatidoNoMes)}</strong></p>
                ) : <>
                  <p>Cobrado: {valor(saldo.cobrado)} · Usado: {valor(saldo.usado)}</p>
                  <p>Saldo: <strong>{valor(saldo.saldo)}</strong></p>
                </>}
                {atual && <p>{atual.automatico ? "Crédito automático" : "Crédito"} em {atual.competencia}: <strong>{valor(atual.valor)}</strong></p>}
                {atual && podeLancar && !atual.automatico && atual.competencia === competencia && <button type="button" className={botao} disabled={ocupado} onClick={() => atualizar({ tipo: "retirar", reserva: tipo })}>Retirar crédito</button>}
                {!atual && manual && <p>Já há um abatimento neste mês.</p>}
                {!atual && !elegivel && <p>{tipo === "aviso" ? "Disponível no mês do desligamento." : "Disponível em dezembro ou na rescisão."}</p>}
                {podeLancar && <button type="button" className={botao} disabled={ocupado || manual || !elegivel || sugestao <= 0 || (atual !== undefined && !atual.automatico)} onClick={() => atualizar({ tipo: "aplicar", reserva: tipo, periodo: periodoAplicado, esperado: sugestao })}>Aplicar {valor(sugestao)}</button>}
              </div>;
            })}
          </div>
        </>}
        <details open={mes === null || edicaoDias !== null ? true : undefined}>
          <summary className="cursor-pointer py-2 font-medium">Histórico de cobranças e créditos</summary>
          <HistoricoReservas dados={dados} />
          {dados.lancamentosDias.length > 0 && <div className="space-y-2 border-t border-neutral-200 pt-3">
            <h5 className="font-medium">Lançamentos manuais de dias gozados</h5>
            <ul className="space-y-2">{dados.lancamentosDias.map((lancamento) => <li id={"dias-gozados-" + lancamento.id} key={lancamento.id} className="rounded border border-neutral-200 p-2">
              <p>{exibirMes(lancamento.mes)} · +{lancamento.dias.toLocaleString("pt-BR")} dias · {lancamento.usuario} · {new Date(lancamento.registradoEm).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</p>
              {lancamento.corrigido ? <p className="text-neutral-500">Valor anterior corrigido</p> : edicaoDias?.id === lancamento.id ? (
                <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(event) => {
                  event.preventDefault();
                  void atualizar({ tipo: "dias-gozados", competencia: exibirMes(edicaoDias.mes) + " (Folha)", id: edicaoDias.id, dias: Number(edicaoDias.dias), chave: edicaoDias.chave });
                }}>
                  <label className="flex flex-col gap-1">Dias gozados
                    <input className={campo} type="number" min="0" max="31" step="0.5" required disabled={ocupado} value={edicaoDias.dias} onChange={(event) => setEdicaoDias({ ...edicaoDias, dias: event.target.value, chave: crypto.randomUUID() })} />
                  </label>
                  <button className={botao} disabled={ocupado}>Salvar correção</button>
                  <button type="button" className={botao} disabled={ocupado} onClick={() => setEdicaoDias(null)}>Cancelar</button>
                </form>
              ) : <button type="button" className={botao} disabled={ocupado} onClick={() => setEdicaoDias({ id: lancamento.id, mes: lancamento.mes, dias: String(lancamento.dias), chave: crypto.randomUUID() })}>Editar</button>}
            </li>)}</ul>
          </div>}
        </details>
      </>}
      {ocupado && <p role="status">Atualizando reservas…</p>}
      {erro && <p role="alert" className="text-red-700">{erro}</p>}
    </div>
  );
}

function HistoricoReservas({ dados }: { dados: Historico }) {
  const meses = [...new Set([...dados.cobrancas, ...dados.usos, ...dados.manuais].map((item) => item.mes))]
    .sort((a, b) => b - a);
  if (!meses.length) return <p>Nenhum registro confirmado.</p>;

  // No quadro de movimentação, o "Crédito retirado de Férias" também sai do saldo: Saldo para o próximo mês = Saldo anterior − crédito.
  // Se o mês já tem crédito ativo do mesmo período, só ele vale; entre os retirados fica o mais recente (dados.usos vem do mais novo pro mais antigo).
  const chaveCredito = (c: { mes: number; periodo: string }) => c.mes + "|" + c.periodo;
  const feriasAtivas = new Set(dados.usos.filter((c) => !c.retirado && c.tipo === "ferias").map(chaveCredito));
  const feriasRetiradas = new Map<string, (typeof dados.usos)[number]>();
  for (const c of dados.usos) {
    if (c.retirado && c.tipo === "ferias" && !feriasAtivas.has(chaveCredito(c)) && !feriasRetiradas.has(chaveCredito(c))) feriasRetiradas.set(chaveCredito(c), c);
  }
  const abatimentosAtivos = [...dados.usos.filter((credito) => !credito.retirado), ...feriasRetiradas.values(), ...dados.manuais];

  // A provisão do mês anterior NÃO entra no "Saldo anterior" quando aquele mês teve férias abatidas: o mês seguinte abre com o
  // mesmo "Saldo para o próximo mês" dele (anterior − abatido). Nos demais meses o saldo acumula normalmente.
  const abatidoEm = (mes: number) => abatimentosAtivos.filter((u) => u.tipo === "ferias" && u.mes === mes).reduce((total, u) => total + u.valor, 0);
  const saldoAnteriorDe = (mes: number) => {
    const saldo = saldoReserva(dados.cobrancas, abatimentosAtivos, mes - 1, "ferias", "*").saldo;
    if (abatidoEm(mes - 1) <= 0) return saldo;
    const provisaoMesAnterior = saldoReserva(dados.cobrancas, abatimentosAtivos, mes - 1, "ferias", "*").cobrado - saldoReserva(dados.cobrancas, abatimentosAtivos, mes - 2, "ferias", "*").cobrado;
    return Math.max(0, saldo - provisaoMesAnterior);
  };

  return (
    <ul className="divide-y divide-neutral-200">
      {meses.map((mes) => {
        const cobranca = dados.cobrancas.find((item) => item.mes === mes);
        const creditos = dados.usos.filter((item) => item.mes === mes);
        const abatimentos = dados.manuais.filter((item) => item.mes === mes);
        const abertura = saldoReserva(dados.cobrancas, abatimentosAtivos, mes - 1, "ferias", "*");
        const fechamento = saldoReserva(dados.cobrancas, abatimentosAtivos, mes, "ferias", "*");
        const provisionado = fechamento.cobrado - abertura.cobrado;
        const abatido = fechamento.usado - abertura.usado;
        const saldoAnterior = saldoAnteriorDe(mes);
        return (
          <li key={mes} className="space-y-1 py-2">
            <p className="font-semibold">{exibirMes(mes)}</p>
            {cobranca && (
              <p>{cobranca.referencia} · Férias {valor(cobranca.ferias)}
                {cobranca.periodo && cobranca.periodo !== PERIODO_FOLHA && " (" + cobranca.periodo + ")"}
                {" · 13º " + valor(cobranca.terco) + " · Aviso " + valor(cobranca.aviso)}
              </p>
            )}
            {(provisionado !== 0 || abatido !== 0) && (
              <dl aria-label="Movimentação da reserva de férias" className="grid grid-cols-2 gap-2 rounded bg-neutral-50 p-2 sm:grid-cols-4">
                <div><dt>Saldo anterior</dt><dd>{valor(saldoAnterior)}</dd></div>
                <div><dt>Férias provisionadas no mês</dt><dd>{valor(provisionado)}</dd></div>
                <div><dt>Férias abatidas no mês</dt><dd>{valor(abatido)}</dd></div>
                <div><dt>Saldo para o próximo mês</dt><dd className="font-semibold">{valor(Math.max(0, saldoAnterior - abatido))}</dd></div>
              </dl>
            )}
            {creditos.map((credito, indice) => (
              <p key={indice}>
                {credito.retirado ? "Crédito retirado" : credito.automatico ? "Crédito automático" : "Crédito"} de {rotulos[credito.tipo]}: {valor(credito.valor)}
                {credito.periodo && " · " + (credito.periodo === "*" ? "Rescisão" : credito.periodo === PERIODO_FOLHA ? "Histórico da Folha" : credito.periodo) + " · " + credito.dias + " dias"}
              </p>
            ))}
            {abatimentos.map((abatimento) => (
              <p key={abatimento.tipo}>Abatimento anterior de {rotulos[abatimento.tipo]}: {valor(abatimento.valor)}</p>
            ))}
          </li>
        );
      })}
    </ul>
  );
}
