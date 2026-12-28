import { createTransport } from 'nodemailer';
import { env } from './env';

interface Email {
  to: string;
  subject: string;
  text: string;
}

const transport = createTransport(env.SMTP_URL);

export async function sendEmail(email: Email): Promise<void> {
  await transport.sendMail({ from: env.EMAIL_FROM, ...email });
}
