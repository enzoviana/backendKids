-- Demandes envoyées depuis le formulaire de contact du site vitrine.
CREATE TABLE "MessageContact" (
    "id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "telephone" TEXT,
    "etablissement" TEXT,
    "role" TEXT,
    "sujet" TEXT NOT NULL DEFAULT 'autre',
    "message" TEXT NOT NULL,
    "statut" TEXT NOT NULL DEFAULT 'nouveau',
    "consentement" BOOLEAN NOT NULL DEFAULT true,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageContact_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MessageContact_statut_createdAt_idx" ON "MessageContact"("statut", "createdAt");
