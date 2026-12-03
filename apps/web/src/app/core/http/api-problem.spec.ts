import { HttpErrorResponse } from '@angular/common/http';
import { apiErrorCode, isOfflineError, toApiProblem } from './api-problem';

const OFFLINE = 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
const GENERIC = 'Não foi possível concluir agora. Tente de novo em instantes.';
const res = (status: number, error: unknown) => new HttpErrorResponse({ status, error });

describe('toApiProblem', () => {
  it('sem rede (status 0): sem conexão', () => {
    expect(toApiProblem(res(0, new ProgressEvent('error'))).message).toBe(OFFLINE);
  });

  it('service worker sem rede (504 sem corpo, ou corpo que não é JSON da API): sem conexão', () => {
    expect(toApiProblem(res(504, null)).message).toBe(OFFLINE);
    expect(toApiProblem(res(504, '')).message).toBe(OFFLINE);
    expect(toApiProblem(res(504, '<html>Gateway Timeout</html>')).message).toBe(OFFLINE);
    expect(isOfflineError(res(504, null))).toBe(true);
  });

  it('504 com corpo da API ({ code, message }) e outros 5xx: mensagem genérica', () => {
    expect(toApiProblem(res(504, { code: 'UPSTREAM', message: 'x' })).message).toBe(GENERIC);
    expect(toApiProblem(res(500, null)).message).toBe(GENERIC);
    expect(isOfflineError(res(500, null))).toBe(false);
  });

  it('4xx da API: mensagem e campos da API', () => {
    const problem = toApiProblem(res(400, { code: 'VALIDATION_ERROR', message: 'Confira.', details: [{ field: 'name', message: 'Informe.' }] }));
    expect(problem).toEqual({ message: 'Confira.', fields: { name: 'Informe.' } });
  });
});

describe('apiErrorCode', () => {
  it('lê o código do corpo da API; sem corpo da API, nulo', () => {
    expect(apiErrorCode(res(409, { code: 'UNRESOLVED_PASSES', message: 'Há passagens.' }))).toBe('UNRESOLVED_PASSES');
    expect(apiErrorCode(res(0, new ProgressEvent('error')))).toBeNull();
    expect(apiErrorCode(new Error('x'))).toBeNull();
  });
});
