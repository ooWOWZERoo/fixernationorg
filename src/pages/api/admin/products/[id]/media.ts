import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { logAction } from "@/lib/audit";

const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];

const addSchema = z.object({
  kind: z.enum(["IMAGE", "VIDEO"]),
  url: z.string().trim().url().max(2000),
});

const moveSchema = z.object({
  mediaId: z.string().min(1),
  direction: z.enum(["up", "down"]),
});

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getServerSession(req, res, authOptions);
  if (!session || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const { id } = req.query as { id: string };

  const product = await db.product.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!product) return res.status(404).json({ error: "Not found" });

  if (req.method === "GET") {
    const media = await db.productMedia.findMany({
      where: { productId: id },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
    return res.status(200).json(media);
  }

  if (req.method === "POST") {
    const parsed = addSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a full URL, starting with https://" });
    const last = await db.productMedia.findFirst({
      where: { productId: id },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    const created = await db.productMedia.create({
      data: { productId: id, ...parsed.data, sortOrder: (last?.sortOrder ?? 0) + 10 },
    });
    await logAction({ actorId: session.user.id, action: "PRODUCT_MEDIA_ADDED", resource: "Product", resourceId: id, metadata: { kind: parsed.data.kind } });
    return res.status(201).json(created);
  }

  if (req.method === "PUT") {
    const parsed = moveSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
    const items = await db.productMedia.findMany({
      where: { productId: id },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
    const i = items.findIndex((m) => m.id === parsed.data.mediaId);
    const j = parsed.data.direction === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= items.length) return res.status(200).json({ ok: true });
    const reordered = [...items];
    [reordered[i], reordered[j]] = [reordered[j], reordered[i]];
    await db.$transaction(
      reordered.map((m, idx) =>
        db.productMedia.update({ where: { id: m.id }, data: { sortOrder: (idx + 1) * 10 } })
      )
    );
    return res.status(200).json({ ok: true });
  }

  if (req.method === "DELETE") {
    const mediaId = req.query.mediaId;
    if (typeof mediaId !== "string") return res.status(400).json({ error: "mediaId required" });
    await db.productMedia.deleteMany({ where: { id: mediaId, productId: id } });
    await logAction({ actorId: session.user.id, action: "PRODUCT_MEDIA_REMOVED", resource: "Product", resourceId: id });
    return res.status(204).end();
  }

  res.setHeader("Allow", "GET, POST, PUT, DELETE");
  return res.status(405).json({ error: "Method not allowed" });
}
