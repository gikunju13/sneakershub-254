ALTER TABLE public.orders
ADD COLUMN source text NOT NULL DEFAULT 'website';

ALTER TABLE public.orders
ADD CONSTRAINT orders_source_check
CHECK (source IN ('website', 'whatsapp'));
