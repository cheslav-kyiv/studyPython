import nodemailer from 'nodemailer';

export interface Mail { to: string; subject: string; text: string }
export interface Mailer { send(mail: Mail): Promise<void> }

export function smtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return { send: async (mail) => void (await transport.sendMail({ from, ...mail })) };
}

/** Лише для розробки: друкує лист (і код входу) у термінал. */
export const consoleMailer: Mailer = {
  send: async (mail) => console.log(`\n--- DEV MAIL to ${mail.to}\n${mail.subject}\n${mail.text}\n---`),
};
