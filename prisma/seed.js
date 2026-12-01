// Comptes de départ. Mot de passe commun : SEED_PASSWORD (défaut « KidsMed2026! »)
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { DEFAULT_SECURITE } from "../src/lib/security-defaults.js";
import { ensureDefaultDocuments } from "../src/lib/documents-obligatoires.js";
import { ensureDefaultVaccins } from "../src/lib/vaccins-reference.js";
import { importerPartenaires } from "./import-partenaires.js";

const prisma = new PrismaClient();

async function main() {
  const pwd = await bcrypt.hash(process.env.SEED_PASSWORD || "KidsMed2026!", 10);
  const etab = await prisma.etablissement.upsert({
    where: { id: "seed-creche-001" },
    update: {},
    create: {
      id: "seed-creche-001",
      nom: "Les Petits Loups",
      adresse: "10 Rue de Rivoli, 75004 Paris",
      codePostal: "75004",
      ville: "Paris",
      region: "Île-de-France",
      latitude: 48.8556,
      longitude: 2.3601,
      capacite: 40,
    },
  });
  await ensureDefaultDocuments(prisma, etab.id);
  await ensureDefaultVaccins(prisma);
  // La crèche de démonstration dispose d'une formule active : les parcours de
  // test doivent pouvoir créer plusieurs dossiers et l'équipe doit voir tous
  // les enfants de son établissement.
  const aboDemo = await prisma.abonnement.findFirst({ where: { etablissementId: etab.id } });
  if (!aboDemo) {
    await prisma.abonnement.create({
      data: { etablissementId: etab.id, plan: "Crèche Premium", statut: "actif", prixMensuel: 149, dateDebut: new Date() },
    });
  }
  const users = [
    { email: "superadmin@kidsmed.local", role: "superadmin", prenom: "Super", nom: "Admin" },
    { email: "dev@kidsmed.local", role: "developpeur", prenom: "Dev", nom: "KidsMed" },
    { email: "directeur@petitsloups.fr", role: "creche", prenom: "Claire", nom: "Martin", etablissementId: etab.id },
    {
      email: "rsai@demo.com", role: "rsai", prenom: "Sophie", nom: "Durand", qualification: "Infirmière puéricultrice",
      adresse: "12 rue de Rivoli", codePostal: "75004", ville: "Paris", region: "Île-de-France", secteur: "Paris Centre",
      latitude: 48.8556, longitude: 2.3601, experienceAnnees: 8, langues: ["Français", "Anglais"],
      presentation: "Référente santé et accueil inclusif, spécialisée dans le suivi des enfants à besoins particuliers.",
      disponibilites: "Lundi au vendredi, 8 h – 18 h",
    },
    {
      email: "rsai2@demo.com", role: "rsai", prenom: "Nadia", nom: "Roux", qualification: "Puéricultrice",
      adresse: "45 rue Oberkampf", codePostal: "75011", ville: "Paris", region: "Île-de-France", secteur: "Paris Est",
      latitude: 48.8645, longitude: 2.3722, experienceAnnees: 5, langues: ["Français"],
      presentation: "Accompagnement des équipes de crèche et des familles sur l'inclusion et les PAI.",
      disponibilites: "Mardi au samedi, 9 h – 17 h",
    },
    {
      email: "rsai3@demo.com", role: "rsai", prenom: "Thomas", nom: "Blanc", qualification: "Infirmier",
      adresse: "8 rue de la République", codePostal: "69002", ville: "Lyon", region: "Auvergne-Rhône-Alpes", secteur: "Lyon Centre",
      latitude: 45.762, longitude: 4.8357, experienceAnnees: 6, langues: ["Français"],
      presentation: "Suivi des enfants et coordination des soins sur la métropole lyonnaise.",
      disponibilites: "Lundi au vendredi, 9 h – 18 h",
    },
    { email: "medecin@demo.fr", role: "medecin", prenom: "Paul", nom: "Bernard", specialite: "Pédiatrie", rpps: "10101010101" },
    { email: "parent@test.fr", role: "parent", prenom: "Julie", nom: "Petit" },
  ];
  for (const u of users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: u,
      create: { ...u, motDePasseHash: pwd, telephone: process.env.SEED_PHONE || null },
    });
  }

  // Missions RSAI de démonstration : une mission terminée (qui autorise un avis)
  // et une mission active pour l'accès aux dossiers.
  const rsaiDemo = await prisma.user.findUnique({ where: { email: "rsai@demo.com" } });
  if (rsaiDemo) {
    // Mission réellement terminée : elle autorise la crèche à publier un avis.
    // Aucune affectation active n'est créée ici pour ne pas interférer avec les
    // scénarios de révocation des droits RSAI.
    const affectations = [
      { dateDebut: new Date("2025-01-06"), dateFin: new Date("2025-06-30"), statut: "terminee", jours: [1, 3], debut: "08:30", fin: "12:30" },
    ];
    for (const a of affectations) {
      const existante = await prisma.affectation.findFirst({ where: { rsaiId: rsaiDemo.id, etablissementId: etab.id, dateDebut: a.dateDebut } });
      if (!existante) await prisma.affectation.create({ data: { rsaiId: rsaiDemo.id, etablissementId: etab.id, ...a } });
    }
  }
  const tarifs = [
    { nom: "Crèche Essentiel", roleCible: "creche", prixMensuel: 79, prixAnnuel: 790, fonctionnalites: ["Jusqu'à 30 enfants", "Transmissions", "Documents"] },
    { nom: "Crèche Premium", roleCible: "creche", prixMensuel: 149, prixAnnuel: 1490, fonctionnalites: ["Enfants illimités", "IA symptômes", "RSAI"] },
    { nom: "Médecin", roleCible: "medecin", prixMensuel: 29, prixAnnuel: 290, fonctionnalites: ["Ordonnances", "Messagerie"] },
    { nom: "RSAI", roleCible: "rsai", prixMensuel: 19, prixAnnuel: 190, fonctionnalites: ["Multi-crèches", "Géorepérage"] },
    { nom: "Parent", roleCible: "parent", prixMensuel: 0, fonctionnalites: ["Suivi quotidien", "Carnet vaccinal"] },
    { nom: "Groupe Territorial", roleCible: "directeur", prixMensuel: 299, prixAnnuel: 2990, fonctionnalites: ["Toutes les crèches du groupe", "Supervision consolidée", "Abonnement mutualisé"] },
  ];
  if (!(await prisma.tarif.count())) await prisma.tarif.createMany({ data: tarifs });

  // Valeurs de sécurité par défaut : 08:00–20:00, rayon 50 m, géorepérage actif.
  await prisma.reglesAcces.upsert({
    where: { id: "global" },
    update: {},
    create: {
      id: "global",
      plages: [],
      geofences: [],
      rayonDefaut: DEFAULT_SECURITE.rayonMetres,
      blocageDefaut: DEFAULT_SECURITE.blocageHorsZone,
      plagesDefaut: DEFAULT_SECURITE.plagesHoraires,
    },
  });
  // Partenaires réels fournis par le client : crèches, comptes de direction et RSAI.
  // Import idempotent, sans aucune invitation ni e-mail.
  const partenaires = await importerPartenaires(prisma);
  console.log(`Partenaires : ${partenaires.creches} crèches, ${partenaires.rsai} RSAI (aucune invitation envoyée).`);
  console.log("Seed terminé.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
