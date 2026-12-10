import { differenceMessage, mailtoUrl, whatsappUrl } from './difference-contact';

describe('mensagem da diferença de categoria', () => {
  const contact = {
    pilotName: 'Rafael Menezes',
    pilotEmail: 'rafael@mxpro.test',
    eventName: 'Copa Verão - Etapa 2',
    categoryName: 'MX1',
    amountCents: 5000,
    feeCents: 0,
    pixCopyPaste: '00020101PIX-1',
  };

  it('cumprimenta pelo primeiro nome e traz evento, categoria, valor e o Pix copia e cola', () => {
    const text = differenceMessage(contact);
    expect(text).toContain('Olá, Rafael!');
    expect(text).toContain('Copa Verão - Etapa 2');
    expect(text).toContain('categoria MX1');
    expect(text).toContain('R$ 50,00');
    expect(text).toContain('Pix copia e cola: 00020101PIX-1');
  });

  it('com taxa do Mercado Pago: diferença e total do Pix', () => {
    expect(differenceMessage({ ...contact, amountCents: 5051, feeCents: 51 })).toContain(
      'Falta pagar a diferença de R$ 50,00 (R$ 50,51 no Pix, com a taxa do Mercado Pago).',
    );
  });

  it('WhatsApp sem número, com o texto codificado', () => {
    expect(whatsappUrl('a b&c')).toBe('https://wa.me/?text=a%20b%26c');
  });

  it('WhatsApp com o número da inscrição abre a conversa com o piloto', () => {
    expect(whatsappUrl('a b', '5583999990000')).toBe('https://wa.me/5583999990000?text=a%20b');
  });

  it('e-mail com assunto e corpo codificados', () => {
    expect(mailtoUrl('rafael@mxpro.test', 'Diferença', 'Olá\nPix')).toBe('mailto:rafael%40mxpro.test?subject=Diferen%C3%A7a&body=Ol%C3%A1%0APix');
  });
});
