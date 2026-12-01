export type SmsSender = { send(to: string, body: string): Promise<void> };

export type SmsNotice = { incident_id: number; to_name: string; phone: string | null; body: string };

const mask = (phone: string): string => `${'*'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`;

// Log-only sender: no provider is chosen yet. A real one implements SmsSender and replaces this.
export const logSmsSender: SmsSender = {
  send(to, body) {
    console.log(JSON.stringify({ event: 'sms_sent', provider: 'log', to: mask(to), body }));
    return Promise.resolve();
  },
};

// Never throws: a failed or skipped text is logged and dropped (no retries).
export async function dispatchSms(sender: SmsSender, notice: SmsNotice): Promise<void> {
  if (!notice.phone) {
    console.log(
      JSON.stringify({
        event: 'sms_skipped',
        reason: 'no_phone',
        incident_id: notice.incident_id,
        to_name: notice.to_name,
      }),
    );
    return;
  }
  try {
    await sender.send(notice.phone, notice.body);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'sms_failed',
        incident_id: notice.incident_id,
        to_name: notice.to_name,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
