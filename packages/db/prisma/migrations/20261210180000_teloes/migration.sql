-- CreateTable
CREATE TABLE "screens" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "pairing_code" CHAR(4),
    "pairing_expires_at" TIMESTAMPTZ(3),
    "name" VARCHAR(40),
    "event_id" UUID,
    "category_id" UUID,
    "paired_at" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "screens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "screens_token_hash_key" ON "screens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "screens_pairing_code_key" ON "screens"("pairing_code");

-- CreateIndex
CREATE INDEX "screens_event_id_idx" ON "screens"("event_id");

-- AddForeignKey
ALTER TABLE "screens" ADD CONSTRAINT "screens_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "screens" ADD CONSTRAINT "screens_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Código com 4 números.
ALTER TABLE "screens" ADD CONSTRAINT "screens_pairing_code_format" CHECK ("pairing_code" IS NULL OR "pairing_code" ~ '^[0-9]{4}$');

-- Aguardando (código e validade, sem nome) ou conectada (com nome, sem código).
ALTER TABLE "screens" ADD CONSTRAINT "screens_pairing_state" CHECK (
  ("paired_at" IS NULL AND "pairing_code" IS NOT NULL AND "pairing_expires_at" IS NOT NULL AND "name" IS NULL)
  OR ("paired_at" IS NOT NULL AND "pairing_code" IS NULL AND "pairing_expires_at" IS NULL AND "name" IS NOT NULL)
);
