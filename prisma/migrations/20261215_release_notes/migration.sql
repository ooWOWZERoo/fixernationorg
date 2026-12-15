-- Release notes: DB-backed customer change notes with draft/publish.
-- Purely additive (one new enum, one new table); no existing table is altered.

-- CreateEnum
CREATE TYPE "ReleaseNoteAudience" AS ENUM ('MEMBERS', 'ADMINS', 'EVERYONE');

-- CreateTable
CREATE TABLE "ReleaseNote" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "audience" "ReleaseNoteAudience" NOT NULL DEFAULT 'EVERYONE',
    "whatsNew" TEXT,
    "whatChanged" TEXT,
    "whatWeFixed" TEXT,
    "goodToKnow" TEXT,
    "whereToFind" TEXT,
    "videoKey" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "publishedById" TEXT,

    CONSTRAINT "ReleaseNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReleaseNote_slug_key" ON "ReleaseNote"("slug");

-- CreateIndex
CREATE INDEX "ReleaseNote_publishedAt_idx" ON "ReleaseNote"("publishedAt");

-- CreateIndex
CREATE INDEX "ReleaseNote_audience_idx" ON "ReleaseNote"("audience");
