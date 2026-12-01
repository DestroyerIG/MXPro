-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,
    "user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_created_at_idx" ON "audit_logs"("entity_type", "entity_id", "created_at");

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A auditoria só cresce: o sistema nunca altera nem apaga um registro (docs/arquitetura.md §2.3).
-- Ação e tipo não podem ficar em branco; motivo, quando informado, também não.
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_action_not_blank" CHECK (btrim("action") <> '' AND btrim("entity_type") <> '');
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_reason_not_blank" CHECK ("reason" IS NULL OR btrim("reason") <> '');
