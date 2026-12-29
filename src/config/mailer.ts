import { createTransport } from 'nodemailer';
import { env } from './env';

interface Email {
  to: string | string[];
  subject: string;
  text: string;
  messageId?: string;
}

// The defaults wait for minutes. A job is retried anyway, so give up sooner.
const transport = createTransport({
  url: env.SMTP_URL,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
});

export async function sendEmail(email: Email): Promise<void> {
  await transport.sendMail({ from: env.EMAIL_FROM, ...email });
}
