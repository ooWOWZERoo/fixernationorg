import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { logAction, getClientIp } from "@/lib/audit";
import { releaseNoteUpdateSchema, isPrismaError } from "@/lib/release-notes-schema";

const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getServerSession(req, res, authOptions);
  if (!session || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const isSuperAdmin = session.user.adminRole === "SUPER_ADMIN";

  const { id } = req.query as { id: string };

  if (req.method === "GET") {
    const note = await db.releaseNote.findUnique({ where: { id } });
    if (!note) return res.status(404).json({ error: "Not found" });
    return res.status(200).json(note);
  }

  if (req.method === "PUT") {
    const parsed = releaseNoteUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    }
    const existing = await db.releaseNote.findUnique({
      where: { id },
      select: { id: true, slug: true, publishedAt: true, publishedById: true },
    });
    if (!existing) return res.status(404).json({ error: "Not found" });

    // ADMIN works on drafts; changing what the public already sees stays with
    // SUPER_ADMIN, who holds publish authority.
    if (existing.publishedAt && !isSuperAdmin) {
      return res.status(403).json({ error: "Only a super admin can edit a published release note." });
    }
    const everPublished = existing.publishedAt !== null || existing.publishedById !== null;
    if (everPublished && parsed.data.slug !== undefined && parsed.data.slug !== existing.slug) {
      return res.status(400).json({ error: "The slug can't change once a note has been published." });
    }

    const data = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
    try {
      const note = await db.releaseNote.update({ where: { id }, data });
      logAction({
        actorId: session.user.id,
        actorEmail: session.user.email,
        action: "release_note.updated",
        resource: "ReleaseNote",
        resourceId: id,
        metadata: { slug: note.slug, fields: Object.keys(data), published: note.publishedAt !== null },
        ip: getClientIp(req),
      }).catch(console.error);
      return res.status(200).json(note);
    } catch (err: unknown) {
      if (isPrismaError(err, "P2025")) return res.status(404).json({ error: "Not found" });
      if (isPrismaError(err, "P2002")) {
        return res.status(409).json({ error: "A release note with that slug already exists." });
      }
      throw err;
    }
  }

  if (req.method === "DELETE") {
    const existing = await db.releaseNote.findUnique({
      where: { id },
      select: { id: true, slug: true, title: true, publishedAt: true },
    });
    if (!existing) return res.status(404).json({ error: "Not found" });
    if (existing.publishedAt && !isSuperAdmin) {
      return res.status(403).json({ error: "Only a super admin can delete a published release note." });
    }
    try {
      await db.releaseNote.delete({ where: { id } });
    } catch (err: unknown) {
      if (isPrismaError(err, "P2025")) return res.status(404).json({ error: "Not found" });
      throw err;
    }
    logAction({
      actorId: session.user.id,
      actorEmail: session.user.email,
      action: "release_note.deleted",
      resource: "ReleaseNote",
      resourceId: id,
      metadata: { slug: existing.slug, title: existing.title, wasPublished: existing.publishedAt !== null },
      ip: getClientIp(req),
    }).catch(console.error);
    return res.status(204).end();
  }

  res.setHeader("Allow", "GET, PUT, DELETE");
  return res.status(405).json({ error: "Method not allowed" });
}
