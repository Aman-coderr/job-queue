ALTER TABLE "Job"
    ADD COLUMN "firstClaimedAt" TIMESTAMP(3),
    ADD COLUMN "claimToken" TEXT,
    ADD COLUMN "leaseExpiresAt" TIMESTAMP(3);

CREATE TABLE "QueueState" (
    "id" INTEGER NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "QueueState_pkey" PRIMARY KEY ("id")
);

INSERT INTO "QueueState" ("id") VALUES (1);

CREATE TABLE "ImageUpload" (
    "id" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    CONSTRAINT "ImageUpload_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ImageUpload_objectKey_key" ON "ImageUpload"("objectKey");
ALTER TABLE "ImageUpload" ADD CONSTRAINT "ImageUpload_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "Job_ready_idx" ON "Job" ("priority" DESC, "createdAt", "id")
    WHERE "status" IN ('WAITING', 'RETRYING');
CREATE INDEX "Job_expired_lease_idx" ON "Job" ("leaseExpiresAt", "id")
    WHERE "status" = 'PROCESSING';
