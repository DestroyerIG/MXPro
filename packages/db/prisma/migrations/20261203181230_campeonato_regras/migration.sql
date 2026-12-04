-- CreateEnum
CREATE TYPE "ChampionshipTiebreak" AS ENUM ('COUNTBACK', 'LAST_STAGE');

-- AlterTable
ALTER TABLE "championships" ADD COLUMN     "discard_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tiebreak" "ChampionshipTiebreak" NOT NULL DEFAULT 'COUNTBACK';
