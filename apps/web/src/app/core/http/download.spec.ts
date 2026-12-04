import { fileNameFromDisposition } from './download';

describe('fileNameFromDisposition', () => {
  it('lê filename="…" e filename sem aspas', () => {
    expect(fileNameFromDisposition('attachment; filename="resultado-copa-mx2-2099-03-13-rev2.pdf"')).toBe('resultado-copa-mx2-2099-03-13-rev2.pdf');
    expect(fileNameFromDisposition('attachment; filename=resultado.xlsx')).toBe('resultado.xlsx');
  });

  it("filename*=UTF-8''… vence o filename simples e é decodificado", () => {
    expect(fileNameFromDisposition(`attachment; filename="resultado.pdf"; filename*=UTF-8''resultado-ver%C3%A3o.pdf`)).toBe('resultado-verão.pdf');
  });

  it('sem header, sem nome ou nome que é só caminho: null', () => {
    expect(fileNameFromDisposition(null)).toBeNull();
    expect(fileNameFromDisposition('attachment')).toBeNull();
    expect(fileNameFromDisposition('attachment; filename=""')).toBeNull();
    expect(fileNameFromDisposition('attachment; filename="../"')).toBeNull();
  });

  it('tira pastas do nome (o navegador só aceita o nome do arquivo)', () => {
    expect(fileNameFromDisposition('attachment; filename="../../etc/resultado.pdf"')).toBe('resultado.pdf');
  });
});
