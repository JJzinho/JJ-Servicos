// Também reconhece contatos antigos que já incluíam o código do Brasil.
export function localPhone(value = '') {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.startsWith('55') && (digits.length === 12 || digits.length === 13)
    ? digits.slice(2)
    : digits;
}

export function whatsappPhone(value) {
  const digits = localPhone(value);
  return /^\d{10,11}$/.test(digits) ? '55' + digits : '';
}
