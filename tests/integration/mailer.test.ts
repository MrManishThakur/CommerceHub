import { randomUUID } from 'node:crypto';
import { sendEmail } from '../../src/config/mailer';

it('delivers an email to Mailpit', async () => {
  const to = `${randomUUID()}@example.com`;
  await sendEmail({ to, subject: 'Hello', text: 'Body' });

  const res = await fetch(`http://127.0.0.1:8025/api/v1/search?query=to:${to}`);
  const { messages } = (await res.json()) as { messages: { Subject: string }[] };
  expect(messages.map((m) => m.Subject)).toEqual(['Hello']);
});
