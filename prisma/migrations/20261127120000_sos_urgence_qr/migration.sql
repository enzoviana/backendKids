-- Fenêtres SOS : QR d'urgence scannable par 5 personnes maximum pendant 5 heures.
CREATE TABLE "SosUrgence" (
    "id" TEXT NOT NULL,
    "enfantId" TEXT NOT NULL,
    "declencheParId" TEXT,
    "motif" TEXT,
    "statut" TEXT NOT NULL DEFAULT 'ouverte',
    "maxScans" INTEGER NOT NULL DEFAULT 5,
    "dureeHeures" INTEGER NOT NULL DEFAULT 5,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SosUrgence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SosUrgenceScan" (
    "id" TEXT NOT NULL,
    "sosId" TEXT NOT NULL,
    "enfantId" TEXT NOT NULL,
    "ip" TEXT,
    "device" TEXT,
    "userAgent" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SosUrgenceScan_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SosUrgence_enfantId_statut_idx" ON "SosUrgence"("enfantId", "statut");
CREATE INDEX "SosUrgence_expiresAt_idx" ON "SosUrgence"("expiresAt");
CREATE INDEX "SosUrgenceScan_sosId_idx" ON "SosUrgenceScan"("sosId");
CREATE INDEX "SosUrgenceScan_enfantId_idx" ON "SosUrgenceScan"("enfantId");

ALTER TABLE "SosUrgence" ADD CONSTRAINT "SosUrgence_enfantId_fkey" FOREIGN KEY ("enfantId") REFERENCES "Enfant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SosUrgenceScan" ADD CONSTRAINT "SosUrgenceScan_sosId_fkey" FOREIGN KEY ("sosId") REFERENCES "SosUrgence"("id") ON DELETE CASCADE ON UPDATE CASCADE;
