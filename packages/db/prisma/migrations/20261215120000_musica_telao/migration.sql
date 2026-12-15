-- CreateEnum
CREATE TYPE "MusicTrackStatus" AS ENUM ('UPLOADING', 'READY');

-- CreateTable
CREATE TABLE "music_tracks" (
    "id" UUID NOT NULL,
    "title" VARCHAR(80) NOT NULL,
    "path" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "status" "MusicTrackStatus" NOT NULL DEFAULT 'UPLOADING',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "music_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "music_tracks_path_key" ON "music_tracks"("path");

-- AddForeignKey
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Som de cada TV: desligado até alguém ligar no painel.
ALTER TABLE "screens" ADD COLUMN "music_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "music_volume" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN "sound_status" VARCHAR(10);

ALTER TABLE "screens" ADD CONSTRAINT "screens_music_volume_range" CHECK ("music_volume" BETWEEN 0 AND 100);
ALTER TABLE "screens" ADD CONSTRAINT "screens_sound_status_value" CHECK ("sound_status" IS NULL OR "sound_status" IN ('PLAYING', 'BLOCKED', 'ERROR'));
