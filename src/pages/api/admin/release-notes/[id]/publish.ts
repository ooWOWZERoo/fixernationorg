import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { logAction, getClientIp } from "@/lib/audit";
import { isPrismaError } from "@/lib/release-notes-schema";

const bodySchema = z.object({ publish: z.boolean() });

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return res.status(403).json({ error: "Forbidden" });
  }
  if (session.user.adminRole !== "SUPER_ADMIN") {
    return res.status(403).json({ error: "Only a super admin can publish or unpublish release notes." });
  }

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
  }
  const { publish } = parsed.data;
  const { id } = req.query as { id: string };

  const existing = await db.releaseNote.findUnique({ where: { id }, select: { id: true, publishedAt: true } });
  if (!existing) return res.status(404).json({ error: "Not found" });

  // No-op when already in the requested state, so a repeat publish never
  // resets the date (and the banner's 30-day clock).
  if (publish === (existing.publishedAt !== null)) {
    const note = await db.releaseNote.findUnique({ where: { id } });
    return res.status(200).json(note);
  }

  try {
    const note = await db.releaseNote.update({
      where: { id },
      data: publish ? { publishedAt: new Date(), publishedById: session.user.id } : { publishedAt: null },
    });
    logAction({
      actorId: session.user.id,
      actorEmail: session.user.email,
      action: publish ? "release_note.published" : "release_note.unpublished",
      resource: "ReleaseNote",
      resourceId: id,
      metadata: { slug: note.slug, title: note.title, publishedAt: note.publishedAt },
      ip: getClientIp(req),
    }).catch(console.error);
    return res.status(200).json(note);
  } catch (err: unknown) {
    if (isPrismaError(err, "P2025")) return res.status(404).json({ error: "Not found" });
    throw err;
  }
}
