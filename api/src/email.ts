export type EmailSender = { send(to: string, body: string): Promise<void> };

const mask = (address: string): string => {
  const at = address.lastIndexOf('@');
  return at <= 0 ? '***' : `${address.slice(0, 1)}***${address.slice(at)}`;
};

// Log-only sender: no mail provider is chosen yet. A real one implements EmailSender and replaces this.
export const logEmailSender: EmailSender = {
  send(to, body) {
    console.log(JSON.stringify({ event: 'email_sent', provider: 'log', to: mask(to), body }));
    return Promise.resolve();
  },
};
