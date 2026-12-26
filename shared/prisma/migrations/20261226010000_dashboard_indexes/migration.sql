CREATE INDEX "Job_userId_createdAt_id_idx" ON "Job" ("userId", "createdAt", "id");
CREATE INDEX "JobLog_jobId_createdAt_idx" ON "JobLog" ("jobId", "createdAt");
CREATE INDEX "JobLog_createdAt_idx" ON "JobLog" ("createdAt");
