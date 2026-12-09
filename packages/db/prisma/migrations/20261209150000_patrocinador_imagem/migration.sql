-- Logo de patrocinador enviado como arquivo (mesmas regras da logo do evento, ADR 0012).
-- O endereço https antigo continua valendo nos cadastros existentes: exatamente um dos dois.

-- AlterTable
ALTER TABLE "event_sponsors" ADD COLUMN     "image_id" UUID,
ALTER COLUMN "logo_url" DROP NOT NULL;

-- CreateTable
CREATE TABLE "event_sponsor_images" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "content_type" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "event_sponsor_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "event_sponsor_images_event_id_sha256_key" ON "event_sponsor_images"("event_id", "sha256");

-- CreateIndex
CREATE INDEX "event_sponsors_image_id_idx" ON "event_sponsors"("image_id");

-- AddForeignKey
ALTER TABLE "event_sponsors" ADD CONSTRAINT "event_sponsors_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "event_sponsor_images"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_sponsor_images" ADD CONSTRAINT "event_sponsor_images_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_sponsor_images" ADD CONSTRAINT "event_sponsor_images_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Exatamente um: arquivo enviado ou endereço antigo.
ALTER TABLE "event_sponsors" ADD CONSTRAINT "event_sponsors_logo_source_check" CHECK (("logo_url" IS NULL) <> ("image_id" IS NULL));
