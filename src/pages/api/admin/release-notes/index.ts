import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { logAction, getClientIp } from "@/lib/audit";
import { toReleaseNoteSlug } from "@/lib/release-notes";
import { releaseNoteCreateSchema, isPrismaError } from "@/lib/release-notes-schema";

const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getServerSession(req, res, authOptions);
  if (!session || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return res.status(403).json({ error: "Forbidden" });
  }

  if (req.method === "GET") {
    const notes = await db.releaseNote.findMany({
      orderBy: [{ publishedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
      select: { id: true, slug: true, title: true, audience: true, publishedAt: true, createdAt: true, updatedAt: true },
    });
    return res.status(200).json(notes);
  }

  if (req.method === "POST") {
    const parsed = releaseNoteCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    }
    const { slug, title, audience, ...rest } = parsed.data;
    const resolvedSlug = slug || toReleaseNoteSlug(title);
    if (!resolvedSlug) return res.status(400).json({ error: "Add a slug for this note." });

    try {
      // Always created as a draft; publishing is a separate SUPER_ADMIN action.
      const note = await db.releaseNote.create({
        data: {
          ...rest,
          title,
          slug: resolvedSlug,
          audience: audience ?? "EVERYONE",
          publishedAt: null,
          createdById: session.user.id,
        },
      });
      logAction({
        actorId: session.user.id,
        actorEmail: session.user.email,
        action: "release_note.created",
        resource: "ReleaseNote",
        resourceId: note.id,
        metadata: { slug: note.slug, title: note.title, audience: note.audience },
        ip: getClientIp(req),
      }).catch(console.error);
      return res.status(201).json(note);
    } catch (err: unknown) {
      if (isPrismaError(err, "P2002")) {
        return res.status(409).json({ error: "A release note with that slug already exists." });
      }
      throw err;
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
