const crypto = require('crypto');
const db = require('./_lib/db');

function parseBradesco(message) {
  const text = String(message || '').trim();
  const match = text.match(/BRADESCO\s+CART(?:O|Õ)ES:\s*COMPRA\s+APROVADA\s+NO\s+CART(?:A|Ã)O\s+FINAL\s+(\d{4})\s+EM\s+(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})\.\s*VALOR\s+DE\s+R\$\s*([\d.]+,\d{2})\s+(.+?)(?:\s{2,}|\s+)([A-ZÀ-Ú][A-ZÀ-Ú ]+)\.?$/i);
  if (!match) return null;
  const [, last4, day, month, year, hour, minute, rawAmount, merchant, city] = match;
  const amount = Number(rawAmount.replace(/\./g, '').replace(',', '.'));
  const date = year + '-' + month + '-' + day;
  if (!Number.isFinite(amount) || amount <= 0 || Number(month) > 12 || Number(day) > 31 || Number(hour) > 23 || Number(minute) > 59) return null;
  return { last4, date, hour, minute, amount, merchant: merchant.trim().replace(/\s+/g, ' '), city: city.trim().replace(/\s+/g, ' '), description: merchant.trim().replace(/\s+/g, ' ') };
}

function categoryHint(merchant) {
  const value = merchant.toLowerCase();
  if (/mercado|supermercado|padaria|açougue|restaurante|lanchonete|ifood/.test(value)) return 'Alimentação';
  if (/posto|combust|uber|99app|estacionamento|ped[aá]gio/.test(value)) return 'Transporte';
  if (/farm[aá]cia|drogaria|hospital|cl[ií]nica/.test(value)) return 'Saúde e beleza';
  if (/netflix|spotify|prime video|disney/.test(value)) return 'Assinaturas';
  if (/roupa|vestu[aá]rio|shopping/.test(value)) return 'Compras';
  return null;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Método não permitido.' });
  }
  const configuredToken = process.env.SMS_IMPORT_TOKEN;
  const suppliedToken = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!configuredToken || !safeEqual(suppliedToken, configuredToken)) {
    return res.status(401).json({ error: 'Integração SMS não autorizada.' });
  }

  try {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 5000) return res.status(400).json({ error: 'Envie o texto de uma mensagem SMS válida.' });
    const parsed = parseBradesco(message);
    const fingerprint = crypto.createHash('sha256').update(message).digest('hex');

    const existing = await db.query('SELECT id, status, transaction_id FROM public.sms_imports WHERE fingerprint=$1', [fingerprint]);
    if (existing.rowCount) {
      return res.status(200).json({ status: 'duplicate', import_id: existing.rows[0].id, transaction_id: existing.rows[0].transaction_id });
    }

    if (!parsed) {
      const saved = await db.query(
        `INSERT INTO public.sms_imports (fingerprint, raw_message, status, review_reason)
         VALUES ($1,$2,'pending','Formato não reconhecido com segurança') RETURNING id`,
        [fingerprint, message]
      );
      return res.status(202).json({ status: 'needs_review', import_id: saved.rows[0].id, reason: 'Formato não reconhecido com segurança.' });
    }

    let cardMap = {};
    try { cardMap = JSON.parse(process.env.SMS_CARD_MAP || '{}'); } catch (_) {}
    const accountId = cardMap[parsed.last4];
    if (!accountId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(accountId)) {
      const saved = await db.query(
        `INSERT INTO public.sms_imports (fingerprint, raw_message, status, parsed_data, review_reason)
         VALUES ($1,$2,'pending',$3::jsonb,'Cartão final ' || $4 || ' ainda não foi associado a uma conta') RETURNING id`,
        [fingerprint, message, JSON.stringify(parsed), parsed.last4]
      );
      return res.status(202).json({ status: 'needs_review', import_id: saved.rows[0].id, reason: 'Associe o cartão final ' + parsed.last4 + ' a uma conta de cartão de crédito.' });
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const account = await client.query('SELECT id FROM public.accounts WHERE id=$1 AND type=\'credit_card\' AND archived=false FOR SHARE', [accountId]);
      if (!account.rowCount) {
        await client.query(
          `INSERT INTO public.sms_imports (fingerprint, raw_message, status, parsed_data, review_reason)
           VALUES ($1,$2,'pending',$3::jsonb,'A conta associada não existe ou não é cartão de crédito')`,
          [fingerprint, message, JSON.stringify(parsed)]
        );
        await client.query('COMMIT');
        return res.status(202).json({ status: 'needs_review', reason: 'A conta associada ao cartão não foi encontrada ou não é um cartão de crédito.' });
      }
      const categoryName = categoryHint(parsed.merchant);
      const category = categoryName
        ? await client.query('SELECT id FROM public.categories WHERE kind=\'expense\' AND lower(name)=lower($1) LIMIT 1', [categoryName])
        : { rows: [] };
      const transaction = await client.query(
        `INSERT INTO public.transactions
          (kind, description, amount, transaction_date, category_id, account_id, paid, paid_at, payment_method, notes, updated_at)
         VALUES ('expense',$1,$2,$3,$4,$5,true,now(),'credit_card',$6,now())
         RETURNING id`,
        [parsed.description, parsed.amount, parsed.date, category.rows[0]?.id || null, accountId,
          'Importado automaticamente do SMS. Cartão final ' + parsed.last4 + '. ' + parsed.city + '. ' + parsed.hour + ':' + parsed.minute + '.']
      );
      await client.query(
        `INSERT INTO public.sms_imports (fingerprint, raw_message, status, parsed_data, transaction_id)
         VALUES ($1,$2,'created',$3::jsonb,$4)`,
        [fingerprint, message, JSON.stringify(parsed), transaction.rows[0].id]
      );
      await client.query('COMMIT');
      return res.status(201).json({ status: 'created', transaction_id: transaction.rows[0].id, amount: parsed.amount, date: parsed.date, description: parsed.description });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error('Falha ao importar SMS:', error.message);
    return res.status(500).json({ error: 'Não foi possível processar a mensagem SMS.' });
  }
};
