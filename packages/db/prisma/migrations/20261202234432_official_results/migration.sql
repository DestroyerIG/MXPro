-- CreateTable
CREATE TABLE "official_results" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_category_id" UUID NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "revision" INTEGER NOT NULL,
    "officialized_at" TIMESTAMPTZ(3) NOT NULL,
    "officialized_by_id" UUID NOT NULL,
    "reopened_at" TIMESTAMPTZ(3),
    "reopened_by_id" UUID,
    "reopen_reason" TEXT,
    "last_event_received_at" TIMESTAMPTZ(3),
    "event_count" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "official_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "official_results_event_id_day_idx" ON "official_results"("event_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "official_results_event_category_id_day_revision_key" ON "official_results"("event_category_id", "day", "revision");

-- AddForeignKey
ALTER TABLE "official_results" ADD CONSTRAINT "official_results_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "official_results" ADD CONSTRAINT "official_results_event_category_id_event_id_fkey" FOREIGN KEY ("event_category_id", "event_id") REFERENCES "event_categories"("id", "event_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "official_results" ADD CONSTRAINT "official_results_officialized_by_id_fkey" FOREIGN KEY ("officialized_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "official_results" ADD CONSTRAINT "official_results_reopened_by_id_fkey" FOREIGN KEY ("reopened_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
