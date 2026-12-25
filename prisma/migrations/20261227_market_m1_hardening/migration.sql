-- Fixer Market M1 hardening: rules the app already follows, now also enforced by the database.
-- Marketplace tables only. Partial and expression indexes can't be written in schema.prisma.

-- One published version of each document at a time.
CREATE UNIQUE INDEX "MarketDocument_one_published_per_kind" ON "MarketDocument"("kind") WHERE "status" = 'PUBLISHED';

-- One row per version in each scope. GLOBAL rows have a null scopeRef, which a plain unique index would let repeat.
CREATE UNIQUE INDEX "CommercialTerms_scope_ref_version_key" ON "CommercialTerms"("scope", (COALESCE("scopeRef", '')), "version");

-- Replaces the M1a function: an end date, once set, can be moved earlier but never removed or moved later.
CREATE OR REPLACE FUNCTION "market_terms_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CommercialTerms rows cannot be deleted';
  END IF;
  IF (to_jsonb(NEW) - 'effectiveTo' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'effectiveTo' - 'updatedAt') THEN
    RAISE EXCEPTION 'CommercialTerms rows are immutable except effectiveTo';
  END IF;
  IF OLD."effectiveTo" IS NOT NULL AND (NEW."effectiveTo" IS NULL OR NEW."effectiveTo" > OLD."effectiveTo") THEN
    RAISE EXCEPTION 'CommercialTerms effectiveTo cannot be removed or moved later';
  END IF;
  RETURN NEW;
END;
$$;

-- A signature is evidence of what someone agreed to, so it never changes.
CREATE FUNCTION "market_acceptance_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'MarketDocumentAcceptance rows are immutable: % is not allowed', TG_OP;
END;
$$;
CREATE TRIGGER "MarketDocumentAcceptance_immutable" BEFORE UPDATE OR DELETE ON "MarketDocumentAcceptance"
  FOR EACH ROW EXECUTE FUNCTION "market_acceptance_immutable"();
