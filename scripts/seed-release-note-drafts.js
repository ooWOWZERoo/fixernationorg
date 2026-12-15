/**
 * Seeds three DRAFT release notes (publishedAt stays NULL). A super admin
 * reviews and publishes them from /admin/release-notes.
 *
 *   DOTENV_CONFIG_PATH=.env.neon.local node -r dotenv/config scripts/seed-release-note-drafts.js
 *   node scripts/seed-release-note-drafts.js --dry-run   (no DB access)
 *
 * Idempotent by slug: an existing note is left untouched (admin edits made
 * after seeding are never overwritten, and a note that was already published
 * is never reset to draft).
 */
const DRY_RUN = process.argv.includes("--dry-run");

const NOTES = [
  {
    slug: "favorites",
    title: "Save your favorite Morning Boosts and blog posts",
    audience: "MEMBERS",
    summary:
      "Members can now star the Morning Boosts and blog posts they want to come back to, then find them all in one place.",
    whatsNew: [
      "- A star on every Morning Boost and blog post. Tap or click it once to save, and again to remove it.",
      "- An All / Favorites switch at the top of the Morning Boost and blog lists, so you can see only what you've starred.",
      "- Your favorites list shows the most recently starred items first.",
      "- A My favorites card on your dashboard that links to both lists.",
    ].join("\n"),
    goodToKnow: [
      "Your favorites are private. Other members can't see what you've starred.",
      "",
      "Stars are a member feature, so you'll only see them when you're signed in as a member.",
    ].join("\n"),
    whereToFind:
      "Look for the star on any Morning Boost or blog post. To see what you've saved, choose Favorites at the top of the Morning Boost or blog page, or use the My favorites card on your dashboard.",
    videoKey: null,
  },
  {
    slug: "howto-videos-and-draft-preview",
    title: "How-to videos and draft previews for admins",
    audience: "ADMINS",
    summary: "The blog editor now has a short how-to video, and you can preview a blog post before it goes live.",
    whatsNew: [
      "- A how-to video at the top of the New Post and Edit Post pages. It walks through writing a blog post from start to finish.",
      "- A Preview link for unpublished posts. It opens the post the way readers will see it, with a banner across the top so you don't forget it's still a draft.",
    ].join("\n"),
    goodToKnow: [
      "Only admins can open a draft preview. Anyone else who follows the link gets a page-not-found message until the post is published.",
      "",
      "For now the blog editor video is the only how-to video we have.",
    ].join("\n"),
    whereToFind:
      "Go to Admin, then Blog. The video sits at the top of the New Post and Edit pages. You'll find the Preview link in the Actions column next to any draft, and as Preview draft at the top of that post's edit page.",
    videoKey: "blog-editor",
  },
  {
    slug: "morning-boost-image",
    title: "Morning Boost images now show in full",
    audience: "EVERYONE",
    summary:
      "The main Morning Boost page now shows each image in full, so logos and pictures don't get cut off at the edges anymore.",
    whatWeFixed:
      "Some Morning Boost images were being cropped to fit the card, which chopped off parts of logos and pictures. The page now shows the whole image. We also trim extra blank space from around uploaded images, so the picture fills more of the card.",
    goodToKnow: "If an image is a different shape from the card, you'll see a little white space around it.",
    whereToFind:
      "Open the Morning Boost page. You'll see the change on today's featured entry and on the small pictures in the list.",
    videoKey: null,
  },
];

const SECTION_KEYS = ["whatsNew", "whatChanged", "whatWeFixed", "goodToKnow", "whereToFind"];

function toRow(note) {
  const row = {
    slug: note.slug,
    title: note.title,
    audience: note.audience,
    summary: note.summary,
    videoKey: note.videoKey,
    publishedAt: null,
  };
  for (const key of SECTION_KEYS) row[key] = note[key] ?? null;
  return row;
}

async function main() {
  const rows = NOTES.map(toRow);
  for (const row of rows) {
    if (/—/.test(JSON.stringify(row))) throw new Error(`Em dash found in seed copy for ${row.slug}`);
  }

  if (DRY_RUN) {
    for (const row of rows) console.log(`[dry-run] would create draft: ${row.slug} (${row.audience})`);
    return;
  }

  const { PrismaClient } = require("@prisma/client");
  const db = new PrismaClient();
  try {
    for (const row of rows) {
      // upsert with an empty update = create-if-missing, never overwrite.
      const before = await db.releaseNote.findUnique({ where: { slug: row.slug }, select: { id: true } });
      const note = await db.releaseNote.upsert({ where: { slug: row.slug }, create: row, update: {} });
      console.log(`${before ? "exists, left unchanged" : "created draft"}: ${note.slug} (${note.id})`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
