import { registrationUrl, slugify } from './registration-link';

describe('registration-link', () => {
  it('monta a URL de inscrição a partir da origem', () => {
    expect(registrationUrl('abc', 'https://x.dev')).toBe('https://x.dev/inscricao/abc');
  });

  it('usa a origem atual por padrão', () => {
    expect(registrationUrl('abc')).toBe(`${location.origin}/inscricao/abc`);
  });

  it('gera slug seguro para nome de arquivo', () => {
    expect(slugify('Copa Verão / Etapa 2')).toBe('copa-verao-etapa-2');
    expect(slugify('  ../Açaí??  ')).toBe('acai');
  });
});
