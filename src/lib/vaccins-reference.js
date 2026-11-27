// Référentiel vaccinal national et calcul du statut vaccinal d'un enfant.

/** Socle national. L'administration peut le modifier ; les crèches ne voient que leur ajout. */
export const DEFAULT_VACCINS = [
  { id: "vacc-ref-dtp", nom: "Diphtérie-Tétanos-Polio (DTP)", niveau: "obligatoire", description: "Vaccination obligatoire depuis 2018 pour les enfants nés après le 1er janvier 2018.", ageMois: 2, dosesAttendues: 3 },
  { id: "vacc-ref-coqueluche", nom: "Coqueluche", niveau: "obligatoire", description: "Valence incluse dans le vaccin hexavalent.", ageMois: 2, dosesAttendues: 3 },
  { id: "vacc-ref-hib", nom: "Haemophilus influenzae b (Hib)", niveau: "obligatoire", description: "Protection contre les infections invasives à Hib.", ageMois: 2, dosesAttendues: 3 },
  { id: "vacc-ref-hepatite-b", nom: "Hépatite B", niveau: "obligatoire", description: "Vaccination obligatoire pour les enfants nés après le 1er janvier 2018.", ageMois: 2, dosesAttendues: 3 },
  { id: "vacc-ref-pneumocoque", nom: "Pneumocoque", niveau: "obligatoire", description: "Protection contre les infections à pneumocoque.", ageMois: 2, dosesAttendues: 3 },
  { id: "vacc-ref-meningocoque-c", nom: "Méningocoque C", niveau: "obligatoire", description: "Vaccination obligatoire depuis 2018.", ageMois: 5, dosesAttendues: 2 },
  { id: "vacc-ref-ror", nom: "Rougeole-Oreillons-Rubéole (ROR)", niveau: "obligatoire", description: "Deux doses nécessaires pour une protection complète.", ageMois: 12, dosesAttendues: 2 },
  { id: "vacc-ref-meningocoque-b", nom: "Méningocoque B", niveau: "recommande", description: "Recommandé chez le nourrisson depuis 2022.", ageMois: 2, dosesAttendues: 3 },
  { id: "vacc-ref-rotavirus", nom: "Rotavirus", niveau: "recommande", description: "Recommandé chez le nourrisson de moins de 6 mois.", ageMois: 2, dosesAttendues: 3 },
  { id: "vacc-ref-grippe", nom: "Grippe (saisonnière)", niveau: "recommande", description: "Recommandé chaque automne pour les enfants à risque et l'entourage.", ageMois: 6, dosesAttendues: 1 },
  { id: "vacc-ref-varicelle", nom: "Varicelle", niveau: "recommande", description: "Recommandé chez l'enfant sans antécédent de varicelle.", ageMois: 12, dosesAttendues: 2 },
  { id: "vacc-ref-hpv", nom: "Papillomavirus (HPV)", niveau: "recommande", description: "Recommandé chez les adolescents à partir de 11 ans.", ageMois: 132, dosesAttendues: 2 },
];

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

/**
 * Fusionne le socle national et les ajouts d'une crèche. Si la crèche a créé
 * une référence portant le même nom, sa version locale remplace la nationale
 * (elle peut ainsi rendre obligatoire un vaccin recommandé) sans doublon.
 */
export function mergeVaccins(rows) {
  const locaux = new Set(rows.filter((r) => r.etablissementId).map((r) => norm(r.nom)));
  return rows
    .filter((r) => r.etablissementId || !locaux.has(norm(r.nom)))
    .sort((a, b) => String(a.niveau).localeCompare(String(b.niveau))
      || Number(a.ageMois ?? 999) - Number(b.ageMois ?? 999)
      || String(a.nom).localeCompare(String(b.nom), "fr"));
}

/** Insère le socle national s'il manque (seed, déploiement, base de test). */
export async function ensureDefaultVaccins(prisma) {
  for (const v of DEFAULT_VACCINS) {
    await prisma.vaccinReference.upsert({
      where: { id: v.id },
      update: {},
      create: { ...v, etablissementId: null, actif: true },
    }).catch(() => {});
  }
}

/** Statut d'un vaccin à partir des injections du carnet. */
export function vaccinStatut(reference, injections = []) {
  const faites = injections.filter((i) => norm(i.nom) === norm(reference.nom));
  const doses = faites.length;
  const attendues = Math.max(1, Number(reference.dosesAttendues ?? 1));
  const aJour = doses >= attendues;
  return {
    doses,
    dosesAttendues: attendues,
    aJour,
    manquant: !aJour,
    derniereInjection: faites.sort((a, b) => +new Date(b.date) - +new Date(a.date))[0] ?? null,
  };
}
