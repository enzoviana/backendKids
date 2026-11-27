// Import des crèches et RSAI fournis le 26/11/2026.
// Idempotent : relancer le script met à jour les fiches sans créer de doublon
// et n'envoie AUCUNE invitation ni e-mail aux personnes importées.
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { pathToFileURL } from "node:url";
import { ensureDefaultDocuments } from "../src/lib/documents-obligatoires.js";
import { regionFromPostal } from "../src/lib/geo.js";

/** Données fournies par le client (fichier « Crèches 26112026 »). */
export const CRECHES = [
  { nom: "Les Ptits Bouts de Nous", rue: "2 avenue Charles de Gaulle", cp: "77169", ville: "Boissy le Chatel", mail: "info@mclesptitsboutsdenous.fr", direction: "Aurélie CHABBI", mailDirection: "aureliechabbi@yahoo.fr", telephone: "0696957471", berceaux: 10 },
  { nom: "Crèche l'Ile aux Enfants", rue: "2 Bis rue 11 Novembre", cp: "89210", ville: "Brienon sur Armançon", mail: "brienon1@la-maison-bleue.fr", direction: "Delphine VATIER", mailDirection: "", telephone: "0613735053", berceaux: 20 },
  { nom: "Tom Pouce", rue: "10 rue Mozart", cp: "89600", ville: "Saint Florentin", mail: "saintflorentin@la-maison-bleue.fr", direction: "Sandrine RUSCH", mailDirection: "", telephone: "0620934213", berceaux: 25 },
];

/** Données fournies par le client (fichier « RSAI 26112026 »). */
export const RSAIS = [
  { nom: "AMBOUILLE", prenom: "Vanessa", mail: "vanessa.ambouille@gmail.com", telephone: "07 66 42 11 95", referente: false },
  { nom: "BERERD", prenom: "Angélique", mail: "bererdangelique@gmail.com", telephone: "06 37 80 50 71", referente: false },
  { nom: "BOUFFAUT", prenom: "Colette", mail: "bouffaut.c@hotmail.fr", telephone: "06 13 28 21 46", referente: false },
  { nom: "BOURGEOIS", prenom: "Laura", mail: "bourgeois.laura92@hotmail.com", telephone: "06 50 07 70 53", referente: false },
  { nom: "BOURSE", prenom: "Cindy", mail: "cindybourse@yahoo.fr", telephone: "07 61 14 95 99", referente: true },
  { nom: "BOYER", prenom: "Céline", mail: "obonheurdubiennaitre@gmail.com", telephone: "06 60 12 85 38", referente: false },
  { nom: "CATALAN", prenom: "Lucie", mail: "luciecatalan@yahoo.fr", telephone: "06 36 52 47 15", referente: false },
  { nom: "DROUHAUT", prenom: "Laurine", mail: "laurine-drouhaut@hotmail.fr", telephone: "06 63 44 22 15", referente: false },
  { nom: "GABET", prenom: "Flavie", mail: "gabetflavie@gmail.com", telephone: "", referente: false },
  { nom: "GAROUACHI", prenom: "Sonia", mail: "son.garouachi@gmail.com", telephone: "", referente: false },
  { nom: "GUILLEMIN", prenom: "Agnès", mail: "agnesguillemin15@gmail.com", telephone: "06 51 99 07 72", referente: false },
  { nom: "HARISPE", prenom: "Virginie", mail: "virginie.harispe@gmail.com", telephone: "06 12 37 37 89", referente: false },
  { nom: "HAUTECLOQUE", prenom: "Axelle", mail: "axellehtcpuericultrice@gmail.com", telephone: "06 24 54 24 30", referente: false },
  { nom: "HEINTZ", prenom: "Coralie", mail: "ctliens@outlook.fr", telephone: "07 81 97 92 44", referente: false },
  { nom: "LACOUR", prenom: "Aline", mail: "alinelacour.puericultrice@gmail.com", telephone: "06 72 83 94 17", referente: false },
  { nom: "LECHEVALIER ARMIPERTIS", prenom: "Alison", mail: "lechevalier.armi.alison@gmail.com", telephone: "06 58 38 96 90", referente: false },
  { nom: "MATÉCAT", prenom: "Charlène", mail: "cmatecat@outlook.fr", telephone: "06 24 27 39 32", referente: false },
  { nom: "MONARD", prenom: "Mélissa", mail: "labulledemissa@gmail.com", telephone: "06 68 36 44 40", referente: false },
  { nom: "MOUGANY NTSIMBA", prenom: "Virginie Delaure", mail: "delauremougany@gmail.com", telephone: "06 50 61 21 38", referente: true },
  { nom: "NAJJAR", prenom: "Linda", mail: "lilinaj1984@gmail.com", telephone: "06 34 18 74 62", referente: false },
  { nom: "ROUSSAS", prenom: "Kesya", mail: "boulateroussaskesya@gmail.com", telephone: "06 46 57 09 51", referente: false },
  { nom: "ROVERI", prenom: "Kathia", mail: "kathia.roveri.rsai@gmail.com", telephone: "06 85 57 20 29", referente: false },
  { nom: "STERN", prenom: "Christelle", mail: "poucienette@hotmail.fr", telephone: "06 07 82 79 54", referente: false },
  { nom: "SUAREZ", prenom: "Stéphanie", mail: "steph.suarez78@gmail.com", telephone: "06 32 49 51 34", referente: false },
  { nom: "TESSONNEAU", prenom: "Aurélia", mail: "aurelia13t@gmail.com", telephone: "07 56 93 42 13", referente: false },
  { nom: "VAGNER", prenom: "Alexandrine", mail: "alex-gang@hotmail.fr", telephone: "06 13 02 67 56", referente: false },
  { nom: "ZUKOVEC", prenom: "Stéphanie", mail: "lespetitslionceaux@gmail.com", telephone: "06 15 85 58 24", referente: false },
];

const slug = (s) =>
  String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "partenaire";

function decouperDirection(nomComplet) {
  const parts = String(nomComplet ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { prenom: "", nom: "" };
  if (parts.length === 1) return { prenom: parts[0], nom: "" };
  return { prenom: parts.slice(0, -1).join(" "), nom: parts.slice(-1)[0] };
}

/**
 * Importe les crèches, leurs comptes de direction et les RSAI.
 * @param {import("@prisma/client").PrismaClient} prisma
 * @param {{ motDePasse?: string }} [options]
 */
export async function importerPartenaires(prisma, options = {}) {
  const motDePasse = options.motDePasse || process.env.IMPORT_PASSWORD || process.env.SEED_PASSWORD || "KidsMed2026!";
  const hash = await bcrypt.hash(motDePasse, 10);
  const resultat = { creches: 0, crechesCreees: 0, comptesCreches: 0, rsai: 0, rsaiCrees: 0 };

  for (const c of CRECHES) {
    const email = c.mail.toLowerCase();
    let etablissement = await prisma.etablissement.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });
    const donnees = {
      nom: c.nom,
      adresse: [c.rue, c.cp, c.ville].filter(Boolean).join(", "),
      codePostal: c.cp,
      ville: c.ville,
      region: regionFromPostal(c.cp),
      telephone: c.telephone,
      email,
      capacite: c.berceaux,
      description: c.direction ? `Direction : ${c.direction}` : undefined,
    };
    if (etablissement) {
      etablissement = await prisma.etablissement.update({ where: { id: etablissement.id }, data: donnees });
    } else {
      etablissement = await prisma.etablissement.create({ data: { id: `import-creche-${slug(c.nom)}`, ...donnees } });
      await ensureDefaultDocuments(prisma, etablissement.id);
      resultat.crechesCreees += 1;
    }
    resultat.creches += 1;

    const direction = decouperDirection(c.direction);
    // Le compte de direction utilise l'e-mail personnel du responsable lorsqu'il
    // est fourni ; l'e-mail de la structure reste sur la fiche de la crèche.
    const emailCompte = (c.mailDirection || c.mail).toLowerCase();
    const compte = await prisma.user.findFirst({ where: { email: { equals: emailCompte, mode: "insensitive" } } });
    // Ne jamais rétrograder un compte d'administration existant qui utiliserait
    // la même adresse que la structure.
    const roleCompte = compte && ["admin", "superadmin", "developpeur", "developer", "dev"].includes(compte.role) ? compte.role : "creche";
    const donneesCompte = {
      prenom: direction.prenom,
      nom: direction.nom,
      telephone: c.telephone,
      role: roleCompte,
      etablissementId: etablissement.id,
    };
    if (compte) {
      await prisma.user.update({ where: { id: compte.id }, data: donneesCompte });
    } else {
      await prisma.user.create({ data: { email: emailCompte, ...donneesCompte, motDePasseHash: hash } });
      resultat.comptesCreches += 1;
    }
  }

  for (const r of RSAIS) {
    const email = r.mail.toLowerCase();
    const existant = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });
    const roleExistant = existant && ["admin", "superadmin", "developpeur", "developer", "dev"].includes(existant.role) ? existant.role : "rsai";
    const donnees = {
      prenom: r.prenom,
      nom: r.nom,
      telephone: r.telephone || undefined,
      role: roleExistant,
      referente: r.referente,
      qualification: existant?.qualification ?? "Référente Santé et Accueil Inclusif",
    };
    if (existant) {
      await prisma.user.update({ where: { id: existant.id }, data: donnees });
    } else {
      await prisma.user.create({ data: { email, ...donnees, motDePasseHash: hash } });
      resultat.rsaiCrees += 1;
    }
    resultat.rsai += 1;
  }

  return resultat;
}

const executeDirectement = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (executeDirectement) {
  // Charge .env sans l'afficher.
  await import("dotenv/config");
  const prisma = new PrismaClient();
  importerPartenaires(prisma)
    .then((r) => {
      console.log(
        `Import terminé : ${r.creches} crèches (${r.crechesCreees} créées), ` +
        `${r.comptesCreches} comptes de direction créés, ${r.rsai} RSAI (${r.rsaiCrees} créées). ` +
        "Aucune invitation n'a été envoyée.",
      );
    })
    .catch((err) => {
      console.error("Import impossible :", err?.message ?? err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
