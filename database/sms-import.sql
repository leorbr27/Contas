-- Contas: fila e deduplicação de importações SMS.
-- Execute uma única vez no SQL Editor do Neon (idempotente).
CREATE TABLE IF NOT EXISTS public.sms_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint char(64) NOT NULL UNIQUE,
  raw_message text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','created','ignored')),
  parsed_data jsonb,
  review_reason text,
  transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);
CREATE INDEX IF NOT EXISTS sms_imports_status_created_idx
  ON public.sms_imports(status, created_at DESC);
