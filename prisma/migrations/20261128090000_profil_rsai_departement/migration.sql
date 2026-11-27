-- Département public d'une RSAI : l'adresse exacte n'est plus exposée dans l'annuaire.
ALTER TABLE "User" ADD COLUMN "departement" TEXT;
