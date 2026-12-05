-- CreateTable
CREATE TABLE "enduro_start_lists" (
    "id" UUID NOT NULL,
    "event_category_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "seed" INTEGER,
    "first_start_at" TIMESTAMPTZ(3) NOT NULL,
    "interval_seconds" INTEGER NOT NULL,
    "riders_per_slot" INTEGER NOT NULL,
    "generated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generated_by_id" UUID,

    CONSTRAINT "enduro_start_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enduro_start_positions" (
    "list_id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "start_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "enduro_start_positions_pkey" PRIMARY KEY ("list_id","position")
);

-- CreateIndex
CREATE UNIQUE INDEX "enduro_start_lists_event_category_id_day_key" ON "enduro_start_lists"("event_category_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "enduro_start_positions_list_id_registration_id_key" ON "enduro_start_positions"("list_id", "registration_id");

-- AddForeignKey
ALTER TABLE "enduro_start_lists" ADD CONSTRAINT "enduro_start_lists_event_category_id_fkey" FOREIGN KEY ("event_category_id") REFERENCES "event_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enduro_start_lists" ADD CONSTRAINT "enduro_start_lists_generated_by_id_fkey" FOREIGN KEY ("generated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enduro_start_positions" ADD CONSTRAINT "enduro_start_positions_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "enduro_start_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enduro_start_positions" ADD CONSTRAINT "enduro_start_positions_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
