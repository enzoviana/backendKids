// Groupes territoriaux : un ou plusieurs directeurs supervisent les crèches
// rattachées. L'abonnement est porté par le groupe.
import express from 'express';
import { prisma, ok, fail, ah, required, auth, roles, isAdmin } from '../lib/core.js';

const router = express.Router();

const inc = {
  directeurs: { select: { id: true, prenom: true, nom: true, email: true, telephone: true } },
  etablissements: { select: { id: true, nom: true, ville: true, codePostal: true, capacite: true }, orderBy: { nom: "asc" } },
  abonnements: { orderBy: { createdAt: "desc" }, take: 1 },
};

function enrichir(g) {
  const abonnement = g.abonnements?.[0] ?? null;
  return {
    ...g,
    nbEtablissements: g.etablissements?.length ?? 0,
    nbDirecteurs: g.directeurs?.length ?? 0,
    abonnement,
    plan: abonnement?.plan ?? null,
    statutAbonnement: abonnement?.statut ?? null,
  };
}

router.get("/groupes", auth(), ah(async (req, res) => {
  if (!(isAdmin(req.user) || req.user.role === "directeur")) fail(403, "Permissions insuffisantes");
  const where = isAdmin(req.user) ? {} : { id: req.user.groupeId ?? "__aucun_groupe__" };
  const groupes = await prisma.groupe.findMany({ where, include: inc, orderBy: { nom: "asc" } });
  ok(res, groupes.map(enrichir));
}));

router.get("/groupes/me", auth(), ah(async (req, res) => {
  if (!(isAdmin(req.user) || req.user.role === "directeur")) fail(403, "Permissions insuffisantes");
  const groupeId = isAdmin(req.user) ? (req.query.groupeId ? String(req.query.groupeId) : req.user.groupeId) : req.user.groupeId;
  if (!groupeId) fail(400, "Aucun groupe territorial n'est rattaché à ce compte");
  const groupe = await prisma.groupe.findUnique({ where: { id: groupeId }, include: inc });
  if (!groupe) fail(404, "Groupe territorial introuvable");
  const etabIds = groupe.etablissements.map((e) => e.id);
  const [enfants, personnels, enfantsActifs] = await Promise.all([
    prisma.enfant.count({ where: { etablissementId: { in: etabIds } } }),
    prisma.personnel.count({ where: { etablissementId: { in: etabIds } } }),
    prisma.enfant.count({ where: { etablissementId: { in: etabIds }, createdAt: { gte: new Date(Date.now() - 30 * 864e5) } } }),
  ]);
  ok(res, { ...enrichir(groupe), stats: { enfants, personnels, enfantsRecents: enfantsActifs } });
}));

router.get("/groupes/:id", auth(), ah(async (req, res) => {
  const groupe = await prisma.groupe.findUnique({ where: { id: req.params.id }, include: inc });
  if (!groupe) fail(404, "Groupe territorial introuvable");
  if (!(isAdmin(req.user) || req.user.groupeId === groupe.id)) fail(403, "Permissions insuffisantes");
  ok(res, enrichir(groupe));
}));

router.post("/groupes", auth(), roles(), ah(async (req, res) => {
  required(req.body, ["nom"]);
  const nom = String(req.body.nom).trim();
  if (!nom) fail(400, "Le nom du groupe est obligatoire");
  ok(res, await prisma.groupe.create({ data: { nom, description: req.body.description || null }, include: inc }), 201);
}));

router.put("/groupes/:id", auth(), roles(), ah(async (req, res) => {
  const data = { nom: req.body.nom !== undefined ? String(req.body.nom).trim() : undefined, description: req.body.description };
  ok(res, await prisma.groupe.update({ where: { id: req.params.id }, data, include: inc }));
}));

router.delete("/groupes/:id", auth(), roles(), ah(async (req, res) => {
  await prisma.groupe.delete({ where: { id: req.params.id } });
  ok(res, { supprime: true });
}));

export default router;
