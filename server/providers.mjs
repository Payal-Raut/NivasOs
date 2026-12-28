/**
 * Production provider adapters for NivasOS (WhatsApp/SMS OTP dispatch & UPI intent links).
 * Uses real outbound HTTP webhooks when configured via env, and structured local fallback otherwise.
 */

export async function dispatchNotification({ channel, phone, template, message, metadata = {} }) {
  const webhookUrl = process.env.NIVAS_NOTIFY_WEBHOOK_URL;
  if (webhookUrl) {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.NIVAS_NOTIFY_API_KEY
            ? { Authorization: `Bearer ${process.env.NIVAS_NOTIFY_API_KEY}` }
            : {})
        },
        body: JSON.stringify({ channel, phone, template, message, metadata })
      });
      return { delivered: res.ok, provider: 'webhook', status: res.status };
    } catch (err) {
      return { delivered: false, provider: 'webhook', error: err.message };
    }
  }

  return {
    delivered: true,
    provider: 'local_sandbox',
    channel,
    template
  };
}

export function buildUpiPaymentIntent({ payeeVpa, payeeName, amount, receiptNote }) {
  const vpa = payeeVpa || process.env.NIVAS_UPI_VPA || 'nivasos@okaxis';
  const name = payeeName || 'NivasOS Property Escrow';
  const params = new URLSearchParams({
    pa: vpa,
    pn: name,
    am: Number(amount || 0).toFixed(2),
    cu: 'INR',
    tn: String(receiptNote || 'Monthly Rent').slice(0, 60)
  });
  return `upi://pay?${params.toString()}`;
}
