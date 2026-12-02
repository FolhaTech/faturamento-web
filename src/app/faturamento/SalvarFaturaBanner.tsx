"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { lerCcustoSelecionado, observarCcustoSelecionado } from "./ccustoSelecionado";
import { descarregarCamposPendentes } from "./useCamposCompartilhados";

/** Data ISO (vinda do banco) formatada como "dd/mm/aaaa hh:mm", no fuso do navegador. */
function fmtData(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

export function SalvarFaturaBanner({ competencia, salvoEm, aoVivo = false, ccustosSalvos = null }: { competencia: string; salvoEm: string | null; aoVivo?: boolean; ccustosSalvos?: string[] | null }) {
  const router = useRouter();
  // Salva só o centro de custo selecionado na tela (os demais seguem ao vivo). Sem seleção (nenhum centro de custo na tela), salva a competência inteira.
  const selecionado = useSyncExternalStore(observarCcustoSelecionado, lerCcustoSelecionado, () => null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function salvar() {
    setError(null);
    setBusy(true);
    try {
      // O que foi digitado em % a deduzir / adiantamento / base das retenções e ainda está esperando o atraso de gravação vai pro banco
      // antes — a versão salva leva exatamente o que está na tela.
      if (!(await descarregarCamposPendentes())) {
        setError("Ainda há valores digitados que não foram gravados no banco — espere alguns segundos e salve de novo.");
        return;
      }
      const res = await fetch("/api/faturamento/salvar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ competencia, ccustoCodigo: selecionado?.codigo ?? null }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Falha ao salvar.");
        return;
      }
      if (aoVivo) {
        const url = new URL(window.location.href);
        url.searchParams.delete("aoVivo");
        router.replace(url.pathname + url.search, { scroll: false });
      } else {
        router.refresh();
      }
    } catch {
      setError("Falha de rede ao salvar.");
    } finally {
      setBusy(false);
    }
  }

  async function descartar() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/faturamento/salvar?competencia=${encodeURIComponent(competencia)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Falha ao descartar.");
        return;
      }
      router.refresh();
    } catch {
      setError("Falha de rede ao descartar.");
    } finally {
      setBusy(false);
    }
  }

  if (salvoEm) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
        <span>
          <strong>{ccustosSalvos ? `Você salvou ${ccustosSalvos.length} centro(s) de custo desta fatura` : "Você salvou esta fatura"}</strong> em {fmtData(salvoEm)} — {ccustosSalvos ? "os centros de custo salvos estão congelados e os demais seguem ao vivo; os valores salvos estão congelados desse jeito," : "os valores abaixo estão congelados desse jeito,"} só pra você, e não
          mudam sozinhos se editar checkboxes de INSS/FGTS/Provisões, Gross Up ou PLR depois. Cada vez que salvar, os valores de % a deduzir,
          adiantamento e base das retenções também são gravados no banco junto com a versão. Se outro usuário também salvou essa competência,
          a versão dele é independente da sua — veja a timeline abaixo.
        </span>
        <div className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={salvar}
            disabled={busy}
            className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            {busy ? "Salvando…" : selecionado ? "Salvar de novo este centro de custo" : "Salvar de novo com os dados atuais"}
          </button>
          <button
            type="button"
            onClick={descartar}
            disabled={busy}
            className="rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
          >
            Descartar e voltar ao cálculo ao vivo
          </button>
        </div>
        {error && <p className="w-full text-sm text-red-700">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-sm text-neutral-700">
      <span>
        Mostrando o cálculo ao vivo desta competência. Salve a fatura para registrar os valores atuais no histórico{selecionado ? <> — salva só o centro de custo <strong>{selecionado.nome}</strong></> : null}.
      </span>
      <button
        type="button"
        onClick={salvar}
        disabled={busy}
        className="ml-auto shrink-0 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
      >
        {busy ? "Salvando…" : "Salvar fatura desta competência"}
      </button>
      {error && <p className="w-full text-sm text-red-700">{error}</p>}
    </div>
  );
}
