import { type HttpClient, HttpErrorResponse, type HttpResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

/**
 * Baixa um arquivo da API (PDF, planilha). Um `<a href>` simples não serve: a rota exige o cookie de sessão
 * e o interceptor do app, e o download aberto pelo navegador perderia o tratamento de erro.
 * Por isso pedimos o arquivo pelo HttpClient como `Blob`, criamos uma URL temporária (`createObjectURL`)
 * e clicamos num `<a download>` invisível.
 * `observe: 'response'` devolve a resposta inteira (não só o corpo), para lermos o nome do arquivo no
 * `content-disposition`. Sem ele (ex.: header não exposto), vale `fallbackName`.
 */
export async function downloadFile(http: HttpClient, url: string, fallbackName: string): Promise<void> {
  let res: HttpResponse<Blob>;
  try {
    res = await firstValueFrom(http.get(url, { responseType: 'blob', observe: 'response' }));
  } catch (err) {
    throw await withJsonErrorBody(err);
  }
  const objectUrl = URL.createObjectURL(res.body ?? new Blob());
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileNameFromDisposition(res.headers.get('content-disposition')) ?? fallbackName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Liberar a URL na hora cancela o download em alguns navegadores: espera o clique ser processado.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/**
 * Nome do arquivo no `content-disposition`: `filename*=UTF-8''…` (com acento, codificado) vence
 * `filename="…"`. Fica só o nome (sem pastas); nulo se não houver um nome utilizável.
 */
export function fileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      const name = baseName(decodeURIComponent(encoded.replace(/^"|"$/g, '')));
      if (name) return name;
    } catch {
      // Codificação inválida: tenta o `filename` simples.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  return baseName((plain?.[1] ?? plain?.[2] ?? '').trim());
}

function baseName(name: string): string | null {
  const last = name.split(/[\\/]/).pop()?.trim() ?? '';
  return last && last !== '.' && last !== '..' ? last : null;
}

/**
 * Com `responseType: 'blob'`, o corpo de um erro também chega como `Blob`, e o `toApiProblem` não acharia a
 * mensagem da API. Lemos o texto e, se for o JSON `{ code, message }`, devolvemos o erro com o corpo já lido.
 */
async function withJsonErrorBody(err: unknown): Promise<unknown> {
  if (!(err instanceof HttpErrorResponse) || !(err.error instanceof Blob)) return err;
  try {
    const body: unknown = JSON.parse(await err.error.text());
    return new HttpErrorResponse({ error: body, headers: err.headers, status: err.status, statusText: err.statusText, url: err.url ?? undefined });
  } catch {
    return err;
  }
}
