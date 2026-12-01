-- AlterTable
ALTER TABLE "heats" ADD COLUMN     "grid_generated_at" TIMESTAMPTZ(3),
ADD COLUMN     "grid_generated_by_id" UUID,
ADD COLUMN     "grid_method" TEXT,
ADD COLUMN     "grid_seed" INTEGER;

-- CreateTable
CREATE TABLE "grid_positions" (
    "heat_id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "grid_positions_pkey" PRIMARY KEY ("heat_id","position")
);

-- CreateIndex
CREATE INDEX "grid_positions_registration_id_idx" ON "grid_positions"("registration_id");

-- CreateIndex
CREATE UNIQUE INDEX "grid_positions_heat_id_registration_id_key" ON "grid_positions"("heat_id", "registration_id");

-- AddForeignKey
ALTER TABLE "heats" ADD CONSTRAINT "heats_grid_generated_by_id_fkey" FOREIGN KEY ("grid_generated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grid_positions" ADD CONSTRAINT "grid_positions_heat_id_fkey" FOREIGN KEY ("heat_id") REFERENCES "heats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grid_positions" ADD CONSTRAINT "grid_positions_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Posições começam em 1; o método é um dos dois do motor de regras; grid gerado tem data e método juntos.
ALTER TABLE "grid_positions" ADD CONSTRAINT "grid_positions_position_positive" CHECK ("position" > 0);
ALTER TABLE "heats" ADD CONSTRAINT "heats_grid_method_known" CHECK ("grid_method" IS NULL OR "grid_method" IN ('GRID_DRAW', 'GRID_REGISTRATION_ORDER'));
ALTER TABLE "heats" ADD CONSTRAINT "heats_grid_complete" CHECK (("grid_method" IS NULL) = ("grid_generated_at" IS NULL));
ALTER TABLE "heats" ADD CONSTRAINT "heats_grid_seed_only_for_draw" CHECK (("grid_method" = 'GRID_DRAW') = ("grid_seed" IS NOT NULL));
