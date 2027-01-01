// Відомий приклад формату: CIP-0030/082022 (серія - порядковий номер / ММРРРР).
const FORMAT = /^[A-Z]{2,6}-\d{3,6}\/(0[1-9]|1[0-2])20\d{2}$/;

// Кириличні літери, що виглядають як латинські: «СІР» з української розкладки має працювати.
const LOOKALIKES: Record<string, string> = {
  А: 'A', В: 'B', Е: 'E', І: 'I', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X',
};

/** Нормалізований номер або null, якщо формат хибний. */
export function parseCertificateNumber(input: string): string | null {
  const value = input
    .replace(/\s+/g, '')
    .replace(/[‐-―−]/g, '-')
    .toUpperCase()
    .replace(/[А-ЯІ]/g, (c) => LOOKALIKES[c] ?? c);
  return FORMAT.test(value) ? value : null;
}

/** Для журналів: CIP-****\/082022. */
export const maskCertificateNumber = (number: string) => number.replace(/-\d+\//, '-****/');
