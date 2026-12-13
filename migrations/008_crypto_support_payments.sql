CREATE TABLE IF NOT EXISTS crypto_support_payments (
  provider_order_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  provider_uuid TEXT UNIQUE,
  amount_usd NUMERIC(8,2) NOT NULL CHECK (amount_usd >= 1 AND amount_usd <= 500),
  status TEXT NOT NULL DEFAULT 'creating' CHECK (status IN (
    'creating','process','check','wrong_amount_waiting','wrong_amount','paid','paid_over',
    'cancel','locked','refund_processing','refund_failed','refund_success','failed'
  )),
  checkout_url TEXT,
  provider_status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crypto_support_payments_recent_idx
  ON crypto_support_payments(created_at DESC);
