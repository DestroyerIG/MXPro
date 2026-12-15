import { InjectionToken } from '@angular/core';

/**
 * Envia o arquivo direto para o armazenamento, num endereço temporário criado pela API.
 *
 * Por que XMLHttpRequest e não HttpClient: o app usa o backend `fetch` do Angular, que não informa o progresso do
 * ENVIO. E, fora do HttpClient, um 401 do armazenamento não passa pelo interceptor que encerra a sessão.
 */
export function uploadFile(url: string, file: File, onProgress: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    // O service worker do app atrapalharia o progresso: este parâmetro faz o pedido passar por fora dele.
    xhr.open('PUT', `${url}${url.includes('?') ? '&' : '?'}ngsw-bypass=true`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Envio recusado: HTTP ${xhr.status}`)));
    xhr.onerror = () => reject(new Error('Sem conexão durante o envio.'));
    // Formulário, como faz o cliente oficial do Supabase: é nele que vai o tempo de cache (1 ano). O nome do arquivo é
    // aleatório e o conteúdo nunca muda; sem isto a TV baixaria a mesma música a cada repetição.
    const form = new FormData();
    form.append('cacheControl', '31536000');
    form.append('', new File([file], file.name, { type: 'audio/mpeg' }));
    xhr.send(form);
  });
}

/** InjectionToken: uma função também pode ser injetada; assim o teste troca o envio real por um de mentira. */
export const UPLOAD_FILE = new InjectionToken<typeof uploadFile>('UPLOAD_FILE', { providedIn: 'root', factory: () => uploadFile });
