"use strict";

const { createHash, randomBytes } = require("node:crypto");
const { testDatabaseUrls } = require("./test-db-guard.cjs");
const PREFIX = "fno-preview-";
const id = (name) => PREFIX + name;
const address = (name) => name + "@fixernation-preview.test";

async function main() {
  const urls = testDatabaseUrls();
  const password = process.env.FNO_TEST_SEED_PASSWORD;
  if (!password || password.length < 16) {
    throw new Error("[test-seed] Set FNO_TEST_SEED_PASSWORD to a unique test-only secret, at least 16 characters.");
  }
  const { PrismaClient } = require("@prisma/client");
  const bcrypt = require("bcryptjs");
  const db = new PrismaClient({ datasources: { db: { url: urls.databaseUrl } } });
  try {
    const hash = await bcrypt.hash(password, 12);
    const now = new Date();
    const future = new Date(now.getTime() + 30 * 86400000);
    const today = new Date(now.toISOString().slice(0, 10) + "T00:00:00.000Z");
    await db.$transaction(async (tx) => {
      // All records are synthetic. Stable identifiers and empty updates
      // preserve changes made by QA on subsequent runs.
      const put = (delegate, key, data, update = {}) =>
        delegate.upsert({ where: key, create: data, update });
      const users = [
        ["visitor", "Preview Consumer", "CONSUMER", "NONE"],
        ["member", "Preview Member", "MEMBER", "NONE"],
        ["recipient", "Preview Recipient", "MEMBER", "NONE"],
        ["mfa", "Preview MFA", "MEMBER", "NONE"],
        ["provider", "Preview Provider", "PROVIDER", "NONE"],
        ["ambassador", "Preview Ambassador", "AMBASSADOR", "NONE"],
        ["affiliate", "Preview Affiliate", "AFFILIATE", "NONE"],
        ["admin", "Preview Admin", "CONSUMER", "ADMIN"],
        ["superadmin", "Preview Super Admin", "CONSUMER", "SUPER_ADMIN"],
        // Selling is a capability, so these two keep the plain consumer role.
        ["seller1", "Preview Seller One", "CONSUMER", "NONE"],
        ["seller2", "Preview Seller Two", "CONSUMER", "NONE"],
      ];
      for (const [key, name, role, adminRole] of users) {
        await put(tx.user, { id: id(key) }, {
          id: id(key), email: address(key), name, role, adminRole,
          passwordHash: hash, emailVerified: now, morningBoostEmails: false,
          automationsOptedOutAll: true, timezone: "America/New_York",
        }, { passwordHash: hash });
        await put(tx.contact, { id: id("contact-" + key) }, {
          id: id("contact-" + key), email: address(key), firstName: "Preview",
          lastName: name.replace("Preview ", ""), userId: id(key), source: "preview-fixture",
        });
        await put(tx.socialProfile, { userId: id(key) }, {
          userId: id(key), headline: "Fixer Nation test profile",
          bio: "Synthetic fixture for Preview testing only.",
        });
      }

      const product = await put(tx.product, { slug: "consumer-membership" }, {
        id: id("membership"), type: "MEMBERSHIP", slug: "consumer-membership",
        name: "Preview Membership", description: "Synthetic membership for testing only.",
        features: ["Member community", "Growth pathways", "Daily positivity"],
        sortOrder: 1, active: true,
      });
      const price = await put(tx.price, { id: id("monthly-price") }, {
        id: id("monthly-price"), productId: product.id, interval: "MONTHLY",
        amount: 700, currency: "usd", membershipRole: "MEMBER",
      });
      await put(tx.price, { id: id("annual-price") }, {
        id: id("annual-price"), productId: product.id, interval: "ANNUAL",
        amount: 6000, currency: "usd", membershipRole: "MEMBER",
      });
      // Synthetic physical books are intentionally separate from the live catalog.
      // Stripe prices are created only through the Preview admin sync workflow.
      for (const [key,name,format,amount] of [
        ["cart-book-one","Preview Book — One Positive Step","PAPERBACK",1200],
        ["cart-book-two","Preview Book — Finding Answers","HARDCOVER",1800],
      ]) {
        const book=await put(tx.product,{slug:"preview-"+key},{
          id:id(key),slug:"preview-"+key,type:"BOOK",name,
          description:"Synthetic physical book for isolated cart testing. Not a production title.",
          features:["Test edition only"],active:true,sortOrder:50,
        });
        const bookPrice=await put(tx.price,{id:id(key+"-price")},{
          id:id(key+"-price"),productId:book.id,interval:"ONE_TIME",amount,currency:"usd",active:true,
        });
        await put(tx.bookFormat,{productId_format:{productId:book.id,format}},{
          id:id(key+"-format"),productId:book.id,format,priceId:bookPrice.id,
        });
      }
      const gift=await put(tx.product,{slug:"free-90-day-book-gift"},{
        id:id("book-gift"),slug:"free-90-day-book-gift",type:"MEMBERSHIP",name:"Preview 90-day book gift",
        description:"Synthetic purchase membership benefit.",features:[],active:true,sortOrder:51,
      });
      await put(tx.price,{id:id("book-gift-price")},{id:id("book-gift-price"),productId:gift.id,amount:0,interval:"FREE_TRIAL",trialDays:90,currency:"usd",membershipRole:"MEMBER",active:true});
      for (const key of ["member", "recipient", "mfa", "provider", "ambassador", "affiliate"]) {
        await put(tx.userMembership, { userId: id(key) }, {
          userId: id(key), priceId: price.id, status: "ACTIVE",
          source: "MANUAL_GRANT", currentPeriodEnd: future,
        });
      }
      await put(tx.providerProfile, { userId: id("provider") }, {
        userId: id("provider"), businessName: "Preview Wellness Practice",
        specialty: "Personal development", services: "Synthetic provider listing.",
      });
      await put(tx.ambassadorProfile, { userId: id("ambassador") }, {
        userId: id("ambassador"), referralCode: "PREVIEW-AMBASSADOR",
        bio: "Synthetic ambassador listing.",
      });
      const focus = await put(tx.focusArea, { name: "Personal Development" }, {
        id: id("focus"), name: "Personal Development", active: true, order: 1,
      });
      await put(tx.memberFocusArea, { userId_focusAreaId: { userId: id("member"), focusAreaId: focus.id } }, {
        userId: id("member"), focusAreaId: focus.id, isPrimary: true,
      });
      const topic = await put(tx.issueTopic, { slug: "preview-building-confidence" }, {
        title: "Building confidence", slug: "preview-building-confidence",
        description: "A sample topic for testing issue-to-answer journeys.", focusAreaId: focus.id, active: true,
      });
      await put(tx.memberIssue, { id: id("issue") }, {
        id: id("issue"), userId: id("member"), issueTopicId: topic.id,
        description: "A synthetic example of working toward a positive habit.",
      });
      const pathway = await put(tx.growthPathway, { slug: "preview-one-step-forward" }, {
        slug: "preview-one-step-forward", title: "One Step Forward",
        description: "Practice small daily actions that build confidence.",
        summary: "Start with one achievable step.", focusAreaIds: [focus.id], estimatedDays: 7,
      });
      await put(tx.pathwayStage, { id: id("pathway-stage") }, {
        id: id("pathway-stage"), pathwayId: pathway.id, title: "Choose a small goal",
        stageType: "ACTION", order: 1, actionPrompt: "Write one achievable next step.",
      });
      const challenge = await put(tx.challenge, { slug: "preview-seven-day-positivity" }, {
        title: "Seven Days of Positivity", slug: "preview-seven-day-positivity",
        description: "Take one positive action each day.", summary: "One small action a day.",
        focusAreaIds: [focus.id], durationDays: 7, loyaltyPoints: 25,
      });
      await put(tx.challengeStep, { id: id("challenge-step") }, {
        id: id("challenge-step"), challengeId: challenge.id, day: 1,
        title: "Notice a win", actionPrompt: "Name something that went well today.", order: 1,
      });
      await put(tx.pathwayEnrollment, { id: id("pathway-enrollment") }, {
        id: id("pathway-enrollment"), pathwayId: pathway.id, userId: id("member"),
      });
      await put(tx.challengeEnrollment, { id: id("challenge-enrollment") }, {
        id: id("challenge-enrollment"), challengeId: challenge.id, userId: id("member"),
      });
      const plan = await put(tx.fixerPlan, { id: id("plan") }, {
        id: id("plan"), userId: id("member"), title: "My next positive step", focusAreaId: focus.id,
      });
      await put(tx.fixerPlanItem, { id: id("plan-item") }, {
        id: id("plan-item"), planId: plan.id, type: "PATHWAY",
        refId: pathway.id, title: pathway.title, order: 1,
      });
      await put(tx.memberAction, { id: id("action") }, {
        id: id("action"), userId: id("member"), planId: plan.id,
        title: "Take a five-minute reflection break", dueDate: future,
      });
      await put(tx.dailyCheckIn, { userId_date: { userId: id("member"), date: today } }, {
        userId: id("member"), date: today, mood: 4, energy: 4, focusAreaId: focus.id,
        note: "Synthetic example check-in.",
      });
      await put(tx.reflectionEntry, { id: id("reflection") }, {
        id: id("reflection"), userId: id("member"), title: "A small win",
        body: "This is a private synthetic reflection, not real member data.",
        mood: 4, tags: ["preview"], isPrivate: true,
      });
      await put(tx.loyaltyPoint, { id: id("loyalty") }, {
        id: id("loyalty"), userId: id("member"), points: 25, reason: "Preview fixture",
      });
      const published = {
        publishedAt: now, authorName: "Fixer Nation Preview",
      };
      await put(tx.blogPost, { slug: "preview-one-positive-step" }, {
        slug: "preview-one-positive-step", title: "One Positive Step", category: "Positivity",
        excerpt: "The issue does not have to be the end of the story.",
        body: "<p>You are the fixer. Start with one achievable action.</p>", ...published,
      });
      await put(tx.morningBoost, { slug: "preview-you-are-the-fixer" }, {
        slug: "preview-you-are-the-fixer", title: "You Are the Fixer",
        excerpt: "Make today a new beginning.", body: "<p>Take one positive step today.</p>", ...published,
      });
      await put(tx.resource, { slug: "preview-reflection-guide" }, {
        slug: "preview-reflection-guide", title: "Daily Reflection Guide", type: "Guide",
        excerpt: "A simple way to reflect and grow.", body: "<p>Notice a win and choose a next step.</p>", ...published,
      });
      await put(tx.positivityBoost, { content: "You are the fixer. Every positive step matters." }, {
        content: "You are the fixer. Every positive step matters.", category: "Positivity",
        status: "ACTIVE", validationStatus: "PASSED", isFallback: false,
      });
      const event = await put(tx.event, { slug: "preview-fixers-helping-fixers" }, {
        slug: "preview-fixers-helping-fixers", title: "Fixers Helping Fixers",
        description: "Synthetic community event for RSVP testing.", isVirtual: true,
        startsAt: future, capacity: 30, publishedAt: now, priceCents: 0,
      });
      await put(tx.eventRsvp, { eventId_userId: { eventId: event.id, userId: id("member") } }, {
        eventId: event.id, userId: id("member"),
      });
      const group = await put(tx.socialGroup, { slug: "preview-fixers-helping-fixers" }, {
        slug: "preview-fixers-helping-fixers", name: "Fixers Helping Fixers",
        description: "Synthetic community group.", visibility: "PUBLIC",
      });
      await put(tx.groupMember, { groupId_userId: { groupId: group.id, userId: id("member") } }, {
        groupId: group.id, userId: id("member"), role: "MEMBER",
      });
      await put(tx.post, { id: id("post") }, {
        id: id("post"), groupId: group.id, authorId: id("member"),
        body: "Preview fixture: What is one good thing you can do for yourself today?",
      });
      for (const kind of ["PROVIDER", "AMBASSADOR", "AFFILIATE"]) {
        await put(tx.userApplication, { id: id("application-" + kind.toLowerCase()) }, {
          id: id("application-" + kind.toLowerCase()), type: kind, status: "SUBMITTED",
          name: "Preview Applicant", email: address("applicant-" + kind.toLowerCase()),
          message: "Synthetic application for administrative review.", submittedAt: now, emailVerifiedAt: now,
        });
      }
      await put(tx.territoryRequest, { id: id("territory-request") }, {
        id: id("territory-request"), userId: id("affiliate"), requestType: "ADD",
        requestedState: "PA", requestedCounty: "Cumberland", status: "PENDING",
      });
      await put(tx.fixerQuestion, { id: id("question") }, {
        id: id("question"), name: "Preview Member", email: address("member"),
        subject: "Starting a new daily habit", body: "Synthetic question for the answer workflow.",
      });
      await put(tx.campaign, { id: id("campaign") }, {
        id: id("campaign"), name: "Preview only: positivity campaign", subject: "One positive step",
        status: "DRAFT", fromName: "Fixer Nation Preview", fromEmail: address("campaign"),
        htmlBody: "<p>Synthetic campaign content.</p>", createdBy: id("admin"),
      });
      // Fixer Market. Published documents and terms rows are frozen by database
      // triggers, so they are only ever created here, never updated or deleted.
      for (const [key, name] of [["seller1", "Preview Seller One"], ["seller2", "Preview Seller Two"]]) {
        const seller = await put(tx.seller, { ownerUserId: id(key) }, {
          id: id("market-" + key), ownerUserId: id(key), displayName: name, slug: "preview-" + key,
          status: "ACTIVE", activatedAt: now, bio: "Synthetic seller for Preview testing only.", createdByAdminId: id("superadmin"),
        });
        await put(tx.sellerMember, { sellerId_userId: { sellerId: seller.id, userId: id(key) } }, {
          id: id("market-member-" + key), sellerId: seller.id, userId: id(key), role: "OWNER",
        });
      }
      // An open test invitation. Its token is thrown away, so use Resend in the admin to get a working link.
      await put(tx.sellerInvitation, { id: id("market-invitation") }, {
        id: id("market-invitation"), email: address("invited-seller"), displayName: "Preview Invited Shop", isTest: true,
        tokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
        expiresAt: new Date(now.getTime() + 14 * 86400000), invitedByAdminId: id("superadmin"),
      });
      const agreementBody = "DRAFT, not counsel reviewed.\n\nSynthetic test document for the Preview site. It is not an agreement and has no legal effect.";
      await put(tx.marketDocument, { kind_version: { kind: "SELLER_AGREEMENT", version: 1 } }, {
        id: id("market-agreement-1"), kind: "SELLER_AGREEMENT", version: 1,
        title: "Test Seller Agreement (DRAFT, not counsel reviewed)", body: agreementBody,
        bodyHash: createHash("sha256").update(agreementBody, "utf8").digest("hex"),
        status: "PUBLISHED", publishedAt: now, createdBy: id("superadmin"),
      });
      const buyerTermsBody = "DRAFT, not counsel reviewed.\n\nSynthetic test document for the Preview site. These are not real buyer terms and have no legal effect.";
      await put(tx.marketDocument, { kind_version: { kind: "BUYER_TERMS", version: 1 } }, {
        id: id("market-buyer-terms-1"), kind: "BUYER_TERMS", version: 1,
        title: "Test Buyer Terms (DRAFT, not counsel reviewed)", body: buyerTermsBody,
        bodyHash: createHash("sha256").update(buyerTermsBody, "utf8").digest("hex"),
        status: "PUBLISHED", publishedAt: now, createdBy: id("superadmin"),
      });
      // Skip when any GLOBAL row exists, so versions added by QA stay in force.
      if (!(await tx.commercialTerms.findFirst({ where: { scope: "GLOBAL" } }))) {
        await tx.commercialTerms.create({ data: {
          id: id("market-terms-global-1"), scope: "GLOBAL", version: 1, takeRateBps: 1500,
          processingPaidBy: "SELLER", commissionFundedBy: "PLATFORM", memberDiscountFundedBy: "PLATFORM",
          effectiveFrom: now, note: "Preview test terms.", createdBy: id("superadmin"),
        } });
      }
      // Two categories and one approved listing in each: a physical item and a service.
      const goods = await put(tx.marketCategory, { slug: "preview-home-goods" }, {
        id: id("market-category-goods"), slug: "preview-home-goods", name: "Preview Home Goods", sortOrder: 1,
      });
      const services = await put(tx.marketCategory, { slug: "preview-home-services" }, {
        id: id("market-category-services"), slug: "preview-home-services", name: "Preview Home Services", sortOrder: 2,
      });
      const sellerOne = await tx.seller.findUniqueOrThrow({ where: { ownerUserId: id("seller1") } });
      const sellerTwo = await tx.seller.findUniqueOrThrow({ where: { ownerUserId: id("seller2") } });
      const shipping = await put(tx.shippingProfile, { id: id("market-shipping-1") }, {
        id: id("market-shipping-1"), sellerId: sellerOne.id, name: "Preview flat rate",
        flatRateCents: 600, freeOverCents: 7500, handlingDays: 2, shipFromZip: "17013",
      });
      const reviewed = { status: "APPROVED", reviewedBy: id("superadmin"), reviewedAt: now, publishedAt: now };
      const candle = await put(tx.marketListing, { slug: "preview-beeswax-candle" }, {
        id: id("market-listing-goods"), sellerId: sellerOne.id, type: "GOODS_PHYSICAL", title: "Preview Beeswax Candle",
        slug: "preview-beeswax-candle", description: "Synthetic item for Preview testing only. Not for sale.",
        categoryId: goods.id, priceCents: 1800, handlingDays: 2, shippingProfileId: shipping.id, ...reviewed,
      });
      await put(tx.marketListingVariant, { id: id("market-variant-goods") }, {
        id: id("market-variant-goods"), listingId: candle.id, label: "Default", stockQty: 25,
      });
      const repair = await put(tx.marketListing, { slug: "preview-home-repair-visit" }, {
        id: id("market-listing-service"), sellerId: sellerTwo.id, type: "SERVICE", title: "Preview Home Repair Visit",
        slug: "preview-home-repair-visit", description: "Synthetic service for Preview testing only. It can't be booked.",
        categoryId: services.id, priceCents: 12000, ...reviewed,
      });
      await put(tx.serviceListingDetail, { listingId: repair.id }, {
        id: id("market-service-detail"), listingId: repair.id, durationMinutes: 90, depositBps: 2500,
        cancelFreeHours: 48, leadTimeHours: 24, serviceAreaNote: "Carlisle, PA only.",
      });
      // A city territory, so the county lookup used by territory requests never finds it.
      const carlisle = await put(tx.territory, { id: id("market-territory") }, {
        id: id("market-territory"), name: "Preview Carlisle, PA", scope: "CITY", city: "Carlisle", state: "PA",
      });
      await put(tx.marketListingTerritory, { listingId_territoryId: { listingId: repair.id, territoryId: carlisle.id } }, {
        id: id("market-listing-territory"), listingId: repair.id, territoryId: carlisle.id,
      });
    }, { timeout: 60000 });
    console.log("[test-seed] Synthetic fixture set ready. No messages were sent.");
  } finally { await db.$disconnect(); }
}

if (require.main === module) main().catch((error) => {
  console.error("[test-seed] Seed stopped. Review the test schema and fixture constraints.");
  if (error && typeof error.message === "string" && error.message.startsWith("[test-seed]")) console.error(error.message);
  process.exitCode = 1;
});

